package app.lumina.player;

import android.Manifest;
import android.app.Activity;
import android.app.Dialog;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import android.content.ContentValues;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import android.content.SharedPreferences;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

@CapacitorPlugin(name = "LuminaNative")
public class LuminaNativePlugin extends Plugin {
    private MediaServer server;
    private Downloader downloader;
    private File dlRoot;
    /** Aniyomi / Mihon extension calls run here: they block on network I/O. */
    private final java.util.concurrent.ExecutorService apkPool = java.util.concurrent.Executors.newCachedThreadPool();

    @Override
    public void load() {
        app.lumina.apkhost.CfSolver.INSTANCE.setActivity(new java.lang.ref.WeakReference<>(getActivity()));
        app.lumina.apkhost.ApkHost.init((android.app.Application) getContext().getApplicationContext());
        File base = getContext().getExternalFilesDir(null);
        if (base == null) base = getContext().getFilesDir();
        dlRoot = new File(base, "downloads");
        dlRoot.mkdirs();
        // One of each for as long as the app runs. The screen can be closed and opened again while a download goes on:
        // a second Downloader called that one interrupted, and the two wrote over each other's list.
        current = this;
        synchronized (LuminaNativePlugin.class) {
            if (theDownloader == null) {
                theServer = new MediaServer(dlRoot, getContext().getApplicationContext().getCacheDir());
                theDownloader = new Downloader(getContext().getApplicationContext(), dlRoot, task -> {
                    JSObject ev = new JSObject();
                    ev.put("task", task.toString());
                    LuminaNativePlugin now = current;
                    if (now != null) now.notifyListeners("dlUpdate", ev);
                });
            }
            server = theServer;
            downloader = theDownloader;
        }
    }
    private static MediaServer theServer;
    private static Downloader theDownloader;
    /** The one belonging to the page that is open now. */
    private static volatile LuminaNativePlugin current;

    // ───────────── What Lumina remembers (StoreFiles) ─────────────
    @PluginMethod
    public void storeAll(PluginCall call) {
        apkPool.execute(() -> {
            try {
                JSObject r = new JSObject();
                r.put("all", StoreFiles.get(getContext()).all());
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't read what was saved: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void storeGet(PluginCall call) {
        apkPool.execute(() -> {
            try {
                JSObject r = new JSObject();
                String v = StoreFiles.get(getContext()).get(call.getString("key", ""));
                if (v != null) r.put("value", v);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't read what was saved: " + e.getMessage());
            }
        });
    }

    /** Without a value: removes it. */
    @PluginMethod
    public void storeSet(PluginCall call) {
        StoreFiles.get(getContext()).set(call.getString("key", ""), call.getString("value"));
        call.resolve();
    }

    /** One request to the extension host (app.lumina.apkhost.ApkHost): JSON in, JSON out. */
    @PluginMethod
    public void apk(PluginCall call) {
        String request = call.getString("request", "{}");
        apkPool.execute(() -> {
            JSObject r = new JSObject();
            r.put("response", app.lumina.apkhost.ApkHost.handle(request));
            call.resolve(r);
        });
    }

    @PluginMethod
    public void startServer(PluginCall call) {
        try {
            JSObject r = new JSObject();
            r.put("port", server.start());
            r.put("coverPorts", new com.getcapacitor.JSArray(server.coverPorts));
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Could not start the media server: " + e.getMessage());
        }
    }

    @PluginMethod
    public void registerHeaders(PluginCall call) {
        JSObject h = call.getObject("headers", new JSObject());
        Map<String, String> map = new HashMap<>();
        for (Iterator<String> it = h.keys(); it.hasNext(); ) {
            String k = it.next();
            map.put(k, h.optString(k));
        }
        JSObject r = new JSObject();
        r.put("key", server.register(map));
        call.resolve(r);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        app.lumina.apkhost.CfSolver.INSTANCE.setActivity(new java.lang.ref.WeakReference<>(getActivity()));
    }

    /** JS extensions: passes a site's Cloudflare check (hidden first, inside Lumina if it wants a click). */
    @PluginMethod
    public void cfSolve(PluginCall call) {
        String url = call.getString("url", "");
        String ua = call.getString("userAgent", "");
        if (ua == null || ua.isEmpty()) ua = android.webkit.WebSettings.getDefaultUserAgent(getContext());
        final String userAgent = ua;
        apkPool.execute(() -> {
            boolean ok;
            try {
                ok = app.lumina.apkhost.CfSolver.INSTANCE.solve(getContext(), url, userAgent, new HashMap<>(), call.getString("old", null));
            } catch (Exception e) {
                call.reject("The site's check couldn't be opened: " + e.getMessage());
                return;
            }
            JSObject r = new JSObject();
            r.put("ok", ok);
            r.put("refused", !ok && app.lumina.apkhost.CfSolver.INSTANCE.refused(url));
            r.put("later", !ok && app.lumina.apkhost.CfSolver.INSTANCE.wantsTap(url));
            r.put("userAgent", userAgent);
            String c = CookieManager.getInstance().getCookie(url);
            r.put("cookie", c == null ? "" : c);
            call.resolve(r);
        });
    }

    /** Lumina's own browser (SiteBrowser.kt). Answers once it's closed, with the site's cookies. */
    @PluginMethod
    public void browse(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !url.matches("(?i)^https?://.+")) {
            call.reject("Only web addresses (http or https) can be opened");
            return;
        }
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            try {
                app.lumina.apkhost.SiteBrowser.INSTANCE.open(act, url, () -> {
                    JSObject r = new JSObject();
                    String c = CookieManager.getInstance().getCookie(url);
                    r.put("cookie", c == null ? "" : c);
                    r.put("userAgent", android.webkit.WebSettings.getDefaultUserAgent(getContext()));
                    call.resolve(r);
                    return kotlin.Unit.INSTANCE;
                });
            } catch (Exception e) {
                call.reject("The browser couldn't be opened: " + e.getMessage());
            }
        });
    }

    /** Whether a check may be shown: while watching or reading, or for a minute after Retry. */
    @PluginMethod
    public void cfMayShow(PluginCall call) {
        if (call.getData().has("watching")) app.lumina.apkhost.CfSolver.INSTANCE.setWatching(Boolean.TRUE.equals(call.getBoolean("watching", false)));
        else app.lumina.apkhost.CfSolver.INSTANCE.allow(call.getString("host", ""));
        call.resolve();
    }

    /** YouTube's own player for other apps, out of sight and silent: pictures of a shared video (src/lib/playerScript.ts). */
    private WebView player;
    private final android.os.Handler playerClock = new android.os.Handler(android.os.Looper.getMainLooper());

    private void endPlayer() {
        playerClock.removeCallbacksAndMessages(null);
        WebView w = player;
        player = null;
        if (w == null) return;
        if (w.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) w.getParent()).removeView(w);
        w.stopLoading();
        w.destroy();
    }

    @PluginMethod
    public void playerOpen(PluginCall call) {
        String url = call.getString("url", "");
        String script = call.getString("script", "");
        if (!url.startsWith("https://www.youtube-nocookie.com/embed/")) { call.reject("Bad video link."); return; }
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            endPlayer();
            WebView w = new WebView(act);
            player = w;
            w.getSettings().setJavaScriptEnabled(true);
            w.getSettings().setDomStorageEnabled(true);
            w.getSettings().setMediaPlaybackRequiresUserGesture(false);
            w.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return request.isForMainFrame(); }
                @Override
                public void onPageStarted(WebView view, String at, android.graphics.Bitmap icon) { view.evaluateJavascript(script, null); }
                @Override
                public void onPageFinished(WebView view, String at) { view.evaluateJavascript(script, null); }
                @Override
                public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) { endPlayer(); return true; }
            });
            // Behind the app's own page: a view that isn't in the window doesn't play. It can't be seen, touched or read out.
            w.setImportantForAccessibility(android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            w.setFocusable(false);
            android.view.ViewGroup root = act.findViewById(android.R.id.content);
            root.addView(w, 0, new android.widget.FrameLayout.LayoutParams(640, 640));
            Map<String, String> h = new HashMap<>();
            h.put("Referer", call.getString("from", ""));
            w.loadUrl(url, h);
            playerClock.postDelayed(this::endPlayer, 180_000);
            call.resolve();
        });
    }

    @PluginMethod
    public void playerRun(PluginCall call) {
        String script = call.getString("script", "");
        getActivity().runOnUiThread(() -> {
            JSObject none = new JSObject();
            none.put("value", JSObject.NULL);
            if (player == null) { call.resolve(none); return; }
            player.evaluateJavascript(script, (v) -> {
                JSObject r = new JSObject();
                try {
                    Object x = new org.json.JSONTokener(v == null ? "null" : v).nextValue();
                    r.put("value", x instanceof String ? x : "");
                } catch (Exception e) {
                    r.put("value", JSObject.NULL);
                }
                call.resolve(r);
            });
        });
    }

    @PluginMethod
    public void playerClose(PluginCall call) {
        getActivity().runOnUiThread(() -> { endPlayer(); call.resolve(); });
    }

    @PluginMethod
    public void anilistLogin(PluginCall call) {
        String clientId = call.getString("clientId", "");
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            Dialog dialog = new Dialog(act, android.R.style.Theme_DeviceDefault_NoActionBar);
            WebView wv = new WebView(act);
            wv.getSettings().setJavaScriptEnabled(true);
            wv.getSettings().setDomStorageEnabled(true);
            final boolean[] done = {false};
            final Pattern p = Pattern.compile("[#&?]access_token=([^&]+)");
            final java.util.function.Consumer<String> check = (url) -> {
                if (done[0] || url == null) return;
                Matcher m = p.matcher(url);
                if (m.find()) {
                    done[0] = true;
                    JSObject r = new JSObject();
                    r.put("token", Uri.decode(m.group(1)));
                    call.resolve(r);
                    dialog.dismiss();
                }
            };
            wv.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    check.accept(request.getUrl().toString());
                    return false;
                }
                @Override
                public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) { check.accept(url); }
                @Override
                public void onPageFinished(WebView view, String url) { check.accept(url); check.accept(view.getUrl()); }
                @Override
                public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) { check.accept(url); }
                @Override
                public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                    dialog.dismiss();
                    return true;
                }
            });
            // A close button and a loading line, as the page stays empty for a while on a slow line. They lie over the
            // page, which fills the window. A first try (dark WebView background, page under a bar) turned all black on Android 15.
            float dp = act.getResources().getDisplayMetrics().density;
            android.widget.TextView close = new android.widget.TextView(act);
            close.setText("\u2715");
            close.setContentDescription("Close the login");
            close.setTextSize(20);
            close.setGravity(android.view.Gravity.CENTER);
            close.setTextColor(android.graphics.Color.WHITE);
            android.graphics.drawable.GradientDrawable round = new android.graphics.drawable.GradientDrawable();
            round.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            round.setColor(android.graphics.Color.argb(170, 34, 30, 48));
            close.setBackground(round);
            close.setOnClickListener(v -> dialog.dismiss());
            android.widget.ProgressBar progress = new android.widget.ProgressBar(act, null, android.R.attr.progressBarStyleHorizontal);
            progress.setMax(100);
            progress.setProgress(5);
            wv.setWebChromeClient(new android.webkit.WebChromeClient() {
                @Override
                public void onProgressChanged(WebView view, int p) {
                    progress.setProgress(Math.max(5, p));
                    progress.setVisibility(p >= 100 ? android.view.View.INVISIBLE : android.view.View.VISIBLE);
                }
            });
            int full = android.view.ViewGroup.LayoutParams.MATCH_PARENT;
            android.widget.FrameLayout root = new android.widget.FrameLayout(act);
            android.widget.FrameLayout over = new android.widget.FrameLayout(act);
            root.addView(wv, new android.widget.FrameLayout.LayoutParams(full, full));
            root.addView(over, new android.widget.FrameLayout.LayoutParams(full, android.view.ViewGroup.LayoutParams.WRAP_CONTENT));
            over.addView(progress, new android.widget.FrameLayout.LayoutParams(full, (int) (3 * dp)));
            android.widget.FrameLayout.LayoutParams at = new android.widget.FrameLayout.LayoutParams((int) (44 * dp), (int) (44 * dp));
            at.setMargins((int) (10 * dp), (int) (8 * dp), 0, 0);
            over.addView(close, at);
            // Only these stay clear of the status bar; the page gets the insets as before.
            androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(over, (v, i) -> {
                androidx.core.graphics.Insets s = i.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                v.setPadding(s.left, s.top, s.right, 0);
                return i;
            });
            dialog.setContentView(root);
            if (dialog.getWindow() != null) dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            dialog.setOnDismissListener(d -> {
                root.removeView(wv);
                wv.destroy();
                if (!done[0]) call.reject("Login window was closed");
            });
            dialog.show();
            wv.loadUrl("https://anilist.co/api/v2/oauth/authorize?client_id=" + Uri.encode(clientId) + "&response_type=token");
        });
    }

    private final LoopbackAuth loopback = new LoopbackAuth();

    /** System-browser login: AniList redirects to http://127.0.0.1:47561/callback, served by LoopbackAuth. */
    @PluginMethod
    public void anilistBrowserLogin(PluginCall call) {
        String clientId = call.getString("clientId", "");
        call.setKeepAlive(true);
        try {
            loopback.start((token, error) -> {
                if (token != null) {
                    JSObject r = new JSObject();
                    r.put("token", token);
                    call.resolve(r);
                } else {
                    call.reject(error);
                }
                call.setKeepAlive(false);
                getBridge().releaseCall(call);
                loopback.stop();
            });
        } catch (Exception e) {
            call.setKeepAlive(false);
            call.reject("Couldn't start the login listener on port " + LoopbackAuth.PORT + ": " + e.getMessage());
            return;
        }
        Intent i = new Intent(Intent.ACTION_VIEW,
            Uri.parse("https://anilist.co/api/v2/oauth/authorize?client_id=" + Uri.encode(clientId) + "&response_type=token"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
        } catch (android.content.ActivityNotFoundException e) {
            loopback.stop();
            call.setKeepAlive(false);
            call.reject("This phone has no browser to log in with. Use the login inside Lumina instead.");
        }
    }

    // ───────────── Keystore-backed secure storage (AniList login) ─────────────
    private static final String KEY_ALIAS = "lumina_secure";

    private static SecretKey secretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
            kg.generateKey();
        }
        return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
    }

    private SharedPreferences securePrefs() {
        return getContext().getSharedPreferences("lumina_secure", android.content.Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        String key = call.getString("key", "");
        String value = call.getString("value", "");
        try {
            if (value.isEmpty()) {
                securePrefs().edit().remove(key).apply();
            } else {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, secretKey());
                byte[] ct = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
                String packed = Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
                securePrefs().edit().putString(key, packed).apply();
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't save securely: " + e.getMessage());
        }
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        String packed = securePrefs().getString(call.getString("key", ""), null);
        JSObject r = new JSObject();
        if (packed != null) {
            try {
                String[] parts = packed.split(":");
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
                r.put("value", new String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
            } catch (Exception ignored) { /* key lost (e.g. restored to a new phone): treat as logged out */ }
        }
        call.resolve(r);
    }

    /** Saves a backup into Downloads/Lumina (Android 10+) or the app's external files folder. */
    @PluginMethod
    public void saveFile(PluginCall call) {
        String name = call.getString("name", "lumina-backup.json").replaceAll("[\\\\/:*?\"<>|]", "_");
        byte[] data = call.getString("text", "").getBytes(StandardCharsets.UTF_8);
        try {
            String where;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                v.put(MediaStore.Downloads.RELATIVE_PATH, "Download/Lumina");
                Uri uri = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new Exception("could not create the file");
                try (OutputStream out = getContext().getContentResolver().openOutputStream(uri)) { out.write(data); }
                where = "Download/Lumina/" + name;
            } else {
                File dir = new File(getContext().getExternalFilesDir(null), "backups");
                dir.mkdirs();
                File f = new File(dir, name);
                try (OutputStream out = new FileOutputStream(f)) { out.write(data); }
                where = f.getAbsolutePath();
            }
            JSObject r = new JSObject();
            r.put("path", where);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Couldn't save the file: " + e.getMessage());
        }
    }

    /** A picture Lumina drew (a recap): into Pictures/Lumina ("save"), or to the app you pick ("share"). */
    @PluginMethod
    public void keepPicture(PluginCall call) {
        String name = call.getString("name", "lumina.png").replaceAll("[\\\\/:*?\"<>|]", "_");
        boolean share = "share".equals(call.getString("how"));
        String text = call.getString("data", "");
        apkPool.execute(() -> {
            try {
                byte[] data = android.util.Base64.decode(text, android.util.Base64.DEFAULT);
                JSObject r = new JSObject();
                if (share) {
                    File dir = new File(getContext().getCacheDir(), "shared");
                    dir.mkdirs();
                    File f = new File(dir, "lumina-recap.png");
                    try (OutputStream out = new FileOutputStream(f)) { out.write(data); }
                    Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                    Intent i = new Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    i.setClipData(android.content.ClipData.newRawUri(null, uri));
                    getActivity().startActivity(Intent.createChooser(i, null).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                    r.put("path", "shared");
                } else if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                    v.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                    v.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Lumina");
                    Uri uri = getContext().getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new Exception("could not create the file");
                    try (OutputStream out = getContext().getContentResolver().openOutputStream(uri)) { out.write(data); }
                    r.put("path", "Pictures/Lumina/" + name);
                } else {
                    File dir = new File(getContext().getExternalFilesDir(null), "pictures");
                    dir.mkdirs();
                    File f = new File(dir, name);
                    try (OutputStream out = new FileOutputStream(f)) { out.write(data); }
                    r.put("path", f.getAbsolutePath());
                }
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't save the picture: " + e.getMessage());
            }
        });
    }

    /** Pictures kept on the phone: how much room they take ("usage"), throwing them away ("clear"), and the limit. */
    @PluginMethod
    public void pictures(PluginCall call) {
        String act = call.getString("act", "usage");
        apkPool.execute(() -> {
            if ("clear".equals(act)) {
                server.pictures.clear();
                getBridge().executeOnMainThread(() -> getBridge().getWebView().clearCache(true));
            } else if ("limit".equals(act)) server.pictures.coverSpace(call.getInt("mb", 150));
            JSObject r = new JSObject();
            r.put("used", server.pictures.used());
            call.resolve(r);
        });
    }

    /** The reader is open and wants the volume keys to turn pages (see MainActivity). */
    @PluginMethod
    public void setVolumeKeys(PluginCall call) {
        MainActivity.volumeKeys = Boolean.TRUE.equals(call.getBoolean("on", false))
            ? down -> {
                JSObject ev = new JSObject();
                ev.put("dir", down ? 1 : -1);
                notifyListeners("volumeKey", ev);
            }
            : null;
        call.resolve();
    }

    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            WindowInsetsControllerCompat c = WindowCompat.getInsetsController(act.getWindow(), act.getWindow().getDecorView());
            if (on) {
                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsetsCompat.Type.systemBars());
                act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                c.show(WindowInsetsCompat.Type.systemBars());
                act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void clearCookies(PluginCall call) {
        getActivity().runOnUiThread(() -> CookieManager.getInstance().removeAllCookies(v -> call.resolve()));
    }

    /**
     * Hands an episode's stream to another app (Web Video Caster, MX Player, VLC…): to cast it to a Chromecast or
     * TV, or play it there. The site's headers (Referer and the like) go along in the extras those apps read, since
     * most streams don't play without them.
     */
    @PluginMethod
    public void openVideo(PluginCall call) {
        String url = call.getString("url", "");
        if (!(url.startsWith("http://") || url.startsWith("https://"))) {
            call.reject("This stream can't be opened in another app.");
            return;
        }
        boolean hls = Boolean.TRUE.equals(call.getBoolean("hls", false));
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(Uri.parse(url), hls ? "application/x-mpegURL" : "video/*");
        i.putExtra("title", call.getString("title", "Lumina"));
        JSObject h = call.getObject("headers", new JSObject());
        java.util.ArrayList<String> pairs = new java.util.ArrayList<>();
        android.os.Bundle bundle = new android.os.Bundle();
        java.util.Iterator<String> keys = h.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            String v = h.optString(k, "");
            pairs.add(k);
            pairs.add(v);
            bundle.putString(k, v);
        }
        i.putExtra("headers", pairs.toArray(new String[0])); // MX Player, Web Video Caster
        i.putExtra("android.media.intent.extra.HTTP_HEADERS", bundle); // apps using Android's media extras
        if (h.has("Referer")) i.putExtra("referer", h.optString("Referer"));
        if (h.has("User-Agent")) i.putExtra("user-agent", h.optString("User-Agent"));
        Intent chooser = Intent.createChooser(i, "Cast or play with…").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("No app on this phone can play it. Install Web Video Caster or MX Player to cast.");
        }
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url", "");
        if (url.startsWith("http://") || url.startsWith("https://")) {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getContext().startActivity(i);
            } catch (android.content.ActivityNotFoundException e) {
                call.reject("This phone has no browser to open that with.");
                return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void setPlayerMode(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            WindowInsetsControllerCompat c = WindowCompat.getInsetsController(act.getWindow(), act.getWindow().getDecorView());
            if (on) {
                act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsetsCompat.Type.systemBars());
                act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                c.show(WindowInsetsCompat.Type.systemBars());
                act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    /**
     * The player's brightness swipe: this window's screen brightness (0.01 – 1), as video players do, so it works
     * for every video (a CSS filter is skipped when Android draws the video in hardware). Below 0: back to the
     * phone's own brightness.
     */
    @PluginMethod
    public void setBrightness(PluginCall call) {
        Double v = call.getDouble("value", -1.0);
        Activity act = getActivity();
        act.runOnUiThread(() -> {
            WindowManager.LayoutParams lp = act.getWindow().getAttributes();
            lp.screenBrightness = v == null || v < 0
                    ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                    : (float) Math.max(0.01, Math.min(1.0, v));
            act.getWindow().setAttributes(lp);
            call.resolve();
        });
    }

    /** The brightness the screen has now (0 – 1), to start the swipe from. */
    @PluginMethod
    public void getBrightness(PluginCall call) {
        Activity act = getActivity();
        float own = act.getWindow().getAttributes().screenBrightness;
        double value = own;
        if (own < 0) {
            try {
                value = android.provider.Settings.System.getInt(act.getContentResolver(), android.provider.Settings.System.SCREEN_BRIGHTNESS) / 255.0;
            } catch (Exception e) {
                value = 0.5;
            }
        }
        JSObject ret = new JSObject();
        ret.put("value", value);
        call.resolve(ret);
    }

    @PluginMethod
    public void dlStart(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(getActivity(), new String[]{Manifest.permission.POST_NOTIFICATIONS}, 4202);
            }
            JSONObject task = downloader.start(new JSONObject(call.getString("request", "{}")));
            JSObject r = new JSObject();
            r.put("task", task.toString());
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Couldn't start the download: " + e.getMessage());
        }
    }

    @PluginMethod
    public void dlCancel(PluginCall call) {
        downloader.cancel(call.getString("id", ""));
        call.resolve();
    }

    @PluginMethod
    public void dlRemove(PluginCall call) {
        downloader.remove(call.getString("id", ""));
        call.resolve();
    }

    @PluginMethod
    public void dlList(PluginCall call) {
        JSObject r = new JSObject();
        r.put("tasks", downloader.list().toString());
        call.resolve(r);
    }

    /** Room on the storage downloads go to, in bytes. */
    @PluginMethod
    public void dlSpace(PluginCall call) {
        JSObject r = new JSObject();
        r.put("free", dlRoot.getUsableSpace());
        r.put("total", dlRoot.getTotalSpace());
        call.resolve(r);
    }

    // ───────────── App updates ─────────────
    @PluginMethod
    public void updateDownload(PluginCall call) {
        String url = call.getString("url", "");
        String sha = call.getString("sha256", "");
        File dest = new File(new File(getContext().getCacheDir(), "updates"), "Lumina-update.apk");
        new Thread(() -> {
            try {
                AppUpdater.download(url, sha, dest, (received, total) -> {
                    JSObject p = new JSObject();
                    p.put("received", received);
                    p.put("total", total);
                    notifyListeners("updateProgress", p);
                });
                JSObject r = new JSObject();
                r.put("path", dest.getAbsolutePath());
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Download failed.");
            }
        }, "lumina-update").start();
    }

    /** The app ID of Lumina 1.0.5 and older. */
    private static final String OLD_APP = "app.lumina.player";

    /** The old Lumina next to this one: its version ("" when it's gone), opening it, or Android's uninstall question for it. */
    @PluginMethod
    public void oldApp(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        String version = "";
        // Never offer to uninstall this app itself.
        if (!OLD_APP.equals(getContext().getPackageName())) {
            try {
                version = String.valueOf(pm.getPackageInfo(OLD_APP, 0).versionName);
            } catch (PackageManager.NameNotFoundException e) {
                /* not installed */
            }
        }
        String act = call.getString("act", "version");
        if (!"version".equals(act)) {
            Intent i = version.isEmpty() ? null
                : "open".equals(act) ? pm.getLaunchIntentForPackage(OLD_APP)
                : "uninstall".equals(act) ? new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + OLD_APP)) : null;
            if (i == null) {
                call.reject("The old Lumina isn't installed any more.");
                return;
            }
            try {
                getContext().startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (android.content.ActivityNotFoundException e) {
                call.reject("Your phone didn't open it. You can do this from its app list instead.");
                return;
            }
        }
        JSObject r = new JSObject();
        r.put("version", version);
        call.resolve(r);
    }

    @PluginMethod
    public void updateInstall(PluginCall call) {
        File f = new File(call.getString("path", ""));
        File dir = new File(getContext().getCacheDir(), "updates");
        if (!f.exists() || !dir.getAbsolutePath().equals(f.getParentFile().getAbsolutePath())) {
            call.reject("Update file not found.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(s);
            call.reject("Allow Lumina to install updates in the screen that just opened, then come back and tap Update now again.");
            return;
        }
        // Android only says "App not installed" in these two cases: say what's wrong, and what to do.
        PackageManager pm = getContext().getPackageManager();
        String own = getContext().getPackageName();
        android.content.pm.PackageInfo next = pm.getPackageArchiveInfo(f.getAbsolutePath(), PackageManager.GET_SIGNATURES);
        if (next == null || !own.equals(next.packageName)) {
            f.delete();
            call.reject("The update didn't arrive whole. Download it again.");
            return;
        }
        try {
            android.content.pm.Signature[] a = next.signatures;
            android.content.pm.Signature[] b = pm.getPackageInfo(own, PackageManager.GET_SIGNATURES).signatures;
            if (a != null && b != null && a.length > 0 && b.length > 0 && !a[0].equals(b[0])) {
                // Never a reason to uninstall: releases are checked for the right key (scripts/apk-check.mjs), so this file is wrong, not the app.
                f.delete();
                call.reject("This file isn't a proper Lumina update (it's signed with another key), so it was deleted. Your Lumina is fine: keep it, don't uninstall it, and check for updates again later.");
                return;
            }
        } catch (PackageManager.NameNotFoundException ignored) {
            // That's this app: always there.
        }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
        Intent i = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /** The titles to look for new episodes/chapters in the background (see NewEpisodesWorker), from the app. */
    @PluginMethod
    public void setWatchList(PluginCall call) {
        String list = call.getString("list", "[]");
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", true)) && list.length() > 2;
        getContext().getSharedPreferences(NewEpisodesWorker.PREFS, android.content.Context.MODE_PRIVATE).edit().putString("list", list).apply();
        try {
            NewEpisodesWorker.schedule(getContext(), on);
        } catch (Exception e) {
            call.reject("Couldn't schedule the check: " + e.getMessage());
            return;
        }
        // Android 13+: notifications need the user's OK; asked once, when there is something to follow.
        if (on && Build.VERSION.SDK_INT >= 33 && Boolean.TRUE.equals(call.getBoolean("ask", false))
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            && getActivity() != null) {
            ActivityCompat.requestPermissions(getActivity(), new String[]{Manifest.permission.POST_NOTIFICATIONS}, 4203);
        }
        call.resolve();
    }

    /** "Remind me" while the app is closed (see ReminderWorker). Resolves whether notifications can be shown at all. */
    @PluginMethod
    public void setReminders(PluginCall call) {
        android.content.Context ctx = getContext().getApplicationContext();
        ctx.getSharedPreferences(ReminderWorker.PREFS, android.content.Context.MODE_PRIVATE).edit().putString("list", call.getString("list", "[]")).apply();
        try {
            ReminderWorker.schedule(ctx);
        } catch (Exception e) {
            call.reject("Couldn't schedule the reminders: " + e.getMessage());
            return;
        }
        boolean allowed = androidx.core.app.NotificationManagerCompat.from(ctx).areNotificationsEnabled();
        if (!allowed && Build.VERSION.SDK_INT >= 33 && Boolean.TRUE.equals(call.getBoolean("ask", false)) && getActivity() != null
            && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(getActivity(), new String[]{Manifest.permission.POST_NOTIFICATIONS}, 4204);
        }
        JSObject r = new JSObject();
        r.put("allowed", allowed);
        call.resolve(r);
    }

    /** What was said while the app was closed, once ("id:out", "id:12"), so it isn't said again. */
    @PluginMethod
    public void takeReminded(PluginCall call) {
        android.content.SharedPreferences p = getContext().getSharedPreferences(ReminderWorker.PREFS, android.content.Context.MODE_PRIVATE);
        JSObject r = new JSObject();
        r.put("said", p.getString("said", "[]"));
        p.edit().remove("said").apply();
        call.resolve(r);
    }

    /** Device sync in the background: sealed snapshots to leave on the relays, and what to fetch (see SyncWorker). */
    @PluginMethod
    public void setSyncJob(PluginCall call) {
        try {
            SyncWorker.setJob(getContext().getApplicationContext(), call.getString("job", "{}"));
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't schedule background sync: " + e.getMessage());
        }
    }

    @PluginMethod
    public void takeSynced(PluginCall call) {
        JSObject r = new JSObject();
        r.put("list", SyncWorker.take(getContext().getApplicationContext()));
        call.resolve(r);
    }

    /** Whether battery saving leaves Lumina's background sync alone; with `ask`, Android's own question for it first. */
    @PluginMethod
    public void syncPower(PluginCall call) {
        android.os.PowerManager pm = (android.os.PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
        String own = getContext().getPackageName();
        boolean free = pm == null || pm.isIgnoringBatteryOptimizations(own);
        if (!free && Boolean.TRUE.equals(call.getBoolean("ask", false))) {
            try {
                getContext().startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + own)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (android.content.ActivityNotFoundException e) {
                try {
                    // Some phones leave that question out: their list of apps has the same switch.
                    getContext().startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (android.content.ActivityNotFoundException e2) {
                    call.reject("Your phone didn't open it. Look for Lumina under Battery in Android's settings and choose Unrestricted.");
                    return;
                }
            }
        }
        JSObject r = new JSObject();
        r.put("free", free);
        call.resolve(r);
    }

    /** A page a notification asked to open, once. */
    @PluginMethod
    public void takeOpen(PluginCall call) {
        JSObject r = new JSObject();
        String open = MainActivity.pendingOpen;
        MainActivity.pendingOpen = null;
        r.put("open", open == null ? "" : open);
        call.resolve(r);
    }

    /** Something was shared while Lumina is open: coming back to the front isn't always seen by the page, or comes too early. */
    static void shared() {
        LuminaNativePlugin now = current;
        if (now != null) now.notifyListeners("shared", new JSObject());
    }

    /** What another app shared, once: text, and a picture made small enough to send. */
    @PluginMethod
    public void takeShare(PluginCall call) {
        JSObject r = new JSObject();
        String text = MainActivity.sharedText;
        android.net.Uri image = MainActivity.sharedImage;
        MainActivity.sharedText = null;
        MainActivity.sharedImage = null;
        android.net.Uri video = MainActivity.sharedVideo;
        MainActivity.sharedVideo = null;
        if (text != null) r.put("text", text);
        if (image != null) {
            try {
                r.put("image", smallJpeg(image));
            } catch (Exception | OutOfMemoryError e) {
                r.put("error", true);
            }
        }
        if (video != null) {
            try {
                r.put("video", copyVideo(video));
            } catch (Exception e) {
                r.put("error", true);
            }
        }
        call.resolve(r);
    }

    /** The page can't read another app's file: a copy it can, replaced by the next one. */
    private String copyVideo(android.net.Uri uri) throws java.io.IOException {
        File dir = new File(getContext().getCacheDir(), "shared");
        dir.mkdirs();
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        File to = new File(dir, "video-" + System.currentTimeMillis() + ".mp4");
        long left = 400L * 1024 * 1024;
        try (java.io.InputStream in = getContext().getContentResolver().openInputStream(uri); java.io.OutputStream out = new java.io.FileOutputStream(to)) {
            if (in == null) throw new java.io.IOException("No file");
            byte[] b = new byte[256 * 1024];
            for (int n; (n = in.read(b)) > 0; ) {
                if ((left -= n) < 0) throw new java.io.IOException("Too big");
                out.write(b, 0, n);
            }
        } catch (java.io.IOException | RuntimeException e) {
            to.delete();
            throw e;
        }
        return to.getAbsolutePath();
    }

    private String smallJpeg(android.net.Uri uri) throws java.io.IOException {
        android.content.ContentResolver from = getContext().getContentResolver();
        android.graphics.BitmapFactory.Options o = new android.graphics.BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        try (java.io.InputStream in = from.openInputStream(uri)) {
            android.graphics.BitmapFactory.decodeStream(in, null, o);
        }
        int longest = Math.max(o.outWidth, o.outHeight);
        if (longest <= 0) throw new java.io.IOException("Not a picture");
        o.inJustDecodeBounds = false;
        o.inSampleSize = 1;
        while (longest / (o.inSampleSize * 2) >= 900) o.inSampleSize *= 2;
        android.graphics.Bitmap b;
        try (java.io.InputStream in = from.openInputStream(uri)) {
            b = android.graphics.BitmapFactory.decodeStream(in, null, o);
        }
        if (b == null) throw new java.io.IOException("Not a picture");
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        b.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, out);
        b.recycle();
        return "data:image/jpeg;base64," + android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP);
    }
}
