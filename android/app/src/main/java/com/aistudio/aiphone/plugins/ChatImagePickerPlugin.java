package com.aistudio.aiphone.plugins;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Unified native image/camera picker & bounded external picker session guard.
 *
 * Key responsibilities:
 * 1. Persist a short-lived, strictly bounded external picker session marker in SharedPreferences
 *    so Android lifecycle transitions (onPause / onResume / process kill during gallery) do NOT
 *    falsely trigger lock-screen relock while genuine exits/timeouts/manual locks still lock.
 * 2. Launch Android 13+ Photo Picker (ACTION_PICK_IMAGES) with fallback to ACTION_OPEN_DOCUMENT
 *    and ACTION_GET_CONTENT, or camera capture via FileProvider.
 * 3. Decode with EXIF rotation, inSampleSize downsampling, and adaptive JPEG compression on a
 *    background thread to avoid WebView OOM crashes.
 * 4. Persist the picked image result to app-private cache if needed so JS can recover it even
 *    after WebView renderer recreation / process kill.
 */
@CapacitorPlugin(
    name = "ChatImagePicker",
    permissions = {
        @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
    }
)
public class ChatImagePickerPlugin extends Plugin {
    private static final String TAG = "ChatImagePickerPlugin";
    private static final String PREFS_NAME = "chat_picker_session_prefs";

    private static final String KEY_SESSION_ACTIVE = "session_active";
    private static final String KEY_SESSION_ID = "session_id";
    private static final String KEY_SESSION_SOURCE = "session_source";
    private static final String KEY_SESSION_SCOPE = "session_scope";
    private static final String KEY_SESSION_TARGET_ID = "session_target_id";
    private static final String KEY_SESSION_STARTED_AT = "session_started_at";
    private static final String KEY_SESSION_EXPIRES_AT = "session_expires_at";
    private static final String KEY_SESSION_FINISHED_AT = "session_finished_at";
    private static final String KEY_SESSION_MAX_DIM = "session_max_dim";
    private static final String KEY_SESSION_MAX_BYTES = "session_max_bytes";
    private static final String KEY_SESSION_QUALITY = "session_quality";
    private static final String KEY_PENDING_CAMERA_PATH = "pending_camera_path";

    private static final String KEY_RESULT_READY = "pending_result_ready";
    private static final String KEY_RESULT_SESSION_ID = "pending_result_session_id";
    private static final String KEY_RESULT_SCOPE = "pending_result_scope";
    private static final String KEY_RESULT_TARGET_ID = "pending_result_target_id";
    private static final String KEY_RESULT_SUCCESS = "pending_result_success";
    private static final String KEY_RESULT_CANCELLED = "pending_result_cancelled";
    private static final String KEY_RESULT_PERMISSION_DENIED = "pending_result_permission_denied";
    private static final String KEY_RESULT_ERROR = "pending_result_error";
    private static final String KEY_RESULT_SOURCE = "pending_result_source";
    private static final String KEY_RESULT_FILE_PATH = "pending_result_file_path";
    private static final String KEY_RESULT_FILE_NAME = "pending_result_file_name";
    private static final String KEY_RESULT_WIDTH = "pending_result_width";
    private static final String KEY_RESULT_HEIGHT = "pending_result_height";
    private static final String KEY_RESULT_SIZE_BYTES = "pending_result_size_bytes";
    private static final String KEY_RESULT_CREATED_AT = "pending_result_created_at";

    // Strict security ceilings — never allow infinite lock bypass
    public static final long DEFAULT_PICKER_TTL_MS = 120_000L; // 2 minutes
    public static final long MAX_PICKER_TTL_MS = 180_000L;     // 3 minutes hard cap
    public static final long POST_RETURN_SETTLE_MS = 2_500L;   // 2.5s settle after callback
    private static final long PENDING_RESULT_TTL_MS = 10 * 60_000L; // 10 minutes max cache life

    private static final int DEFAULT_MAX_DIM = 1280;
    private static final int DEFAULT_MAX_BYTES = 320 * 1024;
    private static final int DEFAULT_QUALITY = 82;

    private static final ExecutorService PICKER_EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Object SESSION_LOCK = new Object();

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    /**
     * Mark a native external picker session as active (callable from other plugins like AndroidPermissionBridge).
     */
    public static String markNativePickerStarted(
        Context context,
        String sessionId,
        String source,
        String scope,
        String targetId,
        long ttlMs
    ) {
        if (context == null) return "";
        long now = System.currentTimeMillis();
        long clampedTtl = Math.max(10_000L, Math.min(MAX_PICKER_TTL_MS, ttlMs > 0 ? ttlMs : DEFAULT_PICKER_TTL_MS));
        String sid = (sessionId != null && !sessionId.trim().isEmpty())
            ? sessionId.trim()
            : ("picker_" + now + "_" + UUID.randomUUID().toString().substring(0, 8));
        synchronized (SESSION_LOCK) {
            prefs(context).edit()
                .putBoolean(KEY_SESSION_ACTIVE, true)
                .putString(KEY_SESSION_ID, sid)
                .putString(KEY_SESSION_SOURCE, source != null ? source : "gallery")
                .putString(KEY_SESSION_SCOPE, scope != null ? scope : "general")
                .putString(KEY_SESSION_TARGET_ID, targetId != null ? targetId : "")
                .putLong(KEY_SESSION_STARTED_AT, now)
                .putLong(KEY_SESSION_EXPIRES_AT, now + clampedTtl)
                .putLong(KEY_SESSION_FINISHED_AT, 0L)
                .commit();
        }
        return sid;
    }

    /**
     * Finish the active native picker session and start a brief post-return settle window
     * so trailing onResume / visibilitychange / focus events do not race and relock.
     */
    public static void markNativePickerFinished(Context context, String sessionId) {
        if (context == null) return;
        long now = System.currentTimeMillis();
        synchronized (SESSION_LOCK) {
            SharedPreferences sp = prefs(context);
            String curId = sp.getString(KEY_SESSION_ID, "");
            if (sessionId != null && !sessionId.trim().isEmpty() && !curId.isEmpty() && !sessionId.trim().equals(curId)) {
                return;
            }
            sp.edit()
                .putBoolean(KEY_SESSION_ACTIVE, false)
                .putLong(KEY_SESSION_EXPIRES_AT, now + POST_RETURN_SETTLE_MS)
                .putLong(KEY_SESSION_FINISHED_AT, now)
                .commit();
        }
    }

    /**
     * Force-clear picker session immediately (e.g. manual lock or hard expiration).
     */
    public static void clearNativePickerSession(Context context) {
        if (context == null) return;
        synchronized (SESSION_LOCK) {
            prefs(context).edit()
                .putBoolean(KEY_SESSION_ACTIVE, false)
                .putString(KEY_SESSION_ID, "")
                .putLong(KEY_SESSION_STARTED_AT, 0L)
                .putLong(KEY_SESSION_EXPIRES_AT, 0L)
                .putLong(KEY_SESSION_FINISHED_AT, 0L)
                .commit();
        }
    }

    /**
     * Returns true ONLY while inside a valid, bounded external picker window or its brief post-return settle window.
     */
    public static boolean isWithinNativePickerGrace(Context context) {
        if (context == null) return false;
        long now = System.currentTimeMillis();
        synchronized (SESSION_LOCK) {
            SharedPreferences sp = prefs(context);
            boolean active = sp.getBoolean(KEY_SESSION_ACTIVE, false);
            long startedAt = sp.getLong(KEY_SESSION_STARTED_AT, 0L);
            long expiresAt = sp.getLong(KEY_SESSION_EXPIRES_AT, 0L);
            long finishedAt = sp.getLong(KEY_SESSION_FINISHED_AT, 0L);
            if (startedAt <= 0L || expiresAt <= 0L) return false;
            if ((now - startedAt) > MAX_PICKER_TTL_MS) {
                clearNativePickerSession(context);
                return false;
            }
            if (active && now <= expiresAt) {
                return true;
            }
            if (!active && finishedAt > 0L && (now - finishedAt) <= POST_RETURN_SETTLE_MS) {
                return true;
            }
            return false;
        }
    }

    /**
     * Reconcile expired picker session markers on Activity onResume.
     */
    public static void reconcileOnResume(Context context) {
        if (context == null) return;
        long now = System.currentTimeMillis();
        synchronized (SESSION_LOCK) {
            SharedPreferences sp = prefs(context);
            long startedAt = sp.getLong(KEY_SESSION_STARTED_AT, 0L);
            long expiresAt = sp.getLong(KEY_SESSION_EXPIRES_AT, 0L);
            if (expiresAt > 0L && (now > expiresAt || (startedAt > 0L && (now - startedAt) > MAX_PICKER_TTL_MS))) {
                sp.edit()
                    .putBoolean(KEY_SESSION_ACTIVE, false)
                    .putLong(KEY_SESSION_EXPIRES_AT, 0L)
                    .commit();
            }
            // Cleanup stale pending cached result older than 10 minutes
            long createdAt = sp.getLong(KEY_RESULT_CREATED_AT, 0L);
            if (sp.getBoolean(KEY_RESULT_READY, false) && createdAt > 0L && (now - createdAt) > PENDING_RESULT_TTL_MS) {
                clearPendingResultInternal(context, sp);
            }
        }
    }

    @PluginMethod
    public void beginExternalPickerSession(PluginCall call) {
        String sid = call.getString("sessionId", "");
        String source = call.getString("source", "web_file_input");
        String scope = call.getString("scope", "general");
        String targetId = call.getString("targetId", "");
        long ttlMs = call.getLong("ttlMs", DEFAULT_PICKER_TTL_MS);
        String resolvedId = markNativePickerStarted(getContext(), sid, source, scope, targetId, ttlMs);
        JSObject ret = new JSObject();
        ret.put("success", true);
        ret.put("sessionId", resolvedId);
        ret.put("withinGrace", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void endExternalPickerSession(PluginCall call) {
        String sid = call.getString("sessionId", null);
        boolean force = Boolean.TRUE.equals(call.getBoolean("force", false));
        if (force) {
            clearNativePickerSession(getContext());
        } else {
            markNativePickerFinished(getContext(), sid);
        }
        JSObject ret = new JSObject();
        ret.put("success", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getExternalPickerSession(PluginCall call) {
        SharedPreferences sp = prefs(getContext());
        boolean withinGrace = isWithinNativePickerGrace(getContext());
        JSObject ret = new JSObject();
        ret.put("active", sp.getBoolean(KEY_SESSION_ACTIVE, false));
        ret.put("withinGrace", withinGrace);
        ret.put("sessionId", sp.getString(KEY_SESSION_ID, ""));
        ret.put("source", sp.getString(KEY_SESSION_SOURCE, ""));
        ret.put("scope", sp.getString(KEY_SESSION_SCOPE, ""));
        ret.put("targetId", sp.getString(KEY_SESSION_TARGET_ID, ""));
        ret.put("startedAt", sp.getLong(KEY_SESSION_STARTED_AT, 0L));
        ret.put("expiresAt", sp.getLong(KEY_SESSION_EXPIRES_AT, 0L));
        ret.put("finishedAt", sp.getLong(KEY_SESSION_FINISHED_AT, 0L));
        call.resolve(ret);
    }

    @PluginMethod
    public void pickImage(PluginCall call) {
        try {
            Context context = getContext();
            String scope = call.getString("scope", "wechat_private");
            String targetId = call.getString("targetId", "");
            String sessionId = call.getString("sessionId", "");
            int maxDim = Math.max(256, Math.min(2048, call.getInt("maxDim", DEFAULT_MAX_DIM)));
            int maxBytes = Math.max(40 * 1024, Math.min(2 * 1024 * 1024, call.getInt("maxBytes", DEFAULT_MAX_BYTES)));
            int quality = Math.max(40, Math.min(95, call.getInt("quality", DEFAULT_QUALITY)));
            long ttlMs = call.getLong("ttlMs", DEFAULT_PICKER_TTL_MS);

            String sid = markNativePickerStarted(context, sessionId, "android_photo_picker", scope, targetId, ttlMs);
            synchronized (SESSION_LOCK) {
                prefs(context).edit()
                    .putInt(KEY_SESSION_MAX_DIM, maxDim)
                    .putInt(KEY_SESSION_MAX_BYTES, maxBytes)
                    .putInt(KEY_SESSION_QUALITY, quality)
                    .commit();
            }

            Intent intent = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Intent photoPicker = new Intent(MediaStore.ACTION_PICK_IMAGES);
                photoPicker.setType("image/*");
                if (photoPicker.resolveActivity(context.getPackageManager()) != null) {
                    intent = photoPicker;
                }
            }
            if (intent == null) {
                Intent openDoc = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                openDoc.addCategory(Intent.CATEGORY_OPENABLE);
                openDoc.setType("image/*");
                if (openDoc.resolveActivity(context.getPackageManager()) != null) {
                    intent = openDoc;
                }
            }
            if (intent == null) {
                Intent getContent = new Intent(Intent.ACTION_GET_CONTENT);
                getContent.addCategory(Intent.CATEGORY_OPENABLE);
                getContent.setType("image/*");
                intent = Intent.createChooser(getContent, "选择图片");
            }

            saveCall(call);
            startActivityForResult(call, intent, "handlePickImageResult");
        } catch (Exception e) {
            Log.e(TAG, "pickImage launch failed", e);
            markNativePickerFinished(getContext(), null);
            JSObject err = buildErrorResult(false, false, "无法打开系统相册: " + safeMsg(e));
            call.resolve(err);
        }
    }

    @ActivityCallback
    private void handlePickImageResult(PluginCall call, ActivityResult result) {
        final Context appCtx = getContext().getApplicationContext();
        final SharedPreferences sp = prefs(appCtx);
        final String sid = sp.getString(KEY_SESSION_ID, "");
        final String scope = sp.getString(KEY_SESSION_SCOPE, "wechat_private");
        final String targetId = sp.getString(KEY_SESSION_TARGET_ID, "");
        final int maxDim = sp.getInt(KEY_SESSION_MAX_DIM, DEFAULT_MAX_DIM);
        final int maxBytes = sp.getInt(KEY_SESSION_MAX_BYTES, DEFAULT_MAX_BYTES);
        final int quality = sp.getInt(KEY_SESSION_QUALITY, DEFAULT_QUALITY);

        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            markNativePickerFinished(appCtx, sid);
            JSObject cancelled = buildErrorResult(true, false, "已取消选择图片");
            cancelled.put("sessionId", sid);
            cancelled.put("scope", scope);
            cancelled.put("targetId", targetId);
            if (call != null) {
                call.resolve(cancelled);
            }
            return;
        }

        final Uri imageUri = result.getData().getData();
        // Keep picker grace alive while decoding/compressing on background thread
        PICKER_EXECUTOR.execute(() -> {
            try {
                String fileName = queryDisplayName(appCtx, imageUri);
                EncodedImage encoded = decodeRotateAndCompress(
                    () -> appCtx.getContentResolver().openInputStream(imageUri),
                    maxDim,
                    maxBytes,
                    quality
                );
                if (encoded == null || encoded.bytes == null || encoded.bytes.length == 0) {
                    throw new IllegalStateException("所选图片无法解码或内容为空");
                }
                String b64 = Base64.encodeToString(encoded.bytes, Base64.NO_WRAP);
                String dataUrl = "data:image/jpeg;base64," + b64;

                JSObject ok = new JSObject();
                ok.put("success", true);
                ok.put("cancelled", false);
                ok.put("permissionDenied", false);
                ok.put("dataUrl", dataUrl);
                ok.put("width", encoded.width);
                ok.put("height", encoded.height);
                ok.put("sizeBytes", encoded.bytes.length);
                ok.put("mimeType", "image/jpeg");
                ok.put("fileName", fileName);
                ok.put("source", "android_photo_picker");
                ok.put("sessionId", sid);
                ok.put("scope", scope);
                ok.put("targetId", targetId);

                if (call != null) {
                    // Normal in-memory return: deliver directly and finish picker session
                    markNativePickerFinished(appCtx, sid);
                    call.resolve(ok);
                } else {
                    // WebView/process was recreated while picking: persist compressed file for JS boot recovery!
                    savePendingImageResult(appCtx, sid, scope, targetId, "android_photo_picker", fileName, encoded);
                    markNativePickerFinished(appCtx, sid);
                }
            } catch (Exception e) {
                Log.e(TAG, "handlePickImageResult decode error", e);
                String errMsg = "读取所选图片失败: " + safeMsg(e);
                if (call != null) {
                    markNativePickerFinished(appCtx, sid);
                    JSObject err = buildErrorResult(false, false, errMsg);
                    err.put("sessionId", sid);
                    err.put("scope", scope);
                    err.put("targetId", targetId);
                    call.resolve(err);
                } else {
                    savePendingErrorResult(appCtx, sid, scope, targetId, errMsg, false);
                    markNativePickerFinished(appCtx, sid);
                }
            }
        });
    }

    @PluginMethod
    public void captureImage(PluginCall call) {
        Context context = getContext();
        String scope = call.getString("scope", "wechat_private");
        String targetId = call.getString("targetId", "");
        String sessionId = call.getString("sessionId", "");
        int maxDim = Math.max(256, Math.min(2048, call.getInt("maxDim", DEFAULT_MAX_DIM)));
        int maxBytes = Math.max(40 * 1024, Math.min(2 * 1024 * 1024, call.getInt("maxBytes", DEFAULT_MAX_BYTES)));
        int quality = Math.max(40, Math.min(95, call.getInt("quality", DEFAULT_QUALITY)));
        long ttlMs = call.getLong("ttlMs", DEFAULT_PICKER_TTL_MS);

        markNativePickerStarted(context, sessionId, "android_camera", scope, targetId, ttlMs);
        synchronized (SESSION_LOCK) {
            prefs(context).edit()
                .putInt(KEY_SESSION_MAX_DIM, maxDim)
                .putInt(KEY_SESSION_MAX_BYTES, maxBytes)
                .putInt(KEY_SESSION_QUALITY, quality)
                .commit();
        }

        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("camera", call, "handleCameraPermissionResult");
            return;
        }
        launchCameraIntent(call);
    }

    @PermissionCallback
    private void handleCameraPermissionResult(PluginCall call) {
        Context context = getContext();
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            markNativePickerFinished(context, null);
            if (call != null) {
                call.resolve(buildErrorResult(false, true, "未授予相机权限，请在系统设置中允许拍照权限后重试"));
            }
            return;
        }
        launchCameraIntent(call);
    }

    private void launchCameraIntent(PluginCall call) {
        try {
            Context context = getContext();
            File cacheDir = new File(context.getCacheDir(), "chat_camera_tmp");
            if (!cacheDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                cacheDir.mkdirs();
            }
            File photoFile = File.createTempFile("cam_" + System.currentTimeMillis() + "_", ".jpg", cacheDir);
            synchronized (SESSION_LOCK) {
                prefs(context).edit().putString(KEY_PENDING_CAMERA_PATH, photoFile.getAbsolutePath()).commit();
            }

            Uri photoUri = FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                photoFile
            );
            Intent cameraIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            cameraIntent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
            cameraIntent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (cameraIntent.resolveActivity(context.getPackageManager()) == null) {
                cleanupFile(photoFile.getAbsolutePath());
                markNativePickerFinished(context, null);
                call.resolve(buildErrorResult(false, false, "当前设备未找到可用的系统相机应用"));
                return;
            }
            saveCall(call);
            startActivityForResult(call, cameraIntent, "handleCaptureImageResult");
        } catch (Exception e) {
            Log.e(TAG, "launchCameraIntent failed", e);
            markNativePickerFinished(getContext(), null);
            call.resolve(buildErrorResult(false, false, "调起系统相机失败: " + safeMsg(e)));
        }
    }

    @ActivityCallback
    private void handleCaptureImageResult(PluginCall call, ActivityResult result) {
        final Context appCtx = getContext().getApplicationContext();
        final SharedPreferences sp = prefs(appCtx);
        final String sid = sp.getString(KEY_SESSION_ID, "");
        final String scope = sp.getString(KEY_SESSION_SCOPE, "wechat_private");
        final String targetId = sp.getString(KEY_SESSION_TARGET_ID, "");
        final int maxDim = sp.getInt(KEY_SESSION_MAX_DIM, DEFAULT_MAX_DIM);
        final int maxBytes = sp.getInt(KEY_SESSION_MAX_BYTES, DEFAULT_MAX_BYTES);
        final int quality = sp.getInt(KEY_SESSION_QUALITY, DEFAULT_QUALITY);
        final String filePath = sp.getString(KEY_PENDING_CAMERA_PATH, null);
        synchronized (SESSION_LOCK) {
            sp.edit().remove(KEY_PENDING_CAMERA_PATH).commit();
        }

        if (result == null || result.getResultCode() != Activity.RESULT_OK || filePath == null) {
            cleanupFile(filePath);
            markNativePickerFinished(appCtx, sid);
            if (call != null) {
                JSObject cancelled = buildErrorResult(true, false, "已取消拍照");
                cancelled.put("sessionId", sid);
                cancelled.put("scope", scope);
                cancelled.put("targetId", targetId);
                call.resolve(cancelled);
            }
            return;
        }

        PICKER_EXECUTOR.execute(() -> {
            try {
                File f = new File(filePath);
                if (!f.exists() || f.length() == 0) {
                    cleanupFile(filePath);
                    throw new IllegalStateException("未能读取拍摄的照片文件");
                }
                EncodedImage encoded = decodeRotateAndCompress(() -> new FileInputStream(f), maxDim, maxBytes, quality);
                cleanupFile(filePath);
                if (encoded == null || encoded.bytes == null || encoded.bytes.length == 0) {
                    throw new IllegalStateException("处理相机照片失败");
                }
                String b64 = Base64.encodeToString(encoded.bytes, Base64.NO_WRAP);
                if (call != null) {
                    markNativePickerFinished(appCtx, sid);
                    JSObject ok = new JSObject();
                    ok.put("success", true);
                    ok.put("cancelled", false);
                    ok.put("permissionDenied", false);
                    ok.put("dataUrl", "data:image/jpeg;base64," + b64);
                    ok.put("width", encoded.width);
                    ok.put("height", encoded.height);
                    ok.put("sizeBytes", encoded.bytes.length);
                    ok.put("mimeType", "image/jpeg");
                    ok.put("fileName", f.getName());
                    ok.put("source", "android_camera");
                    ok.put("sessionId", sid);
                    ok.put("scope", scope);
                    ok.put("targetId", targetId);
                    call.resolve(ok);
                } else {
                    savePendingImageResult(appCtx, sid, scope, targetId, "android_camera", f.getName(), encoded);
                    markNativePickerFinished(appCtx, sid);
                }
            } catch (Exception e) {
                cleanupFile(filePath);
                Log.e(TAG, "handleCaptureImageResult error", e);
                String errMsg = "处理相机照片失败: " + safeMsg(e);
                if (call != null) {
                    markNativePickerFinished(appCtx, sid);
                    JSObject err = buildErrorResult(false, false, errMsg);
                    err.put("sessionId", sid);
                    err.put("scope", scope);
                    err.put("targetId", targetId);
                    call.resolve(err);
                } else {
                    savePendingErrorResult(appCtx, sid, scope, targetId, errMsg, false);
                    markNativePickerFinished(appCtx, sid);
                }
            }
        });
    }

    @PluginMethod
    public void consumePendingPickedImage(PluginCall call) {
        Context appCtx = getContext().getApplicationContext();
        JSObject out = new JSObject();
        out.put("hasPending", false);

        synchronized (SESSION_LOCK) {
            SharedPreferences sp = prefs(appCtx);
            if (!sp.getBoolean(KEY_RESULT_READY, false)) {
                call.resolve(out);
                return;
            }
            long createdAt = sp.getLong(KEY_RESULT_CREATED_AT, 0L);
            if (createdAt > 0L && (System.currentTimeMillis() - createdAt) > PENDING_RESULT_TTL_MS) {
                clearPendingResultInternal(appCtx, sp);
                out.put("hasPending", true);
                out.put("success", false);
                out.put("cancelled", false);
                out.put("error", "暂存的所选图片已过期，请重新选择");
                call.resolve(out);
                return;
            }

            boolean success = sp.getBoolean(KEY_RESULT_SUCCESS, false);
            boolean cancelled = sp.getBoolean(KEY_RESULT_CANCELLED, false);
            boolean permDenied = sp.getBoolean(KEY_RESULT_PERMISSION_DENIED, false);
            String error = sp.getString(KEY_RESULT_ERROR, "");
            String sid = sp.getString(KEY_RESULT_SESSION_ID, "");
            String scope = sp.getString(KEY_RESULT_SCOPE, "");
            String targetId = sp.getString(KEY_RESULT_TARGET_ID, "");
            String source = sp.getString(KEY_RESULT_SOURCE, "android_photo_picker");
            String fileName = sp.getString(KEY_RESULT_FILE_NAME, "");
            String filePath = sp.getString(KEY_RESULT_FILE_PATH, "");
            int width = sp.getInt(KEY_RESULT_WIDTH, 0);
            int height = sp.getInt(KEY_RESULT_HEIGHT, 0);
            int sizeBytes = sp.getInt(KEY_RESULT_SIZE_BYTES, 0);

            out.put("hasPending", true);
            out.put("sessionId", sid);
            out.put("scope", scope);
            out.put("targetId", targetId);
            out.put("source", source);
            out.put("fileName", fileName);
            out.put("cancelled", cancelled);
            out.put("permissionDenied", permDenied);

            if (success && !filePath.isEmpty()) {
                try {
                    File f = new File(filePath);
                    if (!f.exists() || f.length() == 0) {
                        clearPendingResultInternal(appCtx, sp);
                        out.put("success", false);
                        out.put("error", "恢复所选图片失败：缓存文件已不存在，请重新选择");
                        call.resolve(out);
                        return;
                    }
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    try (FileInputStream fis = new FileInputStream(f)) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = fis.read(buf)) != -1) {
                            baos.write(buf, 0, n);
                        }
                    }
                    String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                    clearPendingResultInternal(appCtx, sp);
                    out.put("success", true);
                    out.put("dataUrl", "data:image/jpeg;base64," + b64);
                    out.put("mimeType", "image/jpeg");
                    out.put("width", width);
                    out.put("height", height);
                    out.put("sizeBytes", sizeBytes > 0 ? sizeBytes : baos.size());
                    call.resolve(out);
                    return;
                } catch (Exception e) {
                    clearPendingResultInternal(appCtx, sp);
                    out.put("success", false);
                    out.put("error", "恢复所选图片失败: " + safeMsg(e));
                    call.resolve(out);
                    return;
                }
            }

            clearPendingResultInternal(appCtx, sp);
            out.put("success", false);
            out.put("error", error);
            call.resolve(out);
        }
    }

    private static void savePendingImageResult(
        Context appCtx,
        String sessionId,
        String scope,
        String targetId,
        String source,
        String fileName,
        EncodedImage encoded
    ) {
        synchronized (SESSION_LOCK) {
            try {
                File dir = new File(appCtx.getCacheDir(), "pending_chat_image_cache");
                if (!dir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    dir.mkdirs();
                }
                File target = new File(dir, "pending_" + System.currentTimeMillis() + ".jpg");
                try (FileOutputStream fos = new FileOutputStream(target)) {
                    fos.write(encoded.bytes);
                    fos.flush();
                }
                SharedPreferences sp = prefs(appCtx);
                String oldPath = sp.getString(KEY_RESULT_FILE_PATH, null);
                if (oldPath != null && !oldPath.equals(target.getAbsolutePath())) {
                    cleanupFile(oldPath);
                }
                sp.edit()
                    .putBoolean(KEY_RESULT_READY, true)
                    .putString(KEY_RESULT_SESSION_ID, sessionId != null ? sessionId : "")
                    .putString(KEY_RESULT_SCOPE, scope != null ? scope : "")
                    .putString(KEY_RESULT_TARGET_ID, targetId != null ? targetId : "")
                    .putBoolean(KEY_RESULT_SUCCESS, true)
                    .putBoolean(KEY_RESULT_CANCELLED, false)
                    .putBoolean(KEY_RESULT_PERMISSION_DENIED, false)
                    .putString(KEY_RESULT_ERROR, "")
                    .putString(KEY_RESULT_SOURCE, source != null ? source : "android_photo_picker")
                    .putString(KEY_RESULT_FILE_PATH, target.getAbsolutePath())
                    .putString(KEY_RESULT_FILE_NAME, fileName != null ? fileName : "")
                    .putInt(KEY_RESULT_WIDTH, encoded.width)
                    .putInt(KEY_RESULT_HEIGHT, encoded.height)
                    .putInt(KEY_RESULT_SIZE_BYTES, encoded.bytes.length)
                    .putLong(KEY_RESULT_CREATED_AT, System.currentTimeMillis())
                    .commit();
            } catch (Exception e) {
                Log.e(TAG, "savePendingImageResult failed", e);
                savePendingErrorResult(appCtx, sessionId, scope, targetId, "缓存所选图片失败: " + safeMsg(e), false);
            }
        }
    }

    private static void savePendingErrorResult(
        Context appCtx,
        String sessionId,
        String scope,
        String targetId,
        String errorMsg,
        boolean permissionDenied
    ) {
        synchronized (SESSION_LOCK) {
            SharedPreferences sp = prefs(appCtx);
            String oldPath = sp.getString(KEY_RESULT_FILE_PATH, null);
            if (oldPath != null) cleanupFile(oldPath);
            sp.edit()
                .putBoolean(KEY_RESULT_READY, true)
                .putString(KEY_RESULT_SESSION_ID, sessionId != null ? sessionId : "")
                .putString(KEY_RESULT_SCOPE, scope != null ? scope : "")
                .putString(KEY_RESULT_TARGET_ID, targetId != null ? targetId : "")
                .putBoolean(KEY_RESULT_SUCCESS, false)
                .putBoolean(KEY_RESULT_CANCELLED, false)
                .putBoolean(KEY_RESULT_PERMISSION_DENIED, permissionDenied)
                .putString(KEY_RESULT_ERROR, errorMsg != null ? errorMsg : "读取图片失败")
                .putString(KEY_RESULT_FILE_PATH, "")
                .putLong(KEY_RESULT_CREATED_AT, System.currentTimeMillis())
                .commit();
        }
    }

    private static void clearPendingResultInternal(Context appCtx, SharedPreferences sp) {
        String oldPath = sp.getString(KEY_RESULT_FILE_PATH, null);
        if (oldPath != null && !oldPath.isEmpty()) {
            cleanupFile(oldPath);
        }
        sp.edit()
            .putBoolean(KEY_RESULT_READY, false)
            .remove(KEY_RESULT_FILE_PATH)
            .remove(KEY_RESULT_SESSION_ID)
            .remove(KEY_RESULT_SCOPE)
            .remove(KEY_RESULT_TARGET_ID)
            .remove(KEY_RESULT_ERROR)
            .remove(KEY_RESULT_FILE_NAME)
            .commit();
    }

    private interface StreamSupplier {
        InputStream open() throws Exception;
    }

    private static class EncodedImage {
        final byte[] bytes;
        final int width;
        final int height;
        EncodedImage(byte[] bytes, int width, int height) {
            this.bytes = bytes;
            this.width = width;
            this.height = height;
        }
    }

    private static EncodedImage decodeRotateAndCompress(
        StreamSupplier supplier,
        int maxDim,
        int maxBytes,
        int startQuality
    ) throws Exception {
        // 1. Read EXIF orientation if supported (API 24+ supports InputStream)
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try (InputStream exifStream = supplier.open()) {
                if (exifStream != null) {
                    ExifInterface exif = new ExifInterface(exifStream);
                    orientation = exif.getAttributeInt(
                        ExifInterface.TAG_ORIENTATION,
                        ExifInterface.ORIENTATION_NORMAL
                    );
                }
            } catch (Exception ignored) {
                // Non-EXIF formats like PNG/WebP safely fall back to normal orientation
            }
        }

        // 2. Probe dimensions
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream probe = supplier.open()) {
            if (probe == null) return null;
            BitmapFactory.decodeStream(probe, null, bounds);
        }
        int w = bounds.outWidth;
        int h = bounds.outHeight;
        if (w <= 0 || h <= 0) return null;

        int inSample = 1;
        while ((w / inSample) > maxDim * 2 || (h / inSample) > maxDim * 2) {
            inSample *= 2;
        }

        // 3. Decode sampled bitmap
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = Math.max(1, inSample);
        Bitmap bitmap;
        try (InputStream decode = supplier.open()) {
            if (decode == null) return null;
            bitmap = BitmapFactory.decodeStream(decode, null, opts);
        }
        if (bitmap == null) return null;

        // 4. Apply EXIF rotation
        int rotateDeg = 0;
        if (orientation == ExifInterface.ORIENTATION_ROTATE_90) rotateDeg = 90;
        else if (orientation == ExifInterface.ORIENTATION_ROTATE_180) rotateDeg = 180;
        else if (orientation == ExifInterface.ORIENTATION_ROTATE_270) rotateDeg = 270;
        if (rotateDeg != 0) {
            Matrix m = new Matrix();
            m.postRotate(rotateDeg);
            Bitmap rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), m, true);
            if (rotated != bitmap) {
                bitmap.recycle();
                bitmap = rotated;
            }
        }

        // 5. Scale down strictly to maxDim
        int curW = bitmap.getWidth();
        int curH = bitmap.getHeight();
        if (curW > maxDim || curH > maxDim) {
            float scale = Math.min((float) maxDim / curW, (float) maxDim / curH);
            int targetW = Math.max(1, Math.round(curW * scale));
            int targetH = Math.max(1, Math.round(curH * scale));
            Bitmap scaled = Bitmap.createScaledBitmap(bitmap, targetW, targetH, true);
            if (scaled != bitmap) {
                bitmap.recycle();
                bitmap = scaled;
            }
        }

        // 6. Adaptive JPEG compression
        int quality = startQuality;
        byte[] outBytes;
        while (true) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, baos);
            outBytes = baos.toByteArray();
            if (outBytes.length <= maxBytes || quality <= 42) {
                break;
            }
            quality -= 10;
        }
        int finalW = bitmap.getWidth();
        int finalH = bitmap.getHeight();
        bitmap.recycle();
        return new EncodedImage(outBytes, finalW, finalH);
    }

    private static String queryDisplayName(Context context, Uri uri) {
        try (Cursor cursor = context.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null) return name;
                }
            }
        } catch (Exception ignored) {}
        return "";
    }

    private static JSObject buildErrorResult(boolean cancelled, boolean permissionDenied, String message) {
        JSObject obj = new JSObject();
        obj.put("success", false);
        obj.put("cancelled", cancelled);
        obj.put("permissionDenied", permissionDenied);
        obj.put("error", message != null ? message : "图片选择失败");
        return obj;
    }

    private static void cleanupFile(String path) {
        if (path == null || path.isEmpty()) return;
        try {
            File f = new File(path);
            if (f.exists()) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        } catch (Exception ignored) {}
    }

    private static String safeMsg(Throwable t) {
        String m = t != null ? t.getMessage() : null;
        return (m != null && !m.trim().isEmpty()) ? m.trim() : (t != null ? t.getClass().getSimpleName() : "unknown");
    }
}
