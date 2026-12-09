package ai.soverius.pikit.remote;

import android.app.Dialog;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

/** Shows the computer's existing phone workbench in a WebView without Capacitor plugins. */
@CapacitorPlugin(name = "DirectRemote")
public final class DirectRemotePlugin extends Plugin {
    private static final Pattern HOST = Pattern.compile(
        "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.ts\\.net"
    );
    private static final int BACKGROUND = Color.rgb(20, 20, 20);
    private static final int ACCENT = Color.rgb(233, 180, 76);
    private Dialog active;

    @PluginMethod
    public void open(PluginCall call) {
        String address = call.getString("url");
        Uri url = address == null ? null : Uri.parse(address);
        if (!pairingAddress(url)) {
            call.reject("Invalid pairing link.", "direct.address-invalid");
            return;
        }
        openWhenUnlocked(url, null, call);
    }

    @PluginMethod
    public void openCloud(PluginCall call) {
        String address = call.getString("url");
        String ticket = call.getString("token");
        Uri url = address == null ? null : Uri.parse(address);
        if (url == null || !"https".equals(url.getScheme()) || url.getHost() == null ||
            url.getUserInfo() != null || url.getEncodedFragment() != null ||
            url.getEncodedPath() == null || !url.getEncodedPath().matches("/workbench/[a-f0-9-]{36}") ||
            ticket == null || !ticket.matches("[A-Za-z0-9_-]{43}")) {
            call.reject("Invalid Cloud workbench address.", "workbench.address-invalid");
            return;
        }
        openWhenUnlocked(url, ticket, call);
    }

    @PluginMethod
    public void closeWorkbench(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (active != null) active.dismiss();
            call.resolve();
        });
    }

    private static boolean pairingAddress(Uri url) {
        if (url == null || !"https".equals(url.getScheme()) || url.getHost() == null ||
            !HOST.matcher(url.getHost()).matches() || url.getUserInfo() != null ||
            url.getEncodedQuery() != null || url.getPort() == 0 || url.getPort() > 65535) return false;
        String path = url.getEncodedPath();
        String code = url.getEncodedFragment();
        return ("/".equals(path) || "/phone".equals(path)) &&
            (code == null || ("/phone".equals(path) && code.matches("[A-Z2-7]{12}")));
    }

    private static int effectivePort(Uri url) {
        return url.getPort() < 0 ? 443 : url.getPort();
    }

    private void openWhenUnlocked(Uri origin, String ticket, PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> activity.appLock().whenUnlocked(() -> show(origin, ticket, call)));
    }

    private void show(Uri origin, String ticket, PluginCall call) {
        if (active != null || getActivity().isFinishing()) {
            call.reject("A workbench is already open.", "workbench.already-open");
            return;
        }
        MainActivity activity = (MainActivity) getActivity();
        Dialog dialog = new Dialog(activity, android.R.style.Theme_Material_NoActionBar);
        Context context = dialog.getContext();
        float density = context.getResources().getDisplayMetrics().density;
        int touchSize = Math.round(48 * density);
        WebView view = new WebView(context);
        view.setBackgroundColor(BACKGROUND);
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        LinearLayout status = new LinearLayout(context);
        status.setOrientation(LinearLayout.VERTICAL);
        status.setGravity(Gravity.CENTER);
        status.setBackgroundColor(BACKGROUND);
        status.setClickable(true);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        int padding = Math.round(24 * density);
        status.setPadding(padding, padding, padding, padding);
        ProgressBar progress = new ProgressBar(context);
        progress.setIndeterminateTintList(ColorStateList.valueOf(ACCENT));
        progress.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        status.addView(progress);
        TextView title = new TextView(context);
        title.setGravity(Gravity.CENTER);
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        title.setText(NativeTexts.text(context, R.string.workbench_loading));
        ViewCompat.setAccessibilityHeading(title, true);
        LinearLayout.LayoutParams titleSpacing = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleSpacing.topMargin = Math.round(16 * density);
        status.addView(title, titleSpacing);
        TextView message = new TextView(context);
        message.setGravity(Gravity.CENTER);
        message.setTextColor(Color.rgb(182, 172, 156));
        message.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        message.setText(NativeTexts.text(context, R.string.workbench_error_message));
        message.setVisibility(View.GONE);
        LinearLayout.LayoutParams messageSpacing = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        messageSpacing.topMargin = Math.round(12 * density);
        status.addView(message, messageSpacing);
        Button back = new Button(context);
        back.setText(NativeTexts.text(context, R.string.workbench_back));
        back.setAllCaps(false);
        back.setTextColor(Color.BLACK);
        back.setBackgroundTintList(ColorStateList.valueOf(ACCENT));
        back.setMinHeight(touchSize);
        back.setMinimumHeight(touchSize);
        int buttonPadding = Math.round(28 * density);
        back.setPaddingRelative(buttonPadding, back.getPaddingTop(), buttonPadding, back.getPaddingBottom());
        back.setVisibility(View.GONE);
        back.setOnClickListener(v -> dialog.dismiss());
        LinearLayout.LayoutParams backSpacing = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        backSpacing.topMargin = Math.round(16 * density);
        status.addView(back, backSpacing);

        view.setWebViewClient(new WebViewClient() {
            private Uri page = origin;
            private boolean failed;

            @Override
            public boolean shouldOverrideUrlLoading(WebView unused, WebResourceRequest request) {
                Uri target = request.getUrl();
                if (!request.isForMainFrame()) return false;
                boolean allowed = "https".equals(target.getScheme()) &&
                    Objects.equals(origin.getHost(), target.getHost()) &&
                    effectivePort(origin) == effectivePort(target) && target.getUserInfo() == null;
                if (allowed) page = target;
                return !allowed;
            }

            @Override
            public void onReceivedSslError(WebView unused, SslErrorHandler handler, SslError error) {
                handler.cancel();
                Uri target = Uri.parse(error.getUrl());
                if (Objects.equals(page.getHost(), target.getHost()) && effectivePort(page) == effectivePort(target) &&
                    Objects.equals(page.getEncodedPath(), target.getEncodedPath())) fail(R.string.workbench_error_certificate);
            }

            @Override
            public void onReceivedError(WebView unused, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail(R.string.workbench_error_message);
            }

            @Override
            public void onReceivedHttpError(WebView unused, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) fail(R.string.workbench_error_message);
            }

            @Override
            public void onPageFinished(WebView unused, String url) {
                if (failed) return;
                status.setVisibility(View.GONE);
                view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
            }

            private void fail(int reason) {
                if (failed) return;
                failed = true;
                view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
                progress.setVisibility(View.GONE);
                title.setText(NativeTexts.text(context, R.string.workbench_error_title));
                message.setText(NativeTexts.text(context, reason));
                message.setVisibility(View.VISIBLE);
                back.setVisibility(View.VISIBLE);
                status.setVisibility(View.VISIBLE);
            }
        });

        LinearLayout shell = new LinearLayout(context);
        shell.setOrientation(LinearLayout.VERTICAL);
        shell.setBackgroundColor(BACKGROUND);
        ViewCompat.setOnApplyWindowInsetsListener(shell, (target, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() |
                WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            target.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        ImageButton close = new ImageButton(context);
        close.setImageResource(android.R.drawable.ic_menu_close_clear_cancel);
        close.setImageTintList(ColorStateList.valueOf(Color.WHITE));
        close.setBackgroundColor(Color.TRANSPARENT);
        close.setContentDescription(NativeTexts.text(context, R.string.workbench_close));
        close.setOnClickListener(v -> dialog.dismiss());
        LinearLayout.LayoutParams button = new LinearLayout.LayoutParams(touchSize, touchSize);
        button.gravity = Gravity.END;
        shell.addView(close, button);
        FrameLayout content = new FrameLayout(context);
        content.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        content.addView(status, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        shell.addView(content, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        dialog.setContentView(shell);
        dialog.setOnDismissListener(ignored -> {
            active = null;
            activity.appLock().setWorkbenchWindow(null);
            view.stopLoading();
            content.removeView(view);
            view.destroy();
        });
        active = dialog;
        Window window = dialog.getWindow();
        activity.appLock().setWorkbenchWindow(window);
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, false);
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        dialog.show();
        if (window != null) {
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            WindowCompat.getInsetsController(window, shell).setAppearanceLightStatusBars(false);
            WindowCompat.getInsetsController(window, shell).setAppearanceLightNavigationBars(false);
        }
        ViewCompat.requestApplyInsets(shell);
        if (ticket == null) view.loadUrl(origin.toString());
        else view.loadUrl(origin.toString(), Map.of("Authorization", "Workbench " + ticket));
        call.resolve();
    }
}
