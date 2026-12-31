package app.lumina.player;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Device sync while Lumina is closed or the screen is locked. Leaves this phone's latest snapshot on the relays
 * (if the app didn't get to), and fetches the other devices' snapshots for the app to merge when it opens.
 *
 * Everything here is already sealed by the app (src/lib/devices.ts); this class never has the key, so it only
 * carries bytes. WorkManager runs it, so there is no permanent notification and Android picks moments that are
 * kind to the battery.
 */
public class SyncWorker extends Worker {
    private static final String PERIODIC = "lumina-sync";
    private static final String ONCE = "lumina-sync-now";
    /** Public relays may forget a kept message: an unchanged snapshot is left again after this long. */
    private static final long RENEW_MS = 6 * 3600_000L;
    private static final int MAX_FETCHED = 4_000_000;
    private static final Object FILES = new Object();

    public SyncWorker(@NonNull Context ctx, @NonNull WorkerParameters params) {
        super(ctx, params);
    }

    // ───── called by the app ─────

    /** The app's latest word on what to send and fetch. An empty send list keeps what was handed in before. */
    static void setJob(Context ctx, String json) throws Exception {
        JSONObject in = new JSONObject(json);
        boolean on = in.optBoolean("on");
        WorkManager wm = WorkManager.getInstance(ctx);
        synchronized (FILES) {
            if (!on) {
                for (String f : new String[] {"job", "send", "got", "rest"}) file(ctx, f).delete();
                wm.cancelUniqueWork(PERIODIC);
                wm.cancelUniqueWork(ONCE);
                return;
            }
            write(ctx, "job", new JSONObject().put("relays", in.optJSONArray("relays")).put("fetch", in.optJSONArray("fetch")).toString());
            JSONArray send = in.optJSONArray("send");
            if (send != null && send.length() > 0) write(ctx, "send", new JSONObject().put("at", 0).put("list", send).toString());
        }
        Constraints net = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        wm.enqueueUniquePeriodicWork(
            PERIODIC,
            ExistingPeriodicWorkPolicy.KEEP,
            new PeriodicWorkRequest.Builder(SyncWorker.class, 15, TimeUnit.MINUTES).setConstraints(net).build()
        );
        if (in.optBoolean("now")) now(ctx);
    }

    /** Runs once as soon as there is a network (the screen locked, or you left the app). */
    static void now(Context ctx) {
        if (!file(ctx, "job").exists()) return;
        Constraints net = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        WorkManager.getInstance(ctx).enqueueUniqueWork(
            ONCE,
            ExistingWorkPolicy.REPLACE,
            new OneTimeWorkRequest.Builder(SyncWorker.class)
                .setConstraints(net)
                .addTag(ONCE)
                .setInitialDelay(2, TimeUnit.SECONDS)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
        );
    }

    /**
     * How long to leave the radio alone. Every quarter of an hour while the other devices change something, and longer
     * the longer nothing does; hours when the battery is low or saved, and no waiting on a charger.
     */
    private static long restFor(Context ctx, int same) {
        long wait = new long[] {14, 28, 58, 118}[Math.min(3, Math.max(0, same))];
        try {
            android.os.BatteryManager b = ctx.getSystemService(android.os.BatteryManager.class);
            android.os.PowerManager p = ctx.getSystemService(android.os.PowerManager.class);
            if (b.isCharging()) wait = 14;
            else if (p.isPowerSaveMode() || b.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY) <= 20) wait = 238;
        } catch (Exception ignored) {
            /* not said: the ordinary pace */
        }
        return wait * 60_000L;
    }

    /** What was fetched while the app was away, once: [{topic, text}]. */
    static String take(Context ctx) {
        synchronized (FILES) {
            String got = read(ctx, "got");
            file(ctx, "got").delete();
            return got == null ? "[]" : got;
        }
    }

    // ───── the work ─────

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        // On screen, the app syncs by itself, within seconds.
        if (MainActivity.inFront) return Result.success();
        try {
            JSONObject job;
            JSONObject send;
            String sendText;
            synchronized (FILES) {
                String j = read(ctx, "job");
                if (j == null) return Result.success();
                job = new JSONObject(j);
                sendText = read(ctx, "send");
                send = sendText == null ? null : new JSONObject(sendText);
            }
            JSONArray relays = job.optJSONArray("relays");
            JSONArray fetch = job.optJSONArray("fetch");
            if (relays == null || relays.length() == 0) return Result.success();
            long t = System.currentTimeMillis();
            boolean due = send != null && t - send.optLong("at") > RENEW_MS;
            JSONObject rest;
            synchronized (FILES) {
                String r = read(ctx, "rest");
                rest = r == null ? new JSONObject() : new JSONObject(r);
            }
            // Just left the app: only when there is something to leave, or the last look was a while ago.
            boolean left = getTags().contains(ONCE);
            long since = t - rest.optLong("at");
            if (!due && since >= 0 && since < (left ? 10 * 60_000L : restFor(ctx, rest.optInt("same")))) return Result.success();
            // No answer again and again (a network without internet): the next regular look is soon enough.
            if (getRunAttemptCount() > 3) return Result.success();
            JSONArray out = due ? send.getJSONArray("list") : new JSONArray();
            // The last piece is always asked for again: relays forget without a word, a restart is enough.
            JSONArray pieces = send == null ? new JSONArray() : send.getJSONArray("list");
            JSONObject mine = pieces.length() > 0 ? pieces.optJSONObject(pieces.length() - 1) : null;

            // Relay names some providers' DNS won't find are looked up over encrypted DNS (FallbackDns).
            OkHttpClient http = new OkHttpClient.Builder().dns(app.lumina.apkhost.FallbackDns.INSTANCE).connectTimeout(12, TimeUnit.SECONDS).readTimeout(0, TimeUnit.SECONDS).build();
            List<Link> links = new ArrayList<>();
            // Something to leave goes to every relay at once. Just looking takes one of them: another one each time, and the next
            // only if that one doesn't answer or has forgotten us.
            int turn = rest.optInt("turn");
            if (due) for (int i = 0; i < relays.length(); i++) links.add(new Link(http, relays.getString(i), out, fetch, mine));
            else for (int i = 0; i < Math.min(4, relays.length()); i++) {
                Link l = new Link(http, relays.getString((turn + i) % relays.length()), out, fetch, mine);
                links.add(l);
                l.done.await(12, TimeUnit.SECONDS);
                l.stop();
                if (l.sent && (mine == null || l.kept)) break;
            }
            long end = System.currentTimeMillis() + 30_000;
            // One relay that never answers must not keep the radio on: with two that keep it, the others get five more seconds.
            for (long two = 0; System.currentTimeMillis() < end; Thread.sleep(200)) {
                int open = 0;
                int have = 0;
                for (Link l : links) {
                    if (l.done.getCount() > 0) open++;
                    if (l.kept) have++;
                }
                if (open == 0) break;
                if (have >= 2 && two == 0) two = System.currentTimeMillis();
                if (two > 0 && System.currentTimeMillis() - two > 5000) break;
            }
            boolean any = false;
            boolean kept = false;
            Map<String, Set<String>> got = new LinkedHashMap<>();
            for (Link l : links) {
                l.stop();
                any |= l.sent;
                kept |= l.kept;
                synchronized (l.got) {
                    for (Map.Entry<String, String> e : l.got.entrySet()) got.computeIfAbsent(e.getKey(), k -> new java.util.TreeSet<>()).add(e.getValue());
                }
            }
            http.dispatcher().executorService().shutdown();
            if (!any) return Result.retry();

            boolean again = false;
            synchronized (FILES) {
                // Only if the app hasn't handed in something newer meanwhile.
                if (due && kept && sendText.equals(read(ctx, "send"))) write(ctx, "send", send.put("at", System.currentTimeMillis()).toString());
                // Forgotten everywhere: left again in half a minute instead of hours from now.
                if (!due && mine != null && !kept && sendText.equals(read(ctx, "send"))) {
                    write(ctx, "send", send.put("at", 0).toString());
                    again = true;
                }
                // Pieces in the order asked for: the first one tells the app which others belong to it.
                JSONArray all = new JSONArray();
                int size = 0;
                for (int i = 0; fetch != null && i < fetch.length(); i++) {
                    String topic = fetch.getString(i);
                    Set<String> texts = got.get(topic);
                    if (texts == null) continue;
                    for (String text : texts) {
                        if ((size += text.length()) > MAX_FETCHED) break;
                        all.put(new JSONObject().put("topic", topic).put("text", text));
                    }
                }
                String text = all.toString();
                boolean news = text.hashCode() != rest.optInt("hash");
                // Nothing new: the app has it already, or it still lies here from last time.
                if (news && all.length() > 0 && file(ctx, "job").exists()) write(ctx, "got", text);
                write(ctx, "rest", new JSONObject().put("at", t).put("turn", (turn + 1) % relays.length()).put("hash", text.hashCode()).put("same", news || left ? 0 : rest.optInt("same") + 1).toString());
            }
            // Some relays take a message and forget it: only one that gives it back counts.
            return again || (due && out.length() > 0 && !kept) ? Result.retry() : Result.success();
        } catch (Exception e) {
            return Result.retry();
        }
    }

    /** One relay: connect, leave what there is to leave, take what it keeps, hang up. */
    private static class Link extends WebSocketListener {
        final CountDownLatch done = new CountDownLatch(1);
        final Map<String, String> got = new LinkedHashMap<>();
        volatile boolean sent = false;
        /** This relay gave our own last piece back, so it's there for the other devices. */
        volatile boolean kept = false;
        private final JSONArray out;
        private final JSONArray fetch;
        private final JSONObject mine;
        private final WebSocket ws;
        private byte[] buf = new byte[0];

        Link(OkHttpClient http, String url, JSONArray out, JSONArray fetch, JSONObject mine) {
            this.out = out;
            this.mine = mine;
            this.fetch = fetch;
            // OkHttp speaks WebSocket over https addresses.
            Request req = new Request.Builder().url(url.replaceFirst("^ws", "http")).header("Sec-WebSocket-Protocol", "mqtt").build();
            ws = http.newWebSocket(req, this);
        }

        @Override
        public void onOpen(@NonNull WebSocket s, @NonNull Response r) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            str(b, "MQTT");
            b.write(4);
            b.write(2);
            b.write(0);
            b.write(45);
            str(b, "lm" + Long.toString(Math.abs(new java.security.SecureRandom().nextLong()), 36));
            s.send(packet(0x10, b.toByteArray()));
        }

        @Override
        public void onMessage(@NonNull WebSocket s, @NonNull ByteString bytes) {
            byte[] in = bytes.toByteArray();
            byte[] b = Arrays.copyOf(buf, buf.length + in.length);
            System.arraycopy(in, 0, b, buf.length, in.length);
            int i = 0;
            while (i + 2 <= b.length) {
                int len = 0, mul = 1, j = i + 1, d;
                boolean whole = false;
                while (j < b.length) {
                    d = b[j++] & 255;
                    len += (d & 127) * mul;
                    mul *= 128;
                    if ((d & 128) == 0) {
                        whole = true;
                        break;
                    }
                }
                if (!whole || j + len > b.length) break;
                handle(s, b[i] & 255, Arrays.copyOfRange(b, j, j + len));
                i = j + len;
            }
            buf = Arrays.copyOfRange(b, i, b.length);
        }

        private void handle(WebSocket s, int head, byte[] body) {
            int type = head >> 4;
            if (type == 2) {
                if (body.length < 2 || body[1] != 0) {
                    done.countDown();
                    return;
                }
                boolean ok = true;
                for (int i = 0; i < out.length(); i++) {
                    JSONObject m = out.optJSONObject(i);
                    ByteArrayOutputStream p = new ByteArrayOutputStream();
                    str(p, m.optString("topic"));
                    byte[] text = m.optString("text").getBytes(StandardCharsets.UTF_8);
                    p.write(text, 0, text.length);
                    ok &= s.send(packet(0x31, p.toByteArray())); // 1 = keep it for devices that come later
                }
                sent = ok;
                if (fetch != null && fetch.length() > 0) {
                    ByteArrayOutputStream p = new ByteArrayOutputStream();
                    p.write(0);
                    p.write(1);
                    for (int i = 0; i < fetch.length(); i++) {
                        str(p, fetch.optString(i));
                        p.write(0);
                    }
                    s.send(packet(0x82, p.toByteArray()));
                }
                if (mine != null) {
                    ByteArrayOutputStream p = new ByteArrayOutputStream();
                    p.write(0);
                    p.write(2);
                    str(p, mine.optString("topic"));
                    p.write(0);
                    s.send(packet(0x82, p.toByteArray()));
                }
                // Answered in order, so this ping's answer comes after everything above was read by the relay.
                s.send(packet(0xc0, new byte[0]));
            } else if (type == 3 && body.length > 2) {
                int tl = ((body[0] & 255) << 8) | (body[1] & 255);
                int start = 2 + tl + (((head >> 1) & 3) != 0 ? 2 : 0);
                if (start >= body.length) return;
                String topic = new String(body, 2, tl, StandardCharsets.UTF_8);
                String text = new String(body, start, body.length - start, StandardCharsets.UTF_8);
                if (mine != null && topic.equals(mine.optString("topic"))) {
                    if ((head & 1) == 1 && text.equals(mine.optString("text"))) kept = true;
                    return;
                }
                synchronized (got) {
                    got.put(topic, text);
                }
            } else if (type == 13) {
                // Kept messages can trail the ping's answer a little.
                new Thread(() -> {
                    try {
                        Thread.sleep(out.length() > 0 ? 4000 : 2000);
                    } catch (InterruptedException ignored) {
                        /* stopping anyway */
                    }
                    done.countDown();
                }).start();
            }
        }

        void stop() {
            ws.send(packet(0xe0, new byte[0]));
            ws.close(1000, null);
        }

        @Override
        public void onFailure(@NonNull WebSocket s, @NonNull Throwable t, Response r) {
            done.countDown();
        }

        @Override
        public void onClosed(@NonNull WebSocket s, int code, @NonNull String reason) {
            done.countDown();
        }

        private static void str(ByteArrayOutputStream b, String s) {
            byte[] x = s.getBytes(StandardCharsets.UTF_8);
            b.write(x.length >> 8);
            b.write(x.length & 255);
            b.write(x, 0, x.length);
        }

        private static ByteString packet(int head, byte[] body) {
            ByteArrayOutputStream b = new ByteArrayOutputStream(body.length + 5);
            b.write(head);
            int n = body.length;
            do {
                int d = n % 128;
                n /= 128;
                b.write(n > 0 ? d | 128 : d);
            } while (n > 0);
            b.write(body, 0, body.length);
            return ByteString.of(b.toByteArray());
        }
    }

    // ───── files (sealed data only) ─────

    private static File file(Context ctx, String name) {
        return new File(ctx.getFilesDir(), "sync-" + name + ".json");
    }

    private static String read(Context ctx, String name) {
        File f = file(ctx, name);
        if (!f.exists()) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            return new String(b.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    private static void write(Context ctx, String name, String text) throws Exception {
        File tmp = file(ctx, name + "-new");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
        if (!tmp.renameTo(file(ctx, name))) throw new java.io.IOException("Couldn't save " + name);
    }
}
