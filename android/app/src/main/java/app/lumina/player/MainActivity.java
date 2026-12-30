package app.lumina.player;

import android.content.Intent;
import android.net.Uri;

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
        volumeKeys = null; // of the page before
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
                if (inFront) recreate();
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

    /** Lumina is on screen (the background new-episode check stays quiet then: the app checks itself). */
    static volatile boolean inFront = false;
    /** A page a notification asked to open ("updates"), until the app takes it. */
    static volatile String pendingOpen = null;
    /** Text and link, or a picture, another app shared, until the app takes it. */
    static volatile String sharedText = null;
    static volatile Uri sharedImage = null;
    static volatile Uri sharedVideo = null;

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
        if (i == null || !Intent.ACTION_SEND.equals(i.getAction())) return;
        // Reopened from the recent apps list: that share was dealt with before.
        if ((i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) {
            Object stream = i.getExtras() == null ? null : i.getExtras().get(Intent.EXTRA_STREAM);
            String type = i.getType() == null ? "" : i.getType();
            CharSequence text = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
            String subject = i.getStringExtra(Intent.EXTRA_SUBJECT);
            String said = (subject == null ? "" : subject + "\n") + (text == null ? "" : text);
            sharedText = said.trim().isEmpty() ? null : said.substring(0, Math.min(said.length(), 5000));
            // Only what the other app hands over itself, never a path into Lumina's own files.
            Uri file = stream instanceof Uri && "content".equals(((Uri) stream).getScheme()) && !String.valueOf(((Uri) stream).getAuthority()).startsWith("app.lumina") ? (Uri) stream : null;
            sharedImage = type.startsWith("image/") ? file : null;
            sharedVideo = type.startsWith("video/") ? file : null;
        }
        // The screen can be made anew with the same intent: it must not share again.
        i.setAction(Intent.ACTION_MAIN);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeOpen(intent);
        if (sharedText != null || sharedImage != null || sharedVideo != null) LuminaNativePlugin.shared();
    }

    @Override
    public void onResume() {
        super.onResume();
        inFront = true;
        if (pageGone) getWindow().getDecorView().post(this::recreate);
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
