package ai.soverius.pikit.remote;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.browser.auth.AuthTabIntent;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

public class MainActivity extends BridgeActivity {
    private static final String CALLBACK_SCHEME = "ai.soverius.pikit.remote";
    private final AppLock appLock = new AppLock(this);
    private PluginCall signIn;
    private String expectedState;
    private final ActivityResultLauncher<Intent> authentication = AuthTabIntent.registerActivityResultLauncher(
        this, result -> {
            if (result.resultCode == AuthTabIntent.RESULT_OK && result.resultUri != null) {
                if (!acceptWorkSignIn(result.resultUri)) failWorkSignIn("Could not finish work sign-in.", "sign-in.not-finished");
            } else {
                // In Custom Tabs, the deep-link intent can arrive just after the browser reports closing.
                PluginCall closing = signIn;
                getWindow().getDecorView().postDelayed(() -> {
                    if (signIn == closing) finishWorkSignIn(null);
                }, 400);
            }
        }
    );

    @Override
    public void onCreate(Bundle state) {
        SplashScreen.installSplashScreen(this);
        appLock.initialize();
        registerPlugin(AppLockPlugin.class);
        registerPlugin(MobileCloudPlugin.class);
        registerPlugin(DirectRemotePlugin.class);
        super.onCreate(state);
        SystemBarStyle dark = SystemBarStyle.dark(Color.TRANSPARENT);
        EdgeToEdge.enable(this, dark, dark);
    }

    AppLock appLock() {
        return appLock;
    }

    @Override
    public void onResume() {
        super.onResume();
        appLock.resumed();
    }

    @Override
    public void onPause() {
        appLock.paused();
        super.onPause();
    }

    @Override
    public void onStop() {
        appLock.backgrounded();
        super.onStop();
    }

    @Override
    public void onDestroy() {
        appLock.destroyed();
        super.onDestroy();
    }

    void openWorkSignIn(Uri url, PluginCall call) {
        if (signIn != null) {
            call.reject("Work sign-in is already open.", "sign-in.already-open");
            return;
        }
        signIn = call;
        expectedState = url.getQueryParameter("state");
        try {
            new AuthTabIntent.Builder().build().launch(authentication, url, CALLBACK_SCHEME);
        } catch (RuntimeException error) {
            failWorkSignIn("Could not open work sign-in.", "sign-in.not-opened");
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null) acceptWorkSignIn(intent.getData());
    }

    private boolean acceptWorkSignIn(Uri callback) {
        if (signIn == null || callback == null || !CALLBACK_SCHEME.equals(callback.getScheme()) ||
            !"/auth".equals(callback.getPath()) || callback.getHost() != null || expectedState == null ||
            !expectedState.equals(callback.getQueryParameter("state"))) return false;
        finishWorkSignIn(callback);
        return true;
    }

    private void finishWorkSignIn(Uri callback) {
        PluginCall call = signIn;
        signIn = null;
        expectedState = null;
        if (call == null) return;
        if (callback == null) call.resolve();
        else call.resolve(new JSObject().put("callback", callback.toString()));
    }

    private void failWorkSignIn(String message, String code) {
        PluginCall call = signIn;
        signIn = null;
        expectedState = null;
        if (call != null) call.reject(message, code);
    }
}
