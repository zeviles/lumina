package android.graphics;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import javax.imageio.ImageIO;

/** Lumina: decodes images with javax.imageio (JPEG, PNG, GIF, BMP, and WebP when a reader is present). */
public class BitmapFactory {
    public static class Options {
        public boolean inJustDecodeBounds;
        public int inSampleSize = 1;
        public Bitmap.Config inPreferredConfig = Bitmap.Config.ARGB_8888;
        public boolean inMutable;
        public boolean inScaled = true;
        public boolean inPremultiplied = true;
        public boolean inDither;
        public int inDensity;
        public int inTargetDensity;
        public int inScreenDensity;
        public Bitmap inBitmap;
        public byte[] inTempStorage;
        public int outWidth = -1;
        public int outHeight = -1;
        public String outMimeType;
        public Bitmap.Config outConfig;

        public Options() {}

        public void requestCancelDecode() {}
    }

    public static Bitmap decodeStream(InputStream is) {
        return decodeStream(is, null, null);
    }

    public static Bitmap decodeStream(InputStream is, Rect outPadding, Options opts) {
        if (is == null) return null;
        try {
            byte[] bytes = is.readAllBytes();
            return decode(bytes, opts);
        } catch (IOException e) {
            return null;
        }
    }

    public static Bitmap decodeByteArray(byte[] data, int offset, int length) {
        return decodeByteArray(data, offset, length, null);
    }

    public static Bitmap decodeByteArray(byte[] data, int offset, int length, Options opts) {
        if (data == null) return null;
        byte[] bytes = offset == 0 && length == data.length ? data : java.util.Arrays.copyOfRange(data, offset, offset + length);
        return decode(bytes, opts);
    }

    public static Bitmap decodeFile(String pathName) {
        return decodeFile(pathName, null);
    }

    public static Bitmap decodeFile(String pathName, Options opts) {
        try (InputStream in = new FileInputStream(pathName)) {
            return decodeStream(in, null, opts);
        } catch (IOException e) {
            return null;
        }
    }

    public static Bitmap decodeResource(android.content.res.Resources res, int id) {
        return null;
    }

    public static Bitmap decodeResource(android.content.res.Resources res, int id, Options opts) {
        return null;
    }

    private static Bitmap decode(byte[] bytes, Options opts) {
        BufferedImage img;
        try {
            img = ImageIO.read(new ByteArrayInputStream(bytes));
        } catch (Exception e) {
            img = null;
        }
        if (img == null) return null;
        int sample = opts == null ? 1 : Math.max(1, opts.inSampleSize);
        if (opts != null) {
            opts.outWidth = img.getWidth() / sample;
            opts.outHeight = img.getHeight() / sample;
            opts.outMimeType = sniff(bytes);
            opts.outConfig = Bitmap.Config.ARGB_8888;
            if (opts.inJustDecodeBounds) return null;
        }
        Bitmap b = new Bitmap(img, opts == null ? null : opts.inPreferredConfig, opts != null && opts.inMutable);
        if (sample > 1) b = Bitmap.createScaledBitmap(b, img.getWidth() / sample, img.getHeight() / sample, true);
        return b;
    }

    private static String sniff(byte[] b) {
        if (b.length > 3 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xd8) return "image/jpeg";
        if (b.length > 8 && (b[0] & 0xff) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return "image/png";
        if (b.length > 4 && b[0] == 'G' && b[1] == 'I' && b[2] == 'F') return "image/gif";
        if (b.length > 12 && b[0] == 'R' && b[1] == 'I' && b[8] == 'W' && b[9] == 'E') return "image/webp";
        if (b.length > 2 && b[0] == 'B' && b[1] == 'M') return "image/bmp";
        return null;
    }
}
