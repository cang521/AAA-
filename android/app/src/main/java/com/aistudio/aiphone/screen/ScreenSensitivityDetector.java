package com.aistudio.aiphone.screen;

import android.accessibilityservice.AccessibilityService;
import android.app.KeyguardManager;
import android.content.Context;
import android.os.Build;
import android.os.PowerManager;
import android.text.TextUtils;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Checks device interactive/lock state and inspects Accessibility window/node trees
 * to block password, payment, OTP, authenticator, or sensitive banking screens BEFORE capture.
 *
 * Security & Privacy:
 * - Never retains or logs raw screen text, passwords, OTP codes, or payment fields.
 * - Traverses at most MAX_DEPTH / MAX_NODES and recycles every AccessibilityNodeInfo safely.
 */
public final class ScreenSensitivityDetector {
    private static final int MAX_DEPTH = 16;
    private static final int MAX_NODES = 150;

    private static final Set<String> SENSITIVE_PACKAGES = new HashSet<>(Arrays.asList(
        "com.eg.android.AlipayGphone",
        "com.unionpay",
        "cmb.pb",
        "com.icbc",
        "com.chinamworld.main",
        "com.ccb.ccbphonebank",
        "com.bankcomm.Bankcomm",
        "com.abc.mobile",
        "com.boc.bocmobile",
        "com.google.android.apps.walletnfcrel",
        "com.google.android.apps.authenticator2",
        "com.authy.authy",
        "com.agilebits.onepassword",
        "com.x8bit.bitwarden",
        "keepass2android.keepass2android",
        "com.paypal.android.p2pmobile",
        "com.venmo",
        "com.android.keyguard",
        "com.miui.securitycenter",
        "com.coloros.safecenter",
        "com.oplus.safecenter",
        "com.huawei.systemmanager"
    ));

    private static final String[] SENSITIVE_PACKAGE_TOKENS = new String[] {
        "keyguard", "lockscreen", "biometric", "authenticator", "password", "1password",
        "bitwarden", "keepass", "wallet", "unionpay", "alipay", "paypal", "bank", "cmb.", "icbc", "ccb."
    };

    private static final String[] SENSITIVE_VIEW_ID_TOKENS = new String[] {
        "password", "passwd", "pwd", "pin_code", "pincode", "passcode", "pay_pwd", "payment_pwd",
        "cvv", "otp", "security_code", "verify_code", "gesture_lock", "pattern_lock"
    };

    private static final String[] SENSITIVE_FIELD_TEXT_TOKENS = new String[] {
        "输入支付密码", "请输入支付密码", "付款密码", "交易密码", "银行卡密码",
        "请输入密码", "解锁密码", "验证指纹", "人脸核验", "刷脸支付",
        "确认付款", "立即支付", "输入验证码", "动态口令", "cvv", "安全码"
    };

    public static final class CheckResult {
        public final boolean safe;
        public final String errorCode;
        public final String detail;
        public final String foregroundPackage;

        private CheckResult(boolean safe, String errorCode, String detail, String foregroundPackage) {
            this.safe = safe;
            this.errorCode = errorCode;
            this.detail = detail;
            this.foregroundPackage = foregroundPackage != null ? foregroundPackage : "";
        }

        public static CheckResult ok(String foregroundPackage) {
            return new CheckResult(true, null, "", foregroundPackage);
        }

        public static CheckResult blocked(String errorCode, String detail, String foregroundPackage) {
            return new CheckResult(false, errorCode, detail, foregroundPackage);
        }
    }

    private ScreenSensitivityDetector() {}

    public static CheckResult checkDeviceScreenAndLockState(Context context, String foregroundPackage) {
        if (context == null) {
            return CheckResult.blocked(ScreenViewErrorCodes.SERVICE_UNAVAILABLE, "Context 不可用", foregroundPackage);
        }
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                return CheckResult.blocked(ScreenViewErrorCodes.SCREEN_OFF, "屏幕处于熄屏状态", foregroundPackage);
            }
        } catch (Throwable ignored) {
        }

        try {
            KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                return CheckResult.blocked(ScreenViewErrorCodes.DEVICE_LOCKED, "设备当前处于锁屏状态", foregroundPackage);
            }
        } catch (Throwable ignored) {
        }
        return CheckResult.ok(foregroundPackage);
    }

    public static CheckResult checkBeforeCapture(AccessibilityService service, String trackedForegroundPackage) {
        if (service == null) {
            return CheckResult.blocked(ScreenViewErrorCodes.ACCESSIBILITY_DISABLED, "无障碍服务未连接", trackedForegroundPackage);
        }

        String fgPkg = trackedForegroundPackage != null ? trackedForegroundPackage : "";
        CheckResult deviceCheck = checkDeviceScreenAndLockState(service, fgPkg);
        if (!deviceCheck.safe) {
            return deviceCheck;
        }

        if (isSensitivePackageName(fgPkg)) {
            return CheckResult.blocked(
                ScreenViewErrorCodes.SECURE_WINDOW,
                "检测到金融/认证/安全敏感应用",
                fgPkg
            );
        }

        try {
            List<AccessibilityWindowInfo> windows = service.getWindows();
            if (windows != null) {
                for (AccessibilityWindowInfo win : windows) {
                    if (win == null) continue;
                    if (win.getType() == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY) {
                        continue;
                    }
                    AccessibilityNodeInfo root = null;
                    try {
                        root = win.getRoot();
                        if (root != null) {
                            CharSequence pkgSeq = root.getPackageName();
                            String winPkg = pkgSeq != null ? pkgSeq.toString().trim() : "";
                            if (win.isActive() && !winPkg.isEmpty()) {
                                fgPkg = winPkg;
                            }
                            if (isSensitivePackageName(winPkg)) {
                                return CheckResult.blocked(
                                    ScreenViewErrorCodes.SECURE_WINDOW,
                                    "检测到受保护的敏感应用窗口",
                                    winPkg
                                );
                            }
                            int[] counter = new int[] { 0 };
                            String hitReason = inspectNodeTree(root, 0, counter, false);
                            if (hitReason != null) {
                                return CheckResult.blocked(
                                    ScreenViewErrorCodes.SECURE_WINDOW,
                                    hitReason,
                                    !winPkg.isEmpty() ? winPkg : fgPkg
                                );
                            }
                        }
                    } finally {
                        if (root != null) {
                            try {
                                root.recycle();
                            } catch (Throwable ignored) {
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }

        AccessibilityNodeInfo activeRoot = null;
        try {
            activeRoot = service.getRootInActiveWindow();
            if (activeRoot != null) {
                CharSequence pkgSeq = activeRoot.getPackageName();
                String activePkg = pkgSeq != null ? pkgSeq.toString().trim() : "";
                if (!activePkg.isEmpty()) {
                    fgPkg = activePkg;
                }
                if (isSensitivePackageName(activePkg)) {
                    return CheckResult.blocked(
                        ScreenViewErrorCodes.SECURE_WINDOW,
                        "检测到支付/密码/银行类敏感界面",
                        activePkg
                    );
                }
                int[] counter = new int[] { 0 };
                String hitReason = inspectNodeTree(activeRoot, 0, counter, false);
                if (hitReason != null) {
                    return CheckResult.blocked(ScreenViewErrorCodes.SECURE_WINDOW, hitReason, fgPkg);
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (activeRoot != null) {
                try {
                    activeRoot.recycle();
                } catch (Throwable ignored) {
                }
            }
        }

        return CheckResult.ok(fgPkg);
    }

    public static boolean isSensitivePackageName(String pkg) {
        if (pkg == null) return false;
        String trimmed = pkg.trim();
        if (trimmed.isEmpty()) return false;
        if (SENSITIVE_PACKAGES.contains(trimmed)) {
            return true;
        }
        String lower = trimmed.toLowerCase(Locale.US);
        // Never treat WeChat (com.tencent.mm) itself as sensitive package; WeChat payment modals are caught by node inspection
        if ("com.tencent.mm".equals(lower)) {
            return false;
        }
        for (String token : SENSITIVE_PACKAGE_TOKENS) {
            if (lower.contains(token)) {
                return true;
            }
        }
        return false;
    }

    private static String inspectNodeTree(
        AccessibilityNodeInfo node,
        int depth,
        int[] counter,
        boolean recycleCurrent
    ) {
        if (node == null || depth > MAX_DEPTH || counter[0] >= MAX_NODES) {
            return null;
        }
        counter[0]++;
        try {
            if (node.isPassword()) {
                return "检测到密码输入框";
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.isImportantForAutofill()) {
                String viewId = node.getViewIdResourceName();
                if (containsAnyToken(viewId, SENSITIVE_VIEW_ID_TOKENS)) {
                    return "检测到密码或验证码输入控件";
                }
            }
            String viewId = node.getViewIdResourceName();
            if (containsAnyToken(viewId, SENSITIVE_VIEW_ID_TOKENS)) {
                return "检测到受保护的身份/支付输入控件";
            }

            boolean isEditableOrHint = node.isEditable();
            if (isEditableOrHint || depth <= 6) {
                StringBuilder combined = new StringBuilder();
                if (!TextUtils.isEmpty(node.getText()) && node.getText().length() <= 60) {
                    combined.append(node.getText()).append(' ');
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !TextUtils.isEmpty(node.getHintText()) && node.getHintText().length() <= 60) {
                    combined.append(node.getHintText()).append(' ');
                }
                if (!TextUtils.isEmpty(node.getContentDescription()) && node.getContentDescription().length() <= 60) {
                    combined.append(node.getContentDescription());
                }
                String text = combined.toString().toLowerCase(Locale.ROOT);
                for (String token : SENSITIVE_FIELD_TEXT_TOKENS) {
                    if (text.contains(token)) {
                        return "检测到支付/密码/验证码确认界面";
                    }
                }
            }

            int childCount = node.getChildCount();
            for (int i = 0; i < childCount && counter[0] < MAX_NODES; i++) {
                AccessibilityNodeInfo child = null;
                try {
                    child = node.getChild(i);
                    if (child != null) {
                        String hit = inspectNodeTree(child, depth + 1, counter, true);
                        if (hit != null) {
                            return hit;
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
            return null;
        } finally {
            if (recycleCurrent) {
                try {
                    node.recycle();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static boolean containsAnyToken(String value, String[] tokens) {
        if (value == null || value.isEmpty()) return false;
        String lower = value.toLowerCase(Locale.US);
        for (String t : tokens) {
            if (lower.contains(t)) return true;
        }
        return false;
    }
}
