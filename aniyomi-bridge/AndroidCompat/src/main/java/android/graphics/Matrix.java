package android.graphics;

import java.awt.geom.AffineTransform;
import java.awt.geom.Point2D;

/** Lumina: android.graphics.Matrix as a java.awt AffineTransform (no perspective). */
public class Matrix {
    public static final int MSCALE_X = 0, MSKEW_X = 1, MTRANS_X = 2, MSKEW_Y = 3, MSCALE_Y = 4, MTRANS_Y = 5,
            MPERSP_0 = 6, MPERSP_1 = 7, MPERSP_2 = 8;

    private AffineTransform t = new AffineTransform();

    public Matrix() {}

    public Matrix(Matrix src) {
        if (src != null) t = new AffineTransform(src.t);
    }

    AffineTransform toAffine() { return new AffineTransform(t); }

    public boolean isIdentity() { return t.isIdentity(); }

    public boolean isAffine() { return true; }

    public void reset() { t.setToIdentity(); }

    public void set(Matrix src) { t = src == null ? new AffineTransform() : new AffineTransform(src.t); }

    // Android: pre = this × other (applied first), post = other × this (applied last).
    private boolean pre(AffineTransform o) { t.concatenate(o); return true; }

    private boolean post(AffineTransform o) { t.preConcatenate(o); return true; }

    public void setTranslate(float dx, float dy) { t = AffineTransform.getTranslateInstance(dx, dy); }

    public void setScale(float sx, float sy) { t = AffineTransform.getScaleInstance(sx, sy); }

    public void setScale(float sx, float sy, float px, float py) { t = scaleAbout(sx, sy, px, py); }

    public void setRotate(float degrees) { t = AffineTransform.getRotateInstance(Math.toRadians(degrees)); }

    public void setRotate(float degrees, float px, float py) { t = AffineTransform.getRotateInstance(Math.toRadians(degrees), px, py); }

    public void setSkew(float kx, float ky) { t = AffineTransform.getShearInstance(kx, ky); }

    public void setValues(float[] v) { t = new AffineTransform(v[0], v[3], v[1], v[4], v[2], v[5]); }

    public void getValues(float[] v) {
        v[0] = (float) t.getScaleX();
        v[1] = (float) t.getShearX();
        v[2] = (float) t.getTranslateX();
        v[3] = (float) t.getShearY();
        v[4] = (float) t.getScaleY();
        v[5] = (float) t.getTranslateY();
        v[6] = 0;
        v[7] = 0;
        v[8] = 1;
    }

    private static AffineTransform scaleAbout(float sx, float sy, float px, float py) {
        AffineTransform a = AffineTransform.getTranslateInstance(px, py);
        a.scale(sx, sy);
        a.translate(-px, -py);
        return a;
    }

    public boolean preTranslate(float dx, float dy) { return pre(AffineTransform.getTranslateInstance(dx, dy)); }

    public boolean postTranslate(float dx, float dy) { return post(AffineTransform.getTranslateInstance(dx, dy)); }

    public boolean preScale(float sx, float sy) { return pre(AffineTransform.getScaleInstance(sx, sy)); }

    public boolean preScale(float sx, float sy, float px, float py) { return pre(scaleAbout(sx, sy, px, py)); }

    public boolean postScale(float sx, float sy) { return post(AffineTransform.getScaleInstance(sx, sy)); }

    public boolean postScale(float sx, float sy, float px, float py) { return post(scaleAbout(sx, sy, px, py)); }

    public boolean preRotate(float degrees) { return pre(AffineTransform.getRotateInstance(Math.toRadians(degrees))); }

    public boolean preRotate(float degrees, float px, float py) { return pre(AffineTransform.getRotateInstance(Math.toRadians(degrees), px, py)); }

    public boolean postRotate(float degrees) { return post(AffineTransform.getRotateInstance(Math.toRadians(degrees))); }

    public boolean postRotate(float degrees, float px, float py) { return post(AffineTransform.getRotateInstance(Math.toRadians(degrees), px, py)); }

    public boolean preSkew(float kx, float ky) { return pre(AffineTransform.getShearInstance(kx, ky)); }

    public boolean postSkew(float kx, float ky) { return post(AffineTransform.getShearInstance(kx, ky)); }

    public boolean preConcat(Matrix other) { return pre(other.t); }

    public boolean postConcat(Matrix other) { return post(other.t); }

    public boolean setConcat(Matrix a, Matrix b) {
        AffineTransform r = new AffineTransform(a.t);
        r.concatenate(b.t);
        t = r;
        return true;
    }

    public boolean invert(Matrix inverse) {
        try {
            inverse.t = t.createInverse();
            return true;
        } catch (java.awt.geom.NoninvertibleTransformException e) {
            return false;
        }
    }

    public void mapPoints(float[] pts) { mapPoints(pts, pts); }

    public void mapPoints(float[] dst, float[] src) {
        for (int i = 0; i + 1 < src.length; i += 2) {
            Point2D p = t.transform(new Point2D.Float(src[i], src[i + 1]), null);
            dst[i] = (float) p.getX();
            dst[i + 1] = (float) p.getY();
        }
    }

    public boolean mapRect(RectF rect) { return mapRect(rect, rect); }

    public boolean mapRect(RectF dst, RectF src) {
        java.awt.geom.Rectangle2D r = t.createTransformedShape(
                new java.awt.geom.Rectangle2D.Float(src.left, src.top, src.width(), src.height())).getBounds2D();
        dst.set((float) r.getMinX(), (float) r.getMinY(), (float) r.getMaxX(), (float) r.getMaxY());
        return true;
    }

    @Override
    public boolean equals(Object o) { return o instanceof Matrix && ((Matrix) o).t.equals(t); }

    @Override
    public int hashCode() { return t.hashCode(); }
}
