package android.graphics;

import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.AffineTransform;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Iterator;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageOutputStream;

/**
 * Lumina: android.graphics.Bitmap on a java.awt BufferedImage (ARGB), for extensions that cut, unscramble or
 * re-encode page images. Covers the API extensions use; everything is done in memory on the desktop JVM.
 */
public final class Bitmap {
    public enum Config { ALPHA_8, RGB_565, ARGB_4444, ARGB_8888, RGBA_F16, HARDWARE, RGBA_1010102 }

    public enum CompressFormat { JPEG, PNG, WEBP, WEBP_LOSSY, WEBP_LOSSLESS }

    public static final int DENSITY_NONE = 0;

    BufferedImage image;
    private Config config;
    private boolean mutable;
    private boolean recycled;
    private int density = DENSITY_NONE;

    Bitmap(BufferedImage image, Config config, boolean mutable) {
        this.image = toArgb(image);
        this.config = config == null ? Config.ARGB_8888 : config;
        this.mutable = mutable;
    }

    static BufferedImage toArgb(BufferedImage src) {
        if (src.getType() == BufferedImage.TYPE_INT_ARGB) return src;
        BufferedImage out = new BufferedImage(src.getWidth(), src.getHeight(), BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = out.createGraphics();
        g.drawImage(src, 0, 0, null);
        g.dispose();
        return out;
    }

    /** The image behind this bitmap (Lumina). */
    public BufferedImage getImage() {
        return image;
    }

    public int getWidth() { return image.getWidth(); }

    public int getHeight() { return image.getHeight(); }

    public int getScaledWidth(int targetDensity) { return getWidth(); }

    public int getScaledHeight(int targetDensity) { return getHeight(); }

    public int getDensity() { return density; }

    public void setDensity(int density) { this.density = density; }

    public Config getConfig() { return config; }

    public void setConfig(Config config) { this.config = config; }

    public boolean isMutable() { return mutable; }

    public boolean isRecycled() { return recycled; }

    public void recycle() { recycled = true; }

    public boolean hasAlpha() { return config != Config.RGB_565; }

    public void setHasAlpha(boolean hasAlpha) {}

    public boolean isPremultiplied() { return false; }

    public void setPremultiplied(boolean premultiplied) {}

    public int getRowBytes() { return getWidth() * 4; }

    public int getByteCount() { return getRowBytes() * getHeight(); }

    public int getAllocationByteCount() { return getByteCount(); }

    public int getGenerationId() { return System.identityHashCode(this); }

    public void prepareToDraw() {}

    public int getPixel(int x, int y) { return image.getRGB(x, y); }

    public void setPixel(int x, int y, int color) { image.setRGB(x, y, color); }

    public void getPixels(int[] pixels, int offset, int stride, int x, int y, int width, int height) {
        image.getRGB(x, y, width, height, pixels, offset, stride);
    }

    public void setPixels(int[] pixels, int offset, int stride, int x, int y, int width, int height) {
        image.setRGB(x, y, width, height, pixels, offset, stride);
    }

    /** Android's ARGB_8888 buffer layout: R, G, B, A bytes per pixel in memory order. */
    public void copyPixelsFromBuffer(java.nio.Buffer src) {
        java.nio.ByteBuffer b = (java.nio.ByteBuffer) src;
        int w = getWidth(), h = getHeight();
        int[] px = new int[w * h];
        for (int i = 0; i < px.length && b.remaining() >= 4; i++) {
            int r = b.get() & 0xff, g = b.get() & 0xff, bl = b.get() & 0xff, a = b.get() & 0xff;
            px[i] = (a << 24) | (r << 16) | (g << 8) | bl;
        }
        image.setRGB(0, 0, w, h, px, 0, w);
    }

    public void copyPixelsToBuffer(java.nio.Buffer dst) {
        java.nio.ByteBuffer b = (java.nio.ByteBuffer) dst;
        int w = getWidth(), h = getHeight();
        int[] px = new int[w * h];
        image.getRGB(0, 0, w, h, px, 0, w);
        for (int p : px) {
            if (b.remaining() < 4) break;
            b.put((byte) (p >> 16)).put((byte) (p >> 8)).put((byte) p).put((byte) (p >>> 24));
        }
    }

    public void eraseColor(int color) {
        Graphics2D g = image.createGraphics();
        g.setComposite(java.awt.AlphaComposite.Src);
        g.setColor(new java.awt.Color(color, true));
        g.fillRect(0, 0, getWidth(), getHeight());
        g.dispose();
    }

    public Bitmap copy(Config config, boolean isMutable) {
        BufferedImage out = new BufferedImage(getWidth(), getHeight(), BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = out.createGraphics();
        g.drawImage(image, 0, 0, null);
        g.dispose();
        return new Bitmap(out, config, isMutable);
    }

    public Bitmap extractAlpha() { return copy(Config.ALPHA_8, true); }

    public boolean sameAs(Bitmap other) {
        if (other == null || other.getWidth() != getWidth() || other.getHeight() != getHeight()) return false;
        for (int y = 0; y < getHeight(); y++) {
            for (int x = 0; x < getWidth(); x++) if (getPixel(x, y) != other.getPixel(x, y)) return false;
        }
        return true;
    }

    public boolean compress(CompressFormat format, int quality, OutputStream stream) {
        try {
            String type = format == CompressFormat.PNG ? "png" : format == CompressFormat.JPEG ? "jpeg" : "webp";
            BufferedImage img = image;
            if (!"png".equals(type)) {
                // JPEG has no alpha; WebP writers may be missing, in which case PNG is the lossless fallback.
                BufferedImage rgb = new BufferedImage(getWidth(), getHeight(), BufferedImage.TYPE_INT_RGB);
                Graphics2D g = rgb.createGraphics();
                g.setColor(java.awt.Color.WHITE);
                g.fillRect(0, 0, getWidth(), getHeight());
                g.drawImage(image, 0, 0, null);
                g.dispose();
                img = rgb;
            }
            Iterator<ImageWriter> writers = ImageIO.getImageWritersByFormatName(type);
            if (!writers.hasNext()) {
                writers = ImageIO.getImageWritersByFormatName("jpeg".equals(type) ? "jpg" : "png");
                if (!writers.hasNext()) return false;
                if ("webp".equals(type)) img = image;
            }
            ImageWriter writer = writers.next();
            try (ImageOutputStream out = ImageIO.createImageOutputStream(stream)) {
                writer.setOutput(out);
                ImageWriteParam param = writer.getDefaultWriteParam();
                if ("jpeg".equals(type) && param.canWriteCompressed()) {
                    param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
                    param.setCompressionQuality(Math.max(0, Math.min(100, quality)) / 100f);
                }
                writer.write(null, new IIOImage(img, null, null), param);
            } finally {
                writer.dispose();
            }
            stream.flush();
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    // ── Factories ──

    public static Bitmap createBitmap(int width, int height, Config config) {
        return new Bitmap(new BufferedImage(Math.max(1, width), Math.max(1, height), BufferedImage.TYPE_INT_ARGB), config, true);
    }

    public static Bitmap createBitmap(int width, int height, Config config, boolean hasAlpha) {
        return createBitmap(width, height, config);
    }

    public static Bitmap createBitmap(int[] colors, int width, int height, Config config) {
        return createBitmap(colors, 0, width, width, height, config);
    }

    public static Bitmap createBitmap(int[] colors, int offset, int stride, int width, int height, Config config) {
        Bitmap b = createBitmap(width, height, config);
        b.setPixels(colors, offset, stride, 0, 0, width, height);
        b.mutable = false;
        return b;
    }

    public static Bitmap createBitmap(Bitmap src) {
        return src.copy(src.getConfig(), false);
    }

    public static Bitmap createBitmap(Bitmap src, int x, int y, int width, int height) {
        return createBitmap(src, x, y, width, height, null, false);
    }

    public static Bitmap createBitmap(Bitmap src, int x, int y, int width, int height, Matrix m, boolean filter) {
        BufferedImage part = src.image.getSubimage(x, y, width, height);
        if (m == null || m.isIdentity()) {
            BufferedImage out = new BufferedImage(width, height, BufferedImage.TYPE_INT_ARGB);
            Graphics2D g = out.createGraphics();
            g.drawImage(part, 0, 0, null);
            g.dispose();
            return new Bitmap(out, src.getConfig(), false);
        }
        AffineTransform t = m.toAffine();
        java.awt.geom.Rectangle2D bounds = t.createTransformedShape(new java.awt.Rectangle(0, 0, width, height)).getBounds2D();
        int w = (int) Math.round(bounds.getWidth()), h = (int) Math.round(bounds.getHeight());
        BufferedImage out = new BufferedImage(Math.max(1, w), Math.max(1, h), BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = out.createGraphics();
        if (filter) g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
        AffineTransform place = AffineTransform.getTranslateInstance(-bounds.getX(), -bounds.getY());
        place.concatenate(t);
        g.drawImage(part, place, null);
        g.dispose();
        return new Bitmap(out, src.getConfig(), false);
    }

    public static Bitmap createScaledBitmap(Bitmap src, int dstWidth, int dstHeight, boolean filter) {
        BufferedImage out = new BufferedImage(Math.max(1, dstWidth), Math.max(1, dstHeight), BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = out.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION,
                filter ? RenderingHints.VALUE_INTERPOLATION_BILINEAR : RenderingHints.VALUE_INTERPOLATION_NEAREST_NEIGHBOR);
        g.drawImage(src.image, 0, 0, dstWidth, dstHeight, null);
        g.dispose();
        return new Bitmap(out, src.getConfig(), true);
    }
}
