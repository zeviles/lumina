package app.lumina.player;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.webkit.CookieManager;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import okhttp3.Call;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Pictures: covers and manga pages.
 *   - One download per picture, shared by everyone who asks for it, and shown while it is still arriving.
 *   - Kept in the app's cache folder: covers (big ones made smaller) and the last pages read, so both show at
 *     once the next time, offline too. The WebView's own cache holds only about 20 MB for everything.
 * The desktop does the same in electron/pictures.ts: keep the rules of both alike.
 */
final class Pictures {
    /** Nobody waits for it any more (scrolled past, chapter closed): stopped after this long. */
    private static final long LEFT_MS = 400;
    /** No answer after this long: asked a second time next to it, and the first to answer is used. */
    private static final long HURRY_MS = 900;
    /** The line broke (no answer at all, not a refusal): asked again after these, as long as someone waits for it. */
    private static final long[] AGAIN = {250, 600, 1200, 2000, 3000};
    /** It stopped in the middle for this long: the connection hangs. The rest is asked for again. */
    private static final long STALL_MS = 2500;
    private static final int RESTARTS = 4;
    private static final String OTHER = "Another picture came the second time";
    /**
     * How long an answer usually takes right now. On a line where everything takes seconds those limits stretch along:
     * asking for every picture twice there only makes all of them later.
     */
    private static volatile double usual = 0;
    // One that hung for long says nothing about the others.
    private static void noteAnswer(long all) { long ms = Math.min(all, 1500); usual = usual > 0 ? usual * 0.6 + ms * 0.4 : ms; }
    private static long patient(long ms, double times, long max) { return Math.min(max, Math.max(ms, (long) (usual * times))); }
    private static final int ITEM_MAX = 16 * 1024 * 1024;
    /** Covers bigger than this are kept as a smaller copy. */
    private static final int SHRINK_FROM = 90 * 1024;
    private static final int COVER_WIDE = 480;
    /** A banner keeps enough to fill a tablet. */
    private static final int BANNER_WIDE = 1600;

    /** HTTP/2 where the site has it: many covers over one connection. */
    private static final OkHttpClient client = new OkHttpClient.Builder()
        .dns(app.lumina.apkhost.FallbackDns.INSTANCE)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(40, TimeUnit.SECONDS)
        .build();

    /** For the second request: connections of its own, the first one's may be the dead part. */
    private static final OkHttpClient other = client.newBuilder().connectionPool(new okhttp3.ConnectionPool()).build();

    private final Shelf covers;
    private final Shelf pages;
    private final Map<String, Flight> flights = new HashMap<>();
    private final ExecutorService net = Executors.newCachedThreadPool();
    private final ScheduledExecutorService later = Executors.newSingleThreadScheduledExecutor();
    private final ExecutorService shrink = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "lumina-covers");
        t.setPriority(Thread.MIN_PRIORITY);
        return t;
    });

    Pictures(File cacheDir) {
        covers = new Shelf(new File(cacheDir, "covers"), 150L * 1024 * 1024);
        pages = new Shelf(new File(cacheDir, "pages"), 120L * 1024 * 1024);
        // Gone through before the first cover is asked for.
        net.execute(covers::load);
        // The way to AniList's covers is open before the first one is asked for.
        net.execute(() -> {
            try (Response r = client.newCall(new Request.Builder().url("https://s4.anilist.co/").head().build()).execute()) {
                r.code();
            } catch (Exception ignored) { /* the first cover does it */ }
        });
    }

    void coverSpace(long mb) {
        covers.max = Math.max(20, mb) * 1024 * 1024;
        net.execute(covers::trim);
    }

    long used() {
        return covers.used() + pages.used();
    }

    void clear() {
        covers.clear();
        pages.clear();
    }

    /** Answers one request of the page. `head` writes the response headers (status, type, length or -1). */
    interface Head {
        void write(int status, String type, long length) throws IOException;
    }

    void serve(boolean cover, String ck, String url, Map<String, String> headers, OutputStream out, Head head) throws IOException {
        Shelf shelf = cover ? covers : pages;
        String name = sha1(ck);
        byte[] had = shelf.read(name);
        if (had != null) {
            String type = typeOf(had, had.length);
            head.write(200, type.isEmpty() ? "image/jpeg" : type, had.length);
            out.write(had);
            return;
        }
        Flight f;
        synchronized (flights) {
            String key = (cover ? "c " : "p ") + ck;
            f = flights.get(key);
            if (f == null || f.failed()) {
                f = new Flight(key, cover, name, url, headers);
                flights.put(key, f);
                net.execute(f);
            }
            f.join();
        }
        try {
            f.send(out, head);
        } finally {
            f.leave();
        }
    }

    private static final class Answer {
        final Call call;
        final Response r;
        final IOException e;

        Answer(Call call, Response r, IOException e) {
            this.call = call;
            this.r = r;
            this.e = e;
        }
    }

    /** One picture on its way: whoever asks for it meanwhile reads along. */
    private final class Flight implements Runnable {
        final String key, name, url;
        final boolean cover;
        final Map<String, String> headers;
        private byte[] buf = new byte[32 * 1024];
        private int len = 0, readers = 0, status = 0;
        private long length = -1;
        private String type = "", error = "";
        private boolean done = false, failed = false;
        private final List<Call> calls = new ArrayList<>();
        private boolean stopped = false;

        Flight(String key, boolean cover, String name, String url, Map<String, String> headers) {
            this.key = key;
            this.cover = cover;
            this.name = name;
            this.url = url;
            this.headers = headers == null ? Collections.emptyMap() : headers;
        }

        synchronized boolean failed() { return failed; }
        synchronized void join() { readers++; }

        void leave() {
            synchronized (this) {
                if (--readers > 0 || done || failed) return;
            }
            later.schedule(() -> {
                synchronized (this) {
                    if (readers > 0 || done || failed) return;
                }
                cancel(null);
            }, LEFT_MS, TimeUnit.MILLISECONDS);
        }

        /** Ends its requests, all but `but`. null: every one, for good. */
        private void cancel(Call but) {
            synchronized (calls) {
                if (but == null) stopped = true;
                for (Call c : calls) if (c != but) c.cancel();
                calls.removeIf(c -> c != but);
            }
        }

        private boolean stopped() {
            synchronized (calls) { return stopped; }
        }

        private void start(OkHttpClient by, Request q, BlockingQueue<Answer> to) {
            Call c = by.newCall(q);
            synchronized (calls) {
                if (stopped) {
                    to.add(new Answer(c, null, new IOException("stopped")));
                    return;
                }
                calls.add(c);
            }
            net.execute(() -> {
                try {
                    long t0 = System.nanoTime();
                    Response r = c.execute();
                    noteAnswer((System.nanoTime() - t0) / 1_000_000);
                    if (c.isCanceled()) r.close();
                    to.add(new Answer(c, r, null));
                } catch (IOException e) {
                    to.add(new Answer(c, null, e));
                }
            });
        }

        /** The answer of a server that is sometimes silent for one request (a dead connection, one bad server of many). */
        private Response ask(String referer) throws IOException {
            Request q = request(referer);
            BlockingQueue<Answer> answers = new LinkedBlockingQueue<>();
            int open = 1;
            start(client, q, answers);
            try {
                Answer a = answers.poll(patient(usual > 0 ? HURRY_MS : HURRY_MS * 2, 2.5, 5000), TimeUnit.MILLISECONDS);
                if (a == null) {
                    open++;
                    start(other, q, answers);
                    a = answers.take();
                }
                while (a.e != null && --open > 0) a = answers.take();
                if (a.e != null) throw a.e;
                cancel(a.call);
                for (Answer x; (x = answers.poll()) != null; ) if (x.r != null) x.r.close();
                return a.r;
            } catch (InterruptedException e) {
                throw new IOException("interrupted");
            }
        }

        /** An answer, also when the line breaks for a moment. */
        private Response sure(String referer) throws IOException {
            for (int n = 0; ; n++) {
                try {
                    return ask(referer);
                } catch (IOException e) {
                    if (n >= AGAIN.length || stopped()) throw e;
                    try {
                        Thread.sleep(AGAIN[n]);
                    } catch (InterruptedException x) {
                        throw e;
                    }
                    if (stopped()) throw e;
                }
            }
        }

        private Request request(String referer) {
            Request.Builder b = new Request.Builder().url(app.lumina.apkhost.ApkHost.nowImage(url));
            boolean ua = false, cookie = false;
            for (Map.Entry<String, String> h : headers.entrySet()) {
                String k = h.getKey();
                if (k.equalsIgnoreCase("range") || k.equalsIgnoreCase("accept-encoding") || k.equalsIgnoreCase("host")) continue;
                ua |= k.equalsIgnoreCase("user-agent");
                cookie |= k.equalsIgnoreCase("cookie");
                try {
                    b.header(k, h.getValue());
                } catch (IllegalArgumentException ignored) { /* not a header that can be sent */ }
            }
            // MangaDex turns browsers away from its covers; an app that says who it is gets them.
            if (url.startsWith("https://uploads.mangadex.org/covers/")) b.header("User-Agent", "Lumina");
            else if (!ua) b.header("User-Agent", MediaServer.userAgent);
            if (!cookie) {
                String own = null;
                try {
                    own = CookieManager.getInstance().getCookie(url);
                } catch (Exception ignored) { /* no WebView right now */ }
                if (own != null && !own.isEmpty()) b.header("Cookie", own);
            }
            if (referer != null) b.header("Referer", referer);
            return b.build();
        }

        private boolean has(String name) {
            for (String k : headers.keySet()) if (k.equalsIgnoreCase(name)) return true;
            return false;
        }

        @Override
        public void run() {
            Response r = null;
            try {
                for (int go = 0; ; go++) {
                    r = sure(null);
                    int s = r.code();
                    if (go < 1 && (s == 408 || s == 425 || s == 429 || s >= 500)) {
                        r.close();
                        Thread.sleep(500);
                        continue;
                    }
                    break;
                }
                // Refused without the site's own page as referrer (hot-link protection): asked again with it.
                String ct = r.header("Content-Type", "");
                String referer = null;
                if (cover && !has("referer") && (!r.isSuccessful() || ct.startsWith("text/html"))) {
                    r.close();
                    referer = r.request().url().resolve("/").toString();
                    r = ask(referer);
                    ct = r.header("Content-Type", "");
                }
                synchronized (this) {
                    status = r.code();
                    type = ct;
                    length = r.body().contentLength();
                    notifyAll();
                }
                boolean whole;
                for (int go = 0; ; go++) {
                    whole = read(r);
                    // Only the same picture can be carried on with: without a length there's no telling.
                    if (whole || OTHER.equals(error) || go >= RESTARTS || status != 200 || length <= 0 || stopped()) break;
                    r.close();
                    r = sure(referer);
                    if (r.code() != 200 || r.body().contentLength() != length) break;
                }
                finish(!whole);
                if (status == 200 && !failed() && len <= ITEM_MAX) keep();
            } catch (Exception e) {
                error = String.valueOf(e.getMessage());
                finish(true);
            } finally {
                if (r != null) r.close();
                synchronized (flights) {
                    if (flights.get(key) == this) flights.remove(key);
                }
            }
        }

        /** Reads one answer to its end, past what an earlier one brought already. false: it stalled or broke off. */
        private boolean read(Response r) {
            try (InputStream in = r.body().byteStream()) {
                r.body().source().timeout().timeout(patient(STALL_MS, 3, 12_000), TimeUnit.MILLISECONDS);
                byte[] part = new byte[16 * 1024];
                int n, skip = len;
                while ((n = in.read(part)) != -1) {
                    int from = Math.min(skip, n);
                    skip -= from;
                    synchronized (this) {
                        // Some sites send another version of the picture the second time: the two don't fit together.
                        for (int i = 0, at = len - skip - from; i < from; i++) if (buf[at + i] != part[i]) throw new IOException(OTHER);
                    }
                    n -= from;
                    if (n == 0) continue;
                    synchronized (this) {
                        if (len + n > buf.length) buf = Arrays.copyOf(buf, Math.max(buf.length * 2, len + n));
                        System.arraycopy(part, from, buf, len, n);
                        len += n;
                        notifyAll();
                    }
                }
                return length < 0 || len >= length;
            } catch (IOException e) {
                error = String.valueOf(e.getMessage());
                return false;
            }
        }

        private synchronized void finish(boolean bad) {
            if (bad) failed = true;
            else done = true;
            notifyAll();
        }

        private void keep() {
            final byte[] body = Arrays.copyOf(buf, len);
            final String t = typeOf(body, len);
            if (t.isEmpty()) return;
            if (!cover) pages.save(name, body);
            else if (len <= SHRINK_FROM || t.contains("svg") || t.contains("gif")) covers.save(name, body);
            else shrink.execute(() -> covers.save(name, smaller(body)));
        }

        void send(OutputStream out, Head head) throws IOException {
            int at = 0;
            synchronized (this) {
                while (status == 0 && !failed) pause();
                if (status == 0) {
                    head.write(502, "text/plain", 0);
                    return;
                }
            }
            head.write(status, type.isEmpty() ? "image/jpeg" : type, length);
            while (true) {
                byte[] b;
                int to;
                boolean end;
                synchronized (this) {
                    while (at >= len && !done && !failed) pause();
                    b = buf;
                    to = len;
                    end = done || failed;
                    if (failed && at >= to) throw new IOException(error);
                }
                if (to > at) {
                    out.write(b, at, to - at);
                    out.flush();
                    at = to;
                } else if (end) return;
            }
        }

        private void pause() throws IOException {
            try {
                wait(30_000);
            } catch (InterruptedException e) {
                throw new IOException("interrupted");
            }
        }
    }

    private static byte[] smaller(byte[] body) {
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(body, 0, body.length, o);
            if (o.outWidth <= 0) return body;
            final int wide = o.outWidth > o.outHeight * 2.2 ? BANNER_WIDE : COVER_WIDE;
            o.inSampleSize = Math.max(1, Integer.highestOneBit(o.outWidth / wide));
            o.inJustDecodeBounds = false;
            Bitmap b = BitmapFactory.decodeByteArray(body, 0, body.length, o);
            if (b == null) return body;
            if (b.getWidth() > wide) {
                Bitmap s = Bitmap.createScaledBitmap(b, wide, Math.max(1, Math.round(b.getHeight() * (wide / (float) b.getWidth()))), true);
                if (s != b) b.recycle();
                b = s;
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream(64 * 1024);
            b.compress(Bitmap.CompressFormat.JPEG, 82, out);
            b.recycle();
            return out.size() > 0 && out.size() < body.length ? out.toByteArray() : body;
        } catch (Throwable e) { // out of memory too: kept as it is
            return body;
        }
    }

    /** What a picture is, from its first bytes: many hosts label them wrong or not at all. "" = not a picture. */
    static String typeOf(byte[] b, int len) {
        if (len < 12) return "";
        int a = b[0] & 0xff, c = b[1] & 0xff;
        if (a == 0xff && c == 0xd8) return "image/jpeg";
        if (a == 0x89 && c == 0x50) return "image/png";
        if (a == 0x47 && c == 0x49) return "image/gif";
        if (a == 0x42 && c == 0x4d) return "image/bmp";
        String t = new String(b, 0, Math.min(256, len), StandardCharsets.ISO_8859_1);
        if (t.startsWith("RIFF") && t.startsWith("WEBP", 8)) return "image/webp";
        if (t.startsWith("ftyp", 4) && (t.startsWith("avif", 8) || t.startsWith("avis", 8) || t.startsWith("mif1", 8))) return "image/avif";
        if (t.trim().startsWith("<svg") || (t.trim().startsWith("<?xml") && t.contains("<svg"))) return "image/svg+xml";
        return "";
    }

    /** Up to 1.0.23 an extension's page that broke off could get the error message written into it (and was kept, all green). */
    static boolean damaged(byte[] b) {
        byte[] say = "HTTP/1.1 502 Error".getBytes(StandardCharsets.ISO_8859_1);
        next:
        for (int i = 0; i <= b.length - say.length; i++) {
            for (int k = 0; k < say.length; k++) if (b[i + k] != say[k]) continue next;
            return true;
        }
        return false;
    }

    static String sha1(String s) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-1").digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte x : d) sb.append(String.format("%02x", x));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(s.hashCode());
        }
    }

    /** A folder of pictures with a size limit: the ones not seen for longest go first. */
    private static final class Shelf {
        final File dir;
        volatile long max;
        private long used = 0;
        /** Name → size, least recently used first. */
        private final LinkedHashMap<String, Long> list = new LinkedHashMap<>(256, 0.75f, true);
        private boolean loaded = false;

        Shelf(File dir, long max) {
            this.dir = dir;
            this.max = max;
        }

        private synchronized void load() {
            if (loaded) return;
            loaded = true;
            dir.mkdirs();
            File[] files = dir.listFiles();
            if (files == null) return;
            // Read once: asking for a file's time while sorting can change the answer halfway.
            Map<File, Long> at = new HashMap<>();
            for (File f : files) at.put(f, f.lastModified());
            Arrays.sort(files, (x, y) -> Long.compare(at.get(x), at.get(y)));
            for (File f : files) {
                if (f.getName().endsWith(".tmp")) {
                    f.delete();
                    continue;
                }
                list.put(f.getName(), f.length());
                used += f.length();
            }
        }

        byte[] read(String name) {
            load();
            synchronized (this) {
                if (list.get(name) == null) return null;
            }
            File f = new File(dir, name);
            try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
                byte[] b = new byte[(int) r.length()];
                r.readFully(b);
                if (b.length > 0 && !damaged(b)) {
                    if (System.currentTimeMillis() - f.lastModified() > 86400_000L) f.setLastModified(System.currentTimeMillis());
                    return b;
                }
            } catch (IOException ignored) { /* Android cleared the cache folder */ }
            drop(name);
            return null;
        }

        void save(String name, byte[] body) {
            load();
            try {
                dir.mkdirs();
                File tmp = File.createTempFile(name, ".tmp", dir);
                try (FileOutputStream o = new FileOutputStream(tmp)) {
                    o.write(body);
                }
                if (!tmp.renameTo(new File(dir, name))) {
                    tmp.delete();
                    return;
                }
                synchronized (this) {
                    Long had = list.put(name, (long) body.length);
                    used += body.length - (had == null ? 0 : had);
                }
                trim();
            } catch (IOException ignored) { /* no room: shown, not kept */ }
        }

        private synchronized void drop(String name) {
            Long size = list.remove(name);
            if (size != null) used -= size;
            new File(dir, name).delete();
        }

        synchronized void trim() {
            load();
            if (used <= max) return;
            for (String n : new ArrayList<>(list.keySet())) {
                if (used <= max * 0.9) break;
                drop(n);
            }
        }

        synchronized long used() {
            load();
            return used;
        }

        synchronized void clear() {
            load();
            for (String n : new ArrayList<>(list.keySet())) drop(n);
        }
    }
}
