package app.lumina.player;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Downloads a Lumina update APK and checks its sha256. Plain Java so it can be tested off-device. */
final class AppUpdater {
    interface Progress { void on(long received, long total); }

    static File download(String url, String sha256, File dest, Progress progress) throws Exception {
        if (!url.startsWith("https://") && !url.startsWith("http://")) throw new IOException("Bad download link.");
        File parent = dest.getParentFile();
        if (parent != null) parent.mkdirs();
        File part = new File(dest.getPath() + ".part");
        String next = url;
        HttpURLConnection c = null;
        // Follow redirects by hand (GitHub release downloads redirect to another host).
        for (int hops = 0; hops < 6; hops++) {
            c = (HttpURLConnection) new URL(next).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", "Lumina-Android");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                next = new URL(new URL(next), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            if (code != 200) throw new IOException("Download failed (" + code + ").");
            break;
        }
        long total = c.getContentLengthLong();
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        long received = 0, last = 0;
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                md.update(buf, 0, n);
                received += n;
                long now = System.currentTimeMillis();
                if (progress != null && now - last > 150) {
                    last = now;
                    progress.on(received, total);
                }
            }
        } finally {
            c.disconnect();
        }
        if (progress != null) progress.on(received, total > 0 ? total : received);
        StringBuilder hex = new StringBuilder();
        for (byte b : md.digest()) hex.append(String.format("%02x", b));
        if (sha256 != null && !sha256.isEmpty() && !hex.toString().equalsIgnoreCase(sha256)) {
            part.delete();
            throw new IOException("The downloaded update is damaged or was changed (checksum mismatch). Nothing was installed.");
        }
        if (dest.exists()) dest.delete();
        if (!part.renameTo(dest)) throw new IOException("Couldn't save the update.");
        return dest;
    }
}
