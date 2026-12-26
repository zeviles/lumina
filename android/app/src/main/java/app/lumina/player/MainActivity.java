package app.lumina.player;

import android.content.Intent;

import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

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
    }

    /** Left the app or locked the screen: the system finishes syncing on its own. */
    @Override
    public void onStop() {
        super.onStop();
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
