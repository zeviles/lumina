package app.lumina.player;

import android.content.Context;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

/** Offline downloads (same behaviour as the desktop app): MP4 files and HLS playlists + segments, with subtitles. */
final class Downloader {
    interface Listener { void onUpdate(JSONObject task); }

    private final Context ctx;
    private final File root;
    private final File stateFile;
    private final List<JSONObject> tasks = new ArrayList<>();
    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();
    private final Map<String, Long> lastSent = new ConcurrentHashMap<>();
    private final ExecutorService taskPool = Executors.newFixedThreadPool(2);
    private final AtomicInteger active = new AtomicInteger();
    private final Listener listener;

    Downloader(Context ctx, File root, Listener listener) {
        this.ctx = ctx;
        this.root = root;
        this.listener = listener;
        this.stateFile = new File(root, "downloads.json");
        root.mkdirs();
        try {
            String ua = android.webkit.WebSettings.getDefaultUserAgent(ctx);
            if (ua != null && !ua.isEmpty()) MediaServer.userAgent = ua.replace("; wv)", ")").replaceAll("Version/\\S+ ", "");
        } catch (Exception ignored) { /* keeps the built-in one */ }
        load();
    }

    private synchronized void load() {
        // The new file is only swapped in when it's whole; a leftover of the swap is as good.
        for (File f : new File[] {stateFile, new File(stateFile.getPath() + ".tmp")}) {
            if (!f.exists()) continue;
            try (InputStream in = new FileInputStream(f)) {
                JSONArray arr = new JSONArray(MediaServer.readAll(in));
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject t = arr.getJSONObject(i);
                    String st = t.optString("status");
                    if (st.equals("downloading") || st.equals("queued")) {
                        t.put("status", "error");
                        t.put("error", "Interrupted when the app closed");
                    }
                    tasks.add(t);
                }
                return;
            } catch (Exception e) {
                tasks.clear();
            }
        }
    }

    private long savedAt = 0;

    /** The list on disk. Written next to the old one and swapped in: the app closing halfway used to lose every download. */
    private synchronized void save() {
        savedAt = System.currentTimeMillis();
        File tmp = new File(stateFile.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(list().toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (Exception e) {
            return;
        }
        //noinspection ResultOfMethodCallIgnored
        tmp.renameTo(stateFile);
    }

    private static JSONObject copyOf(JSONObject task) {
        synchronized (task) {
            try { return new JSONObject(task.toString()); } catch (Exception e) { return new JSONObject(); }
        }
    }

    /** Copies: the running downloads change theirs at any moment. */
    synchronized JSONArray list() {
        JSONArray arr = new JSONArray();
        for (JSONObject t : tasks) arr.put(copyOf(t));
        return arr;
    }

    private void push(JSONObject task, boolean force) {
        String id = task.optString("id");
        long now = System.currentTimeMillis();
        if (!force && now - lastSent.getOrDefault(id, 0L) < 300) return;
        lastSent.put(id, now);
        // How far it is comes from the files themselves at the next start: a few seconds old is fine.
        if (force || now - savedAt > 5000) save();
        listener.onUpdate(copyOf(task));
    }

    /** The existing download of the same episode/chapter (or the one asked to retry), if any. */
    private synchronized JSONObject existing(JSONObject req, String type) {
        String retryId = req.optString("retryId", "");
        double ep = req.optDouble("episode", 0);
        for (JSONObject t : tasks) if (!retryId.isEmpty() && t.optString("id").equals(retryId)) return t;
        for (JSONObject t : tasks) {
            if (t.optInt("mediaId") == req.optInt("mediaId") && t.optString("mediaType", "anime").equals(type) && t.optDouble("episode", -1) == ep) return t;
        }
        return null;
    }

    JSONObject start(JSONObject req) throws Exception {
        JSONArray reqPages = req.optJSONArray("pages");
        String type = req.optString("mediaType", reqPages != null ? "manga" : "anime");
        // The same episode/chapter never downloads twice: a finished or running one is returned as it is, and a
        // failed or canceled one is retried in place, keeping the files it already saved.
        JSONObject prev = existing(req, type);
        if (prev != null) {
            String st = prev.optString("status");
            // Still on its way (or still stopping): left alone. Paused while it waited for its turn: it starts again
            // now, and the old turn, when it comes, sees it was replaced and does nothing.
            AtomicBoolean was = cancels.get(prev.optString("id"));
            boolean pausedWaiting = was != null && was.get() && st.equals("canceled");
            if (st.equals("done") || st.equals("queued") || st.equals("downloading") || (was != null && !pausedWaiting)) return copyOf(prev);
            JSONObject stream = req.optJSONObject("stream");
            if (stream == null) stream = new JSONObject();
            if (req.has("others")) stream.put("__others", req.getJSONArray("others"));
            if (reqPages != null) stream.put("__pages", reqPages).put("__original", req.optBoolean("original"));
            synchronized (prev) {
                prev.put("status", "queued");
                prev.remove("error");
                if (req.has("source")) prev.put("source", req.getJSONObject("source"));
                // Sub and Dub can have the same length, quality and server: what is saved of one must never be continued with the other.
                String had = prev.optString("audio"), wants = req.optString("audio");
                if (!had.isEmpty() && !wants.isEmpty() && !had.equals(wants) && !prev.optString("resumeSig").isEmpty()) prev.put("resumeSig", "other audio");
                if (req.has("audio")) prev.put("audio", req.optString("audio"));
                if (reqPages == null) prev.put("kind", stream.optString("type", "mp4"));
                if (stream.has("quality")) prev.put("quality", stream.optString("quality"));
                if (req.has("maxHeight")) prev.put("maxHeight", req.optInt("maxHeight"));
            }
            AtomicBoolean cancel = new AtomicBoolean(false);
            cancels.put(prev.optString("id"), cancel);
            active.incrementAndGet();
            DownloadService.update(ctx, active.get());
            push(prev, true);
            final JSONObject st2 = stream;
            taskPool.execute(() -> run(prev, st2, cancel));
            return copyOf(prev);
        }
        JSONObject task = new JSONObject();
        String id = UUID.randomUUID().toString();
        task.put("id", id);
        task.put("mediaId", req.getInt("mediaId"));
        task.put("title", req.optString("title"));
        task.put("episode", req.optDouble("episode", 0) % 1 == 0 ? req.optInt("episode") : req.optDouble("episode"));
        if (req.has("episodeTitle")) task.put("episodeTitle", req.optString("episodeTitle"));
        if (req.has("cover")) task.put("cover", req.optString("cover"));
        if (req.has("audio")) task.put("audio", req.optString("audio"));
        if (req.has("totalEpisodes") && !req.isNull("totalEpisodes")) task.put("totalEpisodes", req.optInt("totalEpisodes"));
        JSONArray pages = req.optJSONArray("pages");
        JSONObject stream = req.optJSONObject("stream");
        if (stream == null) stream = new JSONObject();
        if (req.has("others")) stream.put("__others", req.getJSONArray("others"));
        if (pages != null) stream.put("__pages", pages).put("__original", req.optBoolean("original"));
        task.put("mediaType", req.optString("mediaType", pages != null ? "manga" : "anime"));
        task.put("kind", pages != null ? "images" : stream.optString("type", "mp4"));
        task.put("status", "queued");
        task.put("progress", 0);
        task.put("bytes", 0);
        task.put("subtitles", new JSONArray());
        task.put("createdAt", System.currentTimeMillis());
        if (stream.has("quality")) task.put("quality", stream.optString("quality"));
        if (req.has("maxHeight")) task.put("maxHeight", req.optInt("maxHeight"));
        if (req.has("source")) task.put("source", req.getJSONObject("source"));
        synchronized (this) { tasks.add(0, task); }
        AtomicBoolean cancel = new AtomicBoolean(false);
        cancels.put(id, cancel);
        active.incrementAndGet();
        DownloadService.update(ctx, active.get());
        push(task, true);
        final JSONObject st = stream;
        taskPool.execute(() -> run(task, st, cancel));
        return copyOf(task);
    }

    void cancel(String id) {
        AtomicBoolean c = cancels.get(id);
        if (c != null) c.set(true);
        // One still waiting for its turn is paused at once (and saved so). It used to stay "queued", and if the app
        // closed before its turn, the next start took it for an interrupted download and carried it on by itself.
        JSONObject waiting = null;
        synchronized (this) {
            for (JSONObject t : tasks) if (t.optString("id").equals(id) && t.optString("status").equals("queued")) waiting = t;
        }
        if (waiting != null) {
            synchronized (waiting) {
                try { waiting.put("status", "canceled"); waiting.remove("error"); } catch (Exception ignored) { }
            }
            push(waiting, true);
        }
    }

    void remove(String id) {
        cancel(id);
        synchronized (this) { tasks.removeIf(t -> t.optString("id").equals(id)); }
        save();
        if (id.matches("[\\w-]+")) deleteRecursive(new File(root, id));
    }

    private static void deleteRecursive(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteRecursive(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private static Map<String, String> headersOf(JSONObject stream) {
        Map<String, String> h = new HashMap<>();
        JSONObject o = stream.optJSONObject("headers");
        if (o != null) for (Iterator<String> it = o.keys(); it.hasNext(); ) { String k = it.next(); h.put(k, o.optString(k)); }
        return h;
    }

    // ── A server that says "too many requests" (429) or "busy" (503) is asked less at once, and after a pause ──
    // (same rules as electron/main.ts)
    static final class HttpError extends IOException {
        final int status;
        final long retryAfter;
        HttpError(int status, long retryAfter) { super("HTTP " + status); this.status = status; this.retryAfter = retryAfter; }
    }
    private static final class Gate { int limit = 4, running = 0, hits = 0, refused = 0; long until = 0; }
    private final Map<String, Gate> gates = new ConcurrentHashMap<>();
    /** Video servers that just failed a download: tried last for a while. */
    private final Map<String, Long> badHosts = new ConcurrentHashMap<>();
    /** Downloads whose links already ran out halfway once. */
    private final Set<String> ranOut = ConcurrentHashMap.newKeySet();

    private static String hostOf(String url) {
        try { return new java.net.URL(url).getAuthority(); } catch (Exception e) { return ""; }
    }
    private static boolean busy(Exception e) { return e instanceof HttpError && (((HttpError) e).status == 429 || ((HttpError) e).status == 503); }
    private static boolean refused(Exception e) {
        if (!(e instanceof HttpError)) return false;
        int s = ((HttpError) e).status;
        return s == 401 || s == 403 || s == 404 || s == 410 || s == 451;
    }
    private static long retryAfter(HttpURLConnection c) {
        try { return Long.parseLong(String.valueOf(c.getHeaderField("Retry-After")).trim()); } catch (NumberFormatException e) { return 0; }
    }

    interface UnderWay { boolean get(); }

    /**
     * One file, with patience that fits the problem: a busy server is waited for (longer once this download is
     * well on its way), a dropped connection is tried again, a refused link is not.
     */
    private long downloadRetry(String url, File dest, Map<String, String> headers, AtomicBoolean cancel, UnderWay underWay, boolean media, ProgressCb cb) throws Exception {
        int busy = 0, lost = 0, refused = 0;
        String host = hostOf(url);
        Gate g;
        synchronized (gates) {
            g = gates.get(host);
            if (g == null) gates.put(host, g = new Gate());
        }
        while (true) {
            while (true) {
                if (cancel.get()) throw new InterruptedIOException("canceled");
                long wait;
                synchronized (g) {
                    wait = g.until - System.currentTimeMillis();
                    if (wait <= 0 && g.running < g.limit) { g.running++; break; }
                }
                Thread.sleep(Math.min(500, Math.max(60, wait)));
            }
            try {
                long got = downloadFile(url, dest, headers, cancel, media, cb);
                synchronized (g) { g.refused = 0; if (++g.hits % 25 == 0 && g.limit < 4) g.limit++; }
                return got;
            } catch (InterruptedException e) {
                throw e;
            } catch (Exception e) {
                if (cancel.get() || Thread.currentThread().isInterrupted()) throw e;
                if (busy(e)) {
                    boolean hopeless;
                    synchronized (g) {
                        long now = System.currentTimeMillis();
                        g.hits = 0;
                        hopeless = ++g.refused >= 7 && !underWay.get();
                        // Several requests refused in the same moment count once.
                        if (now >= g.until) g.limit = Math.max(1, g.limit / 2);
                        long ask = ((HttpError) e).retryAfter * 1000;
                        g.until = Math.max(g.until, now + Math.min(30000, ask > 0 ? ask : 2000));
                    }
                    if (hopeless || ++busy > (underWay.get() ? 10 : 3)) throw e;
                } else if (refused(e)) {
                    if (++refused > 1) throw e;
                } else if (++lost > 4) throw e;
            } finally {
                synchronized (g) { g.running--; }
            }
            Thread.sleep(400L * busy + 800L * lost + 700L * refused);
        }
    }

    /**
     * Downloads to dest through dest.part, renamed only when complete (so a file that exists is finished and is
     * skipped on a retry). A .part left by an interrupted try is continued with a Range request when the server
     * allows it. Returns the bytes received now.
     */
    private long downloadFile(String url, File dest, Map<String, String> headers, AtomicBoolean cancel, boolean media, ProgressCb cb) throws Exception {
        if (dest.exists() && dest.length() > 0) return 0;
        File part = new File(dest.getPath() + ".part");
        long have = part.exists() ? part.length() : 0;
        Map<String, String> h = headers;
        if (have > 0) {
            h = new HashMap<>(headers);
            h.put("Range", "bytes=" + have + "-");
        }
        HttpURLConnection c = MediaServer.open(url, h, null);
        int code = c.getResponseCode();
        if (code == 416 && have > 0) {
            // The .part holds the whole file only if the server says it is exactly that long.
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\*/(\\d+)").matcher(String.valueOf(c.getHeaderField("Content-Range")));
            c.disconnect();
            if (m.find() && Long.parseLong(m.group(1)) != have) {
                part.delete();
                throw new IOException("The file changed on the server");
            }
            if (!part.renameTo(dest)) throw new IOException("Couldn't save " + dest.getName());
            return 0;
        }
        if (code >= 300) {
            long after = retryAfter(c);
            c.disconnect();
            throw new HttpError(code, after);
        }
        // A web page instead of the file: the link expired, or the server wants something else first. Some servers
        // call their video pieces text/html, so the first bytes decide.
        String type = String.valueOf(c.getContentType()).toLowerCase(Locale.ROOT);
        boolean page = media && (type.contains("text/html") || type.contains("application/json"));
        boolean resumed = have > 0 && code == 206;
        if (!resumed) have = 0;
        long len = c.getContentLengthLong();
        long total = len > 0 ? len + have : -1;
        long got = 0;
        byte[] buf = new byte[64 * 1024];
        try (InputStream in = c.getInputStream(); OutputStream out = new BufferedOutputStream(new FileOutputStream(part, resumed))) {
            int n;
            while ((n = in.read(buf)) != -1) {
                if (cancel.get()) { c.disconnect(); throw new InterruptedIOException("canceled"); }
                if (page && new String(buf, 0, Math.min(n, 64), StandardCharsets.ISO_8859_1).trim().matches("(?s)[<{].*")) {
                    c.disconnect();
                    throw new HttpError(403, 0);
                }
                page = false;
                out.write(buf, 0, n);
                got += n;
                if (cb != null) cb.progress(have + got, total);
            }
        }
        if (have == 0 && got == 0) throw new IOException("The server sent an empty file");
        if (dest.exists()) dest.delete();
        if (!part.renameTo(dest)) throw new IOException("Couldn't save " + dest.getName());
        return got;
    }

    /** Files from an earlier try that don't belong to this one (another page count / stream) are removed. */
    private static void resetIfChanged(JSONObject task, File dir, String sig, boolean keepSubs) throws Exception {
        String old;
        synchronized (task) { old = task.optString("resumeSig", ""); task.put("resumeSig", sig); }
        if (old.isEmpty() || old.equals(sig)) return;
        File[] kids = dir.listFiles();
        if (kids != null) for (File k : kids) if (!(keepSubs && k.getName().matches("sub\\d+\\.vtt"))) deleteRecursive(k);
        synchronized (task) { task.put("bytes", 0); task.put("progress", 0); }
    }

    private static long bytesOnDisk(File dir) {
        long b = 0;
        File[] kids = dir.listFiles();
        if (kids != null) for (File k : kids) if (k.isFile() && !k.getName().endsWith(".part")) b += k.length();
        return b;
    }

    interface ProgressCb { void progress(long got, long total); }

    private String fetchText(String url, Map<String, String> headers) throws Exception {
        HttpURLConnection c = MediaServer.open(url, headers, null);
        if (c.getResponseCode() >= 400) throw new IOException("HTTP " + c.getResponseCode() + " for " + url);
        try (java.io.InputStream in = c.getInputStream()) {
            java.io.ByteArrayOutputStream all = new java.io.ByteArrayOutputStream();
            byte[] part = new byte[16384];
            for (int n; (n = in.read(part)) > 0; ) all.write(part, 0, n);
            return TextFile.decode(all.toByteArray());
        }
    }

    /** A playlist and the address it really came from: after a redirect its parts are relative to that one. */
    private String[] fetchPlaylist(String url, Map<String, String> headers, AtomicBoolean cancel) throws Exception {
        for (int a = 0; ; a++) {
            try {
                HttpURLConnection c = MediaServer.open(url, headers, null);
                int code = c.getResponseCode();
                if (code >= 300) throw new HttpError(code, retryAfter(c));
                String text = MediaServer.readAll(c.getInputStream());
                if (!text.contains("#EXT")) throw new HttpError(403, 0);
                return new String[]{text, c.getURL().toString()};
            } catch (Exception e) {
                if (cancel.get() || a >= 3 || (refused(e) && a >= 1)) throw e;
                long ask = e instanceof HttpError ? ((HttpError) e).retryAfter * 1000 : 0;
                Thread.sleep(Math.min(8000, ask > 0 ? ask : 1000L * (a + 1)));
            }
        }
    }

    private void downloadVideo(JSONObject task, JSONObject stream, File dir, AtomicBoolean cancel) throws Exception {
        String url = stream.getString("url");
        Map<String, String> headers = headersOf(stream);
        synchronized (task) {
            task.put("kind", stream.optString("type", "mp4"));
            if (stream.has("quality")) task.put("quality", stream.optString("quality"));
        }
        if (stream.optString("type").equals("hls")) {
            downloadHls(task, stream, dir, cancel);
            synchronized (task) { task.put("entry", "index.m3u8"); }
            return;
        }
        String ext = "mp4";
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?i)\\.(mkv|webm|mp4|m4v)(\\?|$)").matcher(url);
        if (m.find()) ext = m.group(1).toLowerCase(Locale.ROOT);
        String file = "video." + ext;
        resetIfChanged(task, dir, "file:" + stream.optString("quality") + ":" + hostOf(url), true);
        downloadRetry(url, new File(dir, file), headers, cancel, () -> progressOf(task) > 0.05, true, (got, total) -> {
            synchronized (task) {
                try { task.put("bytes", got); task.put("progress", total > 0 ? (double) got / total : 0); } catch (Exception ignored) { }
            }
            push(task, false);
        });
        synchronized (task) { task.put("entry", file); }
    }

    private static double progressOf(JSONObject task) {
        synchronized (task) { return task.optDouble("progress", 0); }
    }

    private void run(JSONObject task, JSONObject stream, AtomicBoolean cancel) {
        String id = task.optString("id");
        File dir = new File(root, id);
        // Paused while it waited, then continued: a newer turn has this download now.
        if (cancels.get(id) != cancel) {
            DownloadService.update(ctx, active.decrementAndGet());
            return;
        }
        try {
            if (cancel.get()) throw new InterruptedIOException("canceled");
            dir.mkdirs();
            synchronized (task) {
                task.put("status", "downloading");
                task.remove("error");
                task.put("subtitles", new JSONArray());
                task.put("bytes", bytesOnDisk(dir));
            }
            push(task, true);
            JSONArray pages = stream.optJSONArray("__pages");
            if (pages != null) {
                downloadPages(task, pages, dir, cancel, stream.optBoolean("__original"));
                synchronized (task) { task.put("status", "done"); task.put("progress", 1); }
                return;
            }
            // Every server the episode has, best first; one that just failed another download goes last.
            List<JSONObject> list = new ArrayList<>();
            list.add(stream);
            JSONArray others = stream.optJSONArray("__others");
            for (int i = 0; others != null && i < others.length(); i++) list.add(others.getJSONObject(i));
            if (!(progressOf(task) > 0.1) || ranOut.contains(id)) {
                long now = System.currentTimeMillis();
                list.sort(Comparator.comparing(s -> badHosts.getOrDefault(hostOf(s.optString("url")), 0L) > now));
            }
            JSONObject used = stream;
            for (int i = 0; ; i++) {
                used = list.get(i);
                try {
                    downloadVideo(task, used, dir, cancel);
                    break;
                } catch (Exception e) {
                    if (cancel.get()) throw e;
                    String host = hostOf(used.optString("url"));
                    android.util.Log.w("Lumina", "Download from " + host + " failed: " + e.getMessage());
                    // Well on its way and then refused: the links ran out. Fresh ones carry on from here. Once: if it
                    // happens again, another server takes over.
                    if (progressOf(task) > 0.1 && refused(e) && ranOut.add(id)) throw e;
                    badHosts.put(host, System.currentTimeMillis() + 15 * 60_000);
                    if (i + 1 >= list.size() || String.valueOf(e.getMessage()).contains("ENOSPC")) throw e;
                }
            }
            Map<String, String> headers = headersOf(used);
            JSONArray subs = used.has("subtitles") ? used.optJSONArray("subtitles") : stream.optJSONArray("subtitles");
            if (subs != null) {
                for (int i = 0; i < subs.length(); i++) {
                    try {
                        JSONObject s = subs.getJSONObject(i);
                        String text;
                        try {
                            text = fetchText(s.getString("url"), headers);
                        } catch (Exception e) {
                            // Some subtitle hosts refuse the video server's headers (its Referer): once without them.
                            if (headers.isEmpty()) throw e;
                            text = fetchText(s.getString("url"), new java.util.HashMap<>());
                        }
                        if (Hls.isPlaylist(text)) {
                            java.util.List<Hls.SubPiece> pieces = Hls.subPieces(text, s.getString("url"));
                            for (Hls.SubPiece p : pieces) {
                                if (cancel.get()) break;
                                p.text = fetchText(p.url, headers);
                            }
                            text = Hls.joinVtt(pieces);
                        }
                        text = Hls.subToVtt(text);
                        if (!text.contains("-->")) continue; // not a subtitle file
                        String file = "sub" + i + ".vtt";
                        try (OutputStream o = new FileOutputStream(new File(dir, file))) { o.write(text.getBytes(StandardCharsets.UTF_8)); }
                        JSONObject entry = new JSONObject();
                        entry.put("file", file);
                        if (s.has("label")) entry.put("label", s.optString("label"));
                        if (s.has("lang")) entry.put("lang", s.optString("lang"));
                        synchronized (task) { task.getJSONArray("subtitles").put(entry); }
                    } catch (Exception ignored) { /* a missing subtitle should not fail the download */ }
                }
            }
            synchronized (task) { task.put("status", "done"); task.put("progress", 1); }
        } catch (Exception e) {
            synchronized (task) {
                try {
                    task.put("status", cancel.get() ? "canceled" : "error");
                    if (!cancel.get()) task.put("error", String.valueOf(e.getMessage()));
                } catch (Exception ignored) { }
            }
        } finally {
            // Only its own entry: a turn that took over meanwhile keeps its own.
            cancels.remove(id, cancel);
            // Removed meanwhile: what it still wrote goes too.
            boolean gone;
            synchronized (this) { gone = !tasks.contains(task); }
            if (gone) deleteRecursive(dir);
            else push(task, true);
            DownloadService.update(ctx, active.decrementAndGet());
        }
    }

    /** Chapter download: page images in order, files p0001.jpg … */
    private void downloadPages(JSONObject task, JSONArray pages, File dir, AtomicBoolean cancel, boolean original) throws Exception {
        if (pages.length() == 0) throw new IOException("This chapter has no pages");
        resetIfChanged(task, dir, String.valueOf(pages.length()), false);
        final String[] files = new String[pages.length()];
        ExecutorService pool = Executors.newFixedThreadPool(4);
        AtomicInteger done = new AtomicInteger();
        List<Future<?>> futures = new ArrayList<>();
        for (int i = 0; i < pages.length(); i++) {
            final int idx = i;
            final JSONObject pg = pages.getJSONObject(i);
            futures.add(pool.submit(() -> {
                String url = pg.getString("url");
                java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?i)\\.(jpe?g|png|webp|gif|avif)(\\?|$)").matcher(url);
                String ext = m.find() ? m.group(1).toLowerCase(Locale.ROOT) : "jpg";
                String file = String.format(Locale.ROOT, "p%04d.%s", idx + 1, ext);
                long b = downloadRetry(url, new File(dir, file), headersOf(pg), cancel, () -> true, true, null);
                files[idx] = file;
                synchronized (task) { task.put("bytes", task.optLong("bytes") + b); task.put("progress", (double) done.incrementAndGet() / files.length); }
                push(task, false);
                return null;
            }));
        }
        // The other pages still come in when one fails, so a retry only needs that one.
        Exception failed = null;
        try {
            for (Future<?> f : futures) {
                try { f.get(); } catch (ExecutionException e) {
                    if (failed == null) failed = e.getCause() instanceof Exception ? (Exception) e.getCause() : e;
                    if (cancel.get()) break;
                }
            }
        } finally {
            stopPool(pool);
        }
        if (failed != null) throw failed;
        JSONArray list = new JSONArray();
        for (String f : files) list.put(f);
        synchronized (task) { task.put("pages", list); }
        try {
            packChapter(task, dir, files, original);
        } catch (Exception e) {
            android.util.Log.w("Lumina", "Could not pack chapter, keeping loose pages", e);
        }
    }

    /**
     * Packs a downloaded chapter into one book file (chapter.cbz). Unless `original` is set, big PNG / WebP pages are re-encoded as JPEG
     * when that is clearly smaller; the loose pages are removed afterwards. MediaServer reads pages from it.
     */
    private void packChapter(JSONObject task, File dir, String[] files, boolean original) throws Exception {
        File book = new File(dir, "chapter.cbz");
        File part = new File(dir, "chapter.cbz.part");
        JSONArray names = new JSONArray();
        try (java.util.zip.ZipOutputStream zip = new java.util.zip.ZipOutputStream(new BufferedOutputStream(new FileOutputStream(part)))) {
            zip.setMethod(java.util.zip.ZipOutputStream.STORED);
            for (String f : files) {
                byte[] data = readAll(new File(dir, f));
                String name = f;
                if (!original && data.length > 150_000 && f.matches("(?i).*\\.(png|webp|bmp)$")) {
                    try {
                        android.graphics.Bitmap bmp = android.graphics.BitmapFactory.decodeByteArray(data, 0, data.length);
                        if (bmp != null) {
                            ByteArrayOutputStream jo = new ByteArrayOutputStream();
                            bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 86, jo);
                            bmp.recycle();
                            if (jo.size() < data.length * 0.8) {
                                data = jo.toByteArray();
                                name = f.replaceAll("\\.\\w+$", ".jpg");
                            }
                        }
                    } catch (Throwable ignored) { }
                }
                java.util.zip.CRC32 crc = new java.util.zip.CRC32();
                crc.update(data);
                java.util.zip.ZipEntry en = new java.util.zip.ZipEntry(name);
                en.setMethod(java.util.zip.ZipEntry.STORED);
                en.setSize(data.length);
                en.setCompressedSize(data.length);
                en.setCrc(crc.getValue());
                zip.putNextEntry(en);
                zip.write(data);
                zip.closeEntry();
                names.put("chapter.cbz/" + name);
            }
        }
        if (book.exists() && !book.delete()) throw new IOException("Could not replace chapter.cbz");
        if (!part.renameTo(book)) throw new IOException("Could not save chapter.cbz");
        for (String f : files) new File(dir, f).delete();
        synchronized (task) {
            task.put("pages", names);
            task.put("bytes", book.length());
        }
    }

    /** Nothing of this try may still be writing when the next one starts. */
    private static void stopPool(ExecutorService pool) {
        pool.shutdownNow();
        try { pool.awaitTermination(50, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    private static byte[] readAll(File f) throws IOException {
        byte[] b = new byte[(int) f.length()];
        try (DataInputStream in = new DataInputStream(new FileInputStream(f))) { in.readFully(b); }
        return b;
    }

    private void downloadHls(JSONObject task, JSONObject stream, File dir, AtomicBoolean cancel) throws Exception {
        Map<String, String> headers = headersOf(stream);
        String[] top = fetchPlaylist(stream.getString("url"), headers, cancel);
        // The sound apart from the picture: both under one main playlist, as below.
        String joined = top[0].contains("#EXT-X-STREAM-INF") ? null : Hls.withSoundTracks(stream);
        if (joined != null) top = new String[] {joined, stream.getString("url")};
        String variant = Hls.bestVariant(top[0], top[1], task.optInt("maxHeight"));
        String[] video = variant != null ? fetchPlaylist(variant, headers, cancel) : top;
        // Sound in its own playlist (next to the picture) has to come along, or the episode would be silent.
        String soundUrl = variant != null ? Hls.soundOf(top[0], top[1], variant, task.optString("audio")) : null;
        String[] sound = soundUrl != null ? fetchPlaylist(soundUrl, headers, cancel) : null;
        final List<String[]> jobs = new ArrayList<>();
        final Map<String, String> seen = new HashMap<>();
        final int[] n = {0};
        Hls.Mapper local = (abs, kind) -> {
            String known = seen.get(abs);
            if (known != null) return known;
            String path = new java.net.URL(abs).getPath();
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\.(\\w{1,5})$").matcher(path);
            String ext = m.find() ? m.group(1) : "bin";
            String file = kind + (n[0]++) + "." + ext;
            seen.put(abs, file);
            jobs.add(new String[]{abs, file});
            return file;
        };
        String playlist = Hls.rewrite(video[0], video[1], local);
        String soundList = sound != null ? Hls.rewrite(sound[0], sound[1], local) : null;
        if (jobs.isEmpty()) throw new IOException("Playlist has no segments");
        // Fresh links of the same video carry on with what is saved (their addresses differ every time); another
        // server or quality cuts the video differently, so it starts clean.
        double secs = 0;
        java.util.regex.Matcher dm = java.util.regex.Pattern.compile("#EXTINF:([\\d.]+)").matcher(video[0]);
        while (dm.find()) try { secs += Double.parseDouble(dm.group(1)); } catch (NumberFormatException ignored) { }
        resetIfChanged(task, dir, jobs.size() + ":" + Math.round(secs) + ":" + stream.optString("quality") + ":" + Hls.variantSize(top[0], top[1], variant), true);
        // New links can come with new keys; pieces saved with the old ones would be unreadable.
        for (String[] job : jobs) {
            File f = new File(dir, job[1]);
            if (!job[1].startsWith("key") || !f.exists()) continue;
            byte[] old = readAll(f);
            f.delete();
            downloadRetry(job[0], f, headers, cancel, () -> false, false, null);
            if (Arrays.equals(old, readAll(f))) continue;
            File[] kids = dir.listFiles();
            if (kids != null) for (File k : kids) if (k.getName().matches("(seg|init|media|key).*")) k.delete();
            synchronized (task) { task.put("bytes", 0); }
            break;
        }
        ExecutorService segPool = Executors.newFixedThreadPool(4);
        AtomicInteger done = new AtomicInteger();
        // Set when one part fails for good, so the others stop too and the next server starts alone.
        final AtomicBoolean stop = new AtomicBoolean(false);
        List<Future<?>> futures = new ArrayList<>();
        for (String[] job : jobs) {
            futures.add(segPool.submit(() -> {
                if (stop.get()) return null;
                try {
                    long b = downloadRetry(job[0], new File(dir, job[1]), headers, cancel, () -> progressOf(task) > 0.05, !job[1].startsWith("key"), null);
                    synchronized (task) { task.put("bytes", task.optLong("bytes") + b); task.put("progress", (double) done.incrementAndGet() / jobs.size()); }
                    push(task, false);
                    return null;
                } catch (Exception e) {
                    stop.set(true);
                    throw e;
                }
            }));
        }
        try {
            for (Future<?> f : futures) {
                try { f.get(); } catch (ExecutionException e) {
                    throw e.getCause() instanceof Exception ? (Exception) e.getCause() : e;
                }
            }
        } finally {
            stopPool(segPool);
        }
        if (soundList != null) {
            write(new File(dir, "video.m3u8"), playlist);
            write(new File(dir, "sound.m3u8"), soundList);
            write(new File(dir, "index.m3u8"), Hls.withSound(top[0], top[1], variant));
        } else write(new File(dir, "index.m3u8"), playlist);
    }

    private static void write(File f, String text) throws IOException {
        try (OutputStream o = new FileOutputStream(f)) { o.write(text.getBytes(StandardCharsets.UTF_8)); }
    }
}
