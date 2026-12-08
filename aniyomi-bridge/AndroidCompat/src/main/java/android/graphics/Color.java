package android.graphics;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Lumina: android.graphics.Color's int helpers. */
public class Color {
    public static final int BLACK = 0xFF000000;
    public static final int DKGRAY = 0xFF444444;
    public static final int GRAY = 0xFF888888;
    public static final int LTGRAY = 0xFFCCCCCC;
    public static final int WHITE = 0xFFFFFFFF;
    public static final int RED = 0xFFFF0000;
    public static final int GREEN = 0xFF00FF00;
    public static final int BLUE = 0xFF0000FF;
    public static final int YELLOW = 0xFFFFFF00;
    public static final int CYAN = 0xFF00FFFF;
    public static final int MAGENTA = 0xFFFF00FF;
    public static final int TRANSPARENT = 0;

    private static final Map<String, Integer> NAMES = new HashMap<>();

    static {
        NAMES.put("black", BLACK);
        NAMES.put("darkgray", DKGRAY);
        NAMES.put("gray", GRAY);
        NAMES.put("lightgray", LTGRAY);
        NAMES.put("white", WHITE);
        NAMES.put("red", RED);
        NAMES.put("green", GREEN);
        NAMES.put("blue", BLUE);
        NAMES.put("yellow", YELLOW);
        NAMES.put("cyan", CYAN);
        NAMES.put("magenta", MAGENTA);
        NAMES.put("aqua", 0xFF00FFFF);
        NAMES.put("fuchsia", 0xFFFF00FF);
        NAMES.put("darkgrey", DKGRAY);
        NAMES.put("grey", GRAY);
        NAMES.put("lightgrey", LTGRAY);
        NAMES.put("lime", 0xFF00FF00);
        NAMES.put("maroon", 0xFF800000);
        NAMES.put("navy", 0xFF000080);
        NAMES.put("olive", 0xFF808000);
        NAMES.put("purple", 0xFF800080);
        NAMES.put("silver", 0xFFC0C0C0);
        NAMES.put("teal", 0xFF008080);
    }

    public Color() {}

    public static int alpha(int color) { return color >>> 24; }

    public static int red(int color) { return (color >> 16) & 0xFF; }

    public static int green(int color) { return (color >> 8) & 0xFF; }

    public static int blue(int color) { return color & 0xFF; }

    public static int rgb(int red, int green, int blue) { return 0xff000000 | (red << 16) | (green << 8) | blue; }

    public static int rgb(float red, float green, float blue) {
        return rgb((int) (red * 255 + 0.5f), (int) (green * 255 + 0.5f), (int) (blue * 255 + 0.5f));
    }

    public static int argb(int alpha, int red, int green, int blue) { return (alpha << 24) | (red << 16) | (green << 8) | blue; }

    public static int argb(float alpha, float red, float green, float blue) {
        return argb((int) (alpha * 255 + 0.5f), (int) (red * 255 + 0.5f), (int) (green * 255 + 0.5f), (int) (blue * 255 + 0.5f));
    }

    public static float luminance(int color) {
        return (0.2126f * red(color) + 0.7152f * green(color) + 0.0722f * blue(color)) / 255f;
    }

    public static int parseColor(String colorString) {
        if (colorString.charAt(0) == '#') {
            long color = Long.parseLong(colorString.substring(1), 16);
            if (colorString.length() == 7) color |= 0x00000000ff000000L;
            else if (colorString.length() != 9) throw new IllegalArgumentException("Unknown color");
            return (int) color;
        }
        Integer named = NAMES.get(colorString.toLowerCase(Locale.ROOT));
        if (named != null) return named;
        throw new IllegalArgumentException("Unknown color");
    }

    public static void colorToHSV(int color, float[] hsv) {
        float[] r = java.awt.Color.RGBtoHSB(red(color), green(color), blue(color), null);
        hsv[0] = r[0] * 360f;
        hsv[1] = r[1];
        hsv[2] = r[2];
    }

    public static int HSVToColor(float[] hsv) { return HSVToColor(0xFF, hsv); }

    public static int HSVToColor(int alpha, float[] hsv) {
        int rgb = java.awt.Color.HSBtoRGB(hsv[0] / 360f, hsv[1], hsv[2]);
        return (alpha << 24) | (rgb & 0x00FFFFFF);
    }
}
