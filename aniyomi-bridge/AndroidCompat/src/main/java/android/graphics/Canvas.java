package android.graphics;

import java.awt.AlphaComposite;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.AffineTransform;
import java.awt.image.BufferedImage;
import java.util.ArrayDeque;

/** Lumina: android.graphics.Canvas drawing into a Bitmap through java.awt.Graphics2D. */
public class Canvas {
    private Bitmap bitmap;
    private Graphics2D g;
    private final ArrayDeque<Object[]> saved = new ArrayDeque<>();

    public Canvas() {}

    public Canvas(Bitmap bitmap) { setBitmap(bitmap); }

    public void setBitmap(Bitmap bitmap) {
        if (g != null) g.dispose();
        this.bitmap = bitmap;
        g = bitmap == null ? null : bitmap.image.createGraphics();
        if (g != null) g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
    }

    private Graphics2D g() {
        if (g == null) throw new IllegalStateException("Canvas has no bitmap");
        return g;
    }

    public int getWidth() { return bitmap == null ? 0 : bitmap.getWidth(); }

    public int getHeight() { return bitmap == null ? 0 : bitmap.getHeight(); }

    public boolean isHardwareAccelerated() { return false; }

    public int getDensity() { return 0; }

    public void setDensity(int density) {}

    // ── State ──

    public int save() {
        saved.push(new Object[] {g().getTransform(), g().getClip()});
        return saved.size();
    }

    public int saveLayer(RectF bounds, Paint paint) { return save(); }

    public int saveLayer(float l, float t, float r, float b, Paint paint) { return save(); }

    public int saveLayerAlpha(RectF bounds, int alpha) { return save(); }

    public void restore() {
        Object[] s = saved.poll();
        if (s == null) return;
        g().setTransform((AffineTransform) s[0]);
        g().setClip((java.awt.Shape) s[1]);
    }

    public int getSaveCount() { return saved.size() + 1; }

    public void restoreToCount(int count) {
        while (saved.size() >= count && !saved.isEmpty()) restore();
    }

    public void translate(float dx, float dy) { g().translate(dx, dy); }

    public void scale(float sx, float sy) { g().scale(sx, sy); }

    public void scale(float sx, float sy, float px, float py) {
        translate(px, py);
        scale(sx, sy);
        translate(-px, -py);
    }

    public void rotate(float degrees) { g().rotate(Math.toRadians(degrees)); }

    public void rotate(float degrees, float px, float py) { g().rotate(Math.toRadians(degrees), px, py); }

    public void skew(float sx, float sy) { g().shear(sx, sy); }

    public void concat(Matrix matrix) {
        if (matrix != null) g().transform(matrix.toAffine());
    }

    public void setMatrix(Matrix matrix) { g().setTransform(matrix == null ? new AffineTransform() : matrix.toAffine()); }

    public boolean clipRect(Rect r) { return clipRect(r.left, r.top, r.right, r.bottom); }

    public boolean clipRect(RectF r) { return clipRect(r.left, r.top, r.right, r.bottom); }

    public boolean clipRect(float l, float t, float r, float b) {
        g().clip(new java.awt.geom.Rectangle2D.Float(l, t, r - l, b - t));
        return true;
    }

    public boolean clipRect(int l, int t, int r, int b) { return clipRect((float) l, (float) t, (float) r, (float) b); }

    // ── Drawing ──

    private void applyPaint(Paint paint) {
        Graphics2D gr = g();
        boolean smooth = paint == null || paint.isFilterBitmap() || paint.isAntiAlias();
        gr.setRenderingHint(RenderingHints.KEY_INTERPOLATION,
                smooth ? RenderingHints.VALUE_INTERPOLATION_BILINEAR : RenderingHints.VALUE_INTERPOLATION_NEAREST_NEIGHBOR);
        gr.setRenderingHint(RenderingHints.KEY_ANTIALIASING,
                paint != null && paint.isAntiAlias() ? RenderingHints.VALUE_ANTIALIAS_ON : RenderingHints.VALUE_ANTIALIAS_OFF);
        float alpha = paint == null ? 1f : paint.getAlpha() / 255f;
        gr.setComposite(AlphaComposite.getInstance(AlphaComposite.SRC_OVER, alpha));
    }

    public void drawBitmap(Bitmap src, float left, float top, Paint paint) {
        applyPaint(paint);
        g().drawImage(src.image, AffineTransform.getTranslateInstance(left, top), null);
    }

    public void drawBitmap(Bitmap src, Rect s, Rect d, Paint paint) {
        Rect sr = s == null ? new Rect(0, 0, src.getWidth(), src.getHeight()) : s;
        applyPaint(paint);
        g().drawImage(src.image, d.left, d.top, d.right, d.bottom, sr.left, sr.top, sr.right, sr.bottom, null);
    }

    public void drawBitmap(Bitmap src, Rect s, RectF d, Paint paint) {
        Rect sr = s == null ? new Rect(0, 0, src.getWidth(), src.getHeight()) : s;
        applyPaint(paint);
        BufferedImage part = src.image.getSubimage(sr.left, sr.top, Math.max(1, sr.width()), Math.max(1, sr.height()));
        AffineTransform t = AffineTransform.getTranslateInstance(d.left, d.top);
        t.scale(d.width() / Math.max(1, sr.width()), d.height() / Math.max(1, sr.height()));
        g().drawImage(part, t, null);
    }

    public void drawBitmap(Bitmap src, Matrix matrix, Paint paint) {
        applyPaint(paint);
        g().drawImage(src.image, matrix == null ? new AffineTransform() : matrix.toAffine(), null);
    }

    public void drawBitmap(int[] colors, int offset, int stride, int x, int y, int width, int height, boolean hasAlpha, Paint paint) {
        Bitmap b = Bitmap.createBitmap(colors, offset, stride, width, height, Bitmap.Config.ARGB_8888);
        drawBitmap(b, x, y, paint);
    }

    public void drawColor(int color) {
        Graphics2D gr = g();
        AffineTransform t = gr.getTransform();
        gr.setTransform(new AffineTransform());
        gr.setComposite(AlphaComposite.SrcOver);
        gr.setColor(new java.awt.Color(color, true));
        gr.fillRect(0, 0, getWidth(), getHeight());
        gr.setTransform(t);
    }

    public void drawColor(int color, PorterDuff.Mode mode) { drawColor(color); }

    public void drawARGB(int a, int r, int gr, int b) { drawColor(Color.argb(a, r, gr, b)); }

    public void drawRGB(int r, int gr, int b) { drawColor(Color.rgb(r, gr, b)); }

    public void drawPaint(Paint paint) { drawColor(paint.getColor()); }

    public void drawRect(float l, float t, float r, float b, Paint paint) {
        applyPaint(null);
        Graphics2D gr = g();
        gr.setColor(new java.awt.Color(paint.getColor(), true));
        java.awt.geom.Rectangle2D.Float rect = new java.awt.geom.Rectangle2D.Float(l, t, r - l, b - t);
        if (paint.getStyle() == Paint.Style.STROKE) {
            gr.setStroke(new java.awt.BasicStroke(Math.max(1f, paint.getStrokeWidth())));
            gr.draw(rect);
        } else {
            gr.fill(rect);
        }
    }

    public void drawRect(Rect r, Paint paint) { drawRect(r.left, r.top, r.right, r.bottom, paint); }

    public void drawRect(RectF r, Paint paint) { drawRect(r.left, r.top, r.right, r.bottom, paint); }

    public void drawLine(float x0, float y0, float x1, float y1, Paint paint) {
        applyPaint(null);
        g().setColor(new java.awt.Color(paint.getColor(), true));
        g().setStroke(new java.awt.BasicStroke(Math.max(1f, paint.getStrokeWidth())));
        g().draw(new java.awt.geom.Line2D.Float(x0, y0, x1, y1));
    }

    public void drawPoint(float x, float y, Paint paint) { drawRect(x, y, x + 1, y + 1, paint); }

    public void drawCircle(float cx, float cy, float radius, Paint paint) {
        applyPaint(paint);
        g().setColor(new java.awt.Color(paint.getColor(), true));
        g().fill(new java.awt.geom.Ellipse2D.Float(cx - radius, cy - radius, radius * 2, radius * 2));
    }

    public void drawText(String text, float x, float y, Paint paint) {
        applyPaint(paint);
        g().setColor(new java.awt.Color(paint.getColor(), true));
        g().setFont(g().getFont().deriveFont(paint.getTextSize()));
        g().drawString(text, x, y);
    }

    public void drawPath(Path path, Paint paint) { /* vector paths are not rasterised */ }
}
