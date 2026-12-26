package study.math3;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.graphics.ImageDecoder;
import android.graphics.ImageFormat;
import android.hardware.camera2.*;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.*;
import android.util.Size;
import android.view.*;
import android.widget.*;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.*;

/** One live preview for the whole session. Each shutter press commits one draft page. */
public final class CaptureActivity extends Activity implements SurfaceHolder.Callback {
    static final int FALLBACK = RESULT_FIRST_USER;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Draft draft;
    private SurfaceView live;
    private FrameLayout finder;
    private TextView feedback, total;
    private Button shutter;
    private CameraManager cameras;
    private String cameraId;
    private int sensorRotation, generation;
    private Size previewSize, photoSize;
    private CameraDevice device;
    private CameraCaptureSession session;
    private ImageReader reader;
    private boolean autofocus, resumed, opening, waiting, saving, finishAfterSave;
    private final Runnable timeout = () -> {
        if (waiting) fallback();
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.capture);
        draft = new Draft(getApplicationContext(), getSharedPreferences("private", MODE_PRIVATE));
        live = findViewById(R.id.live);
        finder = findViewById(R.id.finder);
        total = findViewById(R.id.total);
        feedback = findViewById(R.id.feedback);
        shutter = findViewById(R.id.shutter);
        shutter.setOnClickListener(v -> take());
        findViewById(R.id.done).setOnClickListener(v -> done());
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::done);
        cameras = getSystemService(CameraManager.class);
        refresh();
        try {
            chooseCamera();
            finder.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> fitPreview());
            live.getHolder().setFixedSize(previewSize.getWidth(), previewSize.getHeight());
            live.getHolder().addCallback(this);
        } catch (CameraAccessException | RuntimeException e) { fallback(); }
    }

    private void chooseCamera() throws CameraAccessException {
        for (String id : cameras.getCameraIdList()) {
            CameraCharacteristics c = cameras.getCameraCharacteristics(id);
            if (!Objects.equals(c.get(CameraCharacteristics.LENS_FACING), CameraCharacteristics.LENS_FACING_BACK)) continue;
            StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (map == null) continue;
            Size[] jpeg = map.getOutputSizes(ImageFormat.JPEG);
            Size[] preview = map.getOutputSizes(SurfaceHolder.class);
            if (jpeg == null || preview == null || jpeg.length == 0 || preview.length == 0) continue;
            cameraId = id;
            sensorRotation = c.get(CameraCharacteristics.SENSOR_ORIENTATION);
            photoSize = closest(jpeg, 4.0 / 3, 8_000_000);
            previewSize = closest(preview, ratio(photoSize), 1_200_000);
            int[] modes = c.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
            if (modes != null) for (int mode : modes)
                if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) autofocus = true;
            return;
        }
        throw new IllegalStateException("No back camera");
    }

    private static double ratio(Size s) { return (double) s.getWidth() / s.getHeight(); }
    private static Size closest(Size[] sizes, double aspect, int pixels) {
        return Collections.min(Arrays.asList(sizes), Comparator.comparingDouble(s ->
                Math.abs(ratio(s) - aspect) * 5 + Math.abs(1 - (double) s.getWidth() * s.getHeight() / pixels)));
    }

    private int rotation() {
        return (sensorRotation - getWindowManager().getDefaultDisplay().getRotation() * 90 + 360) % 360;
    }

    private void fitPreview() {
        if (finder.getWidth() == 0 || finder.getHeight() == 0) return;
        double aspect = rotation() % 180 == 0 ? ratio(previewSize) : 1 / ratio(previewSize);
        int w = Math.min(finder.getWidth(), (int) (finder.getHeight() * aspect));
        int h = (int) Math.round(w / aspect);
        live.setLayoutParams(new FrameLayout.LayoutParams(w, h, Gravity.CENTER));
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        openIfReady();
    }
    @Override protected void onPause() {
        resumed = false;
        closeCamera();
        super.onPause();
    }
    @Override public void surfaceCreated(SurfaceHolder holder) { }
    @Override public void surfaceChanged(SurfaceHolder holder, int format, int w, int h) { openIfReady(); }
    @Override public void surfaceDestroyed(SurfaceHolder holder) { closeCamera(); }

    private void openIfReady() {
        if (!resumed || isFinishing() || opening || device != null || !live.getHolder().getSurface().isValid()) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            finish();
            return;
        }
        opening = true;
        int current = ++generation;
        try {
            cameras.openCamera(cameraId, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice camera) {
                    if (current != generation) { camera.close(); return; }
                    opening = false;
                    device = camera;
                    startPreview(current);
                }
                @Override public void onError(CameraDevice camera, int reason) { onDisconnected(camera); }
                @Override public void onDisconnected(CameraDevice camera) {
                    camera.close();
                    if (current == generation) fallback();
                }
            }, main);
        } catch (CameraAccessException | RuntimeException e) { fallback(); }
    }

    private void startPreview(int current) {
        try {
            Surface surface = live.getHolder().getSurface();
            reader = ImageReader.newInstance(photoSize.getWidth(), photoSize.getHeight(), ImageFormat.JPEG, 2);
            reader.setOnImageAvailableListener(this::saveImage, main);
            device.createCaptureSession(Arrays.asList(surface, reader.getSurface()), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession s) {
                    if (current != generation) { s.close(); return; }
                    session = s;
                    try {
                        CaptureRequest.Builder request = request(CameraDevice.TEMPLATE_PREVIEW, surface);
                        s.setRepeatingRequest(request.build(), null, main);
                        feedback.setText(R.string.camera_ready);
                        refresh();
                    } catch (CameraAccessException | RuntimeException e) { fallback(); }
                }
                @Override public void onConfigureFailed(CameraCaptureSession s) {
                    if (current == generation) fallback();
                }
            }, main);
        } catch (CameraAccessException | RuntimeException e) { fallback(); }
    }

    private CaptureRequest.Builder request(int template, Surface surface) throws CameraAccessException {
        CaptureRequest.Builder builder = device.createCaptureRequest(template);
        builder.addTarget(surface);
        if (autofocus) builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
        return builder;
    }

    private void take() {
        if (session == null || waiting || saving) return;
        waiting = true;
        refresh();
        feedback.setText(R.string.saving_page);
        try {
            CaptureRequest.Builder shot = request(CameraDevice.TEMPLATE_STILL_CAPTURE, reader.getSurface());
            shot.set(CaptureRequest.JPEG_ORIENTATION, rotation());
            session.capture(shot.build(), new CameraCaptureSession.CaptureCallback() {
                @Override public void onCaptureFailed(CameraCaptureSession s, CaptureRequest r, CaptureFailure f) {
                    if (session == s && waiting) captureFailed();
                }
            }, main);
            main.postDelayed(timeout, 10000);
        } catch (CameraAccessException | RuntimeException e) { captureFailed(); }
    }

    private void saveImage(ImageReader source) {
        if (source != reader) return;
        byte[] bytes;
        try (Image photo = source.acquireNextImage()) {
            if (photo == null || !waiting) return;
            ByteBuffer buffer = photo.getPlanes()[0].getBuffer();
            bytes = new byte[buffer.remaining()];
            buffer.get(bytes);
        } catch (RuntimeException | OutOfMemoryError e) { captureFailed(); return; }
        main.removeCallbacks(timeout);
        waiting = false;
        saving = true;
        MainActivity.WORK.execute(() -> {
            int status;
            try {
                draft.addImage(ImageDecoder.createSource(ByteBuffer.wrap(bytes)));
                status = R.string.saved_page;
            } catch (IOException | RuntimeException | OutOfMemoryError e) {
                status = R.string.save_error;
            }
            int message = status;
            main.post(() -> {
                saving = false;
                if (isDestroyed() || isFinishing()) return;
                feedback.setText(message);
                refresh();
                if (finishAfterSave && message == R.string.saved_page) done();
                finishAfterSave = false;
            });
        });
    }

    private void refresh() {
        total.setText(getString(R.string.page_count, draft.names().size()));
        boolean ready = session != null && !waiting && !saving;
        shutter.setEnabled(ready);
        shutter.setAlpha(ready ? 1f : 0.4f);
    }

    private void captureFailed() {
        main.removeCallbacks(timeout);
        waiting = finishAfterSave = false;
        feedback.setText(R.string.camera_error);
        refresh();
    }

    private void closeCamera() {
        generation++;
        waiting = opening = finishAfterSave = false;
        main.removeCallbacks(timeout);
        if (session != null) session.close();
        if (device != null) device.close();
        if (reader != null) reader.close();
        session = null;
        device = null;
        reader = null;
        refresh();
    }

    private void fallback() {
        if (isFinishing()) return;
        Toast.makeText(this, R.string.camera_fallback, Toast.LENGTH_SHORT).show();
        setResult(FALLBACK);
        finish();
    }

    private void done() {
        if (waiting || saving) {
            finishAfterSave = true;
            return;
        }
        setResult(RESULT_OK);
        finish();
    }
    @Override public void onBackPressed() { done(); }
}
