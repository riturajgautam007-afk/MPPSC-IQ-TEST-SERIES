package com.mppsc.iq;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebSettings;
import android.view.View;
import android.widget.ProgressBar;
import android.widget.FrameLayout;
import android.graphics.Color;

import com.google.mlkit.nl.translate.DownloadConditions;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import com.google.mlkit.nl.translate.Translation;

import org.json.JSONObject;

public class MainActivity extends Activity {
    private WebView webView;
    private ProgressBar progress;
    private Translator activeTranslator;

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
                if (activeTranslator != null) activeTranslator.close();
                TranslatorOptions options = new TranslatorOptions.Builder()
                    .setSourceLanguage(from.equals("hi") ? com.google.mlkit.nl.translate.TranslateLanguage.HINDI : com.google.mlkit.nl.translate.TranslateLanguage.ENGLISH)
                    .setTargetLanguage(to.equals("hi") ? com.google.mlkit.nl.translate.TranslateLanguage.HINDI : com.google.mlkit.nl.translate.TranslateLanguage.ENGLISH)
                    .build();
                activeTranslator = Translation.getClient(options);
                Translator translator = activeTranslator;
                DownloadConditions conditions = new DownloadConditions.Builder().build();
                translator.downloadModelIfNeeded(conditions)
                    .addOnSuccessListener(unused -> translator.translate(text)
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
        settings.setDatabaseEnabled(true);
        settings.setLoadsImagesAutomatically(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.addJavascriptInterface(new NativeTranslatorBridge(), "MPPSCIQNative");
        webView.setWebViewClient(new WebViewClient() {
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
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value);
                progress.setVisibility(value >= 100 ? View.GONE : View.VISIBLE);
            }
        });
        if (state == null) webView.loadUrl("https://mppsc-iq-telegram-platform-mdri.onrender.com/?source=android");
        else webView.restoreState(state);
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
        if (activeTranslator != null) { activeTranslator.close(); activeTranslator = null; }
        if (webView != null) { webView.removeJavascriptInterface("MPPSCIQNative"); webView.destroy(); webView = null; }
        super.onDestroy();
    }
}
