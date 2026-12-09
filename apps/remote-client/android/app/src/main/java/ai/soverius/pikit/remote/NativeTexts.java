package ai.soverius.pikit.remote;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.PluginCall;
import java.util.HashMap;
import java.util.Map;

final class NativeTexts {
    private static final String PREFERENCES = "pi-kit.native-texts";
    private static final int MAX_LENGTH = 200;
    private static final Map<Integer, String> KEYS = new HashMap<>();

    static {
        KEYS.put(R.string.app_lock_title, "appLockTitle");
        KEYS.put(R.string.app_lock_unlock, "appLockUnlock");
        KEYS.put(R.string.app_lock_prompt, "appLockPrompt");
        KEYS.put(R.string.app_lock_enable, "appLockEnable");
        KEYS.put(R.string.app_lock_disable, "appLockDisable");
        KEYS.put(R.string.app_lock_try_again, "appLockTryAgain");
        KEYS.put(R.string.workbench_close, "workbenchClose");
        KEYS.put(R.string.workbench_loading, "workbenchLoading");
        KEYS.put(R.string.workbench_error_title, "workbenchErrorTitle");
        KEYS.put(R.string.workbench_error_message, "workbenchErrorMessage");
        KEYS.put(R.string.workbench_error_certificate, "workbenchErrorCertificate");
        KEYS.put(R.string.workbench_back, "workbenchBack");
    }

    private NativeTexts() {}

    static String text(Context context, int resource) {
        String key = KEYS.get(resource);
        String stored = key == null ? null : preferences(context).getString(key, null);
        return stored == null ? context.getString(resource) : stored;
    }

    static void store(Context context, PluginCall call) {
        SharedPreferences.Editor editor = preferences(context).edit();
        for (String key : KEYS.values()) {
            String value = call.getString(key);
            if (value != null && !value.isEmpty() && value.length() <= MAX_LENGTH) editor.putString(key, value);
        }
        editor.apply();
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }
}
