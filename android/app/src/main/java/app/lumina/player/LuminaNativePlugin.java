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
import java.io.File;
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

    @Override
    public void load() {
        File base = getContext().getExternalFilesDir(null);
        if (base == null) base = getContext().getFilesDir();
        File dlRoot = new File(base, "downloads");
        dlRoot.mkdirs();
        server = new MediaServer(dlRoot);
        downloader = new Downloader(getContext(), dlRoot, task -> {
            JSObject ev = new JSObject();
            ev.put("task", task.toString());
            notifyListeners("dlUpdate", ev);
        });
    }

    @PluginMethod
    public void startServer(PluginCall call) {
        try {
            JSObject r = new JSObject();
            r.put("port", server.start());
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
            });
            dialog.setContentView(wv);
            dialog.setOnDismissListener(d -> {
                wv.destroy();
                if (!done[0]) call.reject("Login window was closed");
            });
            dialog.show();
            wv.loadUrl("https://anilist.co/api/v2/oauth/authorize?client_id=" + Uri.encode(clientId) + "&response_type=token");
        });
    }

    @PluginMethod
    public void clearCookies(PluginCall call) {
        getActivity().runOnUiThread(() -> CookieManager.getInstance().removeAllCookies(v -> call.resolve()));
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url", "");
        if (url.startsWith("http://") || url.startsWith("https://")) {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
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
}
