package com.aistudio.aiphone.screen;

import android.content.Context;
import android.os.Build;
import android.util.Base64;
import android.util.Log;

import com.aistudio.aiphone.proactive.ProactiveBackgroundStore;
import com.aistudio.aiphone.services.AiAccessibilityService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Iterator;
import java.util.Locale;

/**
 * Native background & foreground coordinator for autonomous single-frame screen viewing.
 * Runs completely independent of WebView when app is backgrounded or killed.
 *
 * Strict execution order:
 * 1. Global autonomous & DND & cooldown & per-AI permission gates (including background ASK notification)
 * 2. Accessibility service + API 30+ + Sensitivity pre-check + Vision API config check
 * 3. Mandatory visible notice ("{AI名} 正在偷看你 👀") via OS notification or Accessibility banner
 * 4. Delay 750ms (within 600-1000ms) so notice is visible on screen
 * 5. Single-frame HardwareBuffer -> ARGB_8888 -> scaled JPEG (in RAM) via AiAccessibilityService
 * 6. Native Vision API recognition using synced unified `recognition.image` config
 * 7. Zero out byte[]/Base64 in finally; auto-dismiss notice at ~4s; write privacy-safe logs
 */
public final class ScreenViewNativeCoordinator {
    private static final String TAG = "ScreenViewNativeCoord";
    private static final long PRE_CAPTURE_NOTICE_DELAY_MS = 750L;
    private static final long NOTICE_AUTO_DISMISS_MS = 4_000L;

    public static final class ExecutionResult {
        public boolean initiatedByAi = true;
        public String viewerAiId = "";
        public String viewerAiName = "";
        public String reason = "";
        public String intent = "";
        public String reactionStyle = "";
        public boolean noticeShown = false;
        public String noticeText = "";
        public String noticeChannel = "NONE";
        public String screenDescription = "";
        public String detectedText = "";
        public String scene = "";
        public String foregroundPackage = "";
        public long capturedAt = 0L;
        public long latencyMs = 0L;
        public boolean captureSuccess = false;
        public String errorCode = "";
        public String errorMessage = "";
        public String requestId = "";
        public int tokenUsed = 0;

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("initiatedByAi", initiatedByAi);
                o.put("viewerAiId", viewerAiId);
                o.put("viewerAiName", viewerAiName);
                o.put("reason", reason);
                o.put("intent", intent);
                o.put("reactionStyle", reactionStyle);
                o.put("noticeShown", noticeShown);
                o.put("noticeText", noticeText);
                o.put("noticeChannel", noticeChannel);
                o.put("screenDescription", screenDescription);
                o.put("detectedText", detectedText);
                o.put("scene", scene);
                o.put("foregroundPackage", foregroundPackage);
                o.put("capturedAt", capturedAt);
                o.put("latencyMs", latencyMs);
                o.put("captureSuccess", captureSuccess);
                if (!errorCode.isEmpty()) o.put("errorCode", errorCode);
                if (!errorMessage.isEmpty()) o.put("errorMessage", errorMessage);
                if (!requestId.isEmpty()) o.put("requestId", requestId);
                o.put("tokenUsed", tokenUsed);
            } catch (Exception ignored) {
            }
            return o;
        }
    }

    private ScreenViewNativeCoordinator() {}

    public static ExecutionResult executeSingleScreenView(
        Context context,
        String aiId,
        String aiName,
        String reason,
        String intent,
        String reactionStyle,
        boolean allowAskInteractive,
        boolean bypassCooldownAndAutonomous
    ) {
        long startedAt = System.currentTimeMillis();
        ExecutionResult res = new ExecutionResult();
        res.initiatedByAi = true;
        res.viewerAiId = aiId != null ? aiId.trim() : "";
        res.viewerAiName = (aiName != null && !aiName.trim().isEmpty()) ? aiName.trim() : "AI好友";
        res.reason = reason != null ? reason.trim() : "";
        res.intent = intent != null ? intent.trim() : "";
        res.reactionStyle = reactionStyle != null ? reactionStyle.trim() : "";
        res.capturedAt = startedAt;
        res.requestId = "sv_native_" + startedAt + "_" + Math.abs(res.viewerAiId.hashCode());

        if (context == null) {
            return finishError(context, res, startedAt, "DENY", ScreenViewErrorCodes.SERVICE_UNAVAILABLE, null);
        }

        String perm = VisionConfigStore.getAiScreenViewPermission(context, res.viewerAiId);
        // Also check snapshot permissions in case WebView only synced snapshot
        JSONObject snap = ProactiveBackgroundStore.loadStateSnapshot(context);
        if (snap != null) {
            JSONObject snapPerms = snap.optJSONObject("aiScreenViewPermissions");
            if (snapPerms != null && snapPerms.has(res.viewerAiId)) {
                perm = snapPerms.optString(res.viewerAiId, perm).toUpperCase(Locale.US);
            }
        }

        if (!bypassCooldownAndAutonomous) {
            if (!VisionConfigStore.isGlobalAutonomousEnabled(context)) {
                return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.AUTONOMOUS_DISABLED, null);
            }
            if (snap != null && isDndOrPauseActive(context, snap, startedAt)) {
                return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.DND_ACTIVE, null);
            }
            if ("DENY".equals(perm)) {
                return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.PERMISSION_DENIED,
                    "该 AI 的查看屏幕权限当前为禁止");
            }
            if ("ASK".equals(perm)) {
                if (!allowAskInteractive) {
                    return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.PERMISSION_ASK_PENDING, null);
                }
                String askId = "ask_" + res.requestId;
                boolean posted = ScreenViewNoticeManager.postBackgroundAskNotification(
                    context,
                    askId,
                    res.viewerAiId,
                    res.viewerAiName,
                    !res.reason.isEmpty() ? res.reason : "想看看你现在屏幕上的内容"
                );
                if (!posted) {
                    return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.NOTICE_PERMISSION_DENIED,
                        "权限为每次询问，但系统通知权限未开启，无法弹出后台允许/拒绝按钮");
                }
                String decision = ScreenViewNoticeManager.awaitBackgroundAskDecision(context, askId, 35_000L);
                if (!"ALLOW".equals(decision)) {
                    String errCode = "TIMEOUT".equals(decision)
                        ? ScreenViewErrorCodes.PERMISSION_ASK_PENDING
                        : ScreenViewErrorCodes.PERMISSION_DENIED;
                    String errMsg = "TIMEOUT".equals(decision)
                        ? "用户未在规定时间内确认本次屏幕查看请求"
                        : "用户拒绝了本次后台查看屏幕请求";
                    return finishError(context, res, startedAt, perm, errCode, errMsg);
                }
            }
            long remCooldown = VisionConfigStore.getCooldownRemainingSeconds(context, res.viewerAiId, startedAt);
            if (remCooldown > 0L) {
                return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.COOLDOWN_ACTIVE,
                    "处于屏幕查看冷却期（剩余 " + remCooldown + " 秒）");
            }
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.UNSUPPORTED_ANDROID_VERSION, null);
        }
        if (!AiAccessibilityService.isRunning()) {
            return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.ACCESSIBILITY_DISABLED, null);
        }

        // Verify device lock / screen / sensitive window BEFORE showing notice or capturing
        ScreenSensitivityDetector.CheckResult sensCheck = ScreenSensitivityDetector.checkBeforeCapture(
            AiAccessibilityService.getInstance(),
            AiAccessibilityService.getLatestForegroundPackage()
        );
        if (!sensCheck.safe) {
            res.foregroundPackage = sensCheck.foregroundPackage;
            return finishError(context, res, startedAt, perm,
                sensCheck.errorCode != null ? sensCheck.errorCode : ScreenViewErrorCodes.SECURE_WINDOW,
                sensCheck.detail);
        }
        res.foregroundPackage = sensCheck.foregroundPackage;

        // Verify native Vision API config exists BEFORE showing notice or taking screenshot
        VisionConfigStore.VisionApiConfig visionCfg = VisionConfigStore.loadVisionApiConfig(context);
        if (visionCfg == null || !visionCfg.isUsable()) {
            return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.RECOGNITION_FAILED,
                "尚未同步可用的图像识别 API（请在系统设置 -> API设置中配置图像识别模型并保存）");
        }

        // Mandatory visible notice BEFORE capture ("{AI名} 正在偷看你 👀")
        String avatar = VisionConfigStore.getAiAvatar(context, res.viewerAiId);
        ScreenViewNoticeManager.NoticeResult notice = ScreenViewNoticeManager.showViewingNotice(
            context,
            res.viewerAiId,
            res.viewerAiName,
            avatar,
            NOTICE_AUTO_DISMISS_MS
        );
        if (!notice.shown) {
            return finishError(context, res, startedAt, perm,
                notice.errorCode != null ? notice.errorCode : ScreenViewErrorCodes.SCREEN_VIEW_NOTICE_UNAVAILABLE,
                ScreenViewErrorCodes.describe(ScreenViewErrorCodes.SCREEN_VIEW_NOTICE_UNAVAILABLE));
        }
        res.noticeShown = true;
        res.noticeText = notice.noticeText;
        res.noticeChannel = notice.channelType;

        // Wait 750ms (600-1000ms) so the user actually sees the notice before capture fires
        try {
            Thread.sleep(PRE_CAPTURE_NOTICE_DELAY_MS);
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            ScreenViewNoticeManager.cancelViewingNotice(context, res.viewerAiId);
            return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.CAPTURE_FAILED, "查看提示等待被中断");
        }

        AiAccessibilityService.SingleCaptureResult cap = AiAccessibilityService.captureSingleFrameBlocking(9_000L);
        if (!cap.foregroundPackage.isEmpty()) {
            res.foregroundPackage = cap.foregroundPackage;
        }
        if (!cap.success || cap.jpegBytes == null || cap.jpegBytes.length == 0) {
            return finishError(
                context,
                res,
                startedAt,
                perm,
                cap.errorCode != null && !cap.errorCode.isEmpty() ? cap.errorCode : ScreenViewErrorCodes.CAPTURE_FAILED,
                cap.errorMessage
            );
        }

        byte[] jpegBytes = cap.jpegBytes;
        String base64Payload = null;
        try {
            base64Payload = Base64.encodeToString(jpegBytes, Base64.NO_WRAP);
            VisionCallResult visionRes = callVisionApiInMemory(visionCfg, base64Payload, res.reason, res.intent, res.requestId);
            res.tokenUsed = Math.max(0, visionRes.totalTokens);
            enqueueVisionApiMonitorLog(context, visionRes, res.viewerAiId, res.viewerAiName, res.requestId);

            if (!visionRes.success) {
                return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.RECOGNITION_FAILED,
                    visionRes.errorMessage != null && !visionRes.errorMessage.isEmpty()
                        ? visionRes.errorMessage
                        : ScreenViewErrorCodes.describe(ScreenViewErrorCodes.RECOGNITION_FAILED));
            }

            res.captureSuccess = true;
            res.screenDescription = visionRes.description;
            res.detectedText = visionRes.detectedText;
            res.scene = !visionRes.scene.isEmpty() ? visionRes.scene : "general_app";
            res.latencyMs = Math.max(0L, System.currentTimeMillis() - startedAt);
            res.capturedAt = System.currentTimeMillis();

            VisionConfigStore.recordCaptureTimestampAndMeta(
                context,
                res.viewerAiId,
                res.viewerAiName,
                true,
                "",
                "",
                res.scene,
                res.noticeShown,
                res.noticeChannel,
                res.latencyMs
            );
            recordAuditLogs(context, res, perm, true);
            return res;
        } catch (Throwable t) {
            Log.w(TAG, "executeSingleScreenView recognition error: " + t.getClass().getSimpleName());
            return finishError(context, res, startedAt, perm, ScreenViewErrorCodes.RECOGNITION_FAILED,
                ScreenViewErrorCodes.describe(ScreenViewErrorCodes.RECOGNITION_FAILED));
        } finally {
            // Strictly scrub image bytes & base64 reference in memory immediately
            if (jpegBytes != null) {
                Arrays.fill(jpegBytes, (byte) 0);
            }
            base64Payload = null;
        }
    }

    private static ExecutionResult finishError(
        Context context,
        ExecutionResult res,
        long startedAt,
        String permissionLevel,
        String errorCode,
        String explicitMessage
    ) {
        res.captureSuccess = false;
        res.errorCode = errorCode != null ? errorCode : ScreenViewErrorCodes.CAPTURE_FAILED;
        res.errorMessage = (explicitMessage != null && !explicitMessage.trim().isEmpty())
            ? explicitMessage.trim()
            : ScreenViewErrorCodes.describe(res.errorCode);
        res.latencyMs = Math.max(0L, System.currentTimeMillis() - startedAt);
        if (context != null) {
            VisionConfigStore.recordCaptureTimestampAndMeta(
                context,
                res.viewerAiId,
                res.viewerAiName,
                false,
                res.errorCode,
                res.errorMessage,
                res.scene,
                res.noticeShown,
                res.noticeChannel,
                res.latencyMs
            );
            recordAuditLogs(context, res, permissionLevel, false);
        }
        return res;
    }

    private static void recordAuditLogs(
        Context context,
        ExecutionResult res,
        String permissionLevel,
        boolean success
    ) {
        try {
            long now = System.currentTimeMillis();
            JSONObject svLog = new JSONObject();
            svLog.put("id", "svlog_" + now + "_" + Math.abs(res.requestId.hashCode()));
            svLog.put("aiId", res.viewerAiId);
            svLog.put("aiName", res.viewerAiName);
            svLog.put("timestamp", now);
            svLog.put("reason", !res.reason.isEmpty() ? res.reason : "后台自主查看当前屏幕");
            svLog.put("intent", res.intent);
            svLog.put("permission", permissionLevel != null ? permissionLevel : "ASK");
            svLog.put("noticeShown", res.noticeShown);
            svLog.put("noticeChannel", res.noticeChannel);
            svLog.put("captureMethod", "ACCESSIBILITY_TAKE_SCREENSHOT");
            svLog.put("success", success);
            svLog.put("errorCode", res.errorCode);
            svLog.put("errorMessage", res.errorMessage);
            svLog.put("latencyMs", res.latencyMs);
            svLog.put("tempDataReleased", true);
            svLog.put("source", "ANDROID_NATIVE");
            VisionConfigStore.appendPendingScreenViewLog(context, svLog);

            JSONObject actLog = new JSONObject();
            actLog.put("id", "act_sv_" + now + "_" + Math.abs(res.requestId.hashCode()));
            actLog.put("eventId", res.requestId);
            actLog.put("aiId", res.viewerAiId);
            actLog.put("aiName", res.viewerAiName);
            actLog.put("eventType", "ACTION_REQUEST");
            actLog.put("triggerType", "screen_view");
            actLog.put("triggerSource", "ANDROID_BACKGROUND");
            actLog.put("triggerReason", !res.reason.isEmpty() ? res.reason : "AI 自主单帧屏幕查看");
            actLog.put("trigger", !res.reason.isEmpty() ? res.reason : "AI 自主单帧屏幕查看");
            actLog.put("requestedAction", "无障碍单帧屏幕查看与识别 (不保存原图)");
            actLog.put("status", success ? "SENT" : (isPermissionBlockCode(res.errorCode) ? "BLOCKED" : "API_FAILED"));
            if (!success) {
                actLog.put(isPermissionBlockCode(res.errorCode) ? "blockReason" : "failureReason", res.errorMessage);
            }
            boolean apiMade = res.tokenUsed > 0 || ScreenViewErrorCodes.RECOGNITION_FAILED.equals(res.errorCode);
            actLog.put("apiCallMade", apiMade);
            actLog.put("tokenUsed", apiMade ? res.tokenUsed : 0);
            actLog.put("requestId", res.requestId);
            actLog.put("permissionResult", isPermissionBlockCode(res.errorCode) ? "BLOCKED" : "ALLOW");
            actLog.put("executionResult", success ? "SUCCESS" : (isPermissionBlockCode(res.errorCode) ? "REJECTED" : "FAILED"));
            actLog.put("timestamp", now);
            actLog.put("createdAt", now);
            actLog.put("updatedAt", now);
            JSONObject meta = new JSONObject();
            meta.put("noticeShown", res.noticeShown);
            meta.put("noticeChannel", res.noticeChannel);
            meta.put("captureMethod", "ACCESSIBILITY_TAKE_SCREENSHOT");
            meta.put("tempDataReleased", true);
            meta.put("latencyMs", res.latencyMs);
            if (!res.errorCode.isEmpty()) meta.put("errorCode", res.errorCode);
            actLog.put("metadata", meta);
            ProactiveBackgroundStore.upsertPendingActivityLog(context, actLog);
        } catch (Throwable ignored) {
        }
    }

    private static boolean isPermissionBlockCode(String code) {
        return ScreenViewErrorCodes.PERMISSION_DENIED.equals(code)
            || ScreenViewErrorCodes.PERMISSION_ASK_PENDING.equals(code)
            || ScreenViewErrorCodes.DND_ACTIVE.equals(code)
            || ScreenViewErrorCodes.COOLDOWN_ACTIVE.equals(code)
            || ScreenViewErrorCodes.AUTONOMOUS_DISABLED.equals(code)
            || ScreenViewErrorCodes.SECURE_WINDOW.equals(code)
            || ScreenViewErrorCodes.DEVICE_LOCKED.equals(code)
            || ScreenViewErrorCodes.SCREEN_OFF.equals(code)
            || ScreenViewErrorCodes.SCREEN_VIEW_NOTICE_UNAVAILABLE.equals(code);
    }

    private static boolean isDndOrPauseActive(Context context, JSONObject snap, long now) {
        if (snap.optBoolean("doNotDisturbToday", false)) {
            return true;
        }
        long pausedUntil = Math.max(
            snap.optLong("pausedUntil", 0L),
            ProactiveBackgroundStore.getNativePausedUntil(context)
        );
        return pausedUntil > now;
    }

    private static final class VisionCallResult {
        boolean success = false;
        int httpStatus = 0;
        String provider = "";
        String model = "";
        String description = "";
        String detectedText = "";
        String scene = "";
        String errorMessage = "";
        long durationMs = 0L;
        int promptTokens = 0;
        int completionTokens = 0;
        int totalTokens = 0;
        boolean isRealTokens = false;
    }

    private static VisionCallResult callVisionApiInMemory(
        VisionConfigStore.VisionApiConfig cfg,
        String base64Jpeg,
        String reason,
        String intent,
        String requestId
    ) {
        VisionCallResult res = new VisionCallResult();
        res.provider = cfg.provider;
        res.model = cfg.model;
        long start = System.currentTimeMillis();
        HttpURLConnection conn = null;

        try {
            String protocolMode = resolveProtocolMode(cfg.provider, cfg.apiProtocol, cfg.baseUrl);
            String prompt = "请简要客观识别这张用户当前手机屏幕画面，只输出合法 JSON 对象，格式为："
                + "{\"description\":\"用1-3句话说明当前屏幕在看什么内容\",\"detectedText\":\"画面中关键标题或非敏感文字(最多120字)\",\"scene\":\"general_app|social|browser|study|short_video|gaming|media_video\"}。"
                + "严禁识别、转录或保留密码、验证码、银行卡号、支付金额或隐私凭据；如遇此类内容请忽略。";
            if (reason != null && !reason.isEmpty()) {
                prompt += " 本次查看关注点：" + reason;
            }
            if (intent != null && !intent.isEmpty()) {
                prompt += "（意图：" + intent + "）";
            }

            URL url;
            String bodyStr;

            if ("google_native".equals(protocolMode)) {
                String root = cfg.baseUrl.isEmpty()
                    ? "https://generativelanguage.googleapis.com"
                    : cfg.baseUrl.replaceAll("/+$", "").replaceAll("(?i)/v1(beta|alpha)?$", "");
                url = new URL(root + "/v1beta/models/" + cfg.model + ":generateContent");

                JSONObject inlineData = new JSONObject()
                    .put("mimeType", "image/jpeg")
                    .put("data", base64Jpeg);
                JSONArray parts = new JSONArray()
                    .put(new JSONObject().put("text", prompt))
                    .put(new JSONObject().put("inlineData", inlineData));
                JSONObject content = new JSONObject().put("role", "user").put("parts", parts);
                JSONObject genCfg = new JSONObject()
                    .put("temperature", 0.2)
                    .put("maxOutputTokens", 400)
                    .put("responseMimeType", "application/json");
                bodyStr = new JSONObject()
                    .put("contents", new JSONArray().put(content))
                    .put("generationConfig", genCfg)
                    .toString();
            } else if ("anthropic".equals(protocolMode)) {
                String root = cfg.baseUrl.isEmpty()
                    ? "https://api.anthropic.com"
                    : cfg.baseUrl.replaceAll("/+$", "");
                String endpoint = root.endsWith("/messages")
                    ? root
                    : (root.endsWith("/v1") ? root + "/messages" : root + "/v1/messages");
                url = new URL(endpoint);

                JSONObject imgSource = new JSONObject()
                    .put("type", "base64")
                    .put("media_type", "image/jpeg")
                    .put("data", base64Jpeg);
                JSONArray contentArr = new JSONArray()
                    .put(new JSONObject().put("type", "image").put("source", imgSource))
                    .put(new JSONObject().put("type", "text").put("text", prompt));
                JSONObject msg = new JSONObject().put("role", "user").put("content", contentArr);
                bodyStr = new JSONObject()
                    .put("model", cfg.model)
                    .put("max_tokens", 400)
                    .put("temperature", 0.2)
                    .put("messages", new JSONArray().put(msg))
                    .toString();
            } else {
                String root = cfg.baseUrl.isEmpty()
                    ? "https://api.openai.com/v1"
                    : cfg.baseUrl.replaceAll("/+$", "");
                String endpoint = root.endsWith("/chat/completions")
                    ? root
                    : (root.endsWith("/v1") ? root + "/chat/completions" : root + "/v1/chat/completions");
                url = new URL(endpoint);

                JSONObject imgUrl = new JSONObject()
                    .put("url", "data:image/jpeg;base64," + base64Jpeg)
                    .put("detail", "low");
                JSONArray contentArr = new JSONArray()
                    .put(new JSONObject().put("type", "text").put("text", prompt))
                    .put(new JSONObject().put("type", "image_url").put("image_url", imgUrl));
                JSONObject msg = new JSONObject().put("role", "user").put("content", contentArr);
                bodyStr = new JSONObject()
                    .put("model", cfg.model)
                    .put("max_tokens", 400)
                    .put("temperature", 0.2)
                    .put("messages", new JSONArray().put(msg))
                    .toString();
            }

            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(15_000);
            conn.setReadTimeout(cfg.timeoutMs);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            if ("google_native".equals(protocolMode)) {
                conn.setRequestProperty("x-goog-api-key", cfg.apiKey);
            } else if ("anthropic".equals(protocolMode)) {
                conn.setRequestProperty("x-api-key", cfg.apiKey);
                conn.setRequestProperty("anthropic-version", "2023-06-01");
            } else {
                conn.setRequestProperty("Authorization", "Bearer " + cfg.apiKey);
            }

            if (cfg.customHeaders != null) {
                Iterator<String> keys = cfg.customHeaders.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String lk = k != null ? k.trim().toLowerCase(Locale.US) : "";
                    if (lk.isEmpty() || "host".equals(lk) || "content-length".equals(lk)
                        || "connection".equals(lk) || "transfer-encoding".equals(lk)) {
                        continue;
                    }
                    String v = cfg.customHeaders.optString(k, "");
                    if (!v.isEmpty()) {
                        conn.setRequestProperty(k, v);
                    }
                }
            }

            try (OutputStream os = conn.getOutputStream()) {
                os.write(bodyStr.getBytes(StandardCharsets.UTF_8));
            }
            // Release large request JSON string reference immediately after write
            bodyStr = null;

            res.httpStatus = conn.getResponseCode();
            InputStream stream = (res.httpStatus >= 200 && res.httpStatus < 300)
                ? conn.getInputStream()
                : conn.getErrorStream();
            String resp = readStream(stream);

            if (res.httpStatus >= 200 && res.httpStatus < 300 && resp != null) {
                parseUsage(resp, protocolMode, res);
                String text = extractText(resp, protocolMode);
                if (text != null && !text.trim().isEmpty()) {
                    parseVisionJsonText(text, res);
                    res.success = !res.description.isEmpty();
                    if (!res.success) {
                        res.errorMessage = "识图接口未返回有效画面描述";
                    }
                } else {
                    res.errorMessage = "识图接口返回内容为空";
                }
            } else {
                res.errorMessage = "识图请求失败 HTTP " + res.httpStatus;
            }
        } catch (Throwable t) {
            Log.w(TAG, "callVisionApiInMemory error: " + t.getClass().getSimpleName());
            res.errorMessage = "识图请求异常: " + t.getClass().getSimpleName();
        } finally {
            res.durationMs = Math.max(0L, System.currentTimeMillis() - start);
            if (conn != null) conn.disconnect();
        }
        return res;
    }

    private static void parseVisionJsonText(String rawText, VisionCallResult res) {
        String cleaned = rawText
            .replaceAll("(?s)<think>.*?</think>", "")
            .replaceAll("(?i)```json", "")
            .replace("```", "")
            .trim();
        try {
            int s = cleaned.indexOf('{');
            int e = cleaned.lastIndexOf('}');
            if (s >= 0 && e > s) {
                JSONObject obj = new JSONObject(cleaned.substring(s, e + 1));
                res.description = obj.optString("description", "").trim();
                res.detectedText = obj.optString("detectedText", "").trim();
                res.scene = obj.optString("scene", "general_app").trim();
                if (!res.description.isEmpty()) return;
            }
        } catch (Exception ignored) {
        }
        res.description = cleaned.length() > 500 ? cleaned.substring(0, 500) : cleaned;
        res.scene = "general_app";
    }

    private static String resolveProtocolMode(String provider, String apiProtocol, String baseUrl) {
        String p = provider != null ? provider.toLowerCase(Locale.US) : "";
        String ap = apiProtocol != null ? apiProtocol.toLowerCase(Locale.US) : "";
        String bu = baseUrl != null ? baseUrl.toLowerCase(Locale.US) : "";
        if ("google_native".equals(ap) || "gemini_native".equals(ap) || "google".equals(ap)) {
            return "google_native";
        }
        if ("anthropic".equals(ap) || "claude".equals(ap) || "anthropic_native".equals(ap)) {
            return "anthropic";
        }
        if ("openai_compatible".equals(ap) || "openai".equals(ap)) {
            return "openai_compatible";
        }
        if (p.contains("anthropic") || p.contains("claude") || bu.contains("api.anthropic.com")) {
            return "anthropic";
        }
        boolean looksGemini = (p.contains("gemini") || p.contains("google"))
            && !p.contains("openai")
            && !p.contains("custom")
            && (bu.isEmpty() || bu.contains("generativelanguage.googleapis.com"));
        return looksGemini ? "google_native" : "openai_compatible";
    }

    private static void parseUsage(String body, String protocolMode, VisionCallResult res) {
        try {
            JSONObject root = new JSONObject(body);
            if ("google_native".equals(protocolMode)) {
                JSONObject um = root.optJSONObject("usageMetadata");
                if (um != null) {
                    res.promptTokens = Math.max(0, um.optInt("promptTokenCount", 0));
                    res.completionTokens = Math.max(0, um.optInt("candidatesTokenCount", 0));
                    res.totalTokens = Math.max(0, um.optInt("totalTokenCount", res.promptTokens + res.completionTokens));
                    res.isRealTokens = res.totalTokens > 0;
                }
            } else if ("anthropic".equals(protocolMode)) {
                JSONObject u = root.optJSONObject("usage");
                if (u != null) {
                    res.promptTokens = Math.max(0, u.optInt("input_tokens", 0));
                    res.completionTokens = Math.max(0, u.optInt("output_tokens", 0));
                    res.totalTokens = res.promptTokens + res.completionTokens;
                    res.isRealTokens = res.totalTokens > 0;
                }
            } else {
                JSONObject u = root.optJSONObject("usage");
                if (u != null) {
                    res.promptTokens = Math.max(0, u.optInt("prompt_tokens", 0));
                    res.completionTokens = Math.max(0, u.optInt("completion_tokens", 0));
                    res.totalTokens = Math.max(0, u.optInt("total_tokens", res.promptTokens + res.completionTokens));
                    res.isRealTokens = res.totalTokens > 0;
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static String extractText(String body, String protocolMode) {
        try {
            JSONObject root = new JSONObject(body);
            if ("google_native".equals(protocolMode)) {
                JSONArray cands = root.optJSONArray("candidates");
                if (cands != null && cands.length() > 0) {
                    JSONObject content = cands.optJSONObject(0).optJSONObject("content");
                    JSONArray parts = content != null ? content.optJSONArray("parts") : null;
                    if (parts != null) {
                        StringBuilder sb = new StringBuilder();
                        for (int i = 0; i < parts.length(); i++) {
                            JSONObject p = parts.optJSONObject(i);
                            if (p != null && p.has("text")) sb.append(p.optString("text", ""));
                        }
                        return sb.toString();
                    }
                }
            } else if ("anthropic".equals(protocolMode)) {
                JSONArray arr = root.optJSONArray("content");
                if (arr != null) {
                    StringBuilder sb = new StringBuilder();
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject b = arr.optJSONObject(i);
                        if (b != null && "text".equals(b.optString("type", ""))) sb.append(b.optString("text", ""));
                    }
                    return sb.toString();
                }
            } else {
                JSONArray choices = root.optJSONArray("choices");
                if (choices != null && choices.length() > 0) {
                    JSONObject msg = choices.optJSONObject(0).optJSONObject("message");
                    if (msg != null) return msg.optString("content", "");
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private static void enqueueVisionApiMonitorLog(
        Context context,
        VisionCallResult result,
        String aiId,
        String aiName,
        String requestId
    ) {
        try {
            long now = System.currentTimeMillis();
            JSONObject log = new JSONObject();
            log.put("id", "log_vision_native_" + now + "_" + Math.abs(requestId.hashCode()));
            log.put("appName", "AI自主看屏");
            log.put("timestamp", now);
            log.put("provider", result.provider != null ? result.provider : "unknown");
            log.put("modelName", result.model != null ? result.model : "unknown");
            log.put("interfaceType", "NativeAccessibilityScreenVision");
            log.put("category", "image_recognition");
            log.put("status", result.success ? "success" : "failed");
            log.put("httpStatus", result.httpStatus);
            log.put("requestId", requestId);
            log.put("durationMs", result.durationMs);
            if (result.promptTokens > 0) log.put("promptTokens", result.promptTokens);
            if (result.completionTokens > 0) log.put("completionTokens", result.completionTokens);
            if (result.totalTokens > 0) log.put("totalTokens", result.totalTokens);
            log.put("isRealTokens", result.isRealTokens);
            log.put("costDisplay", "未提供");
            log.put("purpose", "后台无障碍单帧屏幕识别：" + aiName + " (内存直传，已释放)");
            log.put("aiId", aiId);
            log.put("aiName", aiName);
            if (!result.success) {
                log.put("errorType", "NativeVisionError");
                log.put("errorMessage", result.errorMessage);
            }
            ProactiveBackgroundStore.enqueuePendingApiLog(context, log);
        } catch (Throwable ignored) {
        }
    }

    private static String readStream(InputStream is) {
        if (is == null) return null;
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }
}
