package app.lumina.player;

import java.io.*;
import java.net.UnknownHostException;
import java.security.MessageDigest;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Downloads a Lumina update APK and checks its sha256. Plain Java (with OkHttp) so it can be tested off-device.
 * Names the phone's DNS can't find (github.com on some providers: "No address associated with hostname") are looked
 * up over encrypted DNS, and a download that fails to connect or breaks off is tried again a few times.
 */
final class AppUpdater {
    interface Progress { void on(long received, long total); }

    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .dns(app.lumina.apkhost.FallbackDns.INSTANCE)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true) // GitHub release downloads redirect to another host
            .followSslRedirects(true)
            .build();

    static File download(String url, String sha256, File dest, Progress progress) throws Exception {
        if (!url.startsWith("https://") && !url.startsWith("http://")) throw new IOException("Bad download link.");
        File parent = dest.getParentFile();
        if (parent != null) parent.mkdirs();
        File part = new File(dest.getPath() + ".part");
        part.delete(); // of another version, maybe
        IOException last = null;
        boolean damaged = false;
        for (int attempt = 0; attempt < 5; attempt++) {
            if (attempt > 0) Thread.sleep(2000L * attempt);
            long had = part.length();
            try {
                String hex = fetch(url, part, progress);
                if (sha256 != null && !sha256.isEmpty() && !hex.equalsIgnoreCase(sha256)) {
                    part.delete();
                    throw new ChecksumException();
                }
                if (dest.exists()) dest.delete();
                if (!part.renameTo(dest)) throw new IOException("Couldn't save the update.");
                return dest;
            } catch (ChecksumException e) {
                // A damaged file is fetched once more from scratch; twice wrong means something changes it.
                if (damaged) throw new IOException("The downloaded update is damaged or was changed (checksum mismatch). Nothing was installed.");
                damaged = true;
                last = new IOException("checksum mismatch");
            } catch (IOException e) {
                last = e;
                // What arrived is kept and carried on from; as long as it gets further, it isn't given up.
                if (part.length() > had + 500_000) attempt = 0;
            }
        }
        if (last instanceof UnknownHostException)
            throw new IOException("Your network can't find GitHub right now (" + last.getMessage() + "). Check your connection, or turn on Private DNS, and try again.");
        throw new IOException("The download didn't finish (" + (last == null ? "no answer" : last.getMessage()) + "). Check your connection and try again.");
    }

    /** One try: the whole file into `part`, from where the last one broke off. Returns its sha256 in hex. */
    private static String fetch(String url, File part, Progress progress) throws Exception {
        long have = part.length();
        Request.Builder q = new Request.Builder().url(url).header("User-Agent", "Lumina-Android").header("Cache-Control", "no-cache");
        if (have > 0) q.header("Range", "bytes=" + have + "-");
        try (Response r = HTTP.newCall(q.build()).execute()) {
            // 416: nothing left to fetch; the checksum says whether it's right.
            if (r.code() != 416 || have == 0) {
                if (r.code() != 200 && r.code() != 206) throw new IOException("Download failed (" + r.code() + ").");
                if (r.code() == 200) have = 0;
                ResponseBody body = r.body();
                long total = body.contentLength() > 0 ? body.contentLength() + have : -1;
                long received = have, lastTick = 0;
                try (InputStream in = body.byteStream(); OutputStream out = new FileOutputStream(part, have > 0)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        received += n;
                        long now = System.currentTimeMillis();
                        if (progress != null && now - lastTick > 150) {
                            lastTick = now;
                            progress.on(received, total);
                        }
                    }
                }
                if (total > 0 && received < total) throw new IOException("the connection closed early");
                if (progress != null) progress.on(received, total > 0 ? total : received);
            }
        }
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(part)) {
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : md.digest()) hex.append(String.format("%02x", b));
        return hex.toString();
    }

    private static final class ChecksumException extends Exception {}
}
