package com.aistudio.aiphone.plugins;

import android.Manifest;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.AppOpsManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.accessibility.AccessibilityManager;
import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import android.content.pm.ApplicationInfo;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;

import com.aistudio.aiphone.MainActivity;
import com.aistudio.aiphone.R;
import com.getcapacitor.JSArray;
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
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import android.content.IntentFilter;
import android.content.pm.ResolveInfo;
import android.os.BatteryManager;
import android.os.SystemClock;
import android.util.LruCache;
import com.aistudio.aiphone.alarm.ScheduledAlarmManager;
import com.aistudio.aiphone.applock.AppLockOverlayController;
import com.aistudio.aiphone.applock.AppLockStore;
import com.aistudio.aiphone.applock.NativeAppLimitMonitor;
import com.aistudio.aiphone.guard.AiCapabilityGuard;
import com.aistudio.aiphone.media.ScreenCaptureActivity;
import com.aistudio.aiphone.media.ScreenCaptureService;
import com.aistudio.aiphone.screen.ScreenSensitivityDetector;
import com.aistudio.aiphone.screen.ScreenViewErrorCodes;
import com.aistudio.aiphone.screen.ScreenViewNoticeManager;
import com.aistudio.aiphone.screen.VisionConfigStore;
import com.aistudio.aiphone.services.AiAccessibilityService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "AndroidPermissionBridge",
    permissions = {
        @Permission(
            alias = "camera",
            strings = { Manifest.permission.CAMERA }
        ),
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        ),
        @Permission(
            alias = "geolocation",
            strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }
        ),
        @Permission(
            alias = "notification",
            strings = { "android.permission.POST_NOTIFICATIONS" }
        )
    }
)
public class AndroidPermissionBridge extends Plugin {
    private static final String TAG = "AndroidPermissionBridge";
    private static final String NOTIF_TAG = "AiMessageNotification";
    private static final String LAUNCHER_TAG = "LauncherAppearance";
    public static final String CHANNEL_ID = "ai_messages_v1";
    public static final String CHANNEL_NAME = "AI消息提醒";
    public static final String CHANNEL_DESCRIPTION = "显示AI角色的新消息和主动关怀";
    public static final String PREFS_NAME = "aiphone_notification_prefs";
    public static final String KEY_PENDING_AI_ID = "pending_notification_ai_id";
    public static final String ACTION_OPEN_AI_CHAT = "OPEN_AI_CHAT";
    private static final int MAX_AVATAR_BYTES = 2 * 1024 * 1024;
    private static final int MAX_AVATAR_DIM = 192;
    private static final int NOTIF_AVATAR_SIZE = 128;
    private static final float NOTIF_AVATAR_CORNER_RADIUS = 12f;

    private static final ExecutorService AVATAR_EXECUTOR = Executors.newFixedThreadPool(2);
    private static final ExecutorService SCREEN_VIEW_EXECUTOR = Executors.newFixedThreadPool(2);
    private static final LruCache<String, String> APP_ICON_BASE64_CACHE = new LruCache<>(64);
    private volatile String pendingCameraPhotoPath = null;
    private volatile boolean screenCaptureInFlight = false;

    @Override
    public void load() {
        super.load();
        Context context = getContext();
        ensureAiMessageNotificationChannel(context);
        NativeAppLimitMonitor monitor = NativeAppLimitMonitor.getInstance(context);
        monitor.attach();
        NativeAppLimitMonitor.setInAppAskDispatcher(payload -> {
            try {
                if (getBridge() != null && hasListeners("appLimitAskRequest")) {
                    notifyListeners("appLimitAskRequest", new JSObject(payload.toString()));
                    return true;
                }
            } catch (Throwable t) {
                Log.w(TAG, "dispatchInAppAsk failed, falling back to notification", t);
            }
            return false;
        });
    }

    @Override
    protected void handleOnDestroy() {
        NativeAppLimitMonitor.setInAppAskDispatcher(null);
        super.handleOnDestroy();
    }

    public static void savePendingNotificationAiId(Context context, String aiId) {
        if (context == null || aiId == null || aiId.trim().isEmpty()) {
            return;
        }
        try {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putString(KEY_PENDING_AI_ID, aiId.trim()).apply();
            Log.i(NOTIF_TAG, "Saved pending notification tap aiId=" + aiId.trim());
        } catch (Exception e) {
            Log.w(NOTIF_TAG, "Failed to save pending notification aiId", e);
        }
    }

    public static String consumePendingNotificationAiId(Context context) {
        if (context == null) {
            return null;
        }
        try {
            SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String aiId = prefs.getString(KEY_PENDING_AI_ID, null);
            if (aiId != null) {
                prefs.edit().remove(KEY_PENDING_AI_ID).apply();
                Log.i(NOTIF_TAG, "Consumed pending notification tap aiId=" + aiId);
            }
            return aiId;
        } catch (Exception e) {
            Log.w(NOTIF_TAG, "Failed to consume pending notification aiId", e);
            return null;
        }
    }

    @PluginMethod
    public void getEnvironmentInfo(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("isNativeAndroid", true);
        ret.put("sdkVersion", Build.VERSION.SDK_INT);
        ret.put("model", Build.MODEL);
        ret.put("manufacturer", Build.MANUFACTURER);
        ret.put("packageName", getContext().getPackageName());
        call.resolve(ret);
    }

    @PluginMethod
    public void setAiPermissionsPaused(PluginCall call) {
        try {
            boolean paused = Boolean.TRUE.equals(call.getBoolean("paused", false));
            String reason = call.getString("reason", "用户开启今天别打扰我");
            AiCapabilityGuard.PauseStateSnapshot snap = AiCapabilityGuard.setPaused(getContext(), paused, reason);
            JSObject ret = new JSObject(snap.toJson().toString());
            ret.put("success", true);
            call.resolve(ret);
        } catch (Throwable t) {
            call.resolve(createResult(false, "设置全局暂停开关失败: " + t.getClass().getSimpleName()));
        }
    }

    @PluginMethod
    public void getAiPermissionsPausedState(PluginCall call) {
        try {
            AiCapabilityGuard.PauseStateSnapshot snap = AiCapabilityGuard.getStateSnapshot(getContext());
            JSObject ret = new JSObject(snap.toJson().toString());
            ret.put("success", true);
            call.resolve(ret);
        } catch (Throwable t) {
            JSObject fail = createResult(false, "读取全局暂停状态失败");
            fail.put("paused", false);
            call.resolve(fail);
        }
    }

    @PluginMethod
    public void acknowledgeAiPauseSync(PluginCall call) {
        AiCapabilityGuard.clearPendingUnpauseSyncFlag(getContext());
        call.resolve(createResult(true, "已确认同步恢复状态"));
    }

    @PluginMethod
    public void vibrateDevice(PluginCall call) {
        try {
            String caller = call.getString("caller", "ai");
            if (!"user_ui".equals(caller)) {
                AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(getContext(), "设备震动反馈");
                if (!guard.allowed) {
                    call.resolve(buildPausedDenial(guard));
                    return;
                }
            }
            long durationMs = Math.max(20L, Math.min(2000L, call.getInt("durationMs", 120)));
            Vibrator vibrator = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator == null || !vibrator.hasVibrator()) {
                call.resolve(createResult(false, "当前设备不支持振动"));
                return;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE));
            } else {
                vibrator.vibrate(durationMs);
            }
            call.resolve(createResult(true, "振动已真实执行"));
        } catch (Throwable t) {
            call.reject("振动执行失败: " + t.getClass().getSimpleName());
        }
    }

    /**
     * Check real permission statuses directly against Android OS APIs.
     * Guaranteed no fake data or simulated values.
     */
    @PluginMethod
    public void checkAllPermissions(PluginCall call) {
        Context context = getContext();
        JSObject ret = new JSObject();

        // 1. Notification (NotificationManagerCompat.areNotificationsEnabled + Android 13+ POST_NOTIFICATIONS)
        boolean notifEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled();
        boolean postNotifGranted = isPostNotificationsGranted(context);
        boolean notifGranted = notifEnabled && postNotifGranted;
        ret.put("notification", notifGranted ? "GRANTED" : "DENIED");

        // 2. NotificationListenerService (enabled_notification_listeners)
        boolean notifListenerGranted = checkNotificationListenerGranted(context);
        ret.put("notification_listener", notifListenerGranted ? "GRANTED" : "DENIED");

        // 3. UsageStatsManager / Usage Access (AppOpsManager.OPSTR_GET_USAGE_STATS)
        boolean usageGranted = checkUsageStatsGranted(context);
        ret.put("usage_stats", usageGranted ? "GRANTED" : "DENIED");

        // 4. Floating Window (Settings.canDrawOverlays)
        boolean overlayGranted = checkOverlayGranted(context);
        ret.put("floating_window", overlayGranted ? "GRANTED" : "DENIED");

        // 5. AccessibilityService (AccessibilityManager.getEnabledAccessibilityServiceList)
        boolean accessibilityGranted = checkAccessibilityGranted(context);
        ret.put("accessibility", accessibilityGranted ? "GRANTED" : "DENIED");

        // 6. Battery Optimization (PowerManager.isIgnoringBatteryOptimizations)
        boolean batteryIgnored = checkBatteryOptimizationIgnored(context);
        ret.put("battery_optimization", batteryIgnored ? "GRANTED" : "DENIED");

        // 7. Background Execution (WakeLock + Battery)
        ret.put("background_execution", (batteryIgnored && notifGranted) ? "GRANTED" : "DENIED");

        // 8. Runtime: Camera
        boolean cameraGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
        ret.put("camera", cameraGranted ? "GRANTED" : "DENIED");

        // 9. Runtime: Microphone
        boolean micGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        ret.put("microphone", micGranted ? "GRANTED" : "DENIED");

        // 10. Runtime: Geolocation (Fine or Coarse)
        boolean fineLoc = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarseLoc = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        ret.put("geolocation", (fineLoc || coarseLoc) ? "GRANTED" : "DENIED");

        // 11. Runtime: Media / Storage
        boolean mediaGranted = checkMediaStorageGranted(context);
        ret.put("media_storage", mediaGranted ? "GRANTED" : "DENIED");

        // 12. Bluetooth
        boolean btGranted = checkBluetoothGranted(context);
        ret.put("bluetooth", btGranted ? "GRANTED" : "DENIED");

        // 13. Screen capture (Default: Android 11+ AccessibilityService.takeScreenshot single-frame capture)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            ret.put("screen_capture", "UNSUPPORTED");
        } else if (accessibilityGranted && AiAccessibilityService.isRunning()) {
            ret.put("screen_capture", "GRANTED");
        } else {
            ret.put("screen_capture", "DENIED");
        }

        // 14. Vendor autostart (OEM specific settings page required)
        ret.put("vendor_autostart", "SETTINGS_REQUIRED");

        call.resolve(ret);
    }

    /**
     * Request a specific permission or navigate directly to its designated Android system settings page.
     */
    @PluginMethod
    public void requestPermission(PluginCall call) {
        String id = call.getString("id", "");
        Context context = getContext();

        try {
            switch (id) {
                case "usage_stats":
                    openUsageStatsSettings(context);
                    call.resolve(createResult(true, "已打开 Android 使用情况访问权限设置页，请开启授权后返回"));
                    break;

                case "notification_listener":
                    openNotificationListenerSettings(context);
                    call.resolve(createResult(true, "已打开 Android 通知使用权设置页，请允许小手机通知监听助手后返回"));
                    break;

                case "floating_window":
                    openOverlaySettings(context);
                    call.resolve(createResult(true, "已打开 Android 悬浮窗 (显示在其他应用上层) 设置页，请开启授权后返回"));
                    break;

                case "accessibility":
                case "screen_capture":
                    openAccessibilitySettings(context);
                    call.resolve(createResult(true, "已打开 Android 无障碍设置页，请找到并开启【AI手机界面辅助无障碍服务】后返回"));
                    break;

                case "battery_optimization":
                    openBatteryOptimizationSettings(context);
                    call.resolve(createResult(true, "已请求忽略电池优化白名单 / 打开电池管理页面"));
                    break;

                case "vendor_autostart":
                    openVendorAutostartSettings(context);
                    call.resolve(createResult(true, "已尝试调起设备厂商自启动/后台保护设置"));
                    break;

                case "notification":
                    if (Build.VERSION.SDK_INT >= 33) {
                        // Request runtime POST_NOTIFICATIONS first if not granted
                        if (!isPostNotificationsGranted(context)) {
                            requestPermissionForAlias("notification", call, "permissionCallback");
                            return;
                        }
                    }
                    // If below 33 or runtime already granted (e.g., OS toggle off), open notification settings
                    openAppNotificationSettings(context);
                    call.resolve(createResult(true, "已打开通知设置页"));
                    break;

                case "camera":
                    if (getPermissionState("camera") != com.getcapacitor.PermissionState.GRANTED) {
                        requestPermissionForAlias("camera", call, "permissionCallback");
                        return;
                    }
                    call.resolve(createResult(true, "相机权限已处于授权状态"));
                    break;

                case "microphone":
                    if (getPermissionState("microphone") != com.getcapacitor.PermissionState.GRANTED) {
                        requestPermissionForAlias("microphone", call, "permissionCallback");
                        return;
                    }
                    call.resolve(createResult(true, "麦克风权限已处于授权状态"));
                    break;

                case "geolocation":
                    if (getPermissionState("geolocation") != com.getcapacitor.PermissionState.GRANTED) {
                        requestPermissionForAlias("geolocation", call, "permissionCallback");
                        return;
                    }
                    call.resolve(createResult(true, "位置权限已处于授权状态"));
                    break;

                case "media_storage":
                case "background_execution":
                default:
                    openAppDetailsSettings(context);
                    call.resolve(createResult(true, "已打开应用详情页面"));
                    break;
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to request permission / open settings for: " + id, e);
            // Fallback: open application details settings
            try {
                openAppDetailsSettings(context);
                call.resolve(createResult(true, "已降级打开小手机应用详情设置页"));
            } catch (Exception ex) {
                call.reject("无法打开系统设置: " + ex.getMessage());
            }
        }
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        // Re-check and resolve to caller
        checkAllPermissions(call);
    }

    @PluginMethod
    public void openSystemSettings(PluginCall call) {
        String target = call.getString("target", "app_details");
        Context context = getContext();

        try {
            if ("usage_stats".equals(target)) {
                openUsageStatsSettings(context);
            } else if ("notification_listener".equals(target)) {
                openNotificationListenerSettings(context);
            } else if ("floating_window".equals(target)) {
                openOverlaySettings(context);
            } else if ("accessibility".equals(target)) {
                openAccessibilitySettings(context);
            } else if ("battery_optimization".equals(target)) {
                openBatteryOptimizationSettings(context);
            } else if ("battery_settings".equals(target) || "battery".equals(target)) {
                openBatteryUsageOrSaverSettings(context);
            } else if ("alarm_settings".equals(target) || "exact_alarm".equals(target)) {
                openExactAlarmSettings(context);
            } else if ("notification".equals(target)) {
                openAppNotificationSettings(context);
            } else if ("vendor_autostart".equals(target)) {
                openVendorAutostartSettings(context);
            } else {
                openAppDetailsSettings(context);
            }
            call.resolve(createResult(true, "已跳转系统设置"));
        } catch (Exception e) {
            openAppDetailsSettings(context);
            call.resolve(createResult(true, "已降级打开应用详情设置页"));
        }
    }

    /**
     * Inspect real Android notification system diagnostics (permissions, channel, importance).
     */
    @PluginMethod
    public void getNotificationDiagnostics(PluginCall call) {
        Context context = getContext();
        ensureAiMessageNotificationChannel(context);

        boolean postGranted = isPostNotificationsGranted(context);
        boolean notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled();
        boolean channelExists = true;
        int channelImportance = NotificationManagerCompat.IMPORTANCE_HIGH;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationChannel channel = nm != null ? nm.getNotificationChannel(CHANNEL_ID) : null;
            channelExists = channel != null;
            channelImportance = channel != null ? channel.getImportance() : NotificationManager.IMPORTANCE_NONE;
        }

        JSObject ret = new JSObject();
        ret.put("isNativeAndroid", true);
        ret.put("sdkVersion", Build.VERSION.SDK_INT);
        ret.put("postNotificationsGranted", postGranted);
        ret.put("notificationsEnabled", notificationsEnabled);
        ret.put("channelId", CHANNEL_ID);
        ret.put("channelExists", channelExists);
        ret.put("channelImportance", channelImportance);
        call.resolve(ret);
    }

    /**
     * Read and clear any pending AI chat target stored by a notification tap.
     */
    @PluginMethod
    public void consumePendingNotificationAction(PluginCall call) {
        String aiId = consumePendingNotificationAiId(getContext());
        JSObject ret = new JSObject();
        boolean hasPending = aiId != null && !aiId.isEmpty();
        ret.put("hasPendingAction", hasPending);
        ret.put("aiId", hasPending ? aiId : "");
        call.resolve(ret);
    }

    /**
     * Post a genuine Android status bar / notification drawer message using NotificationCompat.
     */
    @PluginMethod
    public void showAiMessageNotification(PluginCall call) {
        final Context context = getContext().getApplicationContext();
        final String aiId = call.getString("aiId", "default_ai");
        final String title = call.getString("title", "").trim();
        final String body = call.getString("body", "").trim();
        final String avatar = call.getString("avatar", "");
        final Integer notifIdObj = call.getInt("notificationId");
        final int notificationId = notifIdObj != null ? notifIdObj : 0;
        final Long tsObj = call.getLong("timestamp");
        final long timestamp = (tsObj != null && tsObj > 0) ? tsObj : System.currentTimeMillis();
        final String groupKey = call.getString("groupKey", "ai_chat_" + aiId);

        if (notificationId <= 0 || title.isEmpty() || body.isEmpty()) {
            Log.w(NOTIF_TAG, "Invalid notification arguments: id=" + notificationId);
            call.resolve(createNotifResult(false, "INVALID_ARGUMENT", "通知参数不完整 (title/body/notificationId 无效)", notificationId));
            return;
        }

        AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(context, "AI 系统通知");
        if (!guard.allowed) {
            call.resolve(createNotifResult(false, guard.errorCode, guard.reason, notificationId));
            return;
        }

        if (!isPostNotificationsGranted(context)) {
            Log.w(NOTIF_TAG, "POST_NOTIFICATIONS permission denied on Android 13+");
            call.resolve(createNotifResult(false, "NOTIFICATION_PERMISSION_DENIED", "缺少 Android 13+ POST_NOTIFICATIONS 通知权限", notificationId));
            return;
        }

        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            Log.w(NOTIF_TAG, "App notifications disabled in Android OS settings");
            call.resolve(createNotifResult(false, "NOTIFICATIONS_DISABLED", "Android 系统已关闭本应用的通知开关", notificationId));
            return;
        }

        ensureAiMessageNotificationChannel(context);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationChannel channel = nm != null ? nm.getNotificationChannel(CHANNEL_ID) : null;
            if (channel == null || channel.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                Log.w(NOTIF_TAG, "Notification channel disabled or missing: " + CHANNEL_ID);
                call.resolve(createNotifResult(false, "CHANNEL_DISABLED", "AI消息提醒通知渠道已被系统或用户关闭", notificationId));
                return;
            }
        }

        try {
            final PendingIntent contentIntent = createChatPendingIntent(context, aiId, notificationId);
            final Bitmap fallbackLargeIcon = loadDefaultAppIconBitmap(context);

            Notification initialNotification = buildAiMessageNotification(
                context,
                title,
                body,
                timestamp,
                groupKey,
                contentIntent,
                fallbackLargeIcon,
                false
            );

            NotificationManagerCompat.from(context).notify(notificationId, initialNotification);
            final String avatarSourceType = classifyAvatarSource(avatar);
            Log.i(NOTIF_TAG, "Notification posted id=" + notificationId + ", aiId=" + aiId + ", avatarSourceType=" + avatarSourceType);

            // Asynchronously decode/fetch AI avatar without blocking status bar delivery
            if (avatar != null && !avatar.trim().isEmpty() && !avatar.startsWith("blob:")) {
                final String avatarSource = avatar.trim();
                AVATAR_EXECUTOR.execute(() -> {
                    try {
                        Bitmap avatarBitmap = loadAvatarBitmapSafely(context, avatarSource, aiId);
                        if (avatarBitmap != null) {
                            if (!isPostNotificationsGranted(context) || !NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                                avatarBitmap.recycle();
                                return;
                            }
                            PendingIntent refreshIntent = createChatPendingIntent(context, aiId, notificationId);
                            Notification updatedNotification = buildAiMessageNotification(
                                context,
                                title,
                                body,
                                timestamp,
                                groupKey,
                                refreshIntent,
                                avatarBitmap,
                                true
                            );
                            NotificationManagerCompat.from(context).notify(notificationId, updatedNotification);
                            Log.i(
                                NOTIF_TAG,
                                "Updated notification rounded-square avatar id=" + notificationId
                                    + ", aiId=" + aiId
                                    + ", dim=" + avatarBitmap.getWidth() + "x" + avatarBitmap.getHeight()
                                    + ", fallbackUsed=false"
                            );
                        } else {
                            Log.w(
                                NOTIF_TAG,
                                "Avatar decode returned null, keeping default app icon fallback=true, id=" + notificationId
                                    + ", aiId=" + aiId
                                    + ", sourceType=" + avatarSourceType
                            );
                        }
                    } catch (SecurityException se) {
                        Log.w(NOTIF_TAG, "Permission revoked while updating avatar for id=" + notificationId);
                    } catch (Throwable t) {
                        Log.w(
                            NOTIF_TAG,
                            "Async avatar load skipped for id=" + notificationId
                                + ", aiId=" + aiId
                                + ", sourceType=" + avatarSourceType
                                + ", ex=" + t.getClass().getSimpleName()
                                + ", fallbackUsed=true"
                        );
                    }
                });
            } else {
                Log.i(
                    NOTIF_TAG,
                    "No usable avatar string supplied, using default app icon fallback=true, id=" + notificationId
                        + ", aiId=" + aiId
                        + ", sourceType=" + avatarSourceType
                );
            }

            call.resolve(createNotifResult(true, "NOTIFICATION_POSTED", "已向Android系统提交状态栏通知", notificationId));
        } catch (SecurityException se) {
            Log.e(NOTIF_TAG, "SecurityException posting notification id=" + notificationId, se);
            call.resolve(createNotifResult(false, "NOTIFICATION_PERMISSION_DENIED", "系统拒绝发送通知: " + se.getMessage(), notificationId));
        } catch (Exception e) {
            Log.e(NOTIF_TAG, "Failed to post notification id=" + notificationId, e);
            call.resolve(createNotifResult(false, "NOTIFICATION_POST_FAILED", "发送Android通知失败: " + e.getMessage(), notificationId));
        }
    }

    private boolean isPostNotificationsGranted(Context context) {
        if (Build.VERSION.SDK_INT >= 33) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private void ensureAiMessageNotificationChannel(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) {
                return;
            }
            if (nm.getNotificationChannel(CHANNEL_ID) != null) {
                return;
            }

            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription(CHANNEL_DESCRIPTION);
            channel.enableVibration(true);
            channel.enableLights(true);
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (soundUri != null) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
                channel.setSound(soundUri, attrs);
            }
            nm.createNotificationChannel(channel);
            Log.i(NOTIF_TAG, "Created NotificationChannel " + CHANNEL_ID);
        } catch (Exception e) {
            Log.w(NOTIF_TAG, "Failed to create notification channel", e);
        }
    }

    private PendingIntent createChatPendingIntent(Context context, String aiId, int notificationId) {
        Intent tapIntent = new Intent(context, MainActivity.class);
        tapIntent.setAction(ACTION_OPEN_AI_CHAT);
        tapIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        tapIntent.putExtra("action", ACTION_OPEN_AI_CHAT);
        tapIntent.putExtra("aiId", aiId);
        tapIntent.putExtra("notificationId", notificationId);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(context, notificationId, tapIntent, flags);
    }

    private int resolveNotificationSmallIcon(Context context) {
        String activePresetId = LauncherAppearanceManager.getConfirmedActivePresetId(context);
        if ("xiaoshouji".equals(activePresetId)) {
            return R.drawable.ic_stat_ai_message_xiaoshouji;
        }
        if ("cloud_milk".equals(activePresetId)) {
            return R.drawable.ic_stat_ai_message_cloud_milk;
        }
        if ("starlight".equals(activePresetId)) {
            return R.drawable.ic_stat_ai_message_starlight;
        }
        if ("minimal".equals(activePresetId)) {
            return R.drawable.ic_stat_ai_message_minimal;
        }
        if ("default".equals(activePresetId)) {
            return R.drawable.ic_stat_ai_message_default;
        }
        return R.drawable.ic_stat_ai_message;
    }

    private Notification buildAiMessageNotification(
        Context context,
        String title,
        String body,
        long timestamp,
        String groupKey,
        PendingIntent contentIntent,
        Bitmap largeIcon,
        boolean onlyAlertOnce
    ) {
        int smallIconResId = resolveNotificationSmallIcon(context);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(smallIconResId)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setWhen(timestamp)
            .setShowWhen(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setGroup(groupKey)
            .setContentIntent(contentIntent)
            .setOnlyAlertOnce(onlyAlertOnce)
            .setDefaults(NotificationCompat.DEFAULT_ALL);

        if (largeIcon != null) {
            builder.setLargeIcon(largeIcon);
        }

        return builder.build();
    }

    /**
     * Static notification helper usable from Android WorkManager background workers even when Activity/WebView is closed.
     * Reuses the unified ai_messages_v1 channel and ACTION_OPEN_AI_CHAT PendingIntent.
     * Never logs raw message text or Base64 data.
     */
    public static boolean postBackgroundAiNotification(
        Context context,
        String aiId,
        String title,
        String body,
        long timestamp,
        String messageId
    ) {
        if (context == null || aiId == null || aiId.trim().isEmpty() || body == null || body.trim().isEmpty()) {
            return false;
        }
        if (AiCapabilityGuard.isPaused(context)) {
            return false;
        }
        try {
            // Skip notification if app is currently in foreground
            if (isAppProcessForeground(context)) {
                return false;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                    return false;
                }
            }
            NotificationManagerCompat nmCompat = NotificationManagerCompat.from(context);
            if (!nmCompat.areNotificationsEnabled()) {
                return false;
            }

            // Ensure channel exists
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                    NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        CHANNEL_NAME,
                        NotificationManager.IMPORTANCE_HIGH
                    );
                    channel.setDescription(CHANNEL_DESCRIPTION);
                    channel.enableVibration(true);
                    channel.enableLights(true);
                    Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                    if (soundUri != null) {
                        AudioAttributes attrs = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build();
                        channel.setSound(soundUri, attrs);
                    }
                    nm.createNotificationChannel(channel);
                }
            }

            int notificationId = Math.abs((aiId + ":" + (messageId != null ? messageId : String.valueOf(timestamp))).hashCode());
            if (notificationId == 0) {
                notificationId = (int) (timestamp % 1000000);
            }

            Intent tapIntent = new Intent(context, MainActivity.class);
            tapIntent.setAction(ACTION_OPEN_AI_CHAT);
            tapIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            tapIntent.putExtra("action", ACTION_OPEN_AI_CHAT);
            tapIntent.putExtra("aiId", aiId.trim());
            tapIntent.putExtra("notificationId", notificationId);

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent contentIntent = PendingIntent.getActivity(context, notificationId, tapIntent, flags);

            String activePresetId = LauncherAppearanceManager.getConfirmedActivePresetId(context);
            int smallIconResId = R.drawable.ic_stat_ai_message;
            if ("xiaoshouji".equals(activePresetId)) {
                smallIconResId = R.drawable.ic_stat_ai_message_xiaoshouji;
            } else if ("cloud_milk".equals(activePresetId)) {
                smallIconResId = R.drawable.ic_stat_ai_message_cloud_milk;
            } else if ("starlight".equals(activePresetId)) {
                smallIconResId = R.drawable.ic_stat_ai_message_starlight;
            } else if ("minimal".equals(activePresetId)) {
                smallIconResId = R.drawable.ic_stat_ai_message_minimal;
            } else if ("default".equals(activePresetId)) {
                smallIconResId = R.drawable.ic_stat_ai_message_default;
            }

            String safeTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "新消息";
            String groupKey = "ai_chat_" + aiId.trim();

            Notification notification = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(smallIconResId)
                .setContentTitle(safeTitle)
                .setContentText(body.trim())
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body.trim()))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setWhen(timestamp)
                .setShowWhen(true)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setGroup(groupKey)
                .setContentIntent(contentIntent)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .build();

            nmCompat.notify(notificationId, notification);
            return true;
        } catch (Throwable t) {
            Log.w(NOTIF_TAG, "postBackgroundAiNotification failed: " + t.getClass().getSimpleName());
            return false;
        }
    }

    private static boolean isAppProcessForeground(Context context) {
        try {
            android.app.ActivityManager am =
                (android.app.ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return false;
            List<android.app.ActivityManager.RunningAppProcessInfo> procs = am.getRunningAppProcesses();
            if (procs == null) return false;
            String pkg = context.getPackageName();
            for (android.app.ActivityManager.RunningAppProcessInfo proc : procs) {
                if (pkg.equals(proc.processName)
                    && proc.importance == android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND) {
                    return true;
                }
            }
        } catch (Throwable ignored) {
            // Default to false so closed/background delivery is not missed
        }
        return false;
    }

    private Drawable resolvePresetFallbackDrawable(Context context, String activePresetId) {
        if ("xiaoshouji".equals(activePresetId)) {
            return ContextCompat.getDrawable(context, R.drawable.ic_preset_xiaoshouji);
        }
        if ("cloud_milk".equals(activePresetId)) {
            return ContextCompat.getDrawable(context, R.drawable.ic_preset_cloudmilk);
        }
        if ("starlight".equals(activePresetId)) {
            return ContextCompat.getDrawable(context, R.drawable.ic_preset_starlight);
        }
        if ("minimal".equals(activePresetId)) {
            return ContextCompat.getDrawable(context, R.drawable.ic_preset_minimal);
        }
        return null;
    }

    private Bitmap loadDefaultAppIconBitmap(Context context) {
        try {
            String activePresetId = LauncherAppearanceManager.getConfirmedActivePresetId(context);
            Drawable drawable = resolvePresetFallbackDrawable(context, activePresetId);
            if (drawable == null) {
                drawable = context.getPackageManager().getApplicationIcon(context.getPackageName());
            }
            if (drawable instanceof BitmapDrawable && ((BitmapDrawable) drawable).getBitmap() != null) {
                return ((BitmapDrawable) drawable).getBitmap();
            }
            int size = 128;
            Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            drawable.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
            drawable.draw(canvas);
            return bitmap;
        } catch (Exception e) {
            try {
                return BitmapFactory.decodeResource(context.getResources(), R.mipmap.ic_launcher);
            } catch (Exception ignored) {
                return null;
            }
        }
    }

    private String classifyAvatarSource(String avatarSource) {
        if (avatarSource == null || avatarSource.trim().isEmpty()) {
            return "empty";
        }
        String trimmed = avatarSource.trim();
        if (trimmed.startsWith("data:image/svg+xml")) {
            return "data_svg";
        }
        if (trimmed.startsWith("data:image/")) {
            return "data_base64";
        }
        if (trimmed.startsWith("https://")) {
            return "https_url";
        }
        if (trimmed.startsWith("http://")) {
            return "http_url";
        }
        if (trimmed.startsWith("/") || trimmed.startsWith("./")) {
            return "asset_relative";
        }
        if (trimmed.startsWith("blob:")) {
            return "blob_url";
        }
        return "unknown";
    }

    private byte[] decodeDataImageBytes(String dataUrl, String aiId) {
        try {
            int commaIndex = dataUrl.indexOf(',');
            if (commaIndex <= 0 || commaIndex + 1 >= dataUrl.length()) {
                Log.w(NOTIF_TAG, "Base64 avatar malformed header aiId=" + aiId);
                return null;
            }
            String base64Payload = dataUrl.substring(commaIndex + 1);
            byte[] rawBytes = Base64.decode(base64Payload, Base64.DEFAULT);
            if (rawBytes == null || rawBytes.length == 0 || rawBytes.length > MAX_AVATAR_BYTES) {
                Log.w(
                    NOTIF_TAG,
                    "Base64 avatar invalid byte length aiId=" + aiId
                        + ", bytes=" + (rawBytes != null ? rawBytes.length : 0)
                );
                return null;
            }
            return rawBytes;
        } catch (Exception e) {
            Log.w(
                NOTIF_TAG,
                "Failed Base64 decode aiId=" + aiId + ", ex=" + e.getClass().getSimpleName()
            );
            return null;
        }
    }

    private Bitmap loadAvatarBitmapSafely(Context context, String avatarSource, String aiId) {
        if (avatarSource == null || avatarSource.isEmpty()) {
            return null;
        }

        String sourceType = classifyAvatarSource(avatarSource);
        Bitmap decoded = null;
        int payloadBytes = 0;

        if (avatarSource.startsWith("data:image/")) {
            if ("data_svg".equals(sourceType)) {
                Log.w(
                    NOTIF_TAG,
                    "Raw SVG data URI reached native decoder (expected pre-rasterized thumbnail), aiId=" + aiId
                );
                return null;
            }
            byte[] rawBytes = decodeDataImageBytes(avatarSource, aiId);
            if (rawBytes == null) {
                return null;
            }
            payloadBytes = rawBytes.length;
            decoded = decodeSampledBitmapFromBytes(rawBytes, MAX_AVATAR_DIM, MAX_AVATAR_DIM);
            if (decoded == null) {
                Log.w(
                    NOTIF_TAG,
                    "BitmapFactory returned null for Base64 payload aiId=" + aiId + ", bytes=" + payloadBytes
                );
                return null;
            }
        } else if (avatarSource.startsWith("https://") || avatarSource.startsWith("http://")) {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(avatarSource);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(4000);
                conn.setReadTimeout(5000);
                conn.setInstanceFollowRedirects(true);
                conn.setDoInput(true);
                conn.connect();

                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    Log.w(
                        NOTIF_TAG,
                        "Remote avatar HTTP error aiId=" + aiId + ", status=" + code
                    );
                    return null;
                }
                int contentLength = conn.getContentLength();
                if (contentLength > MAX_AVATAR_BYTES) {
                    Log.w(
                        NOTIF_TAG,
                        "Remote avatar exceeded limit aiId=" + aiId + ", contentLength=" + contentLength
                    );
                    return null;
                }

                try (InputStream is = conn.getInputStream();
                     ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[8192];
                    int read;
                    int total = 0;
                    while ((read = is.read(buf)) != -1) {
                        total += read;
                        if (total > MAX_AVATAR_BYTES) {
                            Log.w(
                                NOTIF_TAG,
                                "Remote avatar stream exceeded limit aiId=" + aiId + ", bytes=" + total
                            );
                            return null;
                        }
                        baos.write(buf, 0, read);
                    }
                    byte[] rawBytes = baos.toByteArray();
                    payloadBytes = rawBytes.length;
                    decoded = decodeSampledBitmapFromBytes(rawBytes, MAX_AVATAR_DIM, MAX_AVATAR_DIM);
                }
            } catch (Exception e) {
                Log.w(
                    NOTIF_TAG,
                    "Failed to load remote notification avatar aiId=" + aiId
                        + ", ex=" + e.getClass().getSimpleName()
                );
                return null;
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        } else if (avatarSource.startsWith("/") || avatarSource.startsWith("./")) {
            String relPath = avatarSource.startsWith("./") ? avatarSource.substring(2) : avatarSource.substring(1);
            String assetPath = "public/" + relPath;
            try (InputStream is = context.getAssets().open(assetPath);
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int read;
                int total = 0;
                while ((read = is.read(buf)) != -1) {
                    total += read;
                    if (total > MAX_AVATAR_BYTES) {
                        return null;
                    }
                    baos.write(buf, 0, read);
                }
                byte[] rawBytes = baos.toByteArray();
                payloadBytes = rawBytes.length;
                decoded = decodeSampledBitmapFromBytes(rawBytes, MAX_AVATAR_DIM, MAX_AVATAR_DIM);
            } catch (Exception e) {
                Log.w(
                    NOTIF_TAG,
                    "Failed to load asset notification avatar aiId=" + aiId
                        + ", path=" + assetPath
                        + ", ex=" + e.getClass().getSimpleName()
                );
                return null;
            }
        }

        if (decoded == null) {
            Log.w(
                NOTIF_TAG,
                "Avatar decode produced null aiId=" + aiId + ", sourceType=" + sourceType + ", bytes=" + payloadBytes
            );
            return null;
        }

        Log.d(
            NOTIF_TAG,
            "Avatar decoded aiId=" + aiId
                + ", sourceType=" + sourceType
                + ", bytes=" + payloadBytes
                + ", rawDim=" + decoded.getWidth() + "x" + decoded.getHeight()
        );

        Bitmap roundedSquare = toRoundedSquareBitmap(decoded, NOTIF_AVATAR_SIZE, NOTIF_AVATAR_CORNER_RADIUS);
        if (roundedSquare != null && roundedSquare != decoded) {
            decoded.recycle();
            return roundedSquare;
        }
        return decoded;
    }

    private Bitmap decodeSampledBitmapFromBytes(byte[] data, int reqWidth, int reqHeight) {
        BitmapFactory.Options boundsOpts = new BitmapFactory.Options();
        boundsOpts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, boundsOpts);
        if (boundsOpts.outWidth <= 0 || boundsOpts.outHeight <= 0) {
            return null;
        }

        int inSampleSize = 1;
        int halfHeight = boundsOpts.outHeight / 2;
        int halfWidth = boundsOpts.outWidth / 2;
        while ((halfHeight / inSampleSize) >= reqHeight && (halfWidth / inSampleSize) >= reqWidth) {
            inSampleSize *= 2;
        }

        BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
        decodeOpts.inSampleSize = inSampleSize;
        decodeOpts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        return BitmapFactory.decodeByteArray(data, 0, data.length, decodeOpts);
    }

    /**
     * Center-crop source bitmap into a square rounded-corner icon (WeChat-style rounded square, NOT circle).
     */
    private Bitmap toRoundedSquareBitmap(Bitmap source, int targetSize, float cornerRadius) {
        if (source == null) return null;
        try {
            int minEdge = Math.min(source.getWidth(), source.getHeight());
            int cropX = Math.max(0, (source.getWidth() - minEdge) / 2);
            int cropY = Math.max(0, (source.getHeight() - minEdge) / 2);

            Bitmap output = Bitmap.createBitmap(targetSize, targetSize, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(output);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
            paint.setColor(0xFFFFFFFF);

            canvas.drawARGB(0, 0, 0, 0);
            RectF roundRect = new RectF(0f, 0f, (float) targetSize, (float) targetSize);
            canvas.drawRoundRect(roundRect, cornerRadius, cornerRadius, paint);
            paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.SRC_IN));

            Rect srcRect = new Rect(cropX, cropY, cropX + minEdge, cropY + minEdge);
            Rect dstRect = new Rect(0, 0, targetSize, targetSize);
            canvas.drawBitmap(source, srcRect, dstRect, paint);
            return output;
        } catch (Throwable t) {
            Log.w(NOTIF_TAG, "toRoundedSquareBitmap fallback: " + t.getClass().getSimpleName());
            return source;
        }
    }

    private JSObject createNotifResult(boolean success, String code, String message, int notificationId) {
        JSObject res = new JSObject();
        res.put("success", success);
        res.put("code", code);
        res.put("message", message);
        res.put("notificationId", notificationId);
        return res;
    }

    /**
     * Read genuine Android battery level, charging state, plugged type, and power-save mode.
     * Never invents fallback percentages when system battery info is unavailable.
     */
    @PluginMethod
    public void getBatteryStatus(PluginCall call) {
        Context context = getContext().getApplicationContext();
        String caller = call.getString("caller", "ai");
        JSObject ret = new JSObject();
        long now = System.currentTimeMillis();
        ret.put("isRealAndroid", true);
        ret.put("source", "android_battery_manager");
        ret.put("timestamp", now);

        if (!"user_ui".equals(caller) && !"user_settings".equals(caller)) {
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(context, "电池状态感知");
            if (!guard.allowed) {
                ret.put("available", false);
                ret.put("level", 0);
                ret.put("isCharging", false);
                ret.put("pluggedType", "unknown");
                ret.put("errorCode", guard.errorCode);
                ret.put("unavailableReason", guard.errorCode);
                ret.put("message", guard.reason);
                call.resolve(ret);
                return;
            }
        }

        try {
            IntentFilter filter = new IntentFilter(Intent.ACTION_BATTERY_CHANGED);
            Intent batteryIntent = context.registerReceiver(null, filter);
            BatteryManager bm = (BatteryManager) context.getSystemService(Context.BATTERY_SERVICE);
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);

            boolean powerSaveMode = false;
            if (pm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                powerSaveMode = pm.isPowerSaveMode();
            }
            ret.put("isPowerSaveMode", powerSaveMode);

            int pct = -1;
            if (batteryIntent != null) {
                int rawLevel = batteryIntent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int rawScale = batteryIntent.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                if (rawLevel >= 0 && rawScale > 0) {
                    pct = Math.max(0, Math.min(100, Math.round((rawLevel * 100f) / rawScale)));
                }
            }
            if (pct < 0 && bm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                int cap = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                if (cap >= 0 && cap <= 100) {
                    pct = cap;
                }
            }

            if (pct < 0) {
                ret.put("available", false);
                ret.put("level", 0);
                ret.put("isCharging", false);
                ret.put("pluggedType", "unknown");
                ret.put("unavailableReason", "SYSTEM_BATTERY_INTENT_UNAVAILABLE");
                call.resolve(ret);
                return;
            }

            int status = batteryIntent != null
                ? batteryIntent.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN)
                : BatteryManager.BATTERY_STATUS_UNKNOWN;
            int plugged = batteryIntent != null
                ? batteryIntent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
                : 0;
            boolean isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING
                || status == BatteryManager.BATTERY_STATUS_FULL
                || plugged > 0;
            if (!isCharging && bm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                isCharging = bm.isCharging();
            }

            String pluggedType = "none";
            if (plugged == BatteryManager.BATTERY_PLUGGED_AC) pluggedType = "ac";
            else if (plugged == BatteryManager.BATTERY_PLUGGED_USB) pluggedType = "usb";
            else if (plugged == BatteryManager.BATTERY_PLUGGED_WIRELESS) pluggedType = "wireless";
            else if (isCharging) pluggedType = "other";

            int rawTemp = batteryIntent != null ? batteryIntent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1) : -1;
            if (rawTemp > 0) {
                ret.put("temperatureC", rawTemp / 10.0);
            }

            ret.put("available", true);
            ret.put("level", pct);
            ret.put("isCharging", isCharging);
            ret.put("pluggedType", pluggedType);
            call.resolve(ret);
        } catch (Throwable t) {
            Log.w(TAG, "getBatteryStatus error: " + t.getMessage());
            ret.put("available", false);
            ret.put("level", 0);
            ret.put("isCharging", false);
            ret.put("pluggedType", "unknown");
            ret.put("unavailableReason", "BATTERY_READ_ERROR: " + (t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName()));
            call.resolve(ret);
        }
    }

    /**
     * Read the genuine current foreground Android app, cached icon Base64, continuous session duration, and today total minutes.
     * Combines UsageStatsManager.queryEvents + AiAccessibilityService window tracking.
     * Never returns simulated/fake app data when OS permissions are missing.
     */
    @PluginMethod
    public void getForegroundAppStatus(PluginCall call) {
        Context context = getContext().getApplicationContext();
        String caller = call.getString("caller", "ai");
        JSObject ret = new JSObject();
        long now = System.currentTimeMillis();
        ret.put("isRealAndroid", true);
        ret.put("timestamp", now);

        if (!"user_ui".equals(caller) && !"user_settings".equals(caller)) {
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(context, "前台应用感知");
            if (!guard.allowed) {
                ret.put("available", false);
                ret.put("errorCode", guard.errorCode);
                ret.put("unavailableReason", guard.errorCode);
                ret.put("message", guard.reason);
                call.resolve(ret);
                return;
            }
        }

        boolean usageGranted = checkUsageStatsGranted(context);
        boolean accessibilityRunning = AiAccessibilityService.isRunning();
        ret.put("hasUsagePermission", usageGranted);
        ret.put("accessibilityRunning", accessibilityRunning);

        if (!usageGranted && !accessibilityRunning) {
            ret.put("available", false);
            ret.put("unavailableReason", "USAGE_STATS_DENIED");
            ret.put("message", "未授权“使用情况访问权限”，且无障碍服务未开启，无法读取当前前台 App。");
            call.resolve(ret);
            return;
        }

        try {
            PackageManager pm = context.getPackageManager();
            String detectedPkg = "";
            long sessionStartMs = 0L;
            long lastSwitchAt = 0L;
            long todayPkgTotalMs = 0L;
            long totalScreenMsToday = 0L;
            String source = "";

            if (usageGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                UsageStatsManager usm = (UsageStatsManager) context.getSystemService(Context.USAGE_STATS_SERVICE);
                if (usm != null) {
                    java.util.Calendar cal = java.util.Calendar.getInstance();
                    cal.set(java.util.Calendar.HOUR_OF_DAY, 0);
                    cal.set(java.util.Calendar.MINUTE, 0);
                    cal.set(java.util.Calendar.SECOND, 0);
                    cal.set(java.util.Calendar.MILLISECOND, 0);
                    long todayMidnight = cal.getTimeInMillis();
                    long queryStart = Math.min(todayMidnight, now - 6 * 3600_000L);

                    UsageEvents events = usm.queryEvents(queryStart, now);
                    String activePkgFromEvents = "";
                    long activeStartFromEvents = 0L;
                    long latestEventTs = 0L;

                    if (events != null) {
                        UsageEvents.Event event = new UsageEvents.Event();
                        while (events.hasNextEvent()) {
                            events.getNextEvent(event);
                            String pkg = event.getPackageName();
                            int type = event.getEventType();
                            long ts = event.getTimeStamp();
                            if (pkg == null || pkg.isEmpty()) continue;

                            if (type == UsageEvents.Event.ACTIVITY_RESUMED) {
                                if (!pkg.equals(activePkgFromEvents) || activeStartFromEvents <= 0L) {
                                    activeStartFromEvents = ts;
                                }
                                activePkgFromEvents = pkg;
                                latestEventTs = ts;
                            } else if (type == UsageEvents.Event.ACTIVITY_PAUSED) {
                                if (pkg.equals(activePkgFromEvents)) {
                                    // Keep activePkgFromEvents until replaced or screen locked, but reset start if paused long
                                }
                            } else if (type == 16 /* SCREEN_NON_INTERACTIVE */ || type == 18 /* KEYGUARD_SHOWN */ || type == 26 /* DEVICE_SHUTDOWN */) {
                                activePkgFromEvents = "";
                                activeStartFromEvents = 0L;
                            }
                        }
                    }

                    List<UsageStats> statsList = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, todayMidnight, now);
                    java.util.Map<String, Long> pkgTodayMap = new java.util.HashMap<>();
                    if (statsList != null) {
                        for (UsageStats st : statsList) {
                            long fg = st.getTotalTimeInForeground();
                            if (fg > 0) {
                                totalScreenMsToday += fg;
                                Long prev = pkgTodayMap.get(st.getPackageName());
                                pkgTodayMap.put(st.getPackageName(), (prev != null ? prev : 0L) + fg);
                            }
                        }
                    }

                    if (!activePkgFromEvents.isEmpty()) {
                        detectedPkg = activePkgFromEvents;
                        sessionStartMs = activeStartFromEvents;
                        lastSwitchAt = latestEventTs > 0L ? latestEventTs : activeStartFromEvents;
                        source = "usage_stats";
                        Long tot = pkgTodayMap.get(detectedPkg);
                        if (tot != null) todayPkgTotalMs = tot;
                    }
                }
            }

            long accElapsedStart = 0L;
            if (accessibilityRunning) {
                String accPkg = AiAccessibilityService.getLatestForegroundPackage();
                long accTs = AiAccessibilityService.getLatestForegroundChangedAt();
                long accElapsed = AiAccessibilityService.getLatestForegroundChangedElapsedAt();
                if (accPkg != null && !accPkg.isEmpty()) {
                    if (detectedPkg.isEmpty()) {
                        detectedPkg = accPkg;
                        sessionStartMs = accTs > 0L ? accTs : now;
                        lastSwitchAt = accTs > 0L ? accTs : now;
                        accElapsedStart = accElapsed;
                        source = "accessibility";
                    } else if (accTs > lastSwitchAt && !accPkg.equals(detectedPkg)) {
                        detectedPkg = accPkg;
                        sessionStartMs = accTs;
                        lastSwitchAt = accTs;
                        accElapsedStart = accElapsed;
                        source = "accessibility+usage_stats";
                    } else if (accPkg.equals(detectedPkg)) {
                        source = "accessibility+usage_stats";
                    }
                }
            }

            if (detectedPkg.isEmpty()) {
                ret.put("available", false);
                ret.put("unavailableReason", usageGranted ? "NO_ACTIVE_FOREGROUND_EVENT" : "USAGE_STATS_DENIED");
                ret.put("message", usageGranted ? "暂未捕获到有效的前台应用切换事件（可能刚解锁或处于桌面）。" : "未授权使用情况访问权限，无法识别当前前台 App。");
                ret.put("todayScreenTimeMinutes", (int) (totalScreenMsToday / 60_000L));
                call.resolve(ret);
                return;
            }

            String appName = resolveAppLabel(pm, detectedPkg);
            String iconDataUrl = getOrCacheAppIconBase64(pm, detectedPkg);
            long contMs;
            if (accElapsedStart > 0L && SystemClock.elapsedRealtime() >= accElapsedStart) {
                contMs = SystemClock.elapsedRealtime() - accElapsedStart;
            } else {
                contMs = sessionStartMs > 0L && now >= sessionStartMs ? (now - sessionStartMs) : 0L;
            }
            int contSecs = (int) Math.max(0L, contMs / 1000L);
            int contMins = contSecs / 60;
            int todayPkgMins = (int) Math.max(contMins, todayPkgTotalMs / 60_000L);

            ret.put("available", true);
            ret.put("packageName", detectedPkg);
            ret.put("appName", appName);
            ret.put("iconDataUrl", iconDataUrl != null ? iconDataUrl : "");
            ret.put("continuousUsageSeconds", contSecs);
            ret.put("continuousUsageMinutes", contMins);
            ret.put("todayTotalMinutes", todayPkgMins);
            ret.put("todayScreenTimeMinutes", (int) (totalScreenMsToday / 60_000L));
            ret.put("lastSwitchAt", lastSwitchAt > 0L ? lastSwitchAt : now);
            ret.put("source", source);
            call.resolve(ret);
        } catch (Throwable t) {
            Log.w(TAG, "getForegroundAppStatus error: " + t.getMessage());
            ret.put("available", false);
            ret.put("unavailableReason", "FOREGROUND_QUERY_ERROR: " + (t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName()));
            call.resolve(ret);
        }
    }

    /**
     * List launchable installed Android apps for timed-lock target selection and external app launching.
     */
    @PluginMethod
    public void getInstalledLaunchableApps(PluginCall call) {
        Context context = getContext().getApplicationContext();
        JSObject ret = new JSObject();
        try {
            PackageManager pm = context.getPackageManager();
            Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
            mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> resolveList = pm.queryIntentActivities(mainIntent, 0);
            String selfPkg = context.getPackageName();

            java.util.List<JSObject> items = new java.util.ArrayList<>();
            Set<String> seen = new HashSet<>();
            if (resolveList != null) {
                for (ResolveInfo ri : resolveList) {
                    if (ri == null || ri.activityInfo == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || pkg.isEmpty() || pkg.equals(selfPkg) || seen.contains(pkg)) {
                        continue;
                    }
                    seen.add(pkg);
                    CharSequence labelSeq = ri.loadLabel(pm);
                    String label = (labelSeq != null && labelSeq.length() > 0) ? labelSeq.toString().trim() : resolveAppLabel(pm, pkg);
                    JSObject item = new JSObject();
                    item.put("packageName", pkg);
                    item.put("appName", label);
                    String iconUrl = getOrCacheAppIconBase64(pm, pkg);
                    if (iconUrl != null && !iconUrl.isEmpty()) {
                        item.put("iconDataUrl", iconUrl);
                    }
                    items.add(item);
                }
            }
            Collections.sort(items, (a, b) -> {
                String n1 = a.optString("appName", "");
                String n2 = b.optString("appName", "");
                return n1.compareToIgnoreCase(n2);
            });

            JSArray arr = new JSArray();
            for (JSObject item : items) {
                arr.put(item);
            }
            ret.put("success", true);
            ret.put("apps", arr);
            call.resolve(ret);
        } catch (Throwable t) {
            Log.w(TAG, "getInstalledLaunchableApps error: " + t.getMessage());
            ret.put("success", false);
            ret.put("apps", new JSArray());
            ret.put("message", t.getMessage() != null ? t.getMessage() : "读取已安装应用列表失败");
            call.resolve(ret);
        }
    }

    private String resolveAppLabel(PackageManager pm, String pkg) {
        if (pm == null || pkg == null) return "";
        try {
            ApplicationInfo appInfo = pm.getApplicationInfo(pkg, 0);
            CharSequence appLabel = pm.getApplicationLabel(appInfo);
            if (appLabel != null && appLabel.length() > 0) {
                return appLabel.toString().trim();
            }
        } catch (Exception ignored) {}
        return pkg;
    }

    private String getOrCacheAppIconBase64(PackageManager pm, String pkg) {
        if (pm == null || pkg == null || pkg.isEmpty()) return "";
        String cached = APP_ICON_BASE64_CACHE.get(pkg);
        if (cached != null) {
            return cached;
        }
        try {
            Drawable drawable = pm.getApplicationIcon(pkg);
            if (drawable == null) return "";
            int size = 72;
            Bitmap bitmap;
            if (drawable instanceof BitmapDrawable && ((BitmapDrawable) drawable).getBitmap() != null) {
                Bitmap raw = ((BitmapDrawable) drawable).getBitmap();
                bitmap = Bitmap.createScaledBitmap(raw, size, size, true);
            } else {
                bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                drawable.setBounds(0, 0, size, size);
                drawable.draw(canvas);
            }
            Bitmap rounded = toRoundedSquareBitmap(bitmap, size, 16f);
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            (rounded != null ? rounded : bitmap).compress(Bitmap.CompressFormat.PNG, 90, baos);
            String dataUrl = "data:image/png;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
            APP_ICON_BASE64_CACHE.put(pkg, dataUrl);
            return dataUrl;
        } catch (Throwable ignored) {
            return "";
        }
    }

    /**
     * Query real screen usage statistics from Android OS UsageStatsManager.
     * Differentiates total screen time, this app usage time, and real continuous foreground session minutes.
     */
    @PluginMethod
    public void getScreenUsageMinutes(PluginCall call) {
        Context context = getContext();
        String caller = call.getString("caller", "ai");
        JSObject ret = new JSObject();

        if (!"user_ui".equals(caller) && !"user_settings".equals(caller)) {
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(context, "屏幕使用时长感知");
            if (!guard.allowed) {
                ret.put("hasPermission", checkUsageStatsGranted(context));
                ret.put("blocked", true);
                ret.put("errorCode", guard.errorCode);
                ret.put("message", guard.reason);
                ret.put("totalScreenTimeMinutes", 0);
                ret.put("appUsageTimeMinutes", 0);
                ret.put("continuousUsageMinutes", 0);
                ret.put("minutes", 0);
                call.resolve(ret);
                return;
            }
        }

        boolean usageGranted = checkUsageStatsGranted(context);
        ret.put("hasPermission", usageGranted);

        if (!usageGranted) {
            ret.put("totalScreenTimeMinutes", 0);
            ret.put("appUsageTimeMinutes", 0);
            ret.put("continuousUsageMinutes", 0);
            ret.put("minutes", 0);
            call.resolve(ret);
            return;
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                UsageStatsManager usm = (UsageStatsManager) context.getSystemService(Context.USAGE_STATS_SERVICE);
                if (usm != null) {
                    long now = System.currentTimeMillis();
                    java.util.Calendar cal = java.util.Calendar.getInstance();
                    cal.set(java.util.Calendar.HOUR_OF_DAY, 0);
                    cal.set(java.util.Calendar.MINUTE, 0);
                    cal.set(java.util.Calendar.SECOND, 0);
                    cal.set(java.util.Calendar.MILLISECOND, 0);
                    long startTime = cal.getTimeInMillis();

                    List<UsageStats> statsList = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, startTime, now);
                    long totalForegroundMs = 0;
                    long appMs = 0;

                    if (statsList != null) {
                        String myPackage = context.getPackageName();
                        for (UsageStats stats : statsList) {
                            long fgTime = stats.getTotalTimeInForeground();
                            if (fgTime > 0) {
                                totalForegroundMs += fgTime;
                                if (myPackage.equals(stats.getPackageName())) {
                                    appMs += fgTime;
                                }
                            }
                        }
                    }

                    // Compute genuine active continuous session minutes instead of copying totalMinutes
                    long continuousSessionMs = 0L;
                    UsageEvents events = usm.queryEvents(Math.min(startTime, now - 6 * 3600_000L), now);
                    if (events != null) {
                        String activePkg = "";
                        long activeStart = 0L;
                        UsageEvents.Event ev = new UsageEvents.Event();
                        while (events.hasNextEvent()) {
                            events.getNextEvent(ev);
                            int et = ev.getEventType();
                            String p = ev.getPackageName();
                            if (p == null) continue;
                            if (et == UsageEvents.Event.ACTIVITY_RESUMED) {
                                if (!p.equals(activePkg) || activeStart <= 0L) {
                                    activeStart = ev.getTimeStamp();
                                }
                                activePkg = p;
                            } else if (et == 16 /* SCREEN_NON_INTERACTIVE */ || et == 18 /* KEYGUARD_SHOWN */ || et == 26 /* DEVICE_SHUTDOWN */) {
                                activePkg = "";
                                activeStart = 0L;
                            }
                        }
                        if (!activePkg.isEmpty() && activeStart > 0L && now > activeStart) {
                            continuousSessionMs = now - activeStart;
                        }
                    }

                    int totalMinutes = (int) (totalForegroundMs / (1000 * 60));
                    int appMinutes = (int) (appMs / (1000 * 60));
                    int continuousMinutes = (int) (continuousSessionMs / (1000 * 60));

                    ret.put("totalScreenTimeMinutes", totalMinutes);
                    ret.put("appUsageTimeMinutes", appMinutes);
                    ret.put("continuousUsageMinutes", continuousMinutes);
                    ret.put("minutes", totalMinutes);
                    call.resolve(ret);
                    return;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to query UsageStatsManager:", e);
        }

        ret.put("totalScreenTimeMinutes", 0);
        ret.put("appUsageTimeMinutes", 0);
        ret.put("continuousUsageMinutes", 0);
        ret.put("minutes", 0);
        call.resolve(ret);
    }

    /**
     * Query real app-level usage statistics using Android OS UsageStatsManager & UsageEvents.
     * Computes today's total foreground time, continuous session time, and last time used for each package.
     */
    @PluginMethod
    public void getAppUsageList(PluginCall call) {
        Context context = getContext();
        String caller = call.getString("caller", "ai");
        JSObject ret = new JSObject();

        if (!"user_ui".equals(caller) && !"user_settings".equals(caller)) {
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(context, "应用使用统计感知");
            if (!guard.allowed) {
                ret.put("hasPermission", checkUsageStatsGranted(context));
                ret.put("blocked", true);
                ret.put("errorCode", guard.errorCode);
                ret.put("message", guard.reason);
                ret.put("apps", new com.getcapacitor.JSArray());
                call.resolve(ret);
                return;
            }
        }

        boolean usageGranted = checkUsageStatsGranted(context);
        ret.put("hasPermission", usageGranted);

        if (!usageGranted) {
            ret.put("apps", new com.getcapacitor.JSArray());
            call.resolve(ret);
            return;
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                UsageStatsManager usm = (UsageStatsManager) context.getSystemService(Context.USAGE_STATS_SERVICE);
                PackageManager pm = context.getPackageManager();

                if (usm != null && pm != null) {
                    long now = System.currentTimeMillis();
                    java.util.Calendar cal = java.util.Calendar.getInstance();
                    cal.set(java.util.Calendar.HOUR_OF_DAY, 0);
                    cal.set(java.util.Calendar.MINUTE, 0);
                    cal.set(java.util.Calendar.SECOND, 0);
                    cal.set(java.util.Calendar.MILLISECOND, 0);
                    long todayMidnight = cal.getTimeInMillis();

                    List<UsageStats> statsList = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, todayMidnight, now);
                    java.util.Map<String, Long> totalTimeMap = new java.util.HashMap<>();
                    java.util.Map<String, Long> lastTimeUsedMap = new java.util.HashMap<>();

                    if (statsList != null) {
                        for (UsageStats stats : statsList) {
                            if (stats.getTotalTimeInForeground() > 0) {
                                String pkg = stats.getPackageName();
                                Long existingTotal = totalTimeMap.get(pkg);
                                totalTimeMap.put(pkg, (existingTotal != null ? existingTotal : 0L) + stats.getTotalTimeInForeground());
                                Long existingLast = lastTimeUsedMap.get(pkg);
                                long lastUsedVal = stats.getLastTimeUsed();
                                if (existingLast == null || lastUsedVal > existingLast) {
                                    lastTimeUsedMap.put(pkg, lastUsedVal);
                                }
                            }
                        }
                    }

                    UsageEvents events = usm.queryEvents(todayMidnight, now);
                    java.util.Map<String, Long> resumedAtMap = new java.util.HashMap<>();
                    java.util.Map<String, Long> continuousTimeMap = new java.util.HashMap<>();

                    if (events != null) {
                        UsageEvents.Event event = new UsageEvents.Event();
                        while (events.hasNextEvent()) {
                            events.getNextEvent(event);
                            String pkg = event.getPackageName();
                            int eventType = event.getEventType();
                            long eventTime = event.getTimeStamp();

                            if (eventType == UsageEvents.Event.ACTIVITY_RESUMED) {
                                resumedAtMap.put(pkg, eventTime);
                            } else if (eventType == UsageEvents.Event.ACTIVITY_PAUSED ||
                                       eventType == 18 /* KEYGUARD_SHOWN */ ||
                                       eventType == 26 /* DEVICE_SHUTDOWN */) {
                                Long resTime = resumedAtMap.remove(pkg);
                                if (resTime != null && eventTime > resTime) {
                                    long dur = eventTime - resTime;
                                    continuousTimeMap.put(pkg, dur);
                                }
                            }
                        }

                        for (java.util.Map.Entry<String, Long> entry : resumedAtMap.entrySet()) {
                            String pkg = entry.getKey();
                            long resTime = entry.getValue();
                            if (now > resTime) {
                                continuousTimeMap.put(pkg, now - resTime);
                            }
                        }
                    }

                    com.getcapacitor.JSArray appArray = new com.getcapacitor.JSArray();
                    for (String pkg : totalTimeMap.keySet()) {
                        long totalMs = totalTimeMap.get(pkg);
                        long lastUsed = lastTimeUsedMap.containsKey(pkg) ? lastTimeUsedMap.get(pkg) : 0;
                        long contMs = continuousTimeMap.containsKey(pkg) ? continuousTimeMap.get(pkg) : 0;

                        String label = resolveAppLabel(pm, pkg);
                        String iconDataUrl = getOrCacheAppIconBase64(pm, pkg);

                        JSObject appObj = new JSObject();
                        appObj.put("packageName", pkg);
                        appObj.put("appName", label);
                        if (iconDataUrl != null && !iconDataUrl.isEmpty()) {
                            appObj.put("iconDataUrl", iconDataUrl);
                        }
                        appObj.put("totalUsageMinutesToday", (int) (totalMs / (1000 * 60)));
                        appObj.put("continuousUsageMinutes", (int) (contMs / (1000 * 60)));
                        appObj.put("lastTimeUsed", lastUsed);
                        appArray.put(appObj);
                    }

                    ret.put("apps", appArray);
                    call.resolve(ret);
                    return;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to query getAppUsageList:", e);
        }

        ret.put("apps", new com.getcapacitor.JSArray());
        call.resolve(ret);
    }

    // ==========================================
    // Real Android Check Implementations
    // ==========================================

    private boolean checkUsageStatsGranted(Context context) {
        try {
            AppOpsManager appOps = (AppOpsManager) context.getSystemService(Context.APP_OPS_SERVICE);
            if (appOps == null) return false;
            int mode;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                mode = appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, android.os.Process.myUid(), context.getPackageName());
            } else {
                mode = appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, android.os.Process.myUid(), context.getPackageName());
            }
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean checkNotificationListenerGranted(Context context) {
        try {
            Set<String> packageNames = NotificationManagerCompat.getEnabledListenerPackages(context);
            if (packageNames != null && packageNames.contains(context.getPackageName())) {
                return true;
            }
            String flat = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
            return flat != null && flat.contains(context.getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    private boolean checkOverlayGranted(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return Settings.canDrawOverlays(context);
        }
        return true;
    }

    private boolean checkAccessibilityGranted(Context context) {
        try {
            AccessibilityManager am = (AccessibilityManager) context.getSystemService(Context.ACCESSIBILITY_SERVICE);
            if (am == null) return false;
            List<AccessibilityServiceInfo> services = am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK);
            if (services != null) {
                for (AccessibilityServiceInfo info : services) {
                    if (info.getId() != null && info.getId().contains(context.getPackageName())) {
                        return true;
                    }
                }
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean checkBatteryOptimizationIgnored(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    return pm.isIgnoringBatteryOptimizations(context.getPackageName());
                }
            } catch (Exception ignored) {}
        }
        return true;
    }

    private boolean checkMediaStorageGranted(Context context) {
        if (Build.VERSION.SDK_INT >= 33) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED;
        } else {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
        }
    }

    private boolean checkBluetoothGranted(Context context) {
        if (Build.VERSION.SDK_INT >= 31) {
            return ContextCompat.checkSelfPermission(context, "android.permission.BLUETOOTH_CONNECT") == PackageManager.PERMISSION_GRANTED;
        } else {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH) == PackageManager.PERMISSION_GRANTED;
        }
    }

    // ==========================================
    // Real Android Navigation Intents
    // ==========================================

    private void openUsageStatsSettings(Context context) {
        Intent intent = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            intent.setData(Uri.parse("package:" + context.getPackageName()));
        }
        context.startActivity(intent);
    }

    private void openNotificationListenerSettings(Context context) {
        Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
    }

    private void openOverlaySettings(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } else {
            openAppDetailsSettings(context);
        }
    }

    private void openAccessibilitySettings(Context context) {
        Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
    }

    private void openBatteryOptimizationSettings(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + context.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
            } catch (Exception e) {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(fallback);
            }
        } else {
            openAppDetailsSettings(context);
        }
    }

    private void openAppNotificationSettings(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } else {
            openAppDetailsSettings(context);
        }
    }

    private void openAppDetailsSettings(Context context) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + context.getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
    }

    private void openBatteryUsageOrSaverSettings(Context context) {
        try {
            Intent powerIntent = new Intent(Intent.ACTION_POWER_USAGE_SUMMARY);
            powerIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (context.getPackageManager().resolveActivity(powerIntent, PackageManager.MATCH_DEFAULT_ONLY) != null) {
                context.startActivity(powerIntent);
                return;
            }
        } catch (Exception ignored) {}
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1) {
                Intent saverIntent = new Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS);
                saverIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (context.getPackageManager().resolveActivity(saverIntent, PackageManager.MATCH_DEFAULT_ONLY) != null) {
                    context.startActivity(saverIntent);
                    return;
                }
            }
        } catch (Exception ignored) {}
        openBatteryOptimizationSettings(context);
    }

    private void openExactAlarmSettings(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.setData(Uri.parse("package:" + context.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (context.getPackageManager().resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY) != null) {
                    context.startActivity(intent);
                    return;
                }
            } catch (Exception ignored) {}
        }
        openAppDetailsSettings(context);
    }

    private void openVendorAutostartSettings(Context context) {
        Intent[] vendorIntents = new Intent[] {
            // Xiaomi / MIUI
            new Intent().setComponent(new ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")),
            // Huawei / EMUI / HarmonyOS
            new Intent().setComponent(new ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity")),
            new Intent().setComponent(new ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.bootstart.BootStartActivity")),
            // vivo / OriginOS
            new Intent().setComponent(new ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager")),
            new Intent().setComponent(new ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity")),
            // OPPO / ColorOS
            new Intent().setComponent(new ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity")),
            new Intent().setComponent(new ComponentName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity")),
            // Samsung / Smart Manager
            new Intent().setComponent(new ComponentName("com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"))
        };

        for (Intent intent : vendorIntents) {
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (context.getPackageManager().resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY) != null) {
                    context.startActivity(intent);
                    return;
                }
            } catch (Exception ignored) {}
        }

        // Fallback to app details
        openAppDetailsSettings(context);
    }

    // ==========================================
    // Launcher Icon & App Name Beautification (Module C)
    // ==========================================

    @PluginMethod
    public void getLauncherAppearanceStatus(PluginCall call) {
        Context context = getContext().getApplicationContext();
        boolean supportsPinShortcut = ShortcutManagerCompat.isRequestPinShortcutSupported(context);
        call.resolve(LauncherAppearanceManager.buildStatusResult(context, supportsPinShortcut));
    }

    @PluginMethod
    public void setLauncherPreset(PluginCall call) {
        String presetId = call.getString("presetId", "default");
        Context appContext = getContext().getApplicationContext();
        call.resolve(LauncherAppearanceManager.startPresetSwitch(getActivity(), appContext, presetId));
    }

    @PluginMethod
    public void resetLauncherDefault(PluginCall call) {
        Context appContext = getContext().getApplicationContext();
        call.resolve(LauncherAppearanceManager.startPresetSwitch(getActivity(), appContext, "default"));
    }

    @PluginMethod
    public void createCustomShortcut(PluginCall call) {
        Context context = getContext().getApplicationContext();
        String rawLabel = call.getString("label", "");
        String label = rawLabel != null ? rawLabel.trim() : "";
        if (label.isEmpty()) {
            JSObject res = createResult(false, "请输入自定义快捷方式名称");
            res.put("supported", ShortcutManagerCompat.isRequestPinShortcutSupported(context));
            call.resolve(res);
            return;
        }
        if (label.length() > 24) {
            label = label.substring(0, 24);
        }

        if (!ShortcutManagerCompat.isRequestPinShortcutSupported(context)) {
            JSObject res = createResult(false, "当前手机系统或桌面暂不支持固定桌面快捷方式，请使用上方内置预设切换功能。");
            res.put("supported", false);
            call.resolve(res);
            return;
        }

        String iconDataUrl = call.getString("iconDataUrl", "");
        String shortcutId = call.getString("shortcutId", "");
        if (shortcutId == null || shortcutId.trim().isEmpty()) {
            shortcutId = "aiphone_custom_shortcut_" + System.currentTimeMillis();
        }

        Bitmap shortcutBitmap = null;
        try {
            if (iconDataUrl != null && iconDataUrl.startsWith("data:image/") && !iconDataUrl.startsWith("data:image/svg+xml")) {
                byte[] rawBytes = decodeDataImageBytes(iconDataUrl, "custom_shortcut");
                if (rawBytes != null) {
                    Bitmap decoded = decodeSampledBitmapFromBytes(rawBytes, 192, 192);
                    if (decoded != null) {
                        shortcutBitmap = toRoundedSquareBitmap(decoded, 192, 26f);
                        if (shortcutBitmap != decoded) {
                            decoded.recycle();
                        }
                    }
                }
            }
            if (shortcutBitmap == null) {
                Bitmap fallback = loadDefaultAppIconBitmap(context);
                if (fallback != null) {
                    shortcutBitmap = toRoundedSquareBitmap(fallback, 192, 26f);
                }
            }

            Intent launchIntent = new Intent(context, MainActivity.class);
            launchIntent.setAction(Intent.ACTION_VIEW);
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);

            ShortcutInfoCompat.Builder builder = new ShortcutInfoCompat.Builder(context, shortcutId)
                .setShortLabel(label)
                .setLongLabel(label)
                .setIntent(launchIntent);

            if (shortcutBitmap != null) {
                builder.setIcon(IconCompat.createWithBitmap(shortcutBitmap));
            } else {
                builder.setIcon(IconCompat.createWithResource(context, R.mipmap.ic_launcher));
            }

            boolean requested = ShortcutManagerCompat.requestPinShortcut(context, builder.build(), null);
            JSObject res = createResult(
                requested,
                requested
                    ? "已向系统桌面发起自定义快捷方式创建请求，请在系统弹窗中确认添加（注：快捷方式不会覆盖原 APK 应用名称）。"
                    : "系统桌面拒绝了固定快捷方式请求，请检查桌面权限设置（如 MIUI/HarmonyOS 桌面快捷方式权限）。"
            );
            res.put("supported", true);
            res.put("shortcutId", shortcutId);
            call.resolve(res);
        } catch (Exception e) {
            Log.e(LAUNCHER_TAG, "Failed to create custom shortcut", e);
            JSObject res = createResult(false, "创建自定义桌面快捷方式失败: " + e.getMessage());
            res.put("supported", true);
            call.resolve(res);
        }
    }

    @PluginMethod
    public void setSystemBarAppearance(PluginCall call) {
        String statusBarBackground = call.getString("statusBarBackground", "#FFFFFF");
        String statusBarIconStyle = call.getString("statusBarIconStyle", "dark");
        String navigationBarIconStyle = call.getString("navigationBarIconStyle", statusBarIconStyle);

        boolean lightStatusBars = "dark".equalsIgnoreCase(statusBarIconStyle);
        boolean lightNavBars = "dark".equalsIgnoreCase(navigationBarIconStyle);

        if (getActivity() instanceof MainActivity) {
            ((MainActivity) getActivity()).applySystemBarAppearance(
                statusBarBackground,
                lightStatusBars,
                lightNavBars
            );
        }

        JSObject res = new JSObject();
        res.put("success", true);
        call.resolve(res);
    }

    // ==========================================
    // Real Android Camera & Photo Picker (Group Chat Media)
    // ==========================================

    @PluginMethod
    public void takeGroupPhotoWithCamera(PluginCall call) {
        Context context = getContext();
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("camera", call, "handleCameraPermissionForPhoto");
            return;
        }
        launchSystemCameraCapture(call);
    }

    @PermissionCallback
    private void handleCameraPermissionForPhoto(PluginCall call) {
        if (call == null) return;
        Context context = getContext();
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            JSObject res = createResult(false, "未授予相机权限，请在系统设置中允许拍照权限后重试");
            res.put("cancelled", false);
            res.put("permissionDenied", true);
            call.resolve(res);
            return;
        }
        launchSystemCameraCapture(call);
    }

    private void launchSystemCameraCapture(PluginCall call) {
        try {
            Context context = getContext();
            File cacheDir = new File(context.getCacheDir(), "group_camera");
            if (!cacheDir.exists()) {
                cacheDir.mkdirs();
            }
            File photoFile = File.createTempFile("cam_" + System.currentTimeMillis() + "_", ".jpg", cacheDir);
            pendingCameraPhotoPath = photoFile.getAbsolutePath();

            Uri photoUri = FileProvider.getUriForFile(
                context,
                context.getPackageName() + ".fileprovider",
                photoFile
            );

            Intent cameraIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            cameraIntent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
            cameraIntent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);

            if (cameraIntent.resolveActivity(context.getPackageManager()) == null) {
                JSObject res = createResult(false, "当前设备未找到可用的系统相机应用");
                res.put("cancelled", false);
                call.resolve(res);
                return;
            }
            startActivityForResult(call, cameraIntent, "handleCapturedPhotoResult");
        } catch (Exception e) {
            Log.e(TAG, "launchSystemCameraCapture failed", e);
            JSObject res = createResult(false, "调起系统相机失败: " + e.getMessage());
            res.put("cancelled", false);
            call.resolve(res);
        }
    }

    @ActivityCallback
    private void handleCapturedPhotoResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        final String filePath = pendingCameraPhotoPath;
        pendingCameraPhotoPath = null;

        if (result == null || result.getResultCode() != Activity.RESULT_OK || filePath == null) {
            cleanupTempFile(filePath);
            JSObject res = createResult(false, "已取消拍照");
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }

        AVATAR_EXECUTOR.execute(() -> {
            try {
                File f = new File(filePath);
                if (!f.exists() || f.length() == 0) {
                    cleanupTempFile(filePath);
                    JSObject res = createResult(false, "未能读取拍摄的照片文件");
                    res.put("cancelled", true);
                    call.resolve(res);
                    return;
                }
                JSObject encoded = encodeBitmapStreamToDataUrl(() -> new FileInputStream(f), 1280, "android_camera");
                cleanupTempFile(filePath);
                call.resolve(encoded);
            } catch (Exception e) {
                cleanupTempFile(filePath);
                Log.e(TAG, "handleCapturedPhotoResult decode error", e);
                JSObject res = createResult(false, "处理相机照片失败: " + e.getMessage());
                res.put("cancelled", false);
                call.resolve(res);
            }
        });
    }

    @PluginMethod
    public void pickGroupPhotoFromGallery(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
                intent.setType("image/*");
                if (intent.resolveActivity(context.getPackageManager()) == null) {
                    intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("image/*");
                }
            } else {
                intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("image/*");
            }
            startActivityForResult(call, intent, "handlePickedPhotoResult");
        } catch (Exception e) {
            Log.e(TAG, "pickGroupPhotoFromGallery failed", e);
            JSObject res = createResult(false, "打开系统相册失败: " + e.getMessage());
            res.put("cancelled", false);
            call.resolve(res);
        }
    }

    @ActivityCallback
    private void handlePickedPhotoResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject res = createResult(false, "已取消选择图片");
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }

        final Uri imageUri = result.getData().getData();
        final Context appContext = getContext().getApplicationContext();

        AVATAR_EXECUTOR.execute(() -> {
            try {
                JSObject encoded = encodeBitmapStreamToDataUrl(
                    () -> appContext.getContentResolver().openInputStream(imageUri),
                    1280,
                    "android_photo_picker"
                );
                call.resolve(encoded);
            } catch (Exception e) {
                Log.e(TAG, "handlePickedPhotoResult decode error", e);
                JSObject res = createResult(false, "读取所选图片失败: " + e.getMessage());
                res.put("cancelled", false);
                call.resolve(res);
            }
        });
    }

    private interface StreamSupplier {
        InputStream open() throws Exception;
    }

    private JSObject encodeBitmapStreamToDataUrl(StreamSupplier supplier, int maxDim, String sourceTag) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        InputStream probeStream = null;
        try {
            probeStream = supplier.open();
            if (probeStream == null) {
                JSObject err = createResult(false, "无法打开图片流");
                err.put("cancelled", false);
                return err;
            }
            BitmapFactory.decodeStream(probeStream, null, bounds);
        } finally {
            if (probeStream != null) {
                try { probeStream.close(); } catch (Exception ignored) {}
            }
        }

        int inSample = 1;
        int w = bounds.outWidth;
        int h = bounds.outHeight;
        while ((w / inSample) > maxDim * 2 || (h / inSample) > maxDim * 2) {
            inSample *= 2;
        }

        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = Math.max(1, inSample);
        Bitmap bitmap = null;
        InputStream decodeStream = null;
        try {
            decodeStream = supplier.open();
            if (decodeStream != null) {
                bitmap = BitmapFactory.decodeStream(decodeStream, null, opts);
            }
        } finally {
            if (decodeStream != null) {
                try { decodeStream.close(); } catch (Exception ignored) {}
            }
        }

        if (bitmap == null) {
            JSObject err = createResult(false, "图片格式不支持或文件为空");
            err.put("cancelled", false);
            return err;
        }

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

        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, 82, baos);
        int finalW = bitmap.getWidth();
        int finalH = bitmap.getHeight();
        bitmap.recycle();

        String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        JSObject ok = createResult(true, "已获取图片");
        ok.put("cancelled", false);
        ok.put("dataUrl", "data:image/jpeg;base64," + b64);
        ok.put("width", finalW);
        ok.put("height", finalH);
        ok.put("source", sourceTag);
        return ok;
    }

    private void cleanupTempFile(String path) {
        if (path == null) return;
        try {
            File f = new File(path);
            if (f.exists()) {
                f.delete();
            }
        } catch (Exception ignored) {}
    }

    // ==========================================
    // Default Single-Frame Screen Capture (Android 11+ AccessibilityService.takeScreenshot)
    // ==========================================

    @PluginMethod
    public void captureScreenWithAccessibility(final PluginCall call) {
        final Context appCtx = getContext().getApplicationContext();
        final String aiId = call.getString("aiId", "");
        final String caller = call.getString("caller", "ai");
        final boolean retractNotice = Boolean.TRUE.equals(call.getBoolean("retractNotice", true));
        if (!"user_diagnostic".equals(caller)) {
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(appCtx, "屏幕截图查看");
            if (!guard.allowed) {
                JSObject err = buildPausedDenial(guard);
                err.put("source", "android_accessibility");
                err.put("captureMethod", "AccessibilityService.takeScreenshot()");
                call.resolve(err);
                return;
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            JSObject err = createResult(false, ScreenViewErrorCodes.describe(ScreenViewErrorCodes.UNSUPPORTED_ANDROID_VERSION));
            err.put("errorCode", ScreenViewErrorCodes.UNSUPPORTED_ANDROID_VERSION);
            err.put("source", "android_accessibility");
            err.put("captureMethod", "AccessibilityService.takeScreenshot()");
            call.resolve(err);
            return;
        }
        if (!AiAccessibilityService.isRunning()) {
            JSObject err = createResult(false, ScreenViewErrorCodes.describe(ScreenViewErrorCodes.ACCESSIBILITY_DISABLED));
            err.put("errorCode", ScreenViewErrorCodes.ACCESSIBILITY_DISABLED);
            err.put("source", "android_accessibility");
            err.put("captureMethod", "AccessibilityService.takeScreenshot()");
            call.resolve(err);
            return;
        }

        SCREEN_VIEW_EXECUTOR.execute(() -> {
            byte[] rawBytes = null;
            boolean suspendedOverlay = false;
            try {
                if (retractNotice) {
                    ScreenViewNoticeManager.retractHeadsUpBeforeCapture(appCtx, aiId);
                    suspendedOverlay = AppLockOverlayController.getInstance(appCtx).temporarilySuspendForScreenCapture();
                    try {
                        Thread.sleep(420L);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    }
                }
                AiAccessibilityService.SingleCaptureResult res = AiAccessibilityService.captureSingleFrameBlocking(9_000L);
                if (!res.success || res.jpegBytes == null || res.jpegBytes.length == 0) {
                    String code = res.errorCode != null && !res.errorCode.isEmpty()
                        ? res.errorCode
                        : ScreenViewErrorCodes.CAPTURE_FAILED;
                    JSObject fail = createResult(false, res.errorMessage != null && !res.errorMessage.isEmpty()
                        ? res.errorMessage
                        : ScreenViewErrorCodes.describe(code));
                    fail.put("errorCode", code);
                    fail.put("source", "android_accessibility");
                    fail.put("captureMethod", "AccessibilityService.takeScreenshot()");
                    fail.put("foregroundPackage", res.foregroundPackage);
                    fail.put("buildVersion", VisionConfigStore.resolveBuildVersion(appCtx));
                    fail.put("commitSha", VisionConfigStore.getCommitSha(appCtx));
                    call.resolve(fail);
                    return;
                }

                rawBytes = res.jpegBytes;
                String b64 = Base64.encodeToString(rawBytes, Base64.NO_WRAP);
                String dataUrl = "data:image/jpeg;base64," + b64;
                String fgPkg = res.foregroundPackage != null ? res.foregroundPackage : "";
                boolean inMonitored = AppLockStore.isPackageMonitored(appCtx, fgPkg);
                JSObject ok = createResult(true, "已通过无障碍服务抓取单帧屏幕画面（未写入磁盘或相册）");
                ok.put("dataUrl", dataUrl);
                ok.put("width", res.width);
                ok.put("height", res.height);
                ok.put("source", "android_accessibility");
                ok.put("captureMethod", "AccessibilityService.takeScreenshot()");
                ok.put("foregroundPackage", fgPkg);
                ok.put("foregroundInMonitoredPackages", inMonitored);
                ok.put("isAppForeground", isAppProcessForeground(appCtx));
                ok.put("buildVersion", VisionConfigStore.resolveBuildVersion(appCtx));
                ok.put("commitSha", VisionConfigStore.getCommitSha(appCtx));
                call.resolve(ok);
            } catch (Throwable t) {
                Log.w(TAG, "captureScreenWithAccessibility error: " + t.getClass().getSimpleName());
                JSObject fail = createResult(false, ScreenViewErrorCodes.describe(ScreenViewErrorCodes.CAPTURE_FAILED));
                fail.put("errorCode", ScreenViewErrorCodes.CAPTURE_FAILED);
                fail.put("source", "android_accessibility");
                fail.put("captureMethod", "AccessibilityService.takeScreenshot()");
                call.resolve(fail);
            } finally {
                if (suspendedOverlay) {
                    AppLockOverlayController.getInstance(appCtx).resumeAfterScreenCapture(true);
                }
                if (rawBytes != null) {
                    Arrays.fill(rawBytes, (byte) 0);
                }
            }
        });
    }

    @PluginMethod
    public void showScreenViewNotice(final PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(ctx, "看屏提醒通知");
        if (!guard.allowed) {
            JSObject ret = new JSObject();
            ret.put("shown", false);
            ret.put("noticeChannel", "NONE");
            ret.put("noticeChannelId", ScreenViewNoticeManager.NOTICE_CHANNEL_ID);
            ret.put("noticeText", "");
            ret.put("errorCode", guard.errorCode);
            ret.put("message", guard.reason);
            call.resolve(ret);
            return;
        }
        String aiId = call.getString("aiId", "default_ai");
        String aiName = call.getString("aiName", "AI好友");
        String avatarDataUrl = call.getString("avatarDataUrl", "");
        long durationMs = call.getInt("durationMs", 4000);
        ScreenViewNoticeManager.NoticeResult res = ScreenViewNoticeManager.showViewingNotice(
            ctx, aiId, aiName, avatarDataUrl, durationMs
        );
        JSObject ret = new JSObject();
        ret.put("shown", res.shown);
        ret.put("noticeChannel", res.channelType);
        ret.put("noticeChannelId", res.channelId);
        ret.put("noticeText", res.noticeText);
        if (res.errorCode != null) ret.put("errorCode", res.errorCode);
        ret.put("message", res.shown
            ? "已展示查看屏幕提醒"
            : ScreenViewErrorCodes.describe(res.errorCode));
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelScreenViewNotice(final PluginCall call) {
        String aiId = call.getString("aiId", "default_ai");
        ScreenViewNoticeManager.cancelViewingNotice(getContext().getApplicationContext(), aiId);
        call.resolve(createResult(true, "已关闭查看屏幕提醒"));
    }

    @PluginMethod
    public void requestBackgroundScreenAsk(final PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        final String aiId = call.getString("aiId", "default_ai");
        final String aiName = call.getString("aiName", "AI好友");
        final String reason = call.getString("reason", "想看一眼当前屏幕内容");
        final String askId = "ask_web_" + System.currentTimeMillis() + "_" + Math.abs(aiId.hashCode());

        AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(ctx, "后台看屏授权询问");
        if (!guard.allowed) {
            JSObject err = buildPausedDenial(guard);
            err.put("allowed", false);
            err.put("decision", "DENY");
            call.resolve(err);
            return;
        }

        if (!ScreenViewNoticeManager.areOsNotificationsAvailable(ctx)) {
            JSObject err = createResult(false, ScreenViewErrorCodes.describe(ScreenViewErrorCodes.NOTICE_PERMISSION_DENIED));
            err.put("allowed", false);
            err.put("decision", "DENY");
            err.put("errorCode", ScreenViewErrorCodes.NOTICE_PERMISSION_DENIED);
            call.resolve(err);
            return;
        }

        boolean posted = ScreenViewNoticeManager.postBackgroundAskNotification(ctx, askId, aiId, aiName, reason);
        if (!posted) {
            JSObject err = createResult(false, "发送后台询问通知失败");
            err.put("allowed", false);
            err.put("decision", "DENY");
            err.put("errorCode", ScreenViewErrorCodes.NOTICE_PERMISSION_DENIED);
            call.resolve(err);
            return;
        }

        call.setKeepAlive(true);
        SCREEN_VIEW_EXECUTOR.execute(() -> {
            String decision = ScreenViewNoticeManager.awaitBackgroundAskDecision(ctx, askId, 35_000L);
            boolean allowed = "ALLOW".equals(decision);
            JSObject ret = new JSObject();
            ret.put("allowed", allowed);
            ret.put("decision", decision);
            if (!allowed) {
                ret.put("errorCode", "TIMEOUT".equals(decision)
                    ? ScreenViewErrorCodes.PERMISSION_ASK_PENDING
                    : ScreenViewErrorCodes.PERMISSION_DENIED);
            }
            ret.put("message", allowed ? "用户已允许本次查看" : ("TIMEOUT".equals(decision) ? "等待用户确认超时" : "用户已拒绝本次查看"));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void syncVisionApiConfig(final PluginCall call) {
        try {
            Context ctx = getContext().getApplicationContext();
            String provider = call.getString("provider", "gemini");
            String apiProtocol = call.getString("apiProtocol", "");
            String baseUrl = call.getString("baseUrl", "");
            String apiKey = call.getString("apiKey", "");
            String model = call.getString("model", "gemini-2.5-flash");
            int timeoutMs = call.getInt("timeoutMs", 60000);
            String customHeadersJson = call.getString("customHeadersJson", "{}");
            JSONObject headers = new JSONObject();
            if (customHeadersJson != null && !customHeadersJson.trim().isEmpty()) {
                headers = VisionConfigStore.sanitizeHeadersObject(new JSONObject(customHeadersJson));
            }
            VisionConfigStore.saveVisionApiConfig(ctx, provider, apiProtocol, baseUrl, apiKey, model, headers, timeoutMs);
            JSObject ret = createResult(true, "已安全同步图像识别 API 配置到原生加密存储");
            ret.put("configured", VisionConfigStore.isVisionApiConfigured(ctx));
            call.resolve(ret);
        } catch (Throwable t) {
            Log.w(TAG, "syncVisionApiConfig error: " + t.getClass().getSimpleName());
            JSObject err = createResult(false, "同步图像识别配置失败");
            err.put("configured", false);
            call.resolve(err);
        }
    }

    @PluginMethod
    public void clearVisionApiConfig(final PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        VisionConfigStore.clearVisionApiConfig(ctx);
        JSObject ret = createResult(true, "已清除原生保存的图像识别 API 凭证");
        ret.put("configured", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void syncScreenViewState(final PluginCall call) {
        try {
            Context ctx = getContext().getApplicationContext();
            boolean globalAutonomousEnabled = Boolean.TRUE.equals(call.getBoolean("globalAutonomousEnabled", true));
            int cooldownSeconds = call.getInt("cooldownSeconds", 30);
            String permissionsJson = call.getString("aiPermissionsJson", "{}");
            String avatarsJson = call.getString("aiAvatarsJson", "{}");
            String buildVersion = call.getString("buildVersion", "");
            String commitSha = call.getString("commitSha", "");
            JSONObject permsObj = new JSONObject(permissionsJson != null ? permissionsJson : "{}");
            JSONObject avatarsObj = new JSONObject(avatarsJson != null ? avatarsJson : "{}");
            VisionConfigStore.savePolicyAndPermissions(
                ctx,
                globalAutonomousEnabled,
                cooldownSeconds,
                permsObj,
                avatarsObj,
                buildVersion,
                commitSha
            );
            call.resolve(createResult(true, "已同步屏幕查看策略与权限到原生存储"));
        } catch (Throwable t) {
            Log.w(TAG, "syncScreenViewState error: " + t.getClass().getSimpleName());
            call.resolve(createResult(false, "同步屏幕查看策略失败"));
        }
    }

    @PluginMethod
    public void consumeNativeScreenViewLogs(final PluginCall call) {
        try {
            JSONArray arr = VisionConfigStore.drainPendingScreenViewLogs(getContext().getApplicationContext());
            JSArray out = new JSArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item != null) out.put(new JSObject(item.toString()));
            }
            JSObject ret = new JSObject();
            ret.put("logs", out);
            call.resolve(ret);
        } catch (Throwable t) {
            JSObject ret = new JSObject();
            ret.put("logs", new JSArray());
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void getScreenViewDiagnostics(final PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        boolean accessibilityGranted = checkAccessibilityGranted(ctx);
        boolean serviceRunning = AiAccessibilityService.isRunning();
        boolean sdkSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R;
        boolean notificationsAvailable = ScreenViewNoticeManager.areOsNotificationsAvailable(ctx);
        boolean noticeChannelEnabled = notificationsAvailable;
        boolean noticeChannelHighOrAbove = ScreenViewNoticeManager.isNoticeChannelHighOrAbove(ctx);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    ScreenViewNoticeManager.ensureChannels(nm);
                    NotificationChannel ch = nm.getNotificationChannel(ScreenViewNoticeManager.NOTICE_CHANNEL_ID);
                    noticeChannelEnabled = notificationsAvailable && ch != null && ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
                }
            } catch (Throwable ignored) {
            }
        }
        String fgPkg = AiAccessibilityService.getLatestForegroundPackage();
        ScreenSensitivityDetector.CheckResult devState = ScreenSensitivityDetector.checkDeviceScreenAndLockState(ctx, fgPkg);
        JSONObject lastMeta = VisionConfigStore.getLastCaptureMeta(ctx);
        Set<String> monitoredSet = AppLockStore.getMonitoredPackagesSet(ctx);
        JSObject ret = new JSObject();
        ret.put("isNativeAndroid", true);
        ret.put("sdkVersion", Build.VERSION.SDK_INT);
        ret.put("sdkSupported", sdkSupported);
        ret.put("accessibilityEnabled", accessibilityGranted);
        ret.put("accessibilityServiceRunning", serviceRunning);
        ret.put("notificationsAvailable", notificationsAvailable);
        ret.put("noticeChannelEnabled", noticeChannelEnabled);
        ret.put("noticeChannelHighOrAbove", noticeChannelHighOrAbove);
        ret.put("noticeChannelId", ScreenViewNoticeManager.NOTICE_CHANNEL_ID);
        ret.put("visionApiConfigured", VisionConfigStore.isVisionApiConfigured(ctx));
        ret.put("globalAutonomousEnabled", VisionConfigStore.isGlobalAutonomousEnabled(ctx));
        ret.put("cooldownSeconds", VisionConfigStore.getCooldownSeconds(ctx));
        ret.put("appInForeground", isAppProcessForeground(ctx));
        ret.put("deviceScreenInteractive", !ScreenViewErrorCodes.SCREEN_OFF.equals(devState.errorCode));
        ret.put("deviceLocked", ScreenViewErrorCodes.DEVICE_LOCKED.equals(devState.errorCode));
        ret.put("foregroundPackage", fgPkg);
        ret.put("monitoredPackagesCount", monitoredSet.size());
        ret.put("foregroundInMonitoredPackages", AppLockStore.isPackageMonitored(ctx, fgPkg));
        ret.put("buildVersion", VisionConfigStore.resolveBuildVersion(ctx));
        ret.put("versionCode", VisionConfigStore.resolveVersionCode(ctx));
        ret.put("commitSha", VisionConfigStore.getCommitSha(ctx));
        try {
            ret.put("lastCaptureMeta", new JSObject(lastMeta.toString()));
        } catch (Throwable ignored) {
        }
        call.resolve(ret);
    }

    // ==========================================
    // Manual Diagnostic Only: Single-Frame Screen Capture (MediaProjection)
    // Hard-blocked unless manualUserConfirmation == true AND triggerSource == "manual_diagnostic_button".
    // NEVER called automatically by AI autonomous screen viewing.
    // ==========================================

    @PluginMethod
    public void captureScreenOnce(final PluginCall call) {
        AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(getContext(), "单次屏幕捕获");
        if (!guard.allowed && !"user_diagnostic".equals(call.getString("caller", ""))) {
            JSObject paused = buildPausedDenial(guard);
            paused.put("cancelled", true);
            paused.put("source", "android_paused_by_user");
            call.resolve(paused);
            return;
        }
        boolean manualUserConfirmation = Boolean.TRUE.equals(call.getBoolean("manualUserConfirmation", false));
        String triggerSource = call.getString("triggerSource", "");
        if (!manualUserConfirmation || !"manual_diagnostic_button".equals(triggerSource)) {
            Log.w(TAG, "Blocked unauthorized MediaProjection captureScreenOnce call. triggerSource=" + triggerSource);
            JSObject blocked = createResult(false, "AI 自主/后台链路严格禁止调用 MediaProjection 录屏或共享屏幕");
            blocked.put("cancelled", false);
            blocked.put("errorCode", ScreenViewErrorCodes.CAPTURE_SOURCE_FORBIDDEN);
            blocked.put("source", "android_media_projection_blocked");
            call.resolve(blocked);
            return;
        }
        if (screenCaptureInFlight) {
            JSObject busy = createResult(false, "上一次单次屏幕查看尚未结束，请稍候");
            busy.put("cancelled", false);
            busy.put("source", "android_media_projection_manual_fallback");
            call.resolve(busy);
            return;
        }
        screenCaptureInFlight = true;
        call.setKeepAlive(true);

        try {
            ScreenCaptureActivity.startCapture(getContext(), new ScreenCaptureService.CaptureCallback() {
                @Override
                public void onSuccess(String dataUrl, int width, int height) {
                    screenCaptureInFlight = false;
                    JSObject ok = createResult(true, "已获取单帧屏幕画面（手动诊断 MediaProjection）");
                    ok.put("cancelled", false);
                    ok.put("dataUrl", dataUrl);
                    ok.put("width", width);
                    ok.put("height", height);
                    ok.put("source", "android_media_projection_manual_fallback");
                    call.resolve(ok);
                }

                @Override
                public void onFailure(boolean cancelled, String message) {
                    screenCaptureInFlight = false;
                    JSObject fail = createResult(false, message != null ? message : "单次屏幕查看失败");
                    fail.put("cancelled", cancelled);
                    fail.put("source", "android_media_projection_manual_fallback");
                    call.resolve(fail);
                }
            });
        } catch (Throwable t) {
            screenCaptureInFlight = false;
            JSObject err = createResult(false, "调起单次屏幕捕获失败: " + t.getMessage());
            err.put("cancelled", false);
            err.put("source", "android_media_projection_manual_fallback");
            call.resolve(err);
        }
    }

    // ==========================================
    // Real External App Launch & System Home Navigation
    // ==========================================

    @PluginMethod
    public void openInstalledApp(PluginCall call) {
        String caller = call.getString("caller", "ai");
        if (!"user_ui".equals(caller)) {
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(getContext(), "跳转外部应用");
            if (!guard.allowed) {
                JSObject paused = buildPausedDenial(guard);
                paused.put("found", false);
                call.resolve(paused);
                return;
            }
        }
        String query = call.getString("packageNameOrName", "");
        if (query == null || query.trim().isEmpty()) {
            query = call.getString("packageName", "");
        }
        String target = query != null ? query.trim() : "";
        if (target.isEmpty()) {
            JSObject err = createResult(false, "未提供需要打开的应用名称或包名");
            err.put("found", false);
            call.resolve(err);
            return;
        }

        try {
            Context context = getContext();
            PackageManager pm = context.getPackageManager();
            String matchedPackage = null;
            String matchedAppName = null;

            // 1. Direct package launch check first
            Intent directLaunch = pm.getLaunchIntentForPackage(target);
            if (directLaunch != null) {
                matchedPackage = target;
                matchedAppName = resolveAppLabel(pm, target);
            } else {
                // 2. Match among launcher-capable installed apps
                Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
                mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> resolvedList = pm.queryIntentActivities(mainIntent, 0);
                String lowerTarget = target.toLowerCase(java.util.Locale.ROOT);
                String partialPkg = null;
                String partialName = null;

                if (resolvedList != null) {
                    for (ResolveInfo ri : resolvedList) {
                        if (ri == null || ri.activityInfo == null) continue;
                        String pkg = ri.activityInfo.packageName;
                        if (pkg == null) continue;
                        CharSequence labelCs = ri.loadLabel(pm);
                        String label = labelCs != null ? labelCs.toString().trim() : pkg;
                        String lowerLabel = label.toLowerCase(java.util.Locale.ROOT);

                        if (pkg.equalsIgnoreCase(target) || lowerLabel.equals(lowerTarget)) {
                            matchedPackage = pkg;
                            matchedAppName = label;
                            break;
                        }
                        if (partialPkg == null && (lowerLabel.contains(lowerTarget) || pkg.toLowerCase(java.util.Locale.ROOT).contains(lowerTarget))) {
                            partialPkg = pkg;
                            partialName = label;
                        }
                    }
                }
                if (matchedPackage == null && partialPkg != null) {
                    matchedPackage = partialPkg;
                    matchedAppName = partialName;
                }
            }

            if (matchedPackage == null) {
                JSObject notFound = createResult(false, "未在手机上找到已安装的可启动应用：" + target);
                notFound.put("found", false);
                call.resolve(notFound);
                return;
            }

            Intent launchIntent = pm.getLaunchIntentForPackage(matchedPackage);
            if (launchIntent == null) {
                JSObject noLauncher = createResult(false, "应用【" + (matchedAppName != null ? matchedAppName : matchedPackage) + "】没有可用的启动入口");
                noLauncher.put("found", false);
                noLauncher.put("packageName", matchedPackage);
                call.resolve(noLauncher);
                return;
            }

            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
            context.startActivity(launchIntent);

            JSObject ok = createResult(true, "已真实拉起应用：" + (matchedAppName != null ? matchedAppName : matchedPackage));
            ok.put("found", true);
            ok.put("packageName", matchedPackage);
            ok.put("appName", matchedAppName != null ? matchedAppName : matchedPackage);
            call.resolve(ok);
        } catch (Exception e) {
            Log.e(TAG, "openInstalledApp failed for " + target, e);
            JSObject fail = createResult(false, "打开应用失败: " + e.getMessage());
            fail.put("found", false);
            call.resolve(fail);
        }
    }

    @PluginMethod
    public void goToAndroidHomeScreen(PluginCall call) {
        String caller = call.getString("caller", "ai");
        if (!"user_ui".equals(caller)) {
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(getContext(), "返回系统主屏幕");
            if (!guard.allowed) {
                call.resolve(buildPausedDenial(guard));
                return;
            }
        }
        try {
            if (AiAccessibilityService.performHomeGlobalAction()) {
                JSObject ok = createResult(true, "已通过无障碍 GLOBAL_ACTION_HOME 返回系统主屏幕");
                ok.put("method", "accessibility_global_home");
                call.resolve(ok);
                return;
            }
            Intent homeIntent = new Intent(Intent.ACTION_MAIN);
            homeIntent.addCategory(Intent.CATEGORY_HOME);
            homeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(homeIntent);
            JSObject ok = createResult(true, "已通过 ACTION_MAIN CATEGORY_HOME 返回系统主屏幕");
            ok.put("method", "action_main_home");
            call.resolve(ok);
        } catch (Exception e) {
            Log.e(TAG, "goToAndroidHomeScreen failed", e);
            call.resolve(createResult(false, "返回系统主屏幕失败: " + e.getMessage()));
        }
    }

    @PluginMethod
    public void scheduleNativeAlarm(PluginCall call) {
        try {
            String caller = call.getString("caller", "ai");
            if (!"user_ui".equals(caller)) {
                AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(getContext(), "定时唤醒任务");
                if (!guard.allowed) {
                    JSObject paused = buildPausedDenial(guard);
                    paused.put("exactAlarmGranted", false);
                    paused.put("degraded", false);
                    call.resolve(paused);
                    return;
                }
            }
            JSONObject alarmObj = new JSONObject();
            alarmObj.put("id", call.getString("id", ""));
            alarmObj.put("aiId", call.getString("aiId", ""));
            alarmObj.put("aiName", call.getString("aiName", "AI 提醒"));
            alarmObj.put("title", call.getString("title", ""));
            alarmObj.put("message", call.getString("message", ""));
            Long triggerAtMs = call.getLong("triggerAtMs", 0L);
            alarmObj.put("triggerAtMs", triggerAtMs != null ? triggerAtMs : 0L);
            alarmObj.put("repeatDaily", Boolean.TRUE.equals(call.getBoolean("repeatDaily", false)));
            alarmObj.put("actionType", call.getString("actionType", "send_notification"));
            alarmObj.put("payloadJson", call.getString("payloadJson", "{}"));
            alarmObj.put("enabled", Boolean.TRUE.equals(call.getBoolean("enabled", true)));

            JSONObject res = ScheduledAlarmManager.scheduleAlarm(getContext(), alarmObj);
            JSObject ret = new JSObject();
            ret.put("success", res.optBoolean("success", false));
            ret.put("exactAlarmGranted", res.optBoolean("exactAlarmGranted", false));
            ret.put("degraded", res.optBoolean("degraded", false));
            ret.put("message", res.optString("message", ""));
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "scheduleNativeAlarm error", e);
            JSObject fail = createResult(false, "注册系统闹钟失败: " + e.getMessage());
            fail.put("exactAlarmGranted", false);
            fail.put("degraded", true);
            call.resolve(fail);
        }
    }

    @PluginMethod
    public void cancelNativeAlarm(PluginCall call) {
        String alarmId = call.getString("alarmId", "");
        boolean ok = ScheduledAlarmManager.cancelAlarm(getContext(), alarmId);
        call.resolve(createResult(ok, ok ? "已取消原生系统闹钟" : "未找到或无法取消该闹钟"));
    }

    @PluginMethod
    public void getNativeAlarmDiagnostics(PluginCall call) {
        Context context = getContext();
        JSObject ret = new JSObject();
        ret.put("isNativeAndroid", true);
        ret.put("exactAlarmGranted", ScheduledAlarmManager.canScheduleExactAlarms(context));
        ret.put("sdkVersion", Build.VERSION.SDK_INT);
        ret.put("activeCount", ScheduledAlarmManager.listAlarms(context).length());
        call.resolve(ret);
    }

    @PluginMethod
    public void consumeFiredNativeAlarms(PluginCall call) {
        try {
            JSONArray fired = ScheduledAlarmManager.consumeFiredEvents(getContext());
            JSArray jsArr = new JSArray();
            for (int i = 0; i < fired.length(); i++) {
                JSONObject item = fired.optJSONObject(i);
                if (item != null) {
                    jsArr.put(new JSObject(item.toString()));
                }
            }
            JSObject ret = new JSObject();
            ret.put("events", jsArr);
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("events", new JSArray());
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void syncAppLockState(PluginCall call) {
        Context context = getContext();
        String configJson = call.getString("configJson", "{}");
        String activeLocksJson = call.getString("activeLocksJson", "[]");
        AppLockStore.saveConfigJson(context, configJson);
        AppLockStore.syncActiveLocksJson(context, activeLocksJson);

        AppLockOverlayController ctrl = AppLockOverlayController.getInstance(context);
        NativeAppLimitMonitor monitor = NativeAppLimitMonitor.getInstance(context);
        if (AiCapabilityGuard.isPaused(context)) {
            AppLockStore.clearActiveLocksOnMasterPause(context);
            ctrl.forceDismissForMasterPause();
            monitor.pauseAndClearActiveSession("已开启「今天别打扰我」，暂停应用限时监测");
        } else {
            ctrl.attach(context);
            ctrl.recheckNow();
            monitor.attach();
            monitor.notifyConfigSynced();
        }

        JSObject ret = createResult(true, "已同步应用限时锁定状态到原生存储");
        ret.put("activeCount", AppLockStore.getActiveLocks(context).length());
        ret.put("canOverlay", ctrl.canDisplayOverlayNow());
        ret.put("paused", AiCapabilityGuard.isPaused(context));
        call.resolve(ret);
    }

    @PluginMethod
    public void activateNativeAppLock(PluginCall call) {
        try {
            Context context = getContext();
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(context, "应用限时锁定");
            if (!guard.allowed) {
                JSObject fail = buildPausedDenial(guard);
                fail.put("canOverlay", false);
                fail.put("showing", false);
                call.resolve(fail);
                return;
            }
            JSONObject lockObj = new JSONObject();
            lockObj.put("lockId", call.getString("lockId", ""));
            lockObj.put("targetPackage", call.getString("targetPackage", ""));
            lockObj.put("targetAppName", call.getString("targetAppName", ""));
            lockObj.put("aiId", call.getString("aiId", "default_ai"));
            lockObj.put("aiName", call.getString("aiName", "AI 管理员"));
            lockObj.put("aiAvatar", call.getString("aiAvatar", ""));
            lockObj.put("reason", call.getString("reason", "连续使用时间已超出设定阈值，休息一下吧。"));
            Long startMs = call.getLong("lockStartTime", System.currentTimeMillis());
            Long endMs = call.getLong("lockEndTime", System.currentTimeMillis() + 60_000L);
            lockObj.put("lockStartTime", startMs != null ? startMs : System.currentTimeMillis());
            lockObj.put("lockEndTime", endMs != null ? endMs : System.currentTimeMillis() + 60_000L);
            lockObj.put("introPlayed", Boolean.TRUE.equals(call.getBoolean("introPlayed", false)));
            lockObj.put("earlyUnlockAllowed", Boolean.TRUE.equals(call.getBoolean("earlyUnlockAllowed", true)));
            lockObj.put("emergencyExitEnabled", Boolean.TRUE.equals(call.getBoolean("emergencyExitEnabled", true)));
            lockObj.put("emergencyPin", call.getString("emergencyPin", ""));

            AppLockStore.upsertActiveLock(context, lockObj);
            AppLockOverlayController ctrl = AppLockOverlayController.getInstance(context);
            ctrl.attach(context);
            ctrl.recheckNow();

            JSObject ret = createResult(true, "已在原生层激活限时锁定规则");
            ret.put("canOverlay", ctrl.canDisplayOverlayNow());
            ret.put("showing", ctrl.isShowingOverlay());
            call.resolve(ret);
        } catch (Exception e) {
            JSObject fail = createResult(false, "激活原生应用锁失败: " + e.getMessage());
            fail.put("canOverlay", false);
            call.resolve(fail);
        }
    }

    @PluginMethod
    public void showVisualTestAppLock(PluginCall call) {
        try {
            Context context = getContext();
            AppLockOverlayController ctrl = AppLockOverlayController.getInstance(context);
            ctrl.attach(context);
            if (!ctrl.canDisplayOverlayNow()) {
                JSObject fail = createResult(false, "原生锁屏遮罩未就绪：请先开启无障碍服务或悬浮窗权限");
                fail.put("canOverlay", false);
                call.resolve(fail);
                return;
            }
            long now = System.currentTimeMillis();
            String testMode = call.getString("visualTestMode", "lock");
            JSONObject testLockObj = new JSONObject();
            testLockObj.put("lockId", call.getString("lockId", "lock_preview_" + now));
            testLockObj.put("targetPackage", call.getString("targetPackage", context.getPackageName()));
            testLockObj.put("targetAppName", call.getString("targetAppName", "示例应用"));
            testLockObj.put("aiId", call.getString("aiId", "default_ai"));
            testLockObj.put("aiName", call.getString("aiName", "AI 管理员"));
            testLockObj.put("aiAvatar", call.getString("aiAvatar", ""));
            testLockObj.put("reason", call.getString("reason", "连续使用时间已达到预设上限，先放下手机休息片刻吧。"));
            Long startMs = call.getLong("lockStartTime", now);
            Long endMs = call.getLong("lockEndTime", now + 15 * 60_000L);
            testLockObj.put("lockStartTime", startMs != null ? startMs : now);
            testLockObj.put("lockEndTime", endMs != null ? endMs : now + 15 * 60_000L);
            testLockObj.put("introPlayed", false);
            testLockObj.put("earlyUnlockAllowed", true);
            testLockObj.put("emergencyExitEnabled", false);
            testLockObj.put("isVisualTest", true);
            testLockObj.put("visualTestMode", "unlock".equalsIgnoreCase(testMode) ? "unlock" : "lock");

            ctrl.showVisualTestOverlay(testLockObj);

            JSObject ret = createResult(true, "unlock".equalsIgnoreCase(testMode)
                ? "正在真实全屏锁层上播放解锁动画"
                : "正在真实全屏锁层上播放上锁动画");
            ret.put("canOverlay", true);
            ret.put("showing", true);
            call.resolve(ret);
        } catch (Exception e) {
            JSObject fail = createResult(false, "展示全屏锁层失败: " + e.getMessage());
            fail.put("canOverlay", false);
            call.resolve(fail);
        }
    }

    @PluginMethod
    public void simulateNativeAppLimitThreshold(PluginCall call) {
        try {
            Context context = getContext();
            AiCapabilityGuard.GuardResult guard = AiCapabilityGuard.canExecute(context, "应用限时提醒与锁定");
            if (!guard.allowed) {
                call.resolve(buildPausedDenial(guard));
                return;
            }
            String preferredPackage = call.getString("preferredPackage", "");
            String preferredAppName = call.getString("preferredAppName", "");
            NativeAppLimitMonitor monitor = NativeAppLimitMonitor.getInstance(context);
            monitor.attach();
            JSONObject res = monitor.simulateThresholdReached(preferredPackage, preferredAppName);
            call.resolve(new JSObject(res.toString()));
        } catch (Exception e) {
            JSObject fail = createResult(false, "模拟达到使用阈值失败: " + e.getMessage());
            fail.put("errorCode", "SIMULATE_BRIDGE_ERROR");
            call.resolve(fail);
        }
    }

    @PluginMethod
    public void respondToNativeAppLockAsk(PluginCall call) {
        String askId = call.getString("askId", "");
        String decision = call.getString("decision", "DENY");
        NativeAppLimitMonitor.getInstance(getContext()).completeBackgroundAsk(askId, decision);
        call.resolve(createResult(true, "已反馈用户授权结果: " + decision));
    }

    @PluginMethod
    public void clearNativeAppLock(PluginCall call) {
        Context context = getContext();
        String lockId = call.getString("lockId", "");
        String packageName = call.getString("packageName", "");
        boolean withAnim = Boolean.TRUE.equals(call.getBoolean("withAnimation", true));
        AppLockOverlayController ctrl = AppLockOverlayController.getInstance(context);
        if (withAnim && ctrl.isShowingOverlay()) {
            ctrl.triggerEarlyUnlockWithAnimation(lockId);
        } else {
            if (!lockId.isEmpty()) AppLockStore.removeActiveLockById(context, lockId);
            if (!packageName.isEmpty()) AppLockStore.removeActiveLockByPackage(context, packageName);
            ctrl.recheckNow();
        }
        call.resolve(createResult(true, "已解除原生应用锁定"));
    }

    @PluginMethod
    public void getNativeAppLockStatus(PluginCall call) {
        Context context = getContext();
        AppLockOverlayController ctrl = AppLockOverlayController.getInstance(context);
        NativeAppLimitMonitor monitor = NativeAppLimitMonitor.getInstance(context);
        JSONObject monSnap = monitor.getDiagnosticsSnapshot();

        JSObject ret = new JSObject();
        ret.put("isNativeAndroid", true);
        ret.put("canDisplayOverlay", ctrl.canDisplayOverlayNow());
        ret.put("accessibilityRunning", AiAccessibilityService.isRunning());
        ret.put("overlayGranted", checkOverlayGranted(context));
        ret.put("isShowingOverlay", ctrl.isShowingOverlay());
        ret.put("currentLockedPackage", ctrl.getCurrentLockedPackage());
        ret.put("activeCount", AppLockStore.getActiveLocks(context).length());

        // Overlay anti-flicker & animation diagnostics
        ret.put("overlayLifecycleState", ctrl.getOverlayLifecycleState());
        ret.put("activeWindowType", ctrl.getActiveWindowTypeLabel());
        ret.put("lockAnimationRunning", ctrl.isLockAnimationRunning());
        ret.put("unlockAnimationRunning", ctrl.isUnlockAnimationRunning());
        ret.put("lastRealForegroundPackage", ctrl.getLastRealForegroundPackage());
        ret.put("mainActivityActuallyForeground", ctrl.isMainActivityActuallyForeground());

        // NativeAppLimitMonitor state & logs
        try {
            ret.put("monitorState", monSnap.optString("monitorState", "IDLE"));
            ret.put("foregroundPackage", monSnap.optString("foregroundPackage", ""));
            ret.put("foregroundAppName", monSnap.optString("foregroundAppName", ""));
            ret.put("foregroundInMonitoredPackages", monSnap.optBoolean("foregroundInMonitoredPackages", false));
            ret.put("currentMonitoredPackage", monSnap.optString("currentMonitoredPackage", ""));
            ret.put("currentMonitoredAppName", monSnap.optString("currentMonitoredAppName", ""));
            ret.put("continuousStartAt", monSnap.optLong("continuousStartAt", 0L));
            ret.put("continuousElapsedSeconds", monSnap.optLong("continuousElapsedSeconds", 0L));
            ret.put("thresholdMinutes", monSnap.optInt("thresholdMinutes", 30));
            ret.put("graceSeconds", monSnap.optInt("graceSeconds", 45));
            ret.put("lockDurationMinutes", monSnap.optInt("lockDurationMinutes", 15));
            ret.put("monitoredPackagesCount", monSnap.optInt("monitoredPackagesCount", 0));
            ret.put("pendingGracePackage", monSnap.optString("pendingGracePackage", ""));
            ret.put("pendingGraceEndsAt", monSnap.optLong("pendingGraceEndsAt", 0L));
            ret.put("lastWarningAt", monSnap.optLong("lastWarningAt", 0L));
            ret.put("lastLockAt", monSnap.optLong("lastLockAt", 0L));
            ret.put("lastFailureReason", monSnap.optString("lastFailureReason", ""));
            ret.put("lastEventDetail", monSnap.optString("lastEventDetail", ""));
            JSONArray logsArr = monSnap.optJSONArray("logs");
            ret.put("logs", logsArr != null ? new JSArray(logsArr.toString()) : new JSArray());
        } catch (Exception e) {
            ret.put("logs", new JSArray());
        }

        call.resolve(ret);
    }

    private JSObject createResult(boolean success, String message) {
        JSObject res = new JSObject();
        res.put("success", success);
        res.put("message", message);
        return res;
    }

    private JSObject buildPausedDenial(AiCapabilityGuard.GuardResult guard) {
        JSObject res = createResult(false, guard.reason);
        res.put("blocked", true);
        res.put("pausedByUser", true);
        res.put("errorCode", guard.errorCode);
        res.put("pausedDateLocal", guard.pausedDateLocal);
        res.put("autoResumeAtMs", guard.autoResumeAtMs);
        return res;
    }
}
