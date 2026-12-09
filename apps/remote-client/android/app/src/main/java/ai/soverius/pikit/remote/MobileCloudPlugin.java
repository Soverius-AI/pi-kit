package ai.soverius.pikit.remote;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "MobileCloud")
public final class MobileCloudPlugin extends Plugin {
    private static final String KEY_ALIAS = "pi-kit.cloud.session";
    private static final int NONCE_SIZE = 12;
    private static final int TAG_SIZE = 16;
    private static final int MAX_FILE_LENGTH = 20_000_000;

    @PluginMethod
    public void supportsPush(PluginCall call) {
        int appId = getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName());
        call.resolve(new JSObject().put("supported", appId != 0));
    }

    @PluginMethod
    public void setNativeTexts(PluginCall call) {
        NativeTexts.store(getContext(), call);
        call.resolve();
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        String address = call.getString("url");
        Uri url = address == null ? null : Uri.parse(address);
        if (url == null || !"https".equals(url.getScheme()) || !"/api/remote/auth/mobile/login".equals(url.getPath())) {
            call.reject("Invalid work sign-in address.", "sign-in.address-invalid");
            return;
        }
        getActivity().runOnUiThread(() -> ((MainActivity) getActivity()).openWorkSignIn(url, call));
    }

    @PluginMethod
    public void load(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> activity.appLock().whenUnlocked(() -> loadSession(call)));
    }

    private void loadSession(PluginCall call) {
        try {
            ByteBuffer data = ByteBuffer.wrap(sessionFile().readFully());
            if (data.remaining() < NONCE_SIZE + TAG_SIZE) {
                call.reject("The saved Cloud session is damaged.", "session.corrupt");
                return;
            }
            byte[] nonce = new byte[NONCE_SIZE];
            data.get(nonce);
            byte[] encrypted = new byte[data.remaining()];
            data.get(encrypted);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, storageKey(), new GCMParameterSpec(TAG_SIZE * 8, nonce));
            call.resolve(new JSObject().put("value", new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8)));
        } catch (FileNotFoundException empty) {
            call.resolve();
        } catch (AEADBadTagException damaged) {
            call.reject("The saved Cloud session is damaged.", "session.corrupt");
        } catch (Exception error) {
            call.reject("Could not read the saved Cloud session.", "session.not-read");
        }
    }

    @PluginMethod
    public void save(PluginCall call) {
        String value = call.getString("value");
        if (value == null || value.getBytes(StandardCharsets.UTF_8).length > 4096) {
            call.reject("Invalid Cloud session.", "session.invalid");
            return;
        }
        AtomicFile file = sessionFile();
        FileOutputStream output = null;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, storageKey());
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            output = file.startWrite();
            output.write(cipher.getIV());
            output.write(encrypted);
            file.finishWrite(output);
            call.resolve();
        } catch (Exception error) {
            if (output != null) file.failWrite(output);
            call.reject("Could not save the Cloud session.", "session.not-saved");
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        AtomicFile file = sessionFile();
        file.delete();
        if (file.getBaseFile().exists()) call.reject("Could not remove the saved Cloud session.", "session.not-removed");
        else call.resolve();
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String name = call.getString("name");
        String type = call.getString("type");
        String data = call.getString("data");
        if (name == null || name.isEmpty() || name.length() > 200 || name.contains("/") ||
            type == null || type.isEmpty() || data == null || data.length() > MAX_FILE_LENGTH) {
            call.reject("Invalid file.", "file.invalid");
            return;
        }
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(type)
            .putExtra(Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(call, picker, "fileChosen");
        } catch (ActivityNotFoundException error) {
            bridge.releaseCall(call);
            call.reject("Could not save the file.", "file.not-saved");
        }
    }

    @ActivityCallback
    private void fileChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        bridge.releaseCall(call);
        Uri target = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || target == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        try (OutputStream output = getContext().getContentResolver().openOutputStream(target)) {
            output.write(Base64.decode(call.getString("data"), Base64.DEFAULT));
            call.resolve(new JSObject().put("saved", true));
        } catch (Exception error) {
            call.reject("Could not save the file.", "file.not-saved");
        }
    }

    private AtomicFile sessionFile() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "cloud-session"));
    }

    private SecretKey storageKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.getKey(KEY_ALIAS, null) instanceof SecretKey existing) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
        return generator.generateKey();
    }
}
