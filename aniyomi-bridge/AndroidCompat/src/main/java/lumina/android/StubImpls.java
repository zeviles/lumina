package lumina.android;

import android.content.res.Configuration;
import android.content.res.Resources;
import android.os.HandlerThread;
import android.os.LocaleList;
import android.os.Looper;
import android.util.DisplayMetrics;
import java.util.Locale;

/**
 * Lumina: real bodies for chosen methods of the Android stub classes.
 *
 * The bridge's build (StubPatcher) rewrites a stub method to call the method here named
 * {@code <owner with '/' → '_'>__<method name>}, when one exists with the same parameters (an instance
 * method's receiver first) and return type. Everything else in the stub jar stays a harmless stub.
 * Values describe a typical phone screen, as extensions size images and requests by it.
 */
public final class StubImpls {
    private StubImpls() {}

    // ── android.os.LocaleList: the JVM's default locale ──

    public static LocaleList android_os_LocaleList__getDefault() {
        return new LocaleList(Locale.getDefault());
    }

    public static LocaleList android_os_LocaleList__getAdjustedDefault() {
        return new LocaleList(Locale.getDefault());
    }

    public static LocaleList android_os_LocaleList__getEmptyLocaleList() {
        return new LocaleList(Locale.getDefault());
    }

    public static Locale android_os_LocaleList__get(LocaleList self, int index) {
        return Locale.getDefault();
    }

    public static int android_os_LocaleList__size(LocaleList self) {
        return 1;
    }

    public static boolean android_os_LocaleList__isEmpty(LocaleList self) {
        return false;
    }

    public static String android_os_LocaleList__toLanguageTags(LocaleList self) {
        return Locale.getDefault().toLanguageTag();
    }

    public static Locale android_os_LocaleList__getFirstMatch(LocaleList self, String[] supported) {
        return Locale.getDefault();
    }

    // ── android.content.res.Resources: one shared "system" instance with phone-like metrics ──

    private static Resources system;
    private static DisplayMetrics metrics;

    public static synchronized Resources android_content_res_Resources__getSystem() {
        if (system == null) system = new Resources(null, null, null);
        return system;
    }

    public static synchronized DisplayMetrics android_content_res_Resources__getDisplayMetrics(Resources self) {
        if (metrics == null) {
            DisplayMetrics m = new DisplayMetrics();
            m.widthPixels = 1080;
            m.heightPixels = 2400;
            m.density = 2.75f;
            m.densityDpi = 440;
            m.scaledDensity = 2.75f;
            m.xdpi = 440f;
            m.ydpi = 440f;
            metrics = m;
        }
        return metrics;
    }

    public static Configuration android_content_res_Resources__getConfiguration(Resources self) {
        Configuration c = new Configuration();
        c.locale = Locale.getDefault();
        c.fontScale = 1f;
        c.screenWidthDp = 393;
        c.screenHeightDp = 873;
        c.densityDpi = 440;
        c.orientation = Configuration.ORIENTATION_PORTRAIT;
        return c;
    }

    public static LocaleList android_content_res_Configuration__getLocales(Configuration self) {
        return new LocaleList(self.locale != null ? self.locale : Locale.getDefault());
    }

    // ── Media: nothing to report rather than a crash ──

    public static String android_media_MediaMetadataRetriever__extractMetadata(android.media.MediaMetadataRetriever self, int keyCode) {
        return null;
    }

    // ── Threads ──

    public static Looper android_os_HandlerThread__getLooper(HandlerThread self) {
        return Looper.getMainLooper();
    }

    // ── WebView console messages (constructed by stubs; no data retained) ──

    public static String android_webkit_ConsoleMessage__message(android.webkit.ConsoleMessage self) { return ""; }

    public static String android_webkit_ConsoleMessage__sourceId(android.webkit.ConsoleMessage self) { return ""; }

    public static android.webkit.ConsoleMessage.MessageLevel android_webkit_ConsoleMessage__messageLevel(android.webkit.ConsoleMessage self) {
        return android.webkit.ConsoleMessage.MessageLevel.LOG;
    }
}
