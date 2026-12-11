package com.aistudio.aiphone.screen;

/**
 * Canonical error codes for single-frame screen view pipeline (shared between Android native and Web/TS).
 */
public final class ScreenViewErrorCodes {
    private ScreenViewErrorCodes() {}

    public static final String ACCESSIBILITY_DISABLED = "ACCESSIBILITY_DISABLED";
    public static final String SCREENSHOT_BUSY = "SCREENSHOT_BUSY";
    public static final String SCREEN_OFF = "SCREEN_OFF";
    public static final String DEVICE_LOCKED = "DEVICE_LOCKED";
    public static final String SECURE_WINDOW = "SECURE_WINDOW";
    public static final String SCREENSHOT_TIMEOUT = "SCREENSHOT_TIMEOUT";
    public static final String CAPTURE_FAILED = "CAPTURE_FAILED";
    public static final String RECOGNITION_FAILED = "RECOGNITION_FAILED";
    public static final String NOTICE_PERMISSION_DENIED = "NOTICE_PERMISSION_DENIED";
    public static final String SCREEN_VIEW_NOTICE_UNAVAILABLE = "SCREEN_VIEW_NOTICE_UNAVAILABLE";
    public static final String SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE";
    public static final String UNSUPPORTED_ANDROID_VERSION = "UNSUPPORTED_ANDROID_VERSION";
    public static final String PERMISSION_DENIED = "PERMISSION_DENIED";
    public static final String PERMISSION_ASK_PENDING = "PERMISSION_ASK_PENDING";
    public static final String DND_ACTIVE = "DND_ACTIVE";
    public static final String COOLDOWN_ACTIVE = "COOLDOWN_ACTIVE";
    public static final String AUTONOMOUS_DISABLED = "AUTONOMOUS_DISABLED";

    public static String describe(String code) {
        if (code == null) return "未知错误";
        switch (code) {
            case ACCESSIBILITY_DISABLED:
                return "无障碍服务未开启，请先前往系统设置开启小手机无障碍服务";
            case SCREENSHOT_BUSY:
                return "屏幕截图正在进行中或间隔过短，请稍后再试";
            case SCREEN_OFF:
                return "屏幕处于熄屏状态，无法查看";
            case DEVICE_LOCKED:
                return "手机处于锁屏界面，禁止截取锁屏内容";
            case SECURE_WINDOW:
                return "当前处于密码输入、支付或受保护的敏感界面，已自动拦截";
            case SCREENSHOT_TIMEOUT:
                return "无障碍截图响应超时";
            case CAPTURE_FAILED:
                return "单帧屏幕截取失败";
            case RECOGNITION_FAILED:
                return "图像识别 API 未配置或识别请求失败";
            case NOTICE_PERMISSION_DENIED:
                return "通知权限或渠道被禁用";
            case SCREEN_VIEW_NOTICE_UNAVAILABLE:
                return "无法展示“正在偷看你”可见提示（通知与无障碍横幅均不可用），已中止静默截图";
            case SERVICE_UNAVAILABLE:
                return "无障碍截图服务当前不可用";
            case UNSUPPORTED_ANDROID_VERSION:
                return "当前 Android 系统版本低于 Android 11 (API 30)，不支持无障碍后台单帧截图";
            case PERMISSION_DENIED:
                return "AI 屏幕查看权限或场景规则不允许";
            case PERMISSION_ASK_PENDING:
                return "等待用户确认本次屏幕查看授权";
            case DND_ACTIVE:
                return "当前处于免打扰时段，已禁止查看屏幕";
            case COOLDOWN_ACTIVE:
                return "屏幕查看处于冷却时间内，暂不能再次查看";
            case AUTONOMOUS_DISABLED:
                return "全局 AI 自主查看屏幕开关已关闭";
            default:
                return code;
        }
    }
}
