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

    JSONObject start(JSONObject req) throws Exception {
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
        if (pages != null) stream.put("__pages", pages);
        task.put("mediaType", req.optString("mediaType", pages != null ? "manga" : "anime"));
        task.put("kind", pages != null ? "images" : stream.optString("type", "mp4"));
        task.put("status", "queued");
        task.put("progress", 0);
        task.put("bytes", 0);
        task.put("subtitles", new JSONArray());
        task.put("createdAt", System.currentTimeMillis());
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

    private long downloadFile(String url, File dest, Map<String, String> headers, AtomicBoolean cancel, ProgressCb cb) throws Exception {
        HttpURLConnection c = MediaServer.open(url, headers, null);
        int code = c.getResponseCode();
        if (code >= 400) throw new IOException("HTTP " + code);
        long total = c.getContentLengthLong();
        long got = 0;
        byte[] buf = new byte[64 * 1024];
        try (InputStream in = c.getInputStream(); OutputStream out = new BufferedOutputStream(new FileOutputStream(dest))) {
            int n;
            while ((n = in.read(buf)) != -1) {
                if (cancel.get()) throw new InterruptedIOException("canceled");
                out.write(buf, 0, n);
                got += n;
                if (cb != null) cb.progress(got, total);
            }
        }
        return got;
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
            synchronized (task) { task.put("status", "downloading"); }
            push(task, true);
            JSONArray pages = stream.optJSONArray("__pages");
            if (pages != null) {
                downloadPages(task, pages, dir, cancel);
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
    private void downloadPages(JSONObject task, JSONArray pages, File dir, AtomicBoolean cancel) throws Exception {
        if (pages.length() == 0) throw new IOException("This chapter has no pages");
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
    }

    private void downloadHls(JSONObject task, String url, Map<String, String> headers, File dir, AtomicBoolean cancel) throws Exception {
        String base = url;
        String text = fetchText(url, headers);
        String variant = Hls.bestVariant(text, url);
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
