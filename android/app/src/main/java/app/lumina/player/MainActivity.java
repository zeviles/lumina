package app.lumina.player;

import android.os.Bundle;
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
    }
}
