package ai.soverius.pikit.remote;

import android.app.Dialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.TextView;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.ArrayList;
import java.util.List;

final class AppLock {
    private static final String PREFERENCE = "pi-kit.app-lock.enabled";
    private final MainActivity activity;
    private final List<Runnable> waiting = new ArrayList<>();
    private SharedPreferences preferences;
    private boolean enabled;
    private boolean locked;
    private boolean resumed;
    private boolean destroyed;
    private Dialog cover;
    private Window workbench;
    private BiometricPrompt prompt;

    AppLock(MainActivity activity) {
        this.activity = activity;
    }

    void initialize() {
        preferences = activity.getPreferences(Context.MODE_PRIVATE);
        enabled = preferences.getBoolean(PREFERENCE, false);
        locked = enabled;
        protectWindows();
    }

    void resumed() {
        resumed = true;
        updateCover();
        releaseWaiting();
    }

    void paused() {
        resumed = false;
    }

    void backgrounded() {
        if (enabled) locked = true;
        protectWindows();
    }

    void destroyed() {
        destroyed = true;
        if (prompt != null) prompt.cancelAuthentication();
        if (cover != null) cover.dismiss();
        waiting.clear();
    }

    void setWorkbenchWindow(Window window) {
        workbench = window;
        protectWindows();
    }

    void whenUnlocked(Runnable work) {
        if (!enabled || (resumed && !locked)) {
            work.run();
        } else {
            waiting.add(work);
        }
    }

    JSObject settings() {
        return new JSObject().put("enabled", enabled).put("available", biometricsAvailable()).put("method", "Biometrics");
    }

    void changeEnabled(boolean requested, PluginCall call) {
        if (enabled == requested) {
            call.resolve(settings());
            return;
        }
        if (locked || !resumed || prompt != null) {
            call.reject("Unlock pi-kit before changing App lock.", "app-lock.locked");
            return;
        }
        if (requested && !biometricsAvailable()) {
            call.reject("Set up biometrics in Settings first.", "app-lock.biometrics-missing");
            return;
        }
        int title = requested ? R.string.app_lock_enable : R.string.app_lock_disable;
        authenticate(title, result -> {
            if (result == Result.SUCCESS) {
                if (!preferences.edit().putBoolean(PREFERENCE, requested).commit()) {
                    call.reject("Could not save your App lock setting.", "app-lock.not-saved");
                    return;
                }
                enabled = requested;
                locked = false;
                updateCover();
                releaseWaiting();
            }
            if (result == Result.FAILED) call.reject("Could not verify your device unlock.", "app-lock.not-verified");
            else call.resolve(settings());
        });
    }

    private boolean biometricsAvailable() {
        return BiometricManager.from(activity).canAuthenticate(biometricStrength()) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    private int biometricStrength() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? BiometricManager.Authenticators.BIOMETRIC_STRONG : BiometricManager.Authenticators.BIOMETRIC_WEAK;
    }

    private void unlock() {
        if (!locked || !resumed || prompt != null) return;
        Button button = cover.findViewById(R.id.app_lock_unlock);
        TextView message = cover.findViewById(R.id.app_lock_message);
        button.setEnabled(false);
        message.setText("");
        authenticate(R.string.app_lock_prompt, result -> {
            button.setEnabled(true);
            if (result == Result.SUCCESS) {
                locked = false;
                updateCover();
                releaseWaiting();
            } else if (result == Result.FAILED) {
                message.setText(NativeTexts.text(activity, R.string.app_lock_try_again));
            }
        });
    }

    private enum Result { SUCCESS, CANCELLED, FAILED }
    private interface Completion { void finish(Result result); }

    private void authenticate(int title, Completion completion) {
        int authenticators = biometricStrength() | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
        if (BiometricManager.from(activity).canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            completion.finish(Result.FAILED);
            return;
        }
        prompt = new BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                finish(Result.SUCCESS);
            }

            @Override
            public void onAuthenticationError(int code, CharSequence error) {
                boolean cancelled = code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_CANCELED
                    || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON;
                finish(cancelled ? Result.CANCELLED : Result.FAILED);
            }

            private void finish(Result result) {
                prompt = null;
                if (!destroyed) completion.finish(result);
            }
        });
        prompt.authenticate(new BiometricPrompt.PromptInfo.Builder()
            .setTitle(NativeTexts.text(activity, title))
            .setAllowedAuthenticators(authenticators)
            .build());
    }

    private void releaseWaiting() {
        if (enabled && (!resumed || locked)) return;
        List<Runnable> actions = new ArrayList<>(waiting);
        waiting.clear();
        actions.forEach(this::whenUnlocked);
    }

    private void updateCover() {
        if (locked && resumed && cover == null && !activity.isFinishing()) {
            cover = new Dialog(activity, android.R.style.Theme_Material_NoActionBar);
            cover.setCancelable(false);
            cover.setContentView(R.layout.mobile_app_lock);
            TextView title = cover.findViewById(R.id.app_lock_title);
            title.setText(NativeTexts.text(activity, R.string.app_lock_title));
            Button button = cover.findViewById(R.id.app_lock_unlock);
            button.setText(NativeTexts.text(activity, R.string.app_lock_unlock));
            button.setOnClickListener(view -> unlock());
            Window window = cover.getWindow();
            if (window != null) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            cover.show();
            if (window != null) window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        } else if (!locked && cover != null) {
            cover.dismiss();
            cover = null;
        }
        protectWindows();
    }

    private void protectWindows() {
        // Older Android versions need secure windows to keep app content out of Recents.
        boolean secure = enabled && (locked || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.setRecentsScreenshotEnabled(!enabled);
        }
        setSecure(activity.getWindow(), secure);
        setSecure(workbench, secure);
    }

    private void setSecure(Window window, boolean secure) {
        if (window == null) return;
        if (secure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }
}
