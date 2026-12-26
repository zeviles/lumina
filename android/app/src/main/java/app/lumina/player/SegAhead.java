package app.lumina.player;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.*;
import java.util.concurrent.*;

/**
 * Read-ahead for HLS video. The piece the player waits for has the connection to itself; the next ones queue behind it
 * and are handed over from memory, also while they are still coming in. Several at once only for a server that is
 * slower per connection than the line. A jump drops the pieces that are no longer needed.
 * (The desktop app does the same in electron/main.ts: keep the rules of both the same.)
 */
final class SegAhead {
    private static final int AHEAD = 2;
    private static final int PINNED = 2;
    private static final long MAX_BYTES = 40L * 1024 * 1024;
    private static final int MAX_ITEM = 16 * 1024 * 1024;
    private static final long TTL_MS = 3 * 60_000;
    private static final int LOADING = 0, DONE = 1, FAILED = 2;

    static final class Seg {
        final String ck;
        final Place place;
        final long at = System.currentTimeMillis();
        String type;
        int length = -1;
        private byte[] body;
        private int size;
        private int state = LOADING;
        private long took;
        private long bytesBefore;
        private int company = 1;
        private boolean asked;
        /** Fetched for a start or a jump that is expected: stays until used, or until two newer ones take its place. */
        private boolean pinned;
        private volatile boolean dropped;
        private volatile HttpURLConnection conn;

        Seg(String ck, Place place) { this.ck = ck; this.place = place; }

        /** Waits until the server has answered; false when it refused. */
        synchronized boolean begun() throws InterruptedException {
            while (length < 0 && state == LOADING) wait(1000);
            return length >= 0 && state != FAILED;
        }
        /** How long it took, or has been on its way until now. */
        synchronized long ms() { return state == DONE ? took : System.currentTimeMillis() - at; }
    }
    private static final class Place {
        final List<String> list;
        final int i;
        /** How long a piece plays. */
        final double secs;
        Place(List<String> list, int i, double secs) { this.list = list; this.i = i; this.secs = secs; }
    }
    /** Where the player is in a playlist, and how many pieces it has had in a row. */
    private static final class Spot { int i; int run; long asked; }
    private static final class Speed { boolean plain; double solo, took, multi; int samples; int lanes = 1; long wait; }

    private final Map<String, Map<String, String>> headerSets;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final LinkedHashMap<String, Place> places = new LinkedHashMap<>();
    private final LinkedHashMap<String, Seg> got = new LinkedHashMap<>();
    private final Map<List<String>, Spot> spots = new IdentityHashMap<>();
    private final Map<String, Speed> speeds = new HashMap<>();
    private final Set<Seg> loading = new HashSet<>();
    private long videoBytes;
    private double lineRate;

    SegAhead(Map<String, Map<String, String>> headerSets) { this.headerSets = headerSets; }

    /** Remembers the order of a playlist's pieces (not of master playlists, or pieces that share a file). */
    synchronized void note(String text, String base, String key) {
        if (text.contains("#EXT-X-STREAM-INF") || text.contains("#EXT-X-BYTERANGE")) return;
        List<String> list = new ArrayList<>();
        double time = 0;
        for (String line : text.split("\\r?\\n")) {
            String t = line.trim();
            if (t.startsWith("#EXTINF:")) {
                try { time += Double.parseDouble(t.substring(8).split(",")[0].trim()); } catch (NumberFormatException ignored) { }
            }
            if (t.isEmpty() || t.startsWith("#")) continue;
            try { list.add(key + " " + new URL(new URL(base), t)); } catch (IOException ignored) { }
        }
        if (list.size() < 2 || list.size() > 20000) return;
        for (int i = 0; i < list.size(); i++) {
            places.remove(list.get(i));
            places.put(list.get(i), new Place(list, i, time > 0 ? time / list.size() : 6));
        }
        Iterator<String> it = places.keySet().iterator();
        while (places.size() > 30000 && it.hasNext()) { it.next(); it.remove(); }
    }

    /** The player wants this piece: the one on its way, or one that starts now. Null when it isn't part of a playlist. */
    synchronized Seg ask(String ck) {
        Place p = places.get(ck);
        if (p == null) return null;
        if (speedOf(ck).plain) return null;
        Spot s = spots.get(p.list);
        if (s == null) {
            if (spots.size() > 8) spots.clear();
            spots.put(p.list, s = new Spot());
        } else if (p.i != s.i) s.run = p.i == s.i + 1 ? s.run + 1 : 0;
        s.i = p.i;
        s.asked = System.currentTimeMillis();
        Set<String> want = new HashSet<>(window(p.list, p.i, 0));
        for (Seg x : new ArrayList<>(got.values()))
            if (!x.asked && !(x.pinned && s.asked - x.at < TTL_MS) && (x.place.list == p.list ? !want.contains(x.ck) : s.asked - x.at > TTL_MS)) drop(x);
        Seg e = got.get(ck);
        if (e == null || e.dropped) e = start(ck, p);
        e.asked = true;
        if (e.state == DONE) pump(p.list);
        return e;
    }

    /** The player will probably want this piece soon (the start of an episode, the end of the intro). */
    synchronized void warm(String ck) {
        Place p = places.get(ck);
        if (p == null || got.containsKey(ck) || speedOf(ck).plain) return;
        List<Seg> old = new ArrayList<>();
        for (Seg x : got.values()) if (x.pinned && !x.asked) old.add(x);
        for (int i = 0; i <= old.size() - PINNED; i++) drop(old.get(i));
        start(ck, p).pinned = true;
    }

    /** Sends what has arrived of a piece, then the rest as it comes. */
    void send(Seg e, OutputStream out) throws IOException {
        synchronized (this) { pump(e.place.list); }
        int sent = 0;
        try {
            while (true) {
                int to;
                synchronized (e) {
                    while (e.size <= sent && e.state == LOADING) e.wait(1000);
                    if (e.size <= sent) {
                        if (e.state == FAILED) throw new IOException("the connection was lost");
                        break;
                    }
                    to = e.size;
                }
                // The array never moves: its size is known from the start.
                out.write(e.body, sent, to - sent);
                sent = to;
            }
        } catch (InterruptedException x) {
            throw new IOException(x);
        } finally {
            // The player has it, or doesn't want it any more.
            synchronized (this) { drop(e); }
        }
    }

    /** The player was closed or went to another video. */
    synchronized void stop() { for (Seg x : new ArrayList<>(got.values())) drop(x); }

    private static List<String> window(List<String> list, int i, int from) {
        return list.subList(Math.min(i + from, list.size()), Math.min(i + 1 + AHEAD, list.size()));
    }

    private void pump(List<String> list) {
        Spot s = spots.get(list);
        if (s == null || System.currentTimeMillis() - s.asked > 90_000) return;
        int lanes = lanes(list.get(s.i), s.run), busy = 0;
        long bytes = 0;
        for (Seg x : loading) if (x.place.list == list) busy++;
        for (Seg x : got.values()) bytes += x.size;
        for (String next : window(list, s.i, 1)) {
            if (busy >= lanes || bytes > MAX_BYTES) return;
            if (got.containsKey(next)) continue;
            Place p = places.get(next);
            if (p == null) return;
            start(next, p);
            busy++;
        }
    }

    private Speed speedOf(String ck) {
        String host;
        try { host = new URL(ck.substring(ck.indexOf(' ') + 1)).getHost(); } catch (IOException x) { host = ""; }
        Speed h = speeds.get(host);
        if (h == null) speeds.put(host, h = new Speed());
        return h;
    }
    private int lanes(String ck, int run) {
        Speed h = speedOf(ck);
        long now = System.currentTimeMillis();
        Place p = places.get(ck);
        double pace = h.took / (p == null ? 6 : p.secs);
        // The first pieces after a start or a jump are waited for: alone.
        if (run < 1 || (run < 2 && pace <= 1)) return 1;
        if (h.lanes > 1) {
            if (h.samples < 3) return h.lanes;
            h.lanes = h.multi > h.solo * 1.3 ? 3 : 1;
            if (h.lanes == 1) h.wait = now + 180_000;
            h.samples = 0;
            return h.lanes;
        }
        // Trying two at once makes the next piece later: only with enough in hand for that, when it can't get worse, or
        // for a server known to be far slower than the line.
        if (h.solo > 0 && now > h.wait && (h.solo < lineRate * 0.45 || pace > 1 || run >= (pace < 0.6 ? 4 : 10))) {
            h.lanes = h.solo < lineRate * 0.45 ? 3 : 2;
            h.multi = 0;
            h.samples = 0;
        }
        return h.lanes;
    }

    private Seg start(String ck, Place p) {
        Seg e = new Seg(ck, p);
        e.bytesBefore = videoBytes;
        loading.add(e);
        for (Seg x : loading) x.company = Math.max(x.company, loading.size());
        got.put(ck, e);
        pool.execute(() -> {
            boolean ok = load(ck, e);
            synchronized (this) {
                loading.remove(e);
                synchronized (e) {
                    e.state = ok ? DONE : FAILED;
                    e.took = System.currentTimeMillis() - e.at;
                    e.notifyAll();
                }
                if (ok) {
                    noteSpeed(e);
                    pump(p.list);
                } else if (got.get(ck) == e) got.remove(ck);
            }
        });
        return e;
    }

    private void noteSpeed(Seg e) {
        if (e.took < 50 || e.size < 100_000) return;
        double rate = (videoBytes - e.bytesBefore) * 1000.0 / e.took;
        lineRate = Math.max(lineRate * 0.97, rate);
        Speed h = speedOf(e.ck);
        if (e.company < 2) {
            h.solo = h.solo > 0 ? h.solo * 0.6 + rate * 0.4 : rate;
            h.took = e.took / 1000.0;
        } else {
            h.multi = h.multi > 0 ? h.multi * 0.6 + rate * 0.4 : rate;
            h.samples++;
        }
    }

    private void drop(Seg e) {
        if (got.get(e.ck) == e) got.remove(e.ck);
        if (e.state != LOADING) return;
        e.dropped = true;
        HttpURLConnection c = e.conn;
        // Closing the connection can touch the network: never on the caller's thread.
        if (c != null) pool.execute(c::disconnect);
    }

    private boolean load(String ck, Seg e) {
        int sp = ck.indexOf(' ');
        for (int attempt = 0; attempt < 3 && !e.dropped; attempt++) {
            HttpURLConnection c = null;
            try {
                c = MediaServer.open(ck.substring(sp + 1), headerSets.get(ck.substring(0, sp)), null);
                e.conn = c;
                // Nothing at all for this long: it hangs. One that still sends is never cut off.
                c.setReadTimeout(12_000);
                int code = c.getResponseCode();
                if (code == 429 || code >= 500) throw new IOException("HTTP " + code);
                int len = c.getContentLength();
                // Without a length (or a huge one) it goes straight through, see MediaServer.
                if (code != 200 || len <= 0 || len > MAX_ITEM) {
                    // This server never says how long a piece is: no use asking twice for each.
                    if (code == 200) synchronized (this) { speedOf(ck).plain = true; }
                    c.disconnect();
                    return false;
                }
                synchronized (e) {
                    String ct = c.getContentType();
                    e.type = ct == null ? "video/mp2t" : ct;
                    e.body = new byte[len];
                    e.length = len;
                    e.notifyAll();
                }
                try (InputStream in = c.getInputStream()) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (e.dropped || e.size + n > len) return false;
                        synchronized (e) {
                            System.arraycopy(buf, 0, e.body, e.size, n);
                            e.size += n;
                            e.notifyAll();
                        }
                        synchronized (this) { videoBytes += n; }
                    }
                }
                return e.size == len;
            } catch (IOException x) {
                if (c != null) c.disconnect();
                // Part of it is already with the player: it asks again itself.
                if (e.length >= 0) return false;
                try { Thread.sleep(300L * (attempt + 1) * (attempt + 1)); } catch (InterruptedException y) { return false; }
            }
        }
        return false;
    }
}
