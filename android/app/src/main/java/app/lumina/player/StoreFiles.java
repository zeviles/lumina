package app.lumina.player;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/**
 * What Lumina remembers (library, places, settings, extension scripts): one small file per key, written in the
 * background and swapped in whole. Up to 1.0.20 it was one Android preferences file, which Android writes again
 * completely for every change: with a big library that was megabytes a second while watching.
 */
final class StoreFiles {
    private static final String TAG = "LuminaStore";
    /** Where Capacitor's Preferences kept everything before. */
    private static final String OLD = "CapacitorStorage";
    private static final long KEEP_OLD_MS = 3 * 86400_000L;
    private static StoreFiles one;

    static synchronized StoreFiles get(Context ctx) {
        if (one == null) one = new StoreFiles(ctx.getApplicationContext());
        return one;
    }

    private final Context ctx;
    private final File dir;
    private final File moved;
    private final ExecutorService disk = Executors.newSingleThreadExecutor(r -> new Thread(r, "lumina-store"));
    /** Not on disk yet; the last value of a key counts. null: to be removed. */
    private final Map<String, String> waiting = new LinkedHashMap<>();

    private StoreFiles(Context ctx) {
        this.ctx = ctx;
        dir = new File(ctx.getFilesDir(), "store");
        moved = new File(dir, "moved");
        dir.mkdirs();
        disk.execute(this::takeOver);
    }

    /** Once: everything from the old place. A key that is here already is newer and stays. */
    private void takeOver() {
        if (moved.exists()) {
            // Kept for a few days, in case something is wrong with the new files.
            if (moved.length() == 0 && System.currentTimeMillis() - moved.lastModified() > KEEP_OLD_MS) {
                ctx.getSharedPreferences(OLD, Context.MODE_PRIVATE).edit().clear().commit();
                try {
                    write(moved, "1", true);
                } catch (IOException ignored) { /* next start */ }
            }
            return;
        }
        try {
            for (Map.Entry<String, ?> e : ctx.getSharedPreferences(OLD, Context.MODE_PRIVATE).getAll().entrySet()) {
                File f = file(e.getKey());
                if (e.getValue() instanceof String && !f.exists()) write(f, (String) e.getValue(), true);
            }
            write(moved, "", true);
        } catch (IOException e) {
            Log.w(TAG, "Couldn't move everything over; tried again at the next start", e);
        }
    }

    private File file(String key) throws IOException {
        return new File(dir, URLEncoder.encode(key, "UTF-8") + ".json");
    }

    private static void write(File f, String text, boolean sync) throws IOException {
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            // Really on the storage before it takes the old one's place: an empty battery can't leave an empty file.
            if (sync) out.getFD().sync();
        }
        if (!tmp.renameTo(f)) throw new IOException("Couldn't save " + f.getName());
    }

    private static String read(File f) {
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream b = new ByteArrayOutputStream((int) Math.max(1024, f.length()));
            byte[] buf = new byte[32 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            return new String(b.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    void set(String key, String value) {
        synchronized (waiting) {
            waiting.remove(key); // behind the others
            waiting.put(key, value);
        }
        disk.execute(this::writeWaiting);
    }

    private void writeWaiting() {
        Map<String, String> now;
        synchronized (waiting) {
            if (waiting.isEmpty()) return;
            now = new LinkedHashMap<>(waiting);
            waiting.clear();
        }
        for (Map.Entry<String, String> e : now.entrySet()) {
            try {
                File f = file(e.getKey());
                if (e.getValue() == null) f.delete();
                // The place of this second: the next one is written before the storage would be done with this one.
                else write(f, e.getValue(), !e.getKey().equals("spot"));
            } catch (IOException x) {
                Log.w(TAG, "save failed", x);
                // No room, say: with the next save again.
                synchronized (waiting) {
                    if (!waiting.containsKey(e.getKey())) waiting.put(e.getKey(), e.getValue());
                }
            }
        }
    }

    /** Leaving the app: what is still waiting gets onto the storage, within `ms`. */
    void flush(long ms) {
        try {
            disk.submit(this::writeWaiting).get(ms, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) { /* it goes on in the background */ }
    }

    /** One value, or null. */
    String get(String key) throws Exception {
        return disk.submit(() -> {
            writeWaiting();
            synchronized (waiting) {
                if (waiting.containsKey(key)) return waiting.get(key);
            }
            String v = read(file(key));
            return v != null || moved.exists() ? v : old().getString(key, null);
        }).get();
    }

    private SharedPreferences old() {
        return ctx.getSharedPreferences(OLD, Context.MODE_PRIVATE);
    }

    /** Everything but the extensions' scripts: {"key": "json", …}. */
    String all() throws Exception {
        return disk.submit(() -> {
            writeWaiting();
            JSONObject out = new JSONObject();
            if (!moved.exists()) {
                for (Map.Entry<String, ?> e : old().getAll().entrySet()) if (e.getValue() instanceof String && !e.getKey().startsWith("extcode:")) out.put(e.getKey(), e.getValue());
            }
            File[] files = dir.listFiles();
            if (files != null) for (File f : files) {
                String n = f.getName();
                if (!n.endsWith(".json")) continue;
                String key = URLDecoder.decode(n.substring(0, n.length() - 5), "UTF-8");
                if (key.startsWith("extcode:")) continue;
                String v = read(f);
                if (v != null) out.put(key, v);
            }
            synchronized (waiting) {
                for (Map.Entry<String, String> e : waiting.entrySet()) {
                    if (e.getValue() == null) out.remove(e.getKey());
                    else if (!e.getKey().startsWith("extcode:")) out.put(e.getKey(), e.getValue());
                }
            }
            return out.toString();
        }).get();
    }
}
