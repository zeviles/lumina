package app.lumina.player;

import android.content.Intent;

import android.os.Bundle;
import android.view.KeyEvent;
import android.os.SystemClock;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LuminaNativePlugin.class);
        super.onCreate(savedInstanceState);
        // The phone's font size setting would otherwise stretch every label past the layout it was made for
        // (text running out of buttons and cards). Lumina has its own Interface size setting instead.
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) wv.getSettings().setTextZoom(100);
        takeOpen(getIntent());
        if (getBridge() != null) getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // Right after starting: starting again would only go round in circles.
                if (SystemClock.elapsedRealtime() - started < 10_000) return false;
                pageGone = true;
                if (inFront) startAgain();
                return true;
            }
        });
    }

    private final long started = SystemClock.elapsedRealtime();
    /**
     * Android took away the page's own process (short of memory, mostly while another app is in front). Left alone, that
     * closes the whole app with it, running downloads too. Now those go on, and Lumina opens afresh when you come back.
     */
    private boolean pageGone = false;

    private void startAgain() {
        StoreFiles.get(this).flush(1500);
        startActivity(Intent.makeRestartActivityTask(getComponentName()));
        Runtime.getRuntime().exit(0);
    }

    /** Lumina is on screen (the background new-episode check stays quiet then: the app checks itself). */
    static volatile boolean inFront = false;
    /** A page a notification asked to open ("updates"), until the app takes it. */
    static volatile String pendingOpen = null;

    interface VolumeKeys {
        void press(boolean down);
    }
    /** Set while the reader turns pages with the volume keys. */
    static volatile VolumeKeys volumeKeys = null;

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        VolumeKeys keys = volumeKeys;
        int code = e.getKeyCode();
        if (keys != null && (code == KeyEvent.KEYCODE_VOLUME_DOWN || code == KeyEvent.KEYCODE_VOLUME_UP)) {
            // One page per press, however long it's held.
            if (e.getAction() == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) keys.press(code == KeyEvent.KEYCODE_VOLUME_DOWN);
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    private static void takeOpen(Intent i) {
        if (i != null && i.hasExtra("lumina.open")) {
            pendingOpen = i.getStringExtra("lumina.open");
            i.removeExtra("lumina.open");
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeOpen(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        inFront = true;
        if (pageGone) startAgain();
    }

    /** Left the app or locked the screen: the system finishes syncing on its own. */
    @Override
    public void onStop() {
        super.onStop();
        StoreFiles.get(this).flush(800);
        try {
            SyncWorker.now(getApplicationContext());
        } catch (Exception ignored) {
            /* the regular check still runs */
        }
    }

    @Override
    public void onPause() {
        inFront = false;
        super.onPause();
    }
}
