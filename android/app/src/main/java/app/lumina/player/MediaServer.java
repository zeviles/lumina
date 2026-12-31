package app.lumina.player;

import android.net.Uri;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;

/**
 * Tiny HTTP server on 127.0.0.1 that the WebView player talks to.
 *   /proxy/?k=KEY&u=URL  fetches URL with the extension's headers (e.g. Referer), adds CORS,
 *                        and rewrites HLS playlists so every segment also goes through the proxy.
 *                        With &pic=cover or &pic=page it is a picture: shared and kept (see Pictures.java).
 *   /dl/ID/FILE          serves downloaded files with Range support (offline playback).
 */
final class MediaServer {
    private final File dlRoot;
    private ServerSocket server;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, Map<String, String>> headerSets = new ConcurrentHashMap<>();
    private final SegAhead ahead = new SegAhead(headerSets);
    final Pictures pictures;
    int port;
    /** Covers have ports of their own: a page loads at most 6 things at once per address, so three make it 18. */
    final int[] coverPorts = new int[3];

    MediaServer(File dlRoot, File cacheDir) {
        this.dlRoot = dlRoot;
        pictures = new Pictures(cacheDir);
        headerSets.put("0", new HashMap<>());
    }

    synchronized int start() throws IOException {
        if (server != null && !server.isClosed()) return port;
        server = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
        port = server.getLocalPort();
        listen(server);
        for (int i = 0; i < coverPorts.length; i++) {
            ServerSocket more = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
            coverPorts[i] = more.getLocalPort();
            listen(more);
        }
        return port;
    }

    private void listen(ServerSocket on) {
        Thread t = new Thread(() -> {
            while (!on.isClosed()) {
                try {
                    Socket s = on.accept();
                    pool.execute(() -> handle(s));
                } catch (IOException e) {
                    // Out of open files for a moment, say: not round and round at full speed.
                    try { Thread.sleep(50); } catch (InterruptedException x) { return; }
                }
            }
        }, "lumina-media-server");
        t.setDaemon(true);
        t.start();
    }

    String register(Map<String, String> headers) {
        if (headers.isEmpty()) return "0";
        try {
            TreeMap<String, String> sorted = new TreeMap<>(headers);
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] d = md.digest(sorted.toString().getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 6; i++) sb.append(String.format("%02x", d[i]));
            String key = sb.toString();
            headerSets.put(key, new HashMap<>(headers));
            return key;
        } catch (Exception e) {
            return "0";
        }
    }

    private String proxyUrl(String target, String key) throws UnsupportedEncodingException {
        return "http://127.0.0.1:" + port + "/proxy/?k=" + key + "&u=" + URLEncoder.encode(target, "UTF-8");
    }

    private static String readLine(InputStream in) throws IOException {
        StringBuilder sb = new StringBuilder();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') sb.append((char) c);
        }
        return c == -1 && sb.length() == 0 ? null : sb.toString();
    }

    private void handle(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(60000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = new BufferedOutputStream(s.getOutputStream(), 64 * 1024);
            String requestLine = readLine(in);
            if (requestLine == null) return;
            Map<String, String> req = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int i = line.indexOf(':');
                if (i > 0) req.put(line.substring(0, i).trim().toLowerCase(Locale.ROOT), line.substring(i + 1).trim());
            }
            String[] parts = requestLine.split(" ");
            String method = parts[0];
            String path = parts.length > 1 ? parts[1] : "/";
            // A website open on this phone that found the port must not read through it (it has your cookies). Browsers
            // always say which site asks; video players that open a link say nothing.
            String origin = req.get("origin");
            if (origin != null && !origin.matches("https?://localhost(:\\d+)?")) {
                writeText(out, 403, "Not allowed", "text/plain");
            } else if (method.equals("OPTIONS")) {
                Map<String, String> h = cors();
                h.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
                h.put("Access-Control-Allow-Headers", "*");
                writeHead(out, 204, h);
            } else if (path.startsWith("/proxy")) {
                proxy(Uri.parse("http://x" + path), req, out, method.equals("HEAD"));
            } else if (path.startsWith("/dl/")) {
                serveFile(Uri.decode(path.substring(4).split("\\?")[0]), req, out, method.equals("HEAD"));
            } else {
                writeText(out, 404, "Not found", "text/plain");
            }
            out.flush();
        } catch (Exception ignored) { }
    }

    private static Map<String, String> cors() {
        Map<String, String> h = new LinkedHashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Access-Control-Expose-Headers", "*");
        return h;
    }

    private static void writeHead(OutputStream out, int status, Map<String, String> headers) throws IOException {
        StringBuilder sb = new StringBuilder("HTTP/1.1 ").append(status).append(" OK\r\n");
        for (Map.Entry<String, String> e : headers.entrySet()) sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
    }

    private static void writeText(OutputStream out, int status, String body, String type) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        Map<String, String> h = cors();
        h.put("Content-Type", type);
        h.put("Content-Length", String.valueOf(b.length));
        writeHead(out, status, h);
        out.write(b);
    }

    /** Sent when a source names no browser of its own: many servers refuse Java's. Set at start from the WebView. */
    static volatile String userAgent = "Mozilla/5.0 (Linux; Android 13; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

    static HttpURLConnection open(String url, Map<String, String> headers, String range) throws IOException {
        URL u = new URL(url);
        HttpURLConnection c = null;
        for (int hops = 0; hops < 6; hops++) {
            c = (HttpURLConnection) u.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(7000); // whoever asks tries again
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", userAgent);
            if (headers != null) for (Map.Entry<String, String> e : headers.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
            if (range != null) c.setRequestProperty("Range", range);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                u = new URL(u, c.getHeaderField("Location")); // also follows http <-> https
                c.disconnect();
                continue;
            }
            return c;
        }
        return c;
    }

    static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) != -1) bo.write(buf, 0, n);
        return bo.toString("UTF-8");
    }

    /** Playlists fetched before play was pressed (keep=1, src/lib/warmVideo.ts), for the player that opens a moment later. */
    private static final long LIST_KEEP_MS = 3 * 60_000;
    private static final class KeptList { final long at = System.currentTimeMillis(); final byte[] body; KeptList(byte[] body) { this.body = body; } }
    private final LinkedHashMap<String, KeptList> keptLists = new LinkedHashMap<>();
    private void keepList(String ck, byte[] body) {
        synchronized (keptLists) {
            keptLists.remove(ck);
            keptLists.put(ck, new KeptList(body));
            if (keptLists.size() > 16) keptLists.remove(keptLists.keySet().iterator().next());
        }
    }
    private byte[] keptList(String ck) {
        synchronized (keptLists) {
            KeptList k = keptLists.get(ck);
            return k != null && System.currentTimeMillis() - k.at < LIST_KEEP_MS ? k.body : null;
        }
    }

    private void proxy(Uri uri, Map<String, String> req, OutputStream out, boolean head) throws Exception {
        if ("1".equals(uri.getQueryParameter("stop"))) {
            ahead.stop();
            writeText(out, 200, "", "text/plain");
            return;
        }
        String target = uri.getQueryParameter("u");
        String key = uri.getQueryParameter("k");
        if (target == null || !(target.startsWith("http://") || target.startsWith("https://"))) {
            writeText(out, 400, "Bad target", "text/plain");
            return;
        }
        Map<String, String> headers = headerSets.get(key == null ? "0" : key);
        String pic = uri.getQueryParameter("pic");
        if (pic != null && !head) {
            // An APK extension's page: the port is another one after every start, the page is the same.
            boolean helper = target.matches("http://127\\.0\\.0\\.1:\\d+/img/.*");
            pictures.serve(pic.equals("cover"), helper ? "img " + target.substring(target.indexOf("/img/") + 5) : (key == null ? "0" : key) + " " + target, target, headers, out, (status, type, length) -> {
                Map<String, String> h = cors();
                h.put("Content-Type", type);
                if (length >= 0) h.put("Content-Length", String.valueOf(length));
                h.put("Cache-Control", status == 200 ? "max-age=3600" : "no-store");
                writeHead(out, status, h);
            });
            return;
        }
        boolean whole = !head && req.get("range") == null;
        String ck = (key == null ? "0" : key) + " " + target;
        // The player expects to start or land here soon: fetch this piece now, answer at once.
        if ("1".equals(uri.getQueryParameter("warm"))) {
            ahead.warm(ck);
            writeText(out, 200, "", "text/plain");
            return;
        }
        boolean early = "1".equals(uri.getQueryParameter("keep"));
        if (whole && !early) {
            byte[] kept = keptList(ck);
            if (kept != null) {
                Map<String, String> h = cors();
                h.put("Content-Type", "application/vnd.apple.mpegurl");
                h.put("Content-Length", String.valueOf(kept.length));
                writeHead(out, 200, h);
                out.write(kept);
                return;
            }
        }
        if (whole) {
            SegAhead.Seg seg = ahead.ask(ck);
            if (seg != null && seg.begun()) {
                Map<String, String> h = cors();
                h.put("Content-Type", seg.type);
                h.put("Content-Length", String.valueOf(seg.length));
                h.put("X-Lumina-Ms", String.valueOf(seg.ms()));
                writeHead(out, 200, h);
                ahead.send(seg, out);
                return;
            }
        }
        HttpURLConnection c = null;
        for (int go = 0; c == null; go++) {
            try {
                c = open(target, headers, req.get("range"));
            } catch (IOException e) {
                // The line broke for a moment: asked again. A site that doesn't exist or refuses is not.
                if (go >= 3 || e instanceof java.net.UnknownHostException || e instanceof javax.net.ssl.SSLHandshakeException) {
                    writeText(out, 502, String.valueOf(e.getMessage()), "text/plain");
                    return;
                }
                Thread.sleep(300 + 700L * go);
            }
        }
        int code = c.getResponseCode();
        InputStream body = code >= 400 ? c.getErrorStream() : c.getInputStream();
        String ct = c.getContentType();
        Map<String, String> h = cors();
        boolean playlist = (ct != null && ct.toLowerCase(Locale.ROOT).contains("mpegurl")) || target.matches("(?i).*\\.m3u8(\\?.*)?$");
        // Some servers call a playlist plain text or a download ("720p.txt"): its first bytes say what it is.
        if (!playlist && whole && code < 400 && body != null && (ct == null || ct.matches("(?i)(text/(?!html)|.*octet-stream).*"))) {
            body = new BufferedInputStream(body);
            body.mark(32);
            byte[] start = new byte[16];
            int got = 0;
            for (int r; got < start.length && (r = body.read(start, got, start.length - got)) > 0; ) got += r;
            body.reset();
            playlist = new String(start, 0, got, StandardCharsets.UTF_8).trim().startsWith("#EXTM3U");
        }
        if (playlist && code < 400 && body != null) {
            String text = readAll(body);
            final String k = key == null ? "0" : key;
            ahead.note(text, c.getURL().toString(), k);
            String rewritten = Hls.rewrite(text, c.getURL().toString(), (abs, kind) -> proxyUrl(abs, k));
            byte[] b = rewritten.getBytes(StandardCharsets.UTF_8);
            if (early && whole && (text.contains("#EXT-X-ENDLIST") || text.contains("#EXT-X-STREAM-INF"))) keepList(ck, b);
            h.put("Content-Type", "application/vnd.apple.mpegurl");
            h.put("Content-Length", String.valueOf(b.length));
            writeHead(out, code, h);
            if (!head) out.write(b);
            return;
        }
        for (String name : new String[]{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified"}) {
            String v = c.getHeaderField(name);
            if (v != null) h.put(name, v);
        }
        writeHead(out, code, h);
        if (head || body == null) return;
        carryOn(c, body, target, headers, out);
    }

    private static final java.util.regex.Pattern RANGE = java.util.regex.Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)");

    /**
     * Passes a file on. When the line breaks (or nothing arrives for a while) the rest is asked for from where it
     * stopped, and the player never notices. Only where the server can say it is the same file. Same as carryOn in main.ts.
     */
    private static void carryOn(HttpURLConnection c, InputStream body, String url, Map<String, String> headers, OutputStream out) throws Exception {
        int code = c.getResponseCode();
        java.util.regex.Matcher m = RANGE.matcher(String.valueOf(c.getHeaderField("Content-Range")));
        boolean part = code == 206 && m.matches();
        long length = c.getContentLengthLong();
        long at = part ? Long.parseLong(m.group(1)) : 0, end = part ? Long.parseLong(m.group(2)) : length - 1;
        String total = part ? m.group(3) : String.valueOf(length);
        boolean can = end >= at && (part || (code == 200 && "bytes".equalsIgnoreCase(c.getHeaderField("Accept-Ranges"))));
        String tag = c.getHeaderField("ETag");
        byte[] buf = new byte[64 * 1024];
        int broke = 0;
        InputStream is = body;
        try {
            if (can) c.setReadTimeout(8000);
            while (true) {
                int n = -1;
                if (is != null) {
                    try {
                        n = is.read(buf);
                    } catch (IOException e) {
                        if (!can) throw e;
                    }
                }
                if (n > 0) {
                    broke = 0;
                    at += n;
                    out.write(buf, 0, n); // the player went away: this throws, and that is the end of it
                    continue;
                }
                if (!can || at > end) return;
                c.disconnect();
                is = null;
                if (++broke > 6) throw new IOException("The video stopped halfway");
                out.flush();
                Thread.sleep(Math.min(2500, 250L * broke * broke));
                try {
                    c = open(url, headers, "bytes=" + at + "-" + end);
                } catch (IOException e) {
                    continue;
                }
                int s = c.getResponseCode();
                String now = c.getHeaderField("ETag");
                if (s == 206 && ("bytes " + at + "-" + end + "/" + total).equals(c.getHeaderField("Content-Range")) && (tag == null || now == null || tag.equals(now))) {
                    c.setReadTimeout(8000);
                    is = c.getInputStream();
                } else if (s < 500 && s != 429) throw new IOException("The video stopped halfway");
            }
        } finally {
            c.disconnect();
            if (is != null) is.close();
        }
    }

    private static String mime(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
        if (n.endsWith(".ts")) return "video/mp2t";
        if (n.endsWith(".mp4") || n.endsWith(".m4v") || n.endsWith(".m4s")) return "video/mp4";
        if (n.endsWith(".mkv")) return "video/x-matroska";
        if (n.endsWith(".webm")) return "video/webm";
        if (n.endsWith(".vtt")) return "text/vtt";
        if (n.endsWith(".aac")) return "audio/aac";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".avif")) return "image/avif";
        return "application/octet-stream";
    }

    private void serveFile(String rel, Map<String, String> req, OutputStream out, boolean head) throws IOException {
        // A page inside a chapter book: ID/chapter.cbz/p0001.jpg
        int cbz = rel.toLowerCase(Locale.ROOT).indexOf(".cbz/");
        if (cbz > 0) {
            File book = new File(dlRoot, rel.substring(0, cbz + 4)).getCanonicalFile();
            String entry = rel.substring(cbz + 5);
            if (!book.getPath().startsWith(dlRoot.getCanonicalPath() + File.separator) || !book.isFile()) {
                writeText(out, 404, "Not found", "text/plain");
                return;
            }
            try (java.util.zip.ZipFile zf = new java.util.zip.ZipFile(book)) {
                java.util.zip.ZipEntry en = zf.getEntry(entry);
                if (en == null) {
                    writeText(out, 404, "Not found", "text/plain");
                    return;
                }
                ByteArrayOutputStream bo = new ByteArrayOutputStream((int) Math.max(1024, en.getSize()));
                try (InputStream in = zf.getInputStream(en)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                }
                Map<String, String> h = cors();
                h.put("Content-Type", mime(entry));
                h.put("Content-Length", String.valueOf(bo.size()));
                h.put("Cache-Control", "max-age=86400");
                writeHead(out, 200, h);
                if (!head) bo.writeTo(out);
            }
            return;
        }
        File f = new File(dlRoot, rel).getCanonicalFile();
        if (!f.getPath().startsWith(dlRoot.getCanonicalPath() + File.separator) || !f.isFile()) {
            writeText(out, 404, "Not found", "text/plain");
            return;
        }
        long size = f.length();
        long start = 0, end = size - 1;
        int status = 200;
        String range = req.get("range");
        Map<String, String> h = cors();
        h.put("Content-Type", mime(f.getName()));
        h.put("Accept-Ranges", "bytes");
        if (range != null && range.startsWith("bytes=")) {
            String[] r = range.substring(6).split("-", -1);
            try {
                if (!r[0].isEmpty()) start = Long.parseLong(r[0]);
                if (r.length > 1 && !r[1].isEmpty()) end = Math.min(Long.parseLong(r[1]), size - 1);
                if (r[0].isEmpty() && r.length > 1) { start = Math.max(0, size - Long.parseLong(r[1])); end = size - 1; }
            } catch (NumberFormatException ignored) { }
            if (start > end || start >= size) {
                h.put("Content-Range", "bytes */" + size);
                writeHead(out, 416, h);
                return;
            }
            status = 206;
            h.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
        }
        long len = end - start + 1;
        h.put("Content-Length", String.valueOf(len));
        writeHead(out, status, h);
        if (head) return;
        try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
            raf.seek(start);
            byte[] buf = new byte[64 * 1024];
            long left = len;
            while (left > 0) {
                int n = raf.read(buf, 0, (int) Math.min(buf.length, left));
                if (n < 0) break;
                out.write(buf, 0, n);
                left -= n;
            }
        }
    }
}
