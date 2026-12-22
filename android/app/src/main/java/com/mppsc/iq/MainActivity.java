package com.mppsc.iq;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import android.webkit.CookieManager;
import android.webkit.WebViewClient;
import android.webkit.WebSettings;
import android.view.View;
import android.widget.ProgressBar;
import android.widget.FrameLayout;
import android.graphics.Color;

import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import com.google.mlkit.nl.translate.Translation;

import org.json.JSONObject;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    private WebView webView;
    private ProgressBar progress;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int FILE_CHOOSER_REQUEST_CODE = 7201;
    private final Map<String, Translator> translators = new HashMap<>();

    private final class NativeTranslatorBridge {
        @JavascriptInterface
        public void translate(String text, String source, String target, String callbackId) {
            final String from = normalizeLanguage(source);
            final String to = normalizeLanguage(target);
            if (text == null || callbackId == null || !isSupportedPair(from, to)) {
                sendResult(callbackId, false, "केवल हिंदी और अंग्रेज़ी अनुवाद उपलब्ध है");
                return;
            }
            runOnUiThread(() -> {
                String key = from + "_" + to;
                Translator translator = translators.get(key);
                if (translator == null) {
                    TranslatorOptions options = new TranslatorOptions.Builder()
                        .setSourceLanguage(from.equals("hi") ? com.google.mlkit.nl.translate.TranslateLanguage.HINDI : com.google.mlkit.nl.translate.TranslateLanguage.ENGLISH)
                        .setTargetLanguage(to.equals("hi") ? com.google.mlkit.nl.translate.TranslateLanguage.HINDI : com.google.mlkit.nl.translate.TranslateLanguage.ENGLISH)
                        .build();
                    translator = Translation.getClient(options);
                    translators.put(key, translator);
                }
                final Translator selectedTranslator = translator;
                DownloadConditions conditions = new DownloadConditions.Builder().build();
                selectedTranslator.downloadModelIfNeeded(conditions)
                    .addOnSuccessListener(unused -> selectedTranslator.translate(text)
                        .addOnSuccessListener(result -> sendResult(callbackId, true, result))
                        .addOnFailureListener(error -> sendResult(callbackId, false, error.getLocalizedMessage())))
                    .addOnFailureListener(error -> sendResult(callbackId, false, "भाषा मॉडल डाउनलोड नहीं हुआ: " + error.getLocalizedMessage()));
            });
        }
    }

    private String normalizeLanguage(String language) {
        if (language == null) return "";
        String value = language.toLowerCase();
        if (value.startsWith("hi")) return "hi";
        if (value.startsWith("en")) return "en";
        return "";
    }

    private boolean isSupportedPair(String from, String to) {
        return (from.equals("hi") && to.equals("en")) || (from.equals("en") && to.equals("hi"));
    }

    private void sendResult(String callbackId, boolean success, String value) {
        if (callbackId == null || webView == null) return;
        String script = "window.__mppscIqNativeResult && window.__mppscIqNativeResult("
            + JSONObject.quote(callbackId) + "," + success + "," + JSONObject.quote(value == null ? "Translation failed" : value) + ");";
        runOnUiThread(() -> { if (webView != null) webView.evaluateJavascript(script, null); });
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(11,32,61));
        getWindow().setNavigationBarColor(Color.rgb(7,20,39));
        // Keep the native APK in immersive app mode; do not expose browser/system chrome.
        applyImmersiveMode();
        FrameLayout root = new FrameLayout(this);
        webView = new WebView(this);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        FrameLayout.LayoutParams bar = new FrameLayout.LayoutParams(-1, 6);
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        root.addView(progress, bar);
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // Match the CSS viewport to the actual phone width so mobile media queries work.
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setTextZoom(100);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);
        settings.setDatabaseEnabled(true);
        settings.setLoadsImagesAutomatically(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.addJavascriptInterface(new NativeTranslatorBridge(), "MPPSCIQNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                return handleExternalUrl(request.getUrl());
            }
            @SuppressWarnings("deprecation")
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleExternalUrl(Uri.parse(url));
            }
            private boolean handleExternalUrl(Uri uri) {
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();

                // Keep every normal web URL inside the installed MPPSC IQ app.
                // Render may redirect between its own HTTPS hosts; opening those
                // redirects in ACTION_VIEW would send the user to Chrome.
                if ("https".equals(scheme) || "http".equals(scheme)) return false;

                // Only non-web deep links are handed to Android apps.
                if ("tg".equals(scheme) || "telegram".equals(scheme) ||
                    "mailto".equals(scheme) || "tel".equals(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this,
                            "इस लिंक को खोलने के लिए Telegram या संबंधित ऐप इंस्टॉल करें।",
                            Toast.LENGTH_LONG).show();
                    }
                    return true;
                }
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                String bridge = "(function(){"
                    + "window.__mppscIqPending=window.__mppscIqPending||{};"
                    + "window.__mppscIqNativeResult=function(id,ok,value){var cb=window.__mppscIqPending[id];if(!cb)return;delete window.__mppscIqPending[id];ok?cb.resolve(value):cb.reject(new Error(value));};"
                    + "window.MPPSCIQOfflineTranslate=function(text,source,target){return new Promise(function(resolve,reject){var id='t'+Date.now()+Math.random().toString(36).slice(2);window.__mppscIqPending[id]={resolve:resolve,reject:reject};window.MPPSCIQNative.translate(String(text||''),String(source||''),String(target||''),id);});};"
                    + "})();";
                view.evaluateJavascript(bridge, null);
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view,
                    ValueCallback<Uri[]> filePath, FileChooserParams fileChooserParams) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = filePath;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("application/json");
                try {
                    startActivityForResult(Intent.createChooser(intent, "Bilingual JSON फ़ाइल चुनें"),
                        FILE_CHOOSER_REQUEST_CODE);
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "फ़ाइल मैनेजर नहीं खुल पाया।", Toast.LENGTH_LONG).show();
                    return false;
                }
                return true;
            }
            @Override public boolean onJsConfirm(WebView view, String url, String message,
                    JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton("हाँ", (dialog, which) -> result.confirm())
                    .setNegativeButton("रद्द करें", (dialog, which) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel())
                    .show();
                return true;
            }
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value);
                progress.setVisibility(value >= 100 ? View.GONE : View.VISIBLE);
            }
        });
        if (state == null) webView.loadUrl("https://mppsc-iq-telegram-platform-mdri.onrender.com/?source=android");
        else webView.restoreState(state);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                Uri selected = data.getData();
                if (selected != null) results = new Uri[]{selected};
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    private void applyImmersiveMode() {
        final View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        );
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersiveMode();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        webView.saveState(out);
        super.onSaveInstanceState(out);
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        for (Translator translator : translators.values()) translator.close();
        translators.clear();
        if (webView != null) { webView.removeJavascriptInterface("MPPSCIQNative"); webView.destroy(); webView = null; }
        super.onDestroy();
    }
}
