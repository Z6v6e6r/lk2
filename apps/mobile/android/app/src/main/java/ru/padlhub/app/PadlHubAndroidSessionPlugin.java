package ru.padlhub.app;

import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import static ru.padlhub.app.AndroidSessionPolicy.Failure;

@CapacitorPlugin(name = "PadlHubAndroidSession")
public final class PadlHubAndroidSessionPlugin extends Plugin {
    private final ThreadPoolExecutor queue = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(64));
    private final ThreadPoolExecutor displaySender = new ThreadPoolExecutor(0, 1, 15, TimeUnit.SECONDS,
        new java.util.concurrent.SynchronousQueue<>(), new ThreadPoolExecutor.AbortPolicy());
    private final java.util.concurrent.atomic.AtomicBoolean displayPending = new java.util.concurrent.atomic.AtomicBoolean();
    private AndroidSessionPolicy policy;
    private AndroidSessionEngine engine;
    private AndroidHttpSender sender;
    private AndroidYandexLogin oauth;
    private volatile boolean callbackStorageFailed;
    /** Does not touch credentials or the queue; it only makes an active refresh result unusable. */
    private volatile long upcomingRefreshEpoch;
    private volatile long profileRefreshEpoch;
    private final AndroidUpcomingBookingsRefresh.Circuits upcomingCircuits = new AndroidUpcomingBookingsRefresh.Circuits();
    private final AndroidProfileRefresh.Circuits profileCircuits = new AndroidProfileRefresh.Circuits();
    // One active + one pending redacted batch; rejected telemetry never blocks a product read.
    private final java.util.concurrent.ThreadPoolExecutor nativeMetrics = new java.util.concurrent.ThreadPoolExecutor(
        1, 1, 30, java.util.concurrent.TimeUnit.SECONDS, new java.util.concurrent.ArrayBlockingQueue<>(1),
        new java.util.concurrent.ThreadPoolExecutor.AbortPolicy());
    private String failedCallback;

    @Override public void load() {
        try {
            policy = new AndroidSessionPolicy(getConfig().getString("apiBaseUrl", ""), getConfig().getString("tenantKey", ""),
                BuildConfig.VERSION_NAME, String.valueOf(BuildConfig.VERSION_CODE), BuildConfig.DEBUG);
            sender = new AndroidHttpSender(policy.origin);
            engine = new AndroidSessionEngine(policy, new AndroidCredentialStore(getContext(), policy.scope), sender,
                new AndroidReadCache(policy.userRoot, new AndroidReadCacheStore(getContext(), policy.scope)));
            oauth = new AndroidYandexLogin(policy, engine, sender, new AndroidOAuthStore(getContext(), policy.scope));
            receiveOAuthIntent(getActivity().getIntent());
        } catch (Failure ignored) { /* No credential, phone, OTP or raw native exception logging. */ }
    }

    static boolean bundledOrigin(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && "localhost".equals(uri.getHost())
            && uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private boolean trustedPage() {
        String url = getBridge().getWebView().getUrl();
        return androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.WEB_MESSAGE_LISTENER)
            && !getBridge().getConfig().isUsingLegacyBridge() && url != null && bundledOrigin(Uri.parse(url));
    }

    @PluginMethod public void configuration(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!trustedPage() || policy == null || engine == null) {
                call.reject("Native configuration unavailable", "NATIVE_CONFIGURATION_REQUIRED");
                return;
            }
            call.resolve(new JSObject().put("apiBaseUrl", policy.origin).put("tenantKey", policy.tenant)
                .put("appVersion", policy.version).put("appBuild", policy.build));
        });
    }

    @PluginMethod public void openSubscriptionPayment(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (!trustedPage() || policy == null || engine == null || call.getData().length() != 2) throw AndroidSessionPolicy.rejected();
                String url = AndroidMonthlyPurchaseRequest.launchUrl(policy.origin, call.getString("operationId"), call.getString("launchCode"));
                // A one-use, session-bound server capability is consumed only in the external browser.
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
                call.resolve(new JSObject().put("opened", true));
            } catch (Exception ignored) { call.reject("Payment unavailable", "NATIVE_REQUEST_REJECTED"); }
        });
    }

    @PluginMethod public void request(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!trustedPage() || engine == null) {
                call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                return;
            }
            try {
                JSObject raw = call.getObject("headers");
                if (raw == null || raw.length() > 16) throw AndroidSessionPolicy.rejected();
                Map<String, String> headers = new HashMap<>();
                for (Iterator<String> keys = raw.keys(); keys.hasNext();) {
                    String key = keys.next();
                    Object value = raw.get(key);
                    if (!(value instanceof String)) throw AndroidSessionPolicy.rejected();
                    headers.put(key, (String) value);
                }
                String path = call.getString("path");
                String method = call.getString("method");
                String body = call.getString("body");
                String bodyBase64 = call.getString("bodyBase64");
                if (body != null && bodyBase64 != null) throw AndroidSessionPolicy.rejected();
                final byte[] binaryBody = bodyBase64 == null ? null : decodeBinaryBody(bodyBase64);
                // Reject malformed requests before they occupy the serial lifecycle queue.
                if (binaryBody == null) policy.request(path, method, headers, body);
                else policy.requestBinary(path, method, headers, binaryBody);
                if ((policy.userRoot + "/customer-displays").equals(path)) {
                    if (call.getData().length() != 4 || body == null || !displayPending.compareAndSet(false, true))
                        throw AndroidSessionPolicy.rejected();
                    dispatchDisplay(call, headers, body);
                    return;
                }
                if ("DELETE".equals(method) && (policy.authRoot + "/session").equals(path)) {
                    // Cancel a long native-only refresh before it reaches the serial queue.
                    upcomingRefreshEpoch++;
                    profileRefreshEpoch++;
                    new AndroidPushState(getContext(), policy).suspend();
                }
                queue.execute(() -> {
                    try {
                        if (oauth == null || callbackStorageFailed) throw new Failure("NATIVE_STORAGE_UNAVAILABLE");
                        AndroidSessionPolicy.Request checked = binaryBody == null
                            ? policy.request(path, method, headers, body)
                            : policy.requestBinary(path, method, headers, binaryBody);
                        if (checked.operation == AndroidSessionPolicy.Operation.LOGOUT) engine.prepareLogout(checked.headers.get("idempotency-key"));
                        oauth.beforeRequest(checked.operation);
                        AndroidSessionEngine.Response response = binaryBody == null
                            ? engine.request(path, method, headers, body)
                            : engine.requestBinary(path, method, headers, binaryBody);
                        JSObject safeHeaders = new JSObject();
                        for (Map.Entry<String, String> entry : response.headers.entrySet()) safeHeaders.put(entry.getKey(), entry.getValue());
                        JSObject result = new JSObject().put("status", response.status)
                            .put("headers", safeHeaders)
                            .put("body", Base64.encodeToString(response.body, Base64.NO_WRAP));
                        if (response.cache != null) result.put("cache", new JSObject()
                            .put("state", response.cache.stale ? "stale" : "fresh-cache").put("savedAt", response.cache.savedAt));
                        getActivity().runOnUiThread(() -> {
                            if (trustedPage()) call.resolve(result);
                            else call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                        });
                    } catch (Failure error) {
                        call.reject("Native session unavailable", error.code);
                    }
                });
            } catch (Exception ignored) {
                call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
            }
        });
    }

    private void dispatchDisplay(PluginCall call, Map<String,String> headers, String body) {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
        Runnable reject = () -> {
            displayPending.set(false);
            call.reject("Native display unavailable", "NATIVE_REQUEST_REJECTED");
        };
        try {
            // Only the existing OAuth check and credential snapshot run on the lifecycle queue.
            queue.execute(() -> {
                try {
                    if (oauth == null || callbackStorageFailed || System.nanoTime() - deadline >= 0)
                        throw AndroidSessionPolicy.rejected();
                    oauth.beforeRequest(AndroidSessionPolicy.Operation.API);
                    AndroidSessionEngine.NativeAccess access = engine.nativeAccess();
                    displaySender.execute(() -> {
                        try {
                            AndroidSessionEngine.Response response = engine.reportDisplay(access, headers, body, deadline);
                            JSObject result = new JSObject().put("status", response.status)
                                .put("headers", new JSObject().put("content-type", "application/json"))
                                .put("body", Base64.encodeToString(response.body, Base64.NO_WRAP));
                            getActivity().runOnUiThread(() -> {
                                displayPending.set(false);
                                if (trustedPage() && !callbackStorageFailed) call.resolve(result);
                                else call.reject("Native display unavailable", "NATIVE_REQUEST_REJECTED");
                            });
                        } catch (Exception ignored) { reject.run(); }
                    });
                } catch (Exception ignored) { reject.run(); }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) { reject.run(); }
    }

    @PluginMethod public void refreshUpcomingBookings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!trustedPage() || policy == null || engine == null || sender == null || call.getData().length() != 0) {
                call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                return;
            }
            try {
                final long epoch = upcomingRefreshEpoch;
                queue.execute(() -> {
                    try {
                        if (oauth == null || callbackStorageFailed) throw new Failure("NATIVE_STORAGE_UNAVAILABLE");
                        AndroidSessionEngine.NativeAccess access = engine.nativeAccess();
                        new AndroidUpcomingBookingsRefresh(policy, engine, sender, upcomingCircuits, nativeMetrics).run(access, () -> {
                            if (epoch != upcomingRefreshEpoch) throw new Failure("NATIVE_OPERATION_CANCELLED");
                        });
                        getActivity().runOnUiThread(() -> {
                            if (trustedPage() && epoch == upcomingRefreshEpoch) call.resolve(new JSObject().put("state", "refreshed"));
                            else call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                        });
                    } catch (Failure error) { call.reject("Native refresh unavailable", error.code); }
                });
            } catch (java.util.concurrent.RejectedExecutionException ignored) { call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED"); }
        });
    }

    @PluginMethod public void refreshProfile(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!trustedPage() || policy == null || engine == null || sender == null || call.getData().length() != 0) {
                call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                return;
            }
            try {
                final long epoch = profileRefreshEpoch;
                queue.execute(() -> {
                    try {
                        if (oauth == null || callbackStorageFailed) throw new Failure("NATIVE_STORAGE_UNAVAILABLE");
                        AndroidSessionEngine.NativeAccess access = engine.nativeAccess();
                        new AndroidProfileRefresh(policy, engine, sender, profileCircuits, nativeMetrics).run(access, () -> {
                            if (epoch != profileRefreshEpoch) throw new Failure("NATIVE_OPERATION_CANCELLED");
                        });
                        getActivity().runOnUiThread(() -> {
                            if (trustedPage() && epoch == profileRefreshEpoch) call.resolve(new JSObject().put("state", "refreshed"));
                            else call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                        });
                    } catch (Failure error) { call.reject("Native refresh unavailable", error.code); }
                });
            } catch (java.util.concurrent.RejectedExecutionException ignored) { call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED"); }
        });
    }

    @PluginMethod public void cancelUpcomingBookingsRefresh(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!trustedPage() || call.getData().length() != 0) {
                call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                return;
            }
            upcomingRefreshEpoch++;
            call.resolve(new JSObject().put("state", "cancelled"));
        });
    }

    private static byte[] decodeBinaryBody(String value) throws Failure {
        // This is an internal Capacitor encoding only. It is never sent to the API as JSON.
        int maxEncoded = ((15 * 1024 * 1024 + 2) / 3) * 4;
        if (value.length() == 0 || value.length() > maxEncoded || value.length() % 4 != 0
            || !value.matches("[A-Za-z0-9+/]*={0,2}")
            || (value.indexOf('=') >= 0 && value.indexOf('=') < value.length() - 2)) throw AndroidSessionPolicy.rejected();
        int padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
        long decodedLength = ((long) value.length() / 4) * 3 - padding;
        if (decodedLength < 1 || decodedLength > 15L * 1024 * 1024) throw AndroidSessionPolicy.rejected();
        try {
            byte[] decoded = Base64.decode(value, Base64.NO_WRAP);
            if (decoded.length != decodedLength || !Base64.encodeToString(decoded, Base64.NO_WRAP).equals(value)) throw AndroidSessionPolicy.rejected();
            return decoded;
        } catch (IllegalArgumentException ignored) { throw AndroidSessionPolicy.rejected(); }
    }

    @PluginMethod public void startYandexLogin(PluginCall call) { oauthCall(call, "start"); }
    @PluginMethod public void yandexLoginStatus(PluginCall call) { oauthCall(call, "status"); }
    @PluginMethod public void cancelYandexLogin(PluginCall call) { oauthCall(call, "cancel"); }

    private void oauthCall(PluginCall call, String operation) {
        getActivity().runOnUiThread(() -> {
            if (!trustedPage() || oauth == null) { call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED"); return; }
            try {
                queue.execute(() -> {
                    try {
                        if (callbackStorageFailed) {
                            oauth.callback(failedCallback);
                            callbackStorageFailed = false; failedCallback = null;
                        }
                        if ("start".equals(operation)) {
                            String launch = oauth.start(Boolean.TRUE.equals(call.getBoolean("publicOfferAccepted")), Boolean.TRUE.equals(call.getBoolean("personalDataPolicyAccepted")));
                            getActivity().runOnUiThread(() -> {
                                if (!trustedPage()) { call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED"); return; }
                                try {
                                    getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(launch)).addCategory(Intent.CATEGORY_BROWSABLE));
                                    call.resolve(new JSObject().put("state", "waiting"));
                                } catch (android.content.ActivityNotFoundException ignored) { call.reject("Browser unavailable", "NATIVE_BROWSER_UNAVAILABLE"); }
                            });
                        } else {
                            if ("cancel".equals(operation)) oauth.cancel();
                            String state = "cancel".equals(operation) ? "idle" : oauth.status();
                            getActivity().runOnUiThread(() -> {
                                if (trustedPage()) call.resolve(new JSObject().put("state", state));
                                else call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED");
                            });
                        }
                    } catch (Failure failure) { call.reject("Yandex login unavailable", failure.code); }
                });
            } catch (java.util.concurrent.RejectedExecutionException ignored) { call.reject("Native request rejected", "NATIVE_REQUEST_REJECTED"); }
        });
    }

    private void receiveOAuthIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() == null || oauth == null) return;
        String canonical = AndroidYandexLogin.callbackUrl(intent.getDataString());
        if (canonical == null) return;
        try {
            queue.execute(() -> {
                try {
                    if (oauth.callback(canonical)) {
                        callbackStorageFailed = false;
                        getActivity().runOnUiThread(() -> { intent.setData(null); notifyListeners("yandexLoginChanged", new JSObject()); });
                    }
                } catch (Failure ignored) {
                    // Keep the intent for an explicit status retry if durable callback custody failed.
                    failedCallback = canonical;
                    callbackStorageFailed = true;
                    getActivity().runOnUiThread(() -> notifyListeners("yandexLoginChanged", new JSObject()));
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) { /* Activity is being destroyed. */ }
    }

    @Override protected void handleOnNewIntent(Intent intent) { receiveOAuthIntent(intent); }
    @Override protected void handleOnResume() {
        receiveOAuthIntent(getActivity().getIntent());
        notifyListeners("yandexLoginChanged", new JSObject());
    }

    @Override public Boolean shouldOverrideLoad(Uri url) {
        if (bundledOrigin(url)) return false;
        if ("https".equals(url.getScheme()) && url.getUserInfo() == null) {
            try { getActivity().startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE)); }
            catch (android.content.ActivityNotFoundException ignored) { /* Remain in the local app. */ }
        }
        return true;
    }

    @Override protected void handleOnDestroy() {
        upcomingRefreshEpoch++;
        profileRefreshEpoch++;
        queue.shutdownNow();
        nativeMetrics.shutdownNow();
        displaySender.shutdownNow();
        if (sender != null) sender.close();
    }
}
