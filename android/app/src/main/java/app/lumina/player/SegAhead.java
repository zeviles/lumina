package app.lumina.player;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.*;
import java.util.concurrent.*;

/**
 * Read-ahead for HLS video. hls.js asks for one piece at a time, so a server that is slow per connection starves
 * the player. When a piece is asked for, the next ones are fetched in parallel and handed over from memory.
 * A jump drops the pieces that are no longer needed. (The desktop app does the same in electron/main.ts.)
 */
final class SegAhead {
    private static final int AHEAD = 2;
    private static final long MAX_BYTES = 40L * 1024 * 1024;
    private static final int MAX_ITEM = 16 * 1024 * 1024;
    private static final long TTL_MS = 3 * 60_000;

    static final class Seg {
        final String type;
        final byte[] body;
        Seg(String type, byte[] body) { this.type = type; this.body = body; }
    }
    private static final class Entry {
        final List<String> list;
        final long at = System.currentTimeMillis();
        volatile boolean dropped;
        volatile HttpURLConnection conn;
        volatile int size;
        Future<Seg> job;
        Entry(List<String> list) { this.list = list; }
    }
    private static final class Place {
        final List<String> list;
        final int i;
        Place(List<String> list, int i) { this.list = list; this.i = i; }
    }

    private final Map<String, Map<String, String>> headerSets;
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private final LinkedHashMap<String, Place> places = new LinkedHashMap<>();
    private final LinkedHashMap<String, Entry> got = new LinkedHashMap<>();

    SegAhead(Map<String, Map<String, String>> headerSets) { this.headerSets = headerSets; }

    /** Remembers the order of a playlist's pieces (not of master playlists, or pieces that share a file). */
    synchronized void note(String text, String base, String key) {
        if (text.contains("#EXT-X-STREAM-INF") || text.contains("#EXT-X-BYTERANGE")) return;
        List<String> list = new ArrayList<>();
        for (String line : text.split("\\r?\\n")) {
            String t = line.trim();
            if (t.isEmpty() || t.startsWith("#")) continue;
            try { list.add(key + " " + new URL(new URL(base), t)); } catch (IOException ignored) { }
        }
        if (list.size() < 2 || list.size() > 20000) return;
        for (int i = 0; i < list.size(); i++) {
            places.remove(list.get(i));
            places.put(list.get(i), new Place(list, i));
        }
        Iterator<String> it = places.keySet().iterator();
        while (places.size() > 30000 && it.hasNext()) { it.next(); it.remove(); }
    }

    /** The piece if it is here or on its way (waits for it), else null. It is handed over, not kept. */
    Seg take(String ck) {
        Entry e;
        synchronized (this) { e = got.remove(ck); }
        if (e == null) return null;
        try {
            return e.job.get(13, TimeUnit.SECONDS);
        } catch (Exception x) {
            drop(e);
            return null;
        }
    }

    /** The player is at this piece: fetch the next ones, drop what it jumped away from. */
    synchronized void after(String ck) {
        Place p = places.get(ck);
        if (p == null) return;
        Set<String> want = new LinkedHashSet<>(p.list.subList(Math.min(p.i + 1, p.list.size()), Math.min(p.i + 1 + AHEAD, p.list.size())));
        long now = System.currentTimeMillis();
        long bytes = 0;
        for (Iterator<Map.Entry<String, Entry>> it = got.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<String, Entry> x = it.next();
            if (want.contains(x.getKey()) && now - x.getValue().at < TTL_MS) { bytes += x.getValue().size; continue; }
            it.remove();
            drop(x.getValue());
        }
        for (String next : want) {
            if (got.containsKey(next) || bytes > MAX_BYTES) continue;
            Entry e = new Entry(p.list);
            got.put(next, e);
            e.job = pool.submit(() -> load(next, e));
        }
    }

    private static void drop(Entry e) {
        e.dropped = true;
        if (e.job != null) e.job.cancel(false);
        HttpURLConnection c = e.conn;
        // Closing the connection can touch the network: never on the caller's thread.
        if (c != null) new Thread(c::disconnect).start();
    }

    private Seg load(String ck, Entry e) {
        int sp = ck.indexOf(' ');
        for (int attempt = 0; attempt < 2 && !e.dropped; attempt++) {
            HttpURLConnection c = null;
            try {
                c = MediaServer.open(ck.substring(sp + 1), headerSets.get(ck.substring(0, sp)), null);
                e.conn = c;
                c.setReadTimeout(8000);
                if (c.getResponseCode() != 200 || c.getContentLengthLong() > MAX_ITEM) return null;
                ByteArrayOutputStream bo = new ByteArrayOutputStream(Math.max(65536, c.getContentLength()));
                try (InputStream in = c.getInputStream()) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (e.dropped || bo.size() > MAX_ITEM) return null;
                        bo.write(buf, 0, n);
                    }
                }
                long len = c.getContentLengthLong();
                if (len >= 0 && bo.size() != len) continue; // cut off on the way
                e.size = bo.size();
                String ct = c.getContentType();
                return new Seg(ct == null ? "video/mp2t" : ct, bo.toByteArray());
            } catch (IOException x) {
                if (c != null) c.disconnect();
            }
        }
        return null;
    }
}
