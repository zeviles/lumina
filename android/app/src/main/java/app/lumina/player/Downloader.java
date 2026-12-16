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
        load();
    }

    private synchronized void load() {
        try {
            if (!stateFile.exists()) return;
            JSONArray arr = new JSONArray(MediaServer.readAll(new FileInputStream(stateFile)));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject t = arr.getJSONObject(i);
                String st = t.optString("status");
                if (st.equals("downloading") || st.equals("queued")) {
                    t.put("status", "error");
                    t.put("error", "Interrupted when the app closed");
                }
                tasks.add(t);
            }
        } catch (Exception ignored) { }
    }

    private synchronized void save() {
        try (OutputStream out = new FileOutputStream(stateFile)) {
            out.write(list().toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) { }
    }

    synchronized JSONArray list() {
        JSONArray arr = new JSONArray();
        for (JSONObject t : tasks) arr.put(t);
        return arr;
    }

    private void push(JSONObject task, boolean force) {
        String id = task.optString("id");
        long now = System.currentTimeMillis();
        if (!force && now - lastSent.getOrDefault(id, 0L) < 300) return;
        lastSent.put(id, now);
        save();
        JSONObject copy;
        synchronized (task) {
            try { copy = new JSONObject(task.toString()); } catch (Exception e) { return; }
        }
        listener.onUpdate(copy);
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
            if (st.equals("done") || st.equals("queued") || st.equals("downloading") || cancels.containsKey(prev.optString("id"))) return prev;
            JSONObject stream = req.optJSONObject("stream");
            if (stream == null) stream = new JSONObject();
            if (reqPages != null) stream.put("__pages", reqPages).put("__original", req.optBoolean("original"));
            synchronized (prev) {
                prev.put("status", "queued");
                prev.remove("error");
                if (req.has("source")) prev.put("source", req.getJSONObject("source"));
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
            return prev;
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
        return task;
    }

    void cancel(String id) {
        AtomicBoolean c = cancels.get(id);
        if (c != null) c.set(true);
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

    /**
     * Downloads to dest through dest.part, renamed only when complete (so a file that exists is finished and is
     * skipped on a retry). A .part left by an interrupted try is continued with a Range request when the server
     * allows it. Returns the bytes received now.
     */
    private long downloadFile(String url, File dest, Map<String, String> headers, AtomicBoolean cancel, ProgressCb cb) throws Exception {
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
            if (!part.renameTo(dest)) throw new IOException("Couldn't save " + dest.getName());
            return 0;
        }
        if (code >= 400) throw new IOException("HTTP " + code);
        boolean resumed = have > 0 && code == 206;
        if (!resumed) have = 0;
        long len = c.getContentLengthLong();
        long total = len > 0 ? len + have : -1;
        long got = 0;
        byte[] buf = new byte[64 * 1024];
        try (InputStream in = c.getInputStream(); OutputStream out = new BufferedOutputStream(new FileOutputStream(part, resumed))) {
            int n;
            while ((n = in.read(buf)) != -1) {
                if (cancel.get()) throw new InterruptedIOException("canceled");
                out.write(buf, 0, n);
                got += n;
                if (cb != null) cb.progress(have + got, total);
            }
        }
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
        return MediaServer.readAll(c.getInputStream());
    }

    private void run(JSONObject task, JSONObject stream, AtomicBoolean cancel) {
        String id = task.optString("id");
        File dir = new File(root, id);
        Map<String, String> headers = headersOf(stream);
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
            String url = stream.getString("url");
            if (!stream.optString("type").equals("hls")) {
                String ext = "mp4";
                java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?i)\\.(mkv|webm|mp4|m4v)(\\?|$)").matcher(url);
                if (m.find()) ext = m.group(1).toLowerCase(Locale.ROOT);
                String file = "video." + ext;
                downloadFile(url, new File(dir, file), headers, cancel, (got, total) -> {
                    synchronized (task) {
                        try { task.put("bytes", got); task.put("progress", total > 0 ? (double) got / total : 0); } catch (Exception ignored) { }
                    }
                    push(task, false);
                });
                synchronized (task) { task.put("entry", file); }
            } else {
                downloadHls(task, url, headers, dir, cancel);
                synchronized (task) { task.put("entry", "index.m3u8"); }
            }
            JSONArray subs = stream.optJSONArray("subtitles");
            if (subs != null) {
                for (int i = 0; i < subs.length(); i++) {
                    try {
                        JSONObject s = subs.getJSONObject(i);
                        String text = fetchText(s.getString("url"), headers);
                        if (!text.trim().startsWith("WEBVTT")) text = Hls.srtToVtt(text);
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
            cancels.remove(id);
            push(task, true);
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
                for (int attempt = 0; ; attempt++) {
                    try {
                        long b = downloadFile(url, new File(dir, file), headersOf(pg), cancel, null);
                        files[idx] = file;
                        synchronized (task) { task.put("bytes", task.optLong("bytes") + b); task.put("progress", (double) done.incrementAndGet() / files.length); }
                        push(task, false);
                        return null;
                    } catch (Exception e) {
                        if (cancel.get() || attempt >= 3) throw e;
                        Thread.sleep(800L * (attempt + 1));
                    }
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
            pool.shutdownNow();
        }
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

    private static byte[] readAll(File f) throws IOException {
        byte[] b = new byte[(int) f.length()];
        try (DataInputStream in = new DataInputStream(new FileInputStream(f))) { in.readFully(b); }
        return b;
    }

    private void downloadHls(JSONObject task, String url, Map<String, String> headers, File dir, AtomicBoolean cancel) throws Exception {
        String base = url;
        String text = fetchText(url, headers);
        String variant = Hls.bestVariant(text, url, task.optInt("maxHeight"));
        if (variant != null) {
            base = variant;
            text = fetchText(base, headers);
        }
        final List<String[]> jobs = new ArrayList<>();
        final Map<String, String> seen = new HashMap<>();
        final int[] n = {0};
        String playlist = Hls.rewrite(text, base, (abs, kind) -> {
            String known = seen.get(abs);
            if (known != null) return known;
            String path = new java.net.URL(abs).getPath();
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\.(\\w{1,5})$").matcher(path);
            String ext = m.find() ? m.group(1) : "bin";
            String file = kind + (n[0]++) + "." + ext;
            seen.put(abs, file);
            jobs.add(new String[]{abs, file});
            return file;
        });
        if (jobs.isEmpty()) throw new IOException("Playlist has no segments");
        resetIfChanged(task, dir, jobs.size() + ":" + new java.net.URL(base).getPath(), true);
        ExecutorService segPool = Executors.newFixedThreadPool(4);
        AtomicInteger done = new AtomicInteger();
        List<Future<?>> futures = new ArrayList<>();
        for (String[] job : jobs) {
            futures.add(segPool.submit(() -> {
                for (int attempt = 0; ; attempt++) {
                    try {
                        long b = downloadFile(job[0], new File(dir, job[1]), headers, cancel, null);
                        synchronized (task) { task.put("bytes", task.optLong("bytes") + b); task.put("progress", (double) done.incrementAndGet() / jobs.size()); }
                        push(task, false);
                        return null;
                    } catch (Exception e) {
                        if (cancel.get() || attempt >= 3) throw e;
                        Thread.sleep(800L * (attempt + 1));
                    }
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
            segPool.shutdownNow();
        }
        try (OutputStream o = new FileOutputStream(new File(dir, "index.m3u8"))) { o.write(playlist.getBytes(StandardCharsets.UTF_8)); }
    }
}
