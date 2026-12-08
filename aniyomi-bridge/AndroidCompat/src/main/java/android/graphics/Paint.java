package android.graphics;

/** Lumina: the parts of android.graphics.Paint that matter for drawing bitmaps and filled shapes. */
public class Paint {
    public static final int ANTI_ALIAS_FLAG = 1, FILTER_BITMAP_FLAG = 2, DITHER_FLAG = 4;

    public enum Style { FILL, STROKE, FILL_AND_STROKE }

    public enum Align { LEFT, CENTER, RIGHT }

    public enum Cap { BUTT, ROUND, SQUARE }

    public enum Join { MITER, ROUND, BEVEL }

    private int flags;
    private int color = 0xff000000;
    private Style style = Style.FILL;
    private float strokeWidth;
    private float textSize = 12;
    private Align textAlign = Align.LEFT;
    private Xfermode xfermode;
    private ColorFilter colorFilter;
    private Shader shader;
    private Typeface typeface;

    public Paint() {}

    public Paint(int flags) { this.flags = flags; }

    public Paint(Paint p) {
        if (p != null) set(p);
    }

    public void set(Paint p) {
        flags = p.flags;
        color = p.color;
        style = p.style;
        strokeWidth = p.strokeWidth;
        textSize = p.textSize;
        textAlign = p.textAlign;
        xfermode = p.xfermode;
        colorFilter = p.colorFilter;
        shader = p.shader;
        typeface = p.typeface;
    }

    public void reset() { set(new Paint()); }

    public int getFlags() { return flags; }

    public void setFlags(int flags) { this.flags = flags; }

    public boolean isAntiAlias() { return (flags & ANTI_ALIAS_FLAG) != 0; }

    public void setAntiAlias(boolean aa) { flags = aa ? flags | ANTI_ALIAS_FLAG : flags & ~ANTI_ALIAS_FLAG; }

    public boolean isFilterBitmap() { return (flags & FILTER_BITMAP_FLAG) != 0; }

    public void setFilterBitmap(boolean filter) { flags = filter ? flags | FILTER_BITMAP_FLAG : flags & ~FILTER_BITMAP_FLAG; }

    public boolean isDither() { return (flags & DITHER_FLAG) != 0; }

    public void setDither(boolean dither) { flags = dither ? flags | DITHER_FLAG : flags & ~DITHER_FLAG; }

    public int getColor() { return color; }

    public void setColor(int color) { this.color = color; }

    public int getAlpha() { return color >>> 24; }

    public void setAlpha(int a) { color = (color & 0x00ffffff) | ((a & 0xff) << 24); }

    public void setARGB(int a, int r, int g, int b) { color = Color.argb(a, r, g, b); }

    public Style getStyle() { return style; }

    public void setStyle(Style style) { this.style = style; }

    public float getStrokeWidth() { return strokeWidth; }

    public void setStrokeWidth(float width) { strokeWidth = width; }

    public void setStrokeCap(Cap cap) {}

    public void setStrokeJoin(Join join) {}

    public float getTextSize() { return textSize; }

    public void setTextSize(float size) { textSize = size; }

    public Align getTextAlign() { return textAlign; }

    public void setTextAlign(Align align) { textAlign = align; }

    public Typeface getTypeface() { return typeface; }

    public Typeface setTypeface(Typeface typeface) { this.typeface = typeface; return typeface; }

    public Xfermode getXfermode() { return xfermode; }

    public Xfermode setXfermode(Xfermode xfermode) { this.xfermode = xfermode; return xfermode; }

    public ColorFilter getColorFilter() { return colorFilter; }

    public ColorFilter setColorFilter(ColorFilter filter) { colorFilter = filter; return filter; }

    public Shader getShader() { return shader; }

    public Shader setShader(Shader shader) { this.shader = shader; return shader; }

    public static class FontMetrics {
        public float top, ascent, descent, bottom, leading;
    }

    public static class FontMetricsInt {
        public int top, ascent, descent, bottom, leading;
    }

    public FontMetrics getFontMetrics() {
        FontMetrics m = new FontMetrics();
        m.ascent = -textSize * 0.93f;
        m.top = -textSize * 1.06f;
        m.descent = textSize * 0.24f;
        m.bottom = textSize * 0.27f;
        return m;
    }

    public float getFontSpacing() { return textSize * 1.17f; }

    public float measureText(String text) {
        return text == null ? 0 : text.length() * textSize * 0.6f;
    }

    public float measureText(CharSequence text, int start, int end) {
        return Math.max(0, end - start) * textSize * 0.6f;
    }

    public boolean hasGlyph(String string) { return string != null && !string.isEmpty(); }
}
