package study.math3;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.Manifest;
import android.content.pm.PackageManager;
import android.content.*;
import android.graphics.Insets;
import android.net.*;
import android.os.*;
import android.provider.MediaStore;
import android.view.*;
import android.webkit.*;
import android.widget.FrameLayout;
import org.json.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import javax.net.ssl.SSLException;

public final class MainActivity extends Activity {
    private static final int CAMERA = 10, GALLERY = 11, CONTINUOUS = 12;
    private static final String ORIGIN = "https://app.math3.invalid/";
    static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    private WebView web;
    private SharedPreferences prefs;
    private Draft draft;
    private Link candidate;
    private boolean online;

    @Override @SuppressLint("SetJavaScriptEnabled")
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs = getSharedPreferences("private", MODE_PRIVATE);
        draft = new Draft(getApplicationContext(), prefs);
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new LocalPage());
        web.addJavascriptInterface(new Actions(), "Phone");
        FrameLayout frame = new FrameLayout(this);
        frame.addView(web);
        if (Build.VERSION.SDK_INT >= 35) {
            frame.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets edges = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::webBack);
        }
        web.loadUrl(ORIGIN + "index.html");
    }

    private void webBack() {
        web.evaluateJavascript("window.nativeBack && window.nativeBack()", result -> {
            if (!"true".equals(result)) moveTaskToBack(true);
        });
    }
    @Override public void onBackPressed() { webBack(); }
    @Override protected void onDestroy() {
        web.removeJavascriptInterface("Phone");
        ((ViewGroup) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }

    private final class LocalPage extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) { return true; }
        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (url.startsWith(ORIGIN)) {
                String name = url.substring(ORIGIN.length());
                try {
                    if (name.equals("index.html") || name.equals("app.css") || name.equals("app.js")) {
                        String mime = name.endsWith("js") ? "text/javascript" :
                                name.endsWith("css") ? "text/css" : "text/html";
                        return new WebResourceResponse(mime, "UTF-8", getAssets().open(name));
                    }
                    if (name.matches("(thumb|image)/[0-9a-f-]{36}\\.jpg")) {
                        return new WebResourceResponse("image/jpeg", null,
                                draft.image(name.substring(6), name.startsWith("thumb")));
                    }
                } catch (IOException ignored) { }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }
    }

    private void state(String type, String message) {
        try {
            JSONObject json = new JSONObject().put("type", type).put("message", message)
                    .put("online", online).put("ip", prefs.getString("ip", ""))
                    .put("pages", new JSONArray(draft.names())).put("kind", draft.kind())
                    .put("note", draft.note()).put("sent", prefs.getLong("sent", 0))
                    .put("receipt", prefs.getString("receipt", ""));
            if (candidate != null) {
                json.put("found", candidate.ip).put("fingerprint", candidate.pin.substring(0, 12));
            }
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) {
                    web.evaluateJavascript("window.receive && window.receive(" + json + ")", null);
                }
            });
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    private Link savedLink() throws IOException {
        return new Link(prefs.getString("ip", ""), prefs.getString("pin", ""), Link.PORT);
    }

    private void requireWifi() throws IOException {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        NetworkCapabilities active = cm.getNetworkCapabilities(cm.getActiveNetwork());
        if (active == null || !active.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            throw new IOException("请连接与电脑相同的 Wi-Fi。");
        }
    }

    private interface Operation { void run() throws Exception; }
    private void perform(String action, Operation operation) {
        WORK.execute(() -> {
            try {
                operation.run();
                state(action, "");
            } catch (Exception e) {
                boolean pairing = action.equals("paired") || action.equals("found");
                boolean expired = e instanceof SSLException || (e instanceof Link.Failure && ((Link.Failure) e).status == 401);
                if (!pairing && expired) online = false;
                String message = "连接失败，请检查电脑接收端和 Wi-Fi 后重试。";
                if (e instanceof Link.Failure || e.getClass() == IOException.class && e.getMessage() != null)
                    message = e.getMessage();
                if (e instanceof SSLException) {
                    candidate = null;
                    message = "电脑识别码已变化或证书无效，请重新查找并配对。";
                }
                if (action.equals("init")) state("init", "");
                else state("error", message);
            }
        });
    }

    private final class Actions {
        @JavascriptInterface public void init() {
            perform("init", () -> {
                if (prefs.contains("token")) {
                    requireWifi();
                    online = savedLink().ready(prefs.getString("token", ""));
                }
            });
        }
        @JavascriptInterface public void find(String address) {
            perform("found", () -> {
                candidate = null;
                requireWifi();
                candidate = address.isEmpty() ? Link.discover() : Link.inspect(address, Link.PORT);
            });
        }
        @JavascriptInterface public void pair(String code) {
            perform("paired", () -> {
                requireWifi();
                if (candidate == null) throw new IOException("请先查找电脑。");
                String token = candidate.pair(code);
                prefs.edit().putString("ip", candidate.ip).putString("pin", candidate.pin)
                        .putString("token", token).apply();
                candidate = null;
                online = true;
            });
        }
        @JavascriptInterface public void edit(String kind, String note) {
            WORK.execute(() -> draft.edit(kind, note));
        }
        @JavascriptInterface public void change(int index, int direction) {
            perform("changed", () -> draft.moveOrRemove(index, direction));
        }
        @JavascriptInterface public void send() {
            perform("sent", () -> {
                requireWifi();
                if (!online) throw new IOException("请先连接电脑。");
                draft.send(savedLink(), prefs.getString("token", ""), sent -> runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed())
                        web.evaluateJavascript("window.uploadProgress && window.uploadProgress(" + sent + ")", null);
                }));
            });
        }
        @JavascriptInterface public void capture(boolean camera) {
            runOnUiThread(() -> {
                if (!camera) launch(false);
                else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
                    startActivityForResult(new Intent(MainActivity.this, CaptureActivity.class), CONTINUOUS);
                else requestPermissions(new String[]{Manifest.permission.CAMERA}, CONTINUOUS);
            });
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request != CONTINUOUS) return;
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED)
            startActivityForResult(new Intent(this, CaptureActivity.class), CONTINUOUS);
        else state("error", "连续拍摄需要相机权限。可在设置中允许，或从相册选择。");
    }

    private void launch(boolean camera) {
        Intent intent;
        if (camera) {
            CameraProvider.output(this).delete();
            intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, CameraProvider.URI);
            intent.setClipData(ClipData.newRawUri("output", CameraProvider.URI));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            intent = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("image/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        try {
            startActivityForResult(intent, camera ? CAMERA : GALLERY);
        } catch (ActivityNotFoundException | SecurityException e) {
            state("error", camera ? "无法打开相机，请从相册选择。" : "未找到可用的图片选择器。");
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == CONTINUOUS) {
            if (result == CaptureActivity.FALLBACK) launch(true);
            else WORK.execute(() -> state("added", ""));
            return;
        }
        if (request != CAMERA && request != GALLERY) return;
        boolean camera = request == CAMERA;
        if (camera) revokeUriPermission(CameraProvider.URI,
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        if (result != RESULT_OK) {
            if (camera) CameraProvider.output(this).delete();
            state("cancel", "");
            return;
        }
        List<Uri> selected = new ArrayList<>();
        if (camera) selected.add(null);
        else if (data != null && data.getClipData() != null) {
            ClipData clip = data.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) selected.add(clip.getItemAt(i).getUri());
        } else if (data != null && data.getData() != null) selected.add(data.getData());
        WORK.execute(() -> {
            int skipped = 0;
            try {
                for (Uri uri : selected) {
                    if (!camera && uri == null) { skipped++; continue; }
                    try { draft.add(uri); }
                    catch (IOException | RuntimeException | OutOfMemoryError error) { skipped++; }
                }
            } finally {
                if (camera) CameraProvider.output(this).delete();
            }
            if (selected.isEmpty() || selected.size() == skipped) state("error", "未能读取图片，请换一张或重新拍摄。");
            else state("added", skipped > 0 ? "有 " + skipped + " 张未加入，请检查图片格式或剩余空间。" : "");
        });
    }
}
