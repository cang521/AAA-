package com.aistudio.aiphone.proactive;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.util.Log;

import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import com.aistudio.aiphone.screen.ScreenViewNativeCoordinator;
import com.aistudio.aiphone.applock.SceneSession;
import com.aistudio.aiphone.screen.VisionConfigStore;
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
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/**
 * Native Android execution engine for background proactive inspections and unreplied follow-up steps.
 *
 * Guarantees:
 * - Runs completely independently of WebView/UI lifecycle when App is closed.
 * - Enforces strict 12-step local inspection BEFORE any network or AI API call.
 * - Executes pre-generated follow-up steps (+15m -> +60m) locally with ZERO AI API calls.
 * - Never logs API keys, private chat content, or Base64 image payloads.
 */
public final class ProactiveNativeExecutor {
    private static final String TAG = "ProactiveNativeExec";
    private static final int AI_PAUSE_MIN_MINUTES = 15;
    private static final int AI_PAUSE_MAX_MINUTES = 24 * 60;
    private static final int MAX_FOLLOWUP_STEPS = 2;

    private ProactiveNativeExecutor() {}

    public static String episodeWorkTag(String episodeId) {
        return "proactive_ep_" + (episodeId != null ? episodeId : "none");
    }

    public static String followUpStepUniqueName(String episodeId, String stepId) {
        return "xiaoshouji_proactive_step_" + episodeId + "_" + stepId;
    }

    public static String followUpAtUniqueName(String episodeId, String eventId) {
        return "xiaoshouji_proactive_at_" + (episodeId != null ? episodeId : eventId);
    }

    public static void scheduleFollowUpStepWork(
        Context context,
        String episodeId,
        String aiId,
        String stepId,
        long delayMinutes
    ) {
        if (context == null || episodeId == null || aiId == null || stepId == null) return;
        long safeDelay = Math.max(1L, delayMinutes);
        Data input = new Data.Builder()
            .putString(ProactiveFollowUpWorker.KEY_MODE, ProactiveFollowUpWorker.MODE_FOLLOWUP_STEP)
            .putString(ProactiveFollowUpWorker.KEY_EPISODE_ID, episodeId)
            .putString(ProactiveFollowUpWorker.KEY_AI_ID, aiId)
            .putString(ProactiveFollowUpWorker.KEY_STEP_ID, stepId)
            .build();

        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(ProactiveFollowUpWorker.class)
            .setInitialDelay(safeDelay, TimeUnit.MINUTES)
            .setInputData(input)
            .addTag(episodeWorkTag(episodeId))
            .addTag("xiaoshouji_proactive_followup")
            .build();

        WorkManager.getInstance(context.getApplicationContext())
            .enqueueUniqueWork(
                followUpStepUniqueName(episodeId, stepId),
                ExistingWorkPolicy.KEEP,
                req
            );
    }

    public static void scheduleFollowUpAtWork(
        Context context,
        String episodeId,
        String aiId,
        String eventId,
        long targetTimestampMs
    ) {
        if (context == null || aiId == null) return;
        long delayMs = Math.max(60_000L, targetTimestampMs - System.currentTimeMillis());
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();

        Data input = new Data.Builder()
            .putString(ProactiveFollowUpWorker.KEY_MODE, ProactiveFollowUpWorker.MODE_FOLLOWUP_AT)
            .putString(ProactiveFollowUpWorker.KEY_EPISODE_ID, episodeId != null ? episodeId : "")
            .putString(ProactiveFollowUpWorker.KEY_AI_ID, aiId)
            .putString(ProactiveFollowUpWorker.KEY_EVENT_ID, eventId != null ? eventId : "")
            .build();

        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(ProactiveFollowUpWorker.class)
            .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
            .setConstraints(constraints)
            .setInputData(input)
            .addTag(episodeWorkTag(episodeId != null ? episodeId : aiId))
            .addTag("xiaoshouji_proactive_followup_at")
            .build();

        WorkManager.getInstance(context.getApplicationContext())
            .enqueueUniqueWork(
                followUpAtUniqueName(episodeId, eventId != null ? eventId : aiId),
                ExistingWorkPolicy.REPLACE,
                req
            );
    }

    public static void cancelEpisodeWork(Context context, String episodeId) {
        if (context == null || episodeId == null || episodeId.trim().isEmpty()) return;
        WorkManager.getInstance(context.getApplicationContext())
            .cancelAllWorkByTag(episodeWorkTag(episodeId.trim()));
    }

    /**
     * Module 01: Idempotently recover the 60-minute periodic WorkManager job on boot / app update / network restore.
     */
    public static void ensurePeriodicWorkerOnRecovery(Context context) {
        if (context == null) return;
        try {
            Context appCtx = context.getApplicationContext();
            JSONObject snapshot = ProactiveBackgroundStore.loadStateSnapshot(appCtx);
            if (snapshot == null) return;
            JSONObject settings = snapshot.optJSONObject("settings");
            if (settings == null || !settings.optBoolean("enabled", true)
                || !settings.optBoolean("androidBackgroundEnabled", true)) {
                return;
            }
            Constraints constraints = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();
            PeriodicWorkRequest periodicReq = new PeriodicWorkRequest.Builder(
                ProactivePeriodicWorker.class,
                60, TimeUnit.MINUTES
            )
                .setConstraints(constraints)
                .addTag(ProactivePeriodicWorker.WORK_TAG)
                .build();
            WorkManager.getInstance(appCtx).enqueueUniquePeriodicWork(
                ProactivePeriodicWorker.UNIQUE_WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                periodicReq
            );
        } catch (Throwable t) {
            Log.w(TAG, "ensurePeriodicWorkerOnRecovery failed: " + t.getClass().getSimpleName());
        }
    }

    /**
     * Module 01: Lightweight 15-minute foreground service tick.
     * - Cleans expired/stale state and executes due local follow-ups (0 API).
     * - NEVER forces an API call every 15 minutes; only triggers runBackgroundInspection
     *   if >= 55 minutes have passed since the last inspection.
     */
    public static void runLightweightServiceTick(Context context, String triggerSource) {
        if (context == null) return;
        try {
            Context appCtx = context.getApplicationContext();
            long now = System.currentTimeMillis();
            ProactiveBackgroundStore.setLastLightTickAt(appCtx, now);
            ProactiveBackgroundStore.cleanupExpiredAndStaleState(appCtx, now);

            if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appCtx)) {
                return;
            }

            // Clean legacy pre-generated pending steps & wake due followUpAt re-evaluations (never blast stale text!)
            JSONArray episodes = ProactiveBackgroundStore.loadNativeEpisodes(appCtx);
            for (int i = 0; i < episodes.length(); i++) {
                JSONObject ep = episodes.optJSONObject(i);
                if (ep == null) continue;
                String st = ep.optString("status", "");
                if (!"waiting_for_user".equals(st) && !"active".equals(st) && !"scheduled".equals(st)) continue;
                String epId = ep.optString("episodeId", "");
                String aiId = ep.optString("characterId", "");
                if (epId.isEmpty() || aiId.isEmpty()) continue;
                JSONArray plan = ep.optJSONArray("followUpPlan");
                if (plan != null) {
                    for (int j = 0; j < plan.length(); j++) {
                        JSONObject step = plan.optJSONObject(j);
                        if (step == null || !"pending".equals(step.optString("status", ""))) continue;
                        long scheduledAt = step.optLong("scheduledAt", 0L);
                        if (scheduledAt > 0L && now >= scheduledAt) {
                            executePreGeneratedFollowUpStep(appCtx, epId, aiId, step.optString("stepId", ""));
                            break;
                        }
                    }
                }
                long followUpAt = ep.optLong("followUpAt", 0L);
                long expiresAt = ep.optLong("expiresAt", 0L);
                if (expiresAt > 0L && now > expiresAt) {
                    ep.put("status", "completed");
                    ep.put("closedAt", now);
                    ep.put("endReason", "followup_expired");
                    episodes.put(i, ep);
                    ProactiveBackgroundStore.saveNativeEpisodes(appCtx, episodes);
                } else if (followUpAt > 0L && now >= followUpAt && !ep.optBoolean("followUpReevalTriggered", false)) {
                    ep.put("followUpReevalTriggered", true);
                    if ("scheduled".equals(st)) {
                        ep.put("status", "completed");
                        ep.put("closedAt", now);
                        ep.put("endReason", "followup_reeval_due");
                    }
                    episodes.put(i, ep);
                    ProactiveBackgroundStore.saveNativeEpisodes(appCtx, episodes);
                    runBackgroundInspection(appCtx, "follow_up_at", aiId, ep.optString("eventId", ""));
                }
            }

            long lastInspectionAt = ProactiveBackgroundStore.getLastInspectionAt(appCtx);
            if (lastInspectionAt <= 0L || (now - lastInspectionAt) >= 55L * 60_000L) {
                runBackgroundInspection(appCtx, triggerSource != null ? triggerSource : "android_service_light", null, null);
            }
        } catch (Throwable t) {
            Log.w(TAG, "runLightweightServiceTick failed: " + t.getClass().getSimpleName());
        }
    }

    private static void markFollowUpStepTerminal(
        Context context,
        JSONArray episodes,
        int epIndex,
        JSONObject ep,
        String stepId,
        String newStatus,
        String reason,
        long now
    ) {
        try {
            JSONArray plan = ep.optJSONArray("followUpPlan");
            if (plan == null) return;
            boolean hasOtherPending = false;
            for (int i = 0; i < plan.length(); i++) {
                JSONObject s = plan.optJSONObject(i);
                if (s == null) continue;
                if (stepId.equals(s.optString("stepId", "")) && "pending".equals(s.optString("status", ""))) {
                    s.put("status", newStatus);
                    if ("cancelled".equals(newStatus)) {
                        s.put("cancelReason", reason != null ? reason : "blocked");
                    } else if ("failed".equals(newStatus)) {
                        s.put("failureReason", reason != null ? reason : "send_failed");
                    }
                    plan.put(i, s);
                } else if ("pending".equals(s.optString("status", ""))) {
                    hasOtherPending = true;
                }
            }
            ep.put("followUpPlan", plan);
            ep.put("updatedAt", now);
            if (!hasOtherPending) {
                ep.put("status", "cancelled".equals(newStatus) ? "cancelled" : "closed");
                ep.put("closedAt", now);
                ep.put("endReason", reason != null ? reason : newStatus);
            }
            episodes.put(epIndex, ep);
            ProactiveBackgroundStore.saveNativeEpisodes(context, episodes);
        } catch (Exception ignored) {
        }
    }

    private static int evaluateDormancyTierCode(JSONObject dormState, long lastUserMsgAt, String todayStr, long now) {
        // Returns: 0 = dormant (0 API), 1 = minimal_daily (<=1 eval/day), 2 = reduced (>=3h), 3 = active
        if (dormState != null && dormState.optBoolean("manualDormant", false)) {
            return 0;
        }
        long effLastUser = Math.max(
            lastUserMsgAt,
            dormState != null ? dormState.optLong("lastUserMsgAt", 0L) : 0L
        );
        if (effLastUser <= 0L) {
            return 0;
        }
        long ageMs = Math.max(0L, now - effLastUser);
        long dayMs = 24L * 3600_000L;
        if (ageMs >= 7L * dayMs) {
            return 0;
        }
        if (ageMs >= 3L * dayMs) {
            String lastEvalDate = dormState != null ? dormState.optString("lastDailyEvalDate", "") : "";
            return todayStr.equals(lastEvalDate) ? 0 : 1;
        }
        if (ageMs > dayMs) {
            return 2;
        }
        return 3;
    }

    /**
     * Execute a pre-generated unreplied follow-up step (+15m -> +60m after previous).
     * Performs ALL 9 local pre-send checks natively and makes ZERO AI API calls!
     */
    /** Cancel a pending follow-up step cleanly when blocked by global pause (never leave stuck pending). */
    public static void cancelFollowUpStepOnGlobalPause(
        Context context,
        String episodeId,
        String aiId,
        String stepId,
        String reason
    ) {
        if (context == null || episodeId == null || stepId == null) return;
        try {
            long now = System.currentTimeMillis();
            JSONArray episodes = ProactiveBackgroundStore.loadNativeEpisodes(context);
            for (int i = 0; i < episodes.length(); i++) {
                JSONObject ep = episodes.optJSONObject(i);
                if (ep != null && episodeId.equals(ep.optString("episodeId", ""))) {
                    markFollowUpStepTerminal(
                        context, episodes, i, ep, stepId, "cancelled",
                        reason != null ? reason : "已开启「今天别打扰我」，取消定时追问", now
                    );
                    break;
                }
            }
            ProactiveBackgroundStore.recordInspectionMeta(context, "已开启「今天别打扰我」，取消定时追问");
        } catch (Throwable t) {
            Log.w(TAG, "cancelFollowUpStepOnGlobalPause warning: " + t.getClass().getSimpleName());
        }
    }

    /**
     * Deprecated legacy pre-generated follow-up handler:
     * NEVER sends stale pre-generated message bodies! Instead, cleanly cancels the legacy step
     * and, if the episode is still valid & un-replied, schedules a fresh context re-evaluation.
     */
    public static void executePreGeneratedFollowUpStep(
        Context context,
        String episodeId,
        String aiId,
        String stepId
    ) {
        if (context == null || episodeId == null || aiId == null || stepId == null) return;
        long now = System.currentTimeMillis();
        try {
            JSONArray episodes = ProactiveBackgroundStore.loadNativeEpisodes(context);
            String baseEventId = "";
            boolean shouldReeval = false;
            for (int i = 0; i < episodes.length(); i++) {
                JSONObject ep = episodes.optJSONObject(i);
                if (ep == null || !episodeId.equals(ep.optString("episodeId", ""))) continue;
                baseEventId = ep.optString("eventId", episodeId);
                String epStatus = ep.optString("status", "");
                long expiresAt = ep.optLong("expiresAt", 0L);
                boolean answered = ep.optLong("answeredAt", 0L) > 0L;
                markFollowUpStepTerminal(
                    context, episodes, i, ep, stepId, "cancelled",
                    "legacy_pregenerated_followup_removed", now
                );
                shouldReeval = !answered
                    && ("waiting_for_user".equals(epStatus) || "active".equals(epStatus))
                    && (expiresAt <= 0L || now <= expiresAt)
                    && !com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context);
                break;
            }
            if (shouldReeval) {
                runBackgroundInspection(context, "follow_up_reeval", aiId, baseEventId);
            }
        } catch (Throwable t) {
            Log.w(TAG, "legacy follow-up cleanup failed: " + t.getClass().getSimpleName());
        }
    }

    /**
     * Hourly Periodic / followUpAt Background Inspection.
     * Follows the exact 12-step local gate order BEFORE any API call.
     */
    public static void runBackgroundInspection(
        Context context,
        String sourceReason,
        String targetAiId,
        String explicitEventId
    ) {
        if (context == null) return;
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            ProactiveBackgroundStore.recordInspectionMeta(context, "本地拦截: 已开启「今天别打扰我」(0 API)");
            return;
        }
        if (!ProactiveBackgroundStore.tryAcquireExecutionLock(context)) {
            return;
        }
        try {
            long now = System.currentTimeMillis();
            ProactiveBackgroundStore.cleanupExpiredAndStaleState(context, now);

            JSONObject snapshot = ProactiveBackgroundStore.loadStateSnapshot(context);
            if (snapshot == null) {
                ProactiveBackgroundStore.recordInspectionMeta(context, "本地跳过: 尚未同步主动消息状态");
                return;
            }

            JSONObject settings = snapshot.optJSONObject("settings");
            // Step 1: Master toggle + Android hourly background switch
            if (settings == null || !settings.optBoolean("enabled", false)) {
                ProactiveBackgroundStore.recordInspectionMeta(context, "本地拦截: 主动消息总开关已关闭 (0 API)");
                return;
            }
            if (!settings.optBoolean("androidBackgroundEnabled", true)) {
                ProactiveBackgroundStore.recordInspectionMeta(context, "本地拦截: Android后台巡检已关闭 (0 API)");
                return;
            }

            JSONArray characters = snapshot.optJSONArray("characters");
            if (characters == null || characters.length() == 0) {
                ProactiveBackgroundStore.recordInspectionMeta(context, "本地跳过: 无可用AI角色 (0 API)");
                return;
            }

            boolean quotaExhausted = ProactiveBackgroundStore.getQuotaExhaustedUntil(context) > now;
            boolean inBackoff = ProactiveBackgroundStore.getBackoffUntil(context) > now;
            boolean dndToday = com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context) || isDndTodayActive(snapshot, now);
            if (dndToday) {
                ProactiveBackgroundStore.recordInspectionMeta(context, "本地拦截: 「今天别打扰我」生效中 (0 API)");
                return;
            }
            JSONObject pauseStateObj = snapshot.optJSONObject("pauseState");
            long pausedUntil = Math.max(
                snapshot.optLong("pausedUntil", 0L),
                Math.max(
                    ProactiveBackgroundStore.getNativePausedUntil(context),
                    pauseStateObj != null ? pauseStateObj.optLong("pausedUntil", 0L) : 0L
                )
            );
            String pauseReason = pauseStateObj != null && !pauseStateObj.optString("reason", "").isEmpty()
                ? pauseStateObj.optString("reason", "")
                : (!ProactiveBackgroundStore.getNativePauseReason(context).isEmpty()
                    ? ProactiveBackgroundStore.getNativePauseReason(context)
                    : snapshot.optString("pauseReason", "临时免打扰生效中"));

            JSONObject quietHours = settings.optJSONObject("quietHours");
            boolean inQuietHours = isInQuietHours(quietHours, now);
            boolean allowHighBypass = settings.optBoolean("allowHighPriorityBypassQuiet", true);

            JSONObject runtime = ProactiveBackgroundStore.loadNativeRuntime(context);
            JSONObject charStates = runtime.optJSONObject("characterStates");
            if (charStates == null) {
                charStates = new JSONObject();
                runtime.put("characterStates", charStates);
            }

            JSONObject perAiConfigs = settings.optJSONObject("perAiConfigs");
            JSONObject aiPermissions = snapshot.optJSONObject("aiPermissions");
            JSONObject aiContextCarePermissions = snapshot.optJSONObject("aiContextCarePermissions");
            JSONObject aiBackgroundDecisionPermissions = snapshot.optJSONObject("aiBackgroundDecisionPermissions");
            JSONObject aiBatteryPermissions = snapshot.optJSONObject("aiBatteryPermissions");
            JSONObject aiAppAwarenessPermissions = snapshot.optJSONObject("aiAppAwarenessPermissions");
            JSONObject deviceLifeState = ProactiveBackgroundStore.getDeviceLifeState(context, now);
            JSONArray thinkingAiIds = snapshot.optJSONArray("thinkingAiIds");
            JSONArray offlineAiIds = snapshot.optJSONArray("offlineAiIds");
            JSONArray episodes = ProactiveBackgroundStore.loadNativeEpisodes(context);
            JSONArray lifeEvents = snapshot.optJSONArray("lifeEvents");
            JSONObject weatherSnapshot = snapshot.optJSONObject("weatherSnapshot");

            String evalSource = ("android_service".equals(sourceReason) || "foreground_service".equals(sourceReason))
                ? "android_service"
                : "workmanager";

            String todayStr = formatTodayDate(now);
            int dailyCap = Math.max(1, settings.optInt("dailyCap", 8));
            int minCooldownMinutes = Math.max(15, settings.optInt("minCooldownMinutes", 45));
            JSONObject dormancyStates = ProactiveBackgroundStore.loadDormancyStates(context);
            String lastSelectedAiId = ProactiveBackgroundStore.getLastSelectedAiId(context);

            // Build fair round-robin character order starting after lastSelectedAiId
            List<JSONObject> orderedChars = new ArrayList<>();
            int lastIdx = -1;
            for (int i = 0; i < characters.length(); i++) {
                JSONObject ch = characters.optJSONObject(i);
                if (ch == null) continue;
                orderedChars.add(ch);
                if (!lastSelectedAiId.isEmpty() && lastSelectedAiId.equals(ch.optString("id", ""))) {
                    lastIdx = orderedChars.size() - 1;
                }
            }
            if (lastIdx >= 0 && orderedChars.size() > 1) {
                List<JSONObject> rotated = new ArrayList<>();
                for (int i = lastIdx + 1; i < orderedChars.size(); i++) rotated.add(orderedChars.get(i));
                for (int i = 0; i <= lastIdx; i++) rotated.add(orderedChars.get(i));
                orderedChars = rotated;
            }

            // Discover real concrete candidates across characters FIRST; record BLOCKED for blocked real candidates (0 API!), never for empty checks.
            JSONObject selectedChar = null;
            JSONObject selectedEvent = null;
            JSONArray selectedContextTypes = null;
            int selectedDormancyCode = 3;
            int selectedWeight = 0;
            String lastBlockSummary = null;

            for (int i = 0; i < orderedChars.size(); i++) {
                JSONObject ch = orderedChars.get(i);
                if (ch == null) continue;
                String aiId = ch.optString("id", "");
                if (aiId.isEmpty()) continue;
                String charName = ch.optString("name", "AI好友");
                if (targetAiId != null && !targetAiId.isEmpty() && !targetAiId.equals(aiId)) {
                    continue;
                }

                String bgPerm = aiBackgroundDecisionPermissions != null
                    ? aiBackgroundDecisionPermissions.optString(aiId, "ASK")
                    : "DENY";
                // Fail-closed: if permission map is missing or character entry is absent, default DENY
                boolean contextCareAllowed = aiContextCarePermissions != null
                    && aiContextCarePermissions.has(aiId)
                    && !"DENY".equalsIgnoreCase(aiContextCarePermissions.optString(aiId, "DENY"));
                boolean batteryAllowed = aiBatteryPermissions != null
                    && aiBatteryPermissions.has(aiId)
                    && !"DENY".equalsIgnoreCase(aiBatteryPermissions.optString(aiId, "DENY"));
                boolean appAwarenessAllowed = aiAppAwarenessPermissions != null
                    && aiAppAwarenessPermissions.has(aiId)
                    && "ALLOW".equalsIgnoreCase(aiAppAwarenessPermissions.optString(aiId, "DENY"));

                JSONArray ctxTypes = new JSONArray();
                ctxTypes.put("chat_history");
                JSONObject weatherCfg = settings.optJSONObject("weather");
                if (weatherCfg != null && weatherCfg.optBoolean("enabled", false) && weatherSnapshot != null) {
                    ctxTypes.put("weather");
                }
                if (batteryAllowed) ctxTypes.put("battery");
                if (appAwarenessAllowed) ctxTypes.put("app_usage");
                if (contextCareAllowed) {
                    ctxTypes.put("long_term_memory");
                    ctxTypes.put("life_events");
                }

                if ("DENY".equalsIgnoreCase(bgPerm)) {
                    recordBgEvaluation(
                        context,
                        aiId,
                        charName,
                        new JSONArray(),
                        "BLOCKED",
                        false,
                        "AI 独立权限【background_ai_decision (后台 AI 评估与状态关怀决策)】已设为禁止",
                        "BLOCKED",
                        evalSource,
                        null,
                        null,
                        null,
                        now
                    );
                    continue;
                }

                // Task 10: A single unreplied follow-up episode MUST NOT block new proactive evaluation for the entire character.

                JSONObject charRuntime = getOrInitCharRuntime(charStates, aiId, todayStr);
                int dailyCount = charRuntime.optInt("dailyProactiveCount", 0);
                long lastProactiveAt = charRuntime.optLong("lastProactiveMsgAt", 0L);
                long minutesSinceProactive = (now - lastProactiveAt) / 60_000L;

                // Module 08: Strict dormancy check BEFORE loading memory or generating API calls
                JSONObject dormState = dormancyStates.optJSONObject(aiId);
                int dormancyCode = evaluateDormancyTierCode(
                    dormState,
                    charRuntime.optLong("lastUserMsgAt", 0L),
                    todayStr,
                    now
                );
                if (dormancyCode == 0) {
                    recordBgEvaluation(
                        context, aiId, charName, new JSONArray(), "SKIP", false,
                        "休眠策略拦截（未聊过/≥7天未联系/手动休眠/今日低频配额已用完）", "SKIPPED",
                        evalSource, null, null, null, now
                    );
                    continue;
                }

                // Task 11: Collect ALL real valid candidates locally (0 API calls), filter, sort holistically, and fall through if one candidate is unavailable/blocked.
                List<JSONObject> candidates = collectRealLocalCandidates(
                    context,
                    settings,
                    perAiConfigs != null ? perAiConfigs.optJSONObject(aiId) : null,
                    aiId,
                    charRuntime,
                    ch.optJSONArray("quietTopics"),
                    lifeEvents,
                    weatherSnapshot,
                    deviceLifeState,
                    ProactiveBackgroundStore.getEffectivePauseForCharacter(context, aiId, now),
                    explicitEventId,
                    todayStr,
                    now,
                    contextCareAllowed,
                    batteryAllowed,
                    appAwarenessAllowed,
                    dormancyCode
                );

                // Collect active (non-expired) WAIT eventIds for this character so WAIT only blocks its own eventId, never unrelated candidates.
                java.util.Set<String> waitingEventIds = new java.util.HashSet<>();
                if (episodes != null) {
                    for (int epIdx = 0; epIdx < episodes.length(); epIdx++) {
                        JSONObject ep = episodes.optJSONObject(epIdx);
                        if (ep == null || !aiId.equals(ep.optString("characterId", ""))) continue;
                        if ("scheduled".equals(ep.optString("status", ""))) {
                            long fuAt = ep.optLong("followUpAt", 0L);
                            String epEvtId = ep.optString("eventId", "");
                            if (fuAt > now && !epEvtId.isEmpty()) {
                                waitingEventIds.add(epEvtId);
                            }
                        }
                    }
                }

                List<JSONObject> validCandidates = new ArrayList<>();
                JSONArray chQuietTopics = ch.optJSONArray("quietTopics");
                for (JSONObject cand : candidates) {
                    if (cand == null) continue;
                    String cid = cand.optString("eventId", "");
                    if (cid.isEmpty()
                        || ProactiveBackgroundStore.isEventIdHandled(context, cid)
                        || containsString(charRuntime.optJSONArray("handledEventIds"), cid)
                        || waitingEventIds.contains(cid)) {
                        continue;
                    }
                    // Filter out muted/ended topics BEFORE making any paid LLM call
                    if (quietMatch(chQuietTopics, cand.optString("summary", ""))) {
                        continue;
                    }
                    validCandidates.add(cand);
                }

                if (validCandidates.isEmpty()) {
                    String diagApp = appAwarenessAllowed && deviceLifeState != null && deviceLifeState.optBoolean("appDetailAllowed", false)
                        ? (" | app=" + deviceLifeState.optString("currentAppName", "未知")
                            + " " + deviceLifeState.optLong("currentAppDurationMinutes", 0L) + "m"
                            + " source=" + deviceLifeState.optString("dataSource", "unknown"))
                        : "";
                    recordBgEvaluation(
                        context,
                        aiId,
                        charName,
                        ctxTypes,
                        "SKIP",
                        false,
                        (contextCareAllowed
                            ? "无满足条件的真实触发事件"
                            : "无待触发事件（context_care=DENY 已限制记忆与生活关怀触发）") + diagApp,
                        "SKIPPED",
                        evalSource,
                        null,
                        null,
                        null,
                        now
                    );
                    continue;
                }

                java.util.Collections.sort(validCandidates, (a, b) -> Integer.compare(
                    b.optInt("rankScore", 0), a.optInt("rankScore", 0)
                ));

                JSONObject effPause = ProactiveBackgroundStore.getEffectivePauseForCharacter(context, aiId, now);
                String diagSuffix = " [候选" + validCandidates.size()
                    + (appAwarenessAllowed && deviceLifeState != null && deviceLifeState.optBoolean("appDetailAllowed", false)
                        ? (" | 应用:" + deviceLifeState.optString("currentAppName", "未知")
                            + " " + deviceLifeState.optLong("currentAppDurationMinutes", 0L) + "m"
                            + " (" + deviceLifeState.optString("dataSource", "unknown") + ")")
                        : "")
                    + " | 夜间免打扰:" + (inQuietHours ? "生效" : "未生效") + "]";

                for (JSONObject candidate : validCandidates) {
                    String eventId = candidate.optString("eventId", "");
                    String triggerType = candidate.optString("triggerType", "inactivity_timeout");
                    String triggerReason = candidate.optString("summary", triggerType);
                    String priority = candidate.optString("priority", "low");
                    int weight = candidate.optInt("rankScore", "high".equals(priority) ? 300 : ("medium".equals(priority) ? 200 : 100));

                    // Module 02 (Fix #04): Do NOT clear AI_INFERRED pause before gates & valid AI decision!
                    // Keep pause active in storage; only allow this candidate through Gate so AI can decide keep/shorten/clear/clear_and_send.
                    boolean canReevalAiSleepPause = effPause != null
                        && effPause.optLong("pausedUntil", 0L) > now
                        && ProactiveBackgroundStore.PAUSE_SOURCE_AI_INFERRED.equals(effPause.optString("source", ""))
                        && effPause.optBoolean("allowDynamicReeval", true)
                        && candidate.optBoolean("shouldReevalAiSleepPause", false);
                    String blockReason = null;
                    boolean isGlobalOrCharWideBlock = false;
                    if (quotaExhausted) {
                        blockReason = "【Gate 拦截】AI 模型配额冷却保护中 (429)，预计约30分钟后恢复";
                        isGlobalOrCharWideBlock = true;
                    } else if (inBackoff) {
                        blockReason = "【Gate 拦截】当前模型繁忙处于退避冷却期内 (503)，退避结束后自动恢复";
                        isGlobalOrCharWideBlock = true;
                    } else if (dndToday) {
                        blockReason = "【Gate 拦截】全局【今天别打扰我】免打扰已开启（次日00:00自动恢复或手动解除）";
                        isGlobalOrCharWideBlock = true;
                    } else if (effPause != null && effPause.optLong("pausedUntil", 0L) > now && !canReevalAiSleepPause) {
                        long effUntil = effPause.optLong("pausedUntil", 0L);
                        String effSrc = effPause.optString("source", "");
                        String effReason = effPause.optString("reason", pauseReason);
                        String resumeTime = new SimpleDateFormat("HH:mm", Locale.CHINA).format(new Date(effUntil));
                        blockReason = "【Gate 拦截】临时免打扰生效中（" + effSrc + " · " + effReason + "），预计 " + resumeTime + " 恢复";
                        isGlobalOrCharWideBlock = true;
                    } else if (inQuietHours && (!"high".equals(priority) || !allowHighBypass)) {
                        String qEnd = quietHours != null ? quietHours.optString("endStr", "08:00") : "08:00";
                        blockReason = "【Gate 拦截】处于用户自定义安静免打扰时段，预计 " + qEnd + " 恢复";
                        // Non-high candidate blocked by custom quiet hours: fall through only if a higher-priority bypass candidate exists
                    } else if (!isCharacterAuthorized(settings, perAiConfigs, aiPermissions, aiId)) {
                        blockReason = "【Gate 拦截】角色 [" + charName + "] 主动消息权限未授权或已禁止";
                        isGlobalOrCharWideBlock = true;
                    } else if (containsString(offlineAiIds, aiId)) {
                        blockReason = "【Gate 拦截】角色 [" + charName + "] 当前处于线下模式共处中（退出线下模式后恢复）";
                        isGlobalOrCharWideBlock = true;
                    } else if (containsString(thinkingAiIds, aiId)) {
                        blockReason = "【Gate 拦截】角色 [" + charName + "] 正在生成普通回复中（回复完成后恢复）";
                        isGlobalOrCharWideBlock = true;
                    } else if (dailyCount >= dailyCap) {
                        blockReason = "【Gate 拦截】角色 [" + charName + "] 今日主动消息轮次已达上限 (" + dailyCap + "轮)，次日00:00恢复";
                        isGlobalOrCharWideBlock = true;
                    } else if (!"high".equals(priority) && lastProactiveAt > 0L && minutesSinceProactive < minCooldownMinutes) {
                        long remainMin = Math.max(1L, minCooldownMinutes - minutesSinceProactive);
                        String resumeTime = new SimpleDateFormat("HH:mm", Locale.CHINA).format(new Date(now + remainMin * 60_000L));
                        blockReason = "【Gate 拦截】触发过频，未满最短冷却时间（约 " + remainMin + " 分钟后 " + resumeTime + " 恢复）";
                    } else if (dormancyCode == 2 && lastProactiveAt > 0L && minutesSinceProactive < 180L) {
                        long remainMin = Math.max(1L, 180L - minutesSinceProactive);
                        blockReason = "【Gate 拦截】24h~3天未互动降频期，最短间隔3小时（约 " + remainMin + " 分钟后恢复）";
                    }

                    if (blockReason != null) {
                        String fullBlock = blockReason + diagSuffix;
                        upsertActivityLog(
                            context,
                            eventId,
                            aiId,
                            charName,
                            triggerType,
                            "ANDROID_BACKGROUND",
                            triggerReason,
                            "主动发起聊天 (" + triggerType + ")",
                            "BLOCKED",
                            fullBlock,
                            fullBlock,
                            false,
                            0,
                            null,
                            null,
                            null,
                            now
                        );
                        recordBgEvaluation(
                            context,
                            aiId,
                            charName,
                            ctxTypes,
                            "BLOCKED",
                            false,
                            fullBlock,
                            "BLOCKED",
                            evalSource,
                            triggerType,
                            eventId,
                            null,
                            now
                        );
                        lastBlockSummary = fullBlock;
                        if (isGlobalOrCharWideBlock) {
                            break;
                        }
                        continue;
                    }

                    if (weight > selectedWeight) {
                        selectedWeight = weight;
                        selectedChar = ch;
                        selectedEvent = candidate;
                        selectedContextTypes = ctxTypes;
                        selectedDormancyCode = dormancyCode;
                    }
                    break; // Already picked highest-ranked passing candidate for this character
                }
            }

            // Step 11: No real trigger passed all local checks -> exit immediately with 0 API calls!
            if (selectedChar == null || selectedEvent == null) {
                ProactiveBackgroundStore.recordInspectionMeta(
                    context,
                    lastBlockSummary != null
                        ? ("本地拦截(0 API): " + lastBlockSummary)
                        : "每小时本地巡检完成: 无满足条件的真实事件 (0 API)"
                );
                return;
            }

            String aiId = selectedChar.optString("id", "");
            String charName = selectedChar.optString("name", "AI好友");
            String eventId = selectedEvent.optString("eventId", "");
            String triggerType = selectedEvent.optString("triggerType", "inactivity_timeout");
            String triggerReason = selectedEvent.optString("summary", triggerType);
            String priority = selectedEvent.optString("priority", "low");

            if (!SceneSession.currentAllows(context,"allowProactiveMessage") || !SceneSession.roleAllows(context,aiId,"proactive_chat")) {
                ProactiveBackgroundStore.recordInspectionMeta(context,"当前场景不允许主动聊天");
                return;
            }
            // Step 12: All local checks passed -> verify apiConfig before network call
            JSONObject apiConfig = snapshot.optJSONObject("apiConfig");
            if (apiConfig == null) {
                String reason = "未配置后台API参数，跳过调用";
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "BLOCKED", reason, reason,
                    false, 0, null, null, null, now);
                ProactiveBackgroundStore.recordInspectionMeta(context, "本地跳过: " + reason);
                return;
            }

            String requestId = "bg_" + (eventId != null && !eventId.isEmpty() ? eventId : "event") + "_" + now;
            upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                triggerReason, "主动发起聊天 (" + triggerType + ")", "PENDING", null, null,
                false, 0, requestId, null, null, now);

            String svPerm = VisionConfigStore.getAiScreenViewPermission(context, aiId);
            JSONObject snapSvPerms = snapshot.optJSONObject("aiScreenViewPermissions");
            if (snapSvPerms != null && snapSvPerms.has(aiId)) {
                svPerm = snapSvPerms.optString(aiId, svPerm).toUpperCase(Locale.US);
            }
            boolean canOfferScreenView = VisionConfigStore.isGlobalAutonomousEnabled(context)
                && !"DENY".equalsIgnoreCase(svPerm)
                && AiAccessibilityService.isRunning()
                && com.aistudio.aiphone.screen.ScreenViewNoticeManager.areOsNotificationsAvailable(context)
                && VisionConfigStore.isVisionApiConfigured(context)
                && VisionConfigStore.getCooldownRemainingSeconds(context, aiId, now) == 0L;

            // Module 08: Real on-demand local memory index retrieval (beyond 35 recent messages, strictly per-character & permission-gated)
            JSONObject aiCtxPermsForRecall = snapshot.optJSONObject("aiContextCarePermissions");
            boolean recallAllowed = !ordinaryChat(triggerType) && aiCtxPermsForRecall != null
                && aiCtxPermsForRecall.has(aiId)
                && !"DENY".equalsIgnoreCase(aiCtxPermsForRecall.optString(aiId, "DENY"));
            StringBuilder queryBuf = new StringBuilder();
            queryBuf.append(selectedEvent.optString("summary", "")).append(" ");
            queryBuf.append(selectedEvent.optString("triggerType", "")).append(" ");
            JSONArray rMsgsForQuery = selectedChar.optJSONArray("recentMessages");
            if (rMsgsForQuery != null) {
                for (int qIdx = Math.max(0, rMsgsForQuery.length() - 3); qIdx < rMsgsForQuery.length(); qIdx++) {
                    JSONObject qm = rMsgsForQuery.optJSONObject(qIdx);
                    if (qm != null && "user".equals(qm.optString("sender", ""))) {
                        queryBuf.append(qm.optString("text", "")).append(" ");
                    }
                }
            }
            JSONObject recallResult = ProactiveBackgroundStore.searchMemoryIndexForCharacter(
                context, aiId, queryBuf.toString(), 8, recallAllowed
            );
            selectedChar.put("_onDemandRecall", recallResult);
            JSONObject selAppPerms = snapshot.optJSONObject("aiAppAwarenessPermissions");
            boolean selAppAllowed = selAppPerms != null
                && selAppPerms.has(aiId)
                && !"DENY".equalsIgnoreCase(selAppPerms.optString(aiId, "DENY"));
            if (selAppAllowed && deviceLifeState != null) {
                selectedChar.put("_deviceLifeState", deviceLifeState);
            }
            JSONArray recallSources = recallResult.optJSONArray("sources");
            if (recallSources != null && recallSources.length() > 0) {
                for (int rs = 0; rs < recallSources.length(); rs++) {
                    String srcName = recallSources.optString(rs, "");
                    if (!srcName.isEmpty() && !containsString(selectedContextTypes, srcName)) {
                        selectedContextTypes.put(srcName);
                    }
                }
            }

            String prompt = buildStructuredPrompt(snapshot, selectedChar, selectedEvent, now, canOfferScreenView, svPerm);
            ApiCallResult apiResult = callAiProviderDirectly(apiConfig, selectedChar, prompt, requestId);
            enqueueBackgroundApiMonitorLog(
                context,
                apiResult,
                aiId,
                charName,
                triggerType,
                eventId,
                requestId
            );

            int tokenUsed = Math.max(0, apiResult.totalTokens);

            if (apiResult.httpStatus == 429) {
                ProactiveBackgroundStore.markQuotaExhausted(context, 30 * 60_000L);
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "API_FAILED", null,
                    "API配额超限(429)，已开启30分钟冷却", true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "FAILED", false,
                    "API配额超限(429)", "FAILED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, "API配额超限(429)，已开启30分钟冷却");
                return;
            }
            if (apiResult.httpStatus == 503 || apiResult.httpStatus >= 500) {
                ProactiveBackgroundStore.recordApiFailureBackoff(context);
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "API_FAILED", null,
                    "当前模型繁忙，HTTP " + apiResult.httpStatus, true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "FAILED", false,
                    "模型服务繁忙 HTTP " + apiResult.httpStatus, "FAILED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, "当前模型繁忙，请稍后重试 (已进入退避)");
                return;
            }
            if (!apiResult.success || apiResult.rawText == null || apiResult.rawText.trim().isEmpty()) {
                // Network offline or transient error: preserve event for next cycle
                String failMsg = "网络暂不可用或请求失败 (" + (apiResult.errorType != null ? apiResult.errorType : "UNKNOWN") + ")";
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "API_FAILED", null,
                    failMsg, true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "FAILED", false,
                    failMsg, "FAILED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, "网络暂不可用，事件已保留待下次巡检");
                return;
            }

            ProactiveBackgroundStore.resetApiFailureBackoff(context);

            // Strict JSON Schema validation
            JSONObject parsed = parseAndValidateStructuredJson(apiResult.rawText);
            if (parsed == null) {
                // Malformed JSON -> safe exit, NEVER write raw JSON to chat!
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "API_FAILED", null,
                    "模型返回非合法JSON，已安全丢弃", true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "FAILED", false,
                    "模型返回非合法JSON", "FAILED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, "模型返回非合法JSON，已安全丢弃");
                return;
            }

            // Two-stage autonomous screen viewing (max depth = 1 per background turn)
            if ("view_screen".equals(parsed.optString("action", ""))) {
                JSONObject vsReq = parsed.optJSONObject("viewScreenRequest");
                String vsReason = vsReq != null ? vsReq.optString("reason", "想了解你此刻在屏幕上看什么") : "想了解你此刻在屏幕上看什么";
                String vsIntent = vsReq != null ? vsReq.optString("intent", "自然关心与互动") : "自然关心与互动";
                String vsStyle = vsReq != null ? vsReq.optString("reactionStyle", "natural") : "natural";

                ScreenViewNativeCoordinator.ExecutionResult svRes = ScreenViewNativeCoordinator.executeSingleScreenView(
                    context,
                    aiId,
                    charName,
                    vsReason,
                    vsIntent,
                    vsStyle,
                    true,
                    false,
                    triggerType + "_screen_view",
                    "ProactiveNativeExecutor.runBackgroundInspection"
                );

                String stage2ReqId = requestId + "_sv2";
                String stage2Prompt = buildStage2AfterScreenViewPrompt(snapshot, selectedChar, selectedEvent, svRes, now);
                ApiCallResult stage2Api = callAiProviderDirectly(apiConfig, selectedChar, stage2Prompt, stage2ReqId);
                enqueueBackgroundApiMonitorLog(
                    context,
                    stage2Api,
                    aiId,
                    charName,
                    triggerType + "_screen_view_stage2",
                    eventId,
                    stage2ReqId
                );
                tokenUsed += Math.max(0, stage2Api.totalTokens);

                if (!stage2Api.success || stage2Api.rawText == null || stage2Api.rawText.trim().isEmpty()) {
                    String failMsg = "看屏后二阶段生成失败 (" + (stage2Api.errorType != null ? stage2Api.errorType : "UNKNOWN") + ")";
                    upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                        triggerReason, "看屏后主动回复", "API_FAILED", null,
                        failMsg, true, tokenUsed, stage2ReqId, null, null, System.currentTimeMillis());
                    recordBgEvaluation(context, aiId, charName, selectedContextTypes, "FAILED", false,
                        failMsg, "FAILED", evalSource, triggerType, eventId, stage2ReqId, System.currentTimeMillis());
                    return;
                }

                JSONObject stage2Parsed = parseAndValidateStructuredJson(stage2Api.rawText);
                if (stage2Parsed == null || "view_screen".equals(stage2Parsed.optString("action", ""))) {
                    upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                        triggerReason, "看屏后主动回复", "API_FAILED", null,
                        "二阶段模型返回非合法结果，已安全丢弃", true, tokenUsed, stage2ReqId, null, null, System.currentTimeMillis());
                    return;
                }
                parsed = stage2Parsed;
                requestId = stage2ReqId;
            }

            String action = parsed.optString("action", "defer");
            // Apply AI-determined topicUpdates (Tasks 1-3: 6 dynamic labels + autonomous end cleanup with terminal tombstones)
            JSONArray topicUpdates = parsed.optJSONArray("topicUpdates");
            if (topicUpdates != null && topicUpdates.length() > 0) {
                for (int tu = 0; tu < topicUpdates.length(); tu++) {
                    JSONObject item = topicUpdates.optJSONObject(tu);
                    if (item == null) continue;
                    String tTitle = item.optString("title", item.optString("topicId", "")).trim();
                    if (tTitle.isEmpty()) continue;
                    String tLabel = item.optString("categoryLabel", "").trim();
                    String tStatus = item.optString("status", "").trim().toLowerCase(Locale.US);
                    String outcome = "label";
                    if ("已结束".equals(tLabel) || "completed".equals(tStatus) || "ended".equals(tStatus)) {
                        outcome = "closed";
                    } else if ("无需提醒".equals(tLabel) || "no_remind".equals(tStatus) || "cancelled".equals(tStatus)) {
                        outcome = "no_remind";
                    } else if ("暂缓".equals(tLabel) || "paused".equals(tStatus)) {
                        outcome = "paused";
                    }
                    ProactiveBackgroundStore.updateNativeOngoingTopic(context, aiId, tTitle, outcome, tLabel, now);
                    if ("closed".equals(outcome) || "no_remind".equals(outcome)) {
                        String cleanTarget = "no_remind".equals(outcome) ? "cancelled" : "completed";
                        List<String> cancelledTokens = ProactiveBackgroundStore.cleanupEndedTopicResources(
                            context, aiId, tTitle, cleanTarget, now
                        );
                        if (cancelledTokens != null && !cancelledTokens.isEmpty()) {
                            for (String token : cancelledTokens) {
                                try {
                                    int sep = token.indexOf('|');
                                    String cEpId = sep > 0 ? token.substring(0, sep) : token;
                                    String cEvtId = (sep > 0 && sep + 1 < token.length()) ? token.substring(sep + 1) : aiId;
                                    WorkManager.getInstance(context.getApplicationContext())
                                        .cancelUniqueWork(followUpAtUniqueName(cEpId, cEvtId));
                                } catch (Throwable ignored) {}
                            }
                        }
                    }
                }
            }

            boolean held = quietMatch(selectedChar.optJSONArray("quietTopics"),
                parsed.optString("topic")+" "+String.valueOf(parsed.opt("messages"))+" "+parsed.optString("followUpReason"));
            if (held) {
                ProactiveBackgroundStore.markEventIdHandled(context,eventId);
                String why="用户已搁置或结束该话题，跳过本轮，不排队";
                recordBgEvaluation(context,aiId,charName,selectedContextTypes,"SKIP",false,why,
                    "SKIPPED",evalSource,triggerType,eventId,requestId,System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context,why);
                return;
            }
            String intent = parsed.optString("intent", triggerType);
            String eventStatus = parsed.optString("eventStatus", "waiting_for_user");
            int pauseMins = clampAiPauseMinutes(parsed.optInt("pauseProactiveMinutes", 0));
            long followUpAtMs = parseFollowUpAtMs(parsed.opt("followUpAt"), now);
            String followUpReason = parsed.optString("followUpReason", "").trim();
            String sleepPauseDecision = parsed.optString("sleepPauseDecision", "").trim().toLowerCase(Locale.US);
            boolean wasSleepReeval = selectedEvent.optBoolean("shouldReevalAiSleepPause", false);

            // Apply AI_INFERRED sleep pause decision ONLY after a valid API decision returns (never on failure/block!)
            if (wasSleepReeval) {
                if ("clear".equals(sleepPauseDecision)) {
                    ProactiveBackgroundStore.clearCharacterAiInferredPause(context, aiId, "ai_sleep_reeval_clear:" + triggerType);
                } else if ("shorten".equals(sleepPauseDecision)) {
                    int shortenMins = clampAiPauseMinutes(parsed.optInt("sleepPauseMinutes", pauseMins > 0 ? pauseMins : 30));
                    if (shortenMins > 0) {
                        ProactiveBackgroundStore.setCharacterAiInferredPause(
                            context, aiId, now + shortenMins * 60_000L,
                            "AI 复核后缩短休息免打扰 (" + shortenMins + "分钟)", "ai_inferred"
                        );
                    }
                } else if ("keep".equals(sleepPauseDecision)) {
                    // Keep existing AI_INFERRED pause untouched
                }
            }

            // Defer applying AI_INFERRED pause until AFTER message save so AI never self-blocks!
            if ("cancel".equals(action) || "close".equals(action)) {
                if (pauseMins > 0) {
                    ProactiveBackgroundStore.updateNativePausedUntil(
                        context, now + pauseMins * 60_000L,
                        "AI主动设置临时免打扰 (" + pauseMins + "分钟)", aiId, "ai_inferred"
                    );
                }
                if (selectedDormancyCode == 1) {
                    ProactiveBackgroundStore.recordMinimalDailyEval(context, aiId, todayStr, System.currentTimeMillis());
                }
                ProactiveBackgroundStore.markEventIdHandled(context, eventId);
                ProactiveBackgroundStore.updateNativeOngoingTopic(
                    context, aiId, parsed.optString("topic", ""), "cancel".equals(action) ? "cancelled" : "closed", now
                );
                String deferReason = "AI决定结束/取消本次主动触发 (" + action + ")";
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "DEFERRED", null,
                    deferReason, true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "CLOSE", false,
                    deferReason, "SKIPPED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, deferReason);
                return;
            }

            if ("skip".equals(action)) {
                // Skip this trigger opportunity WITHOUT closing the ongoing topic or creating future pre-generated text
                if (selectedDormancyCode == 1) {
                    ProactiveBackgroundStore.recordMinimalDailyEval(context, aiId, todayStr, System.currentTimeMillis());
                }
                ProactiveBackgroundStore.markEventIdHandled(context, eventId);
                String skipReason = "AI决定跳过本次时机 (SKIP，保留有效话题)";
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "DEFERRED", null,
                    skipReason, true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "SKIP", false,
                    skipReason, "SKIPPED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, skipReason);
                return;
            }

            if ("defer".equals(action) || "review_later".equals(action)) {
                if (pauseMins > 0 && !("keep".equals(sleepPauseDecision) && wasSleepReeval)) {
                    ProactiveBackgroundStore.updateNativePausedUntil(
                        context, now + pauseMins * 60_000L,
                        "AI主动设置临时免打扰 (" + pauseMins + "分钟)", aiId, "ai_inferred"
                    );
                }
                if (selectedDormancyCode == 1) {
                    ProactiveBackgroundStore.recordMinimalDailyEval(context, aiId, todayStr, System.currentTimeMillis());
                }
                if (followUpAtMs > now) {
                    String reviewEpId = "ep_rev_" + aiId + "_" + now;
                    scheduleFollowUpAtWork(context, reviewEpId, aiId, eventId, followUpAtMs);
                    JSONObject revEp = new JSONObject();
                    revEp.put("episodeId", reviewEpId);
                    revEp.put("characterId", aiId);
                    revEp.put("status", "scheduled");
                    revEp.put("startedAt", now);
                    revEp.put("updatedAt", now);
                    revEp.put("triggerSource", triggerType);
                    revEp.put("eventId", eventId);
                    revEp.put("currentIntent", intent);
                    revEp.put("currentTopic", parsed.optString("topic", triggerType));
                    revEp.put("followUpAt", followUpAtMs);
                    revEp.put("followUpReason", followUpReason);
                    revEp.put("expiresAt", followUpAtMs + 24L * 3600_000L);
                    revEp.put("followUpPlan", new JSONArray());
                    episodes.put(revEp);
                    ProactiveBackgroundStore.saveNativeEpisodes(context, episodes);
                }
                String modeLabel = "review_later".equals(action) ? "REVIEW_LATER" : "WAIT";
                String deferReason = "AI决定暂缓并保留复核 (" + modeLabel + ")";
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "DEFERRED", null,
                    deferReason, true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, modeLabel, false,
                    deferReason, "SKIPPED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, deferReason);
                return;
            }

            // action == "send"
            JSONArray messages = parsed.optJSONArray("messages");
            if (messages == null || messages.length() == 0) {
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "DEFERRED", null,
                    "AI返回空消息数组，已跳过发送", true, tokenUsed, requestId, null, null, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "WAIT", false,
                    "AI返回空消息数组", "SKIPPED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                ProactiveBackgroundStore.recordInspectionMeta(context, "AI返回空消息数组，已跳过发送");
                return;
            }

            // Post-API / Pre-dispatch safety guard: respect ONLY USER_MANUAL / USER_EXPLICIT pauses mid-flight (never AI_INFERRED!)
            long postNow = System.currentTimeMillis();
            JSONObject latestSnap = ProactiveBackgroundStore.loadStateSnapshot(context);
            String postBlockReason = null;
            if (latestSnap != null) {
                JSONObject latestSettings = latestSnap.optJSONObject("settings");
                JSONObject postPause = ProactiveBackgroundStore.getEffectivePauseForCharacter(context, aiId, postNow);
                String postPauseSrc = postPause != null ? postPause.optString("source", "") : "";
                boolean isUserPauseMidFlight = postPause != null
                    && postPause.optLong("pausedUntil", 0L) > postNow
                    && (ProactiveBackgroundStore.PAUSE_SOURCE_USER_MANUAL.equals(postPauseSrc)
                        || ProactiveBackgroundStore.PAUSE_SOURCE_USER_EXPLICIT.equals(postPauseSrc));
                if (latestSettings != null && !latestSettings.optBoolean("enabled", true)) {
                    postBlockReason = "主动消息总开关在请求期间被关闭";
                } else if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context) || isDndTodayActive(latestSnap, postNow)) {
                    postBlockReason = "用户在请求期间开启了【今天别打扰我】";
                } else if (isUserPauseMidFlight) {
                    postBlockReason = "用户在请求期间手动/明确设置了免打扰";
                } else if (containsString(latestSnap.optJSONArray("offlineAiIds"), aiId)) {
                    postBlockReason = "角色在请求期间进入线下模式";
                } else if (latestSettings != null && isInQuietHours(latestSettings.optJSONObject("quietHours"), postNow)
                    && (!"high".equals(priority) || !latestSettings.optBoolean("allowHighPriorityBypassQuiet", true))) {
                    postBlockReason = "已进入夜间安静时段";
                }
            }
            if (postBlockReason != null) {
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "GENERATED_BUT_BLOCKED",
                    postBlockReason, "API已生成，但用户状态在请求期间发生变化，因此停止发送：" + postBlockReason,
                    true, tokenUsed, requestId, null, null, postNow);
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "BLOCKED", false,
                    postBlockReason, "BLOCKED", evalSource, triggerType, eventId, requestId, postNow);
                ProactiveBackgroundStore.recordInspectionMeta(context, "已生成但拦截: " + postBlockReason);
                return;
            }

            String episodeId = "ep_bg_" + aiId + "_" + now;
            JSONArray sentMsgIds = new JSONArray();
            boolean notifyEnabled = settings.optBoolean("systemNotificationsEnabled", true);
            int deliveredCount = 0;
            int notifyAttemptCount = 0;
            int notifyOkCount = 0;

            // Fix #06: Honor per-character replySettings.replyMode ("whole" vs "split") on Android native exits!
            JSONObject replySettings = selectedChar.optJSONObject("replySettings");
            String replyMode = replySettings != null ? replySettings.optString("replyMode", "split") : "split";
            JSONArray finalBubbles = new JSONArray();
            if ("whole".equalsIgnoreCase(replyMode)) {
                StringBuilder joined = new StringBuilder();
                for (int i = 0; i < messages.length() && i < 3; i++) {
                    String part = messages.optString(i, "").trim();
                    if (part.isEmpty() || looksLikeRawJsonLeak(part)) continue;
                    if (joined.length() > 0) joined.append("\n");
                    joined.append(part);
                }
                if (joined.length() > 0) {
                    finalBubbles.put(joined.toString());
                }
            } else {
                for (int i = 0; i < messages.length() && finalBubbles.length() < 3; i++) {
                    String part = messages.optString(i, "").trim();
                    if (part.isEmpty() || looksLikeRawJsonLeak(part)) continue;
                    finalBubbles.put(part);
                }
            }

            for (int i = 0; i < finalBubbles.length(); i++) {
                String text = finalBubbles.optString(i, "").trim();
                if (text.isEmpty() || looksLikeRawJsonLeak(text)) continue;

                String messageId = "msg_proactive_" + episodeId + "_init_" + i;
                long msgTs = now + i * 250L;
                JSONObject msgObj = buildInboxMessage(
                    messageId,
                    aiId,
                    text,
                    msgTs,
                    episodeId,
                    "initial",
                    triggerType,
                    eventId,
                    intent,
                    i,
                    finalBubbles.length()
                );

                // Persist to native inbox FIRST -> then post Android notification!
                if (SceneSession.currentAllows(context,"allowProactiveMessage") && SceneSession.roleAllows(context,aiId,"proactive_chat") && ProactiveBackgroundStore.enqueuePendingInboxMessage(context, msgObj)) {
                    deliveredCount++;
                    sentMsgIds.put(messageId);
                    if (notifyEnabled) {
                        if (SceneSession.currentAllows(context,"allowNotification") && SceneSession.roleAllows(context,aiId,"system_notification")) {
                            notifyAttemptCount++;
                            boolean posted = AndroidPermissionBridge.postBackgroundAiNotification(
                                context,
                                aiId,
                                charName,
                                text,
                                msgTs,
                                messageId
                            );
                            if (posted) notifyOkCount++;
                        }
                    }
                }
            }

            if (deliveredCount == 0) {
                upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                    triggerReason, "主动发起聊天 (" + triggerType + ")", "SEND_FAILED", null,
                    "后台消息入队失败或消息内容无效", true, tokenUsed, requestId, null, episodeId, System.currentTimeMillis());
                recordBgEvaluation(context, aiId, charName, selectedContextTypes, "FAILED", false,
                    "后台消息入队失败或内容无效", "FAILED", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());
                return;
            }

            // Clear AI_INFERRED sleep pause on "clear_and_send" ONLY after message is safely saved!
            if (wasSleepReeval && "clear_and_send".equals(sleepPauseDecision)) {
                ProactiveBackgroundStore.clearCharacterAiInferredPause(context, aiId, "ai_sleep_reeval_clear_and_send:" + triggerType);
            }
            // Module 06: Apply AI_INFERRED pause AFTER message is safely saved!
            if (pauseMins > 0) {
                ProactiveBackgroundStore.updateNativePausedUntil(
                    context,
                    System.currentTimeMillis() + pauseMins * 60_000L,
                    "AI主动设置临时免打扰 (" + pauseMins + "分钟)",
                    aiId,
                    "ai_inferred"
                );
            }
            ProactiveBackgroundStore.setLastSelectedAiId(context, aiId);
            // Update topic feedback in native store (1 unreplied keeps uncertainty; >=2 lowers only that topic)
            ProactiveBackgroundStore.updateNativeOngoingTopic(
                context, aiId, parsed.optString("topic", ""), "prompted", System.currentTimeMillis()
            );
            if (selectedDormancyCode == 1) {
                ProactiveBackgroundStore.recordMinimalDailyEval(context, aiId, todayStr, System.currentTimeMillis());
            }

            // Correlate delivered messageIds onto ApiLog + record final SENT AiActivityLog with shared eventId/requestId/episodeId/tokenUsed
            ProactiveBackgroundStore.attachMessageIdsToApiLog(context, requestId, sentMsgIds);
            upsertActivityLog(context, eventId, aiId, charName, triggerType, "ANDROID_BACKGROUND",
                triggerReason, "后台主动发送消息 (" + deliveredCount + "条 · 通知成功 " + notifyOkCount + "/" + notifyAttemptCount + ")",
                "SENT", null, null,
                true, tokenUsed, requestId, sentMsgIds, episodeId, System.currentTimeMillis());
            String evalDecision = ("life_event_followup".equals(triggerType)
                || "important_event".equals(triggerType)
                || "device_life_event".equals(triggerType)
                || "weather_alert".equals(triggerType))
                ? "TRIGGER_CARE"
                : "TRIGGER_MESSAGE";
            recordBgEvaluation(context, aiId, charName, selectedContextTypes, evalDecision, true,
                null, "SUCCESS", evalSource, triggerType, eventId, requestId, System.currentTimeMillis());

            // Mark eventId handled and increment daily EPISODE count by 1 (not by bubble count!)
            ProactiveBackgroundStore.markEventIdHandled(context, eventId);
            JSONObject charRuntime = getOrInitCharRuntime(charStates, aiId, todayStr);
            charRuntime.put("lastProactiveMsgAt", now);
            charRuntime.put("lastUnrepliedProactiveAt", now);
            charRuntime.put("lastConversationAt", now);
            charRuntime.put("dailyProactiveCount", charRuntime.optInt("dailyProactiveCount", 0) + 1);
            JSONArray handledArr = charRuntime.optJSONArray("handledEventIds");
            if (handledArr == null) handledArr = new JSONArray();
            handledArr.put(eventId);
            charRuntime.put("handledEventIds", handledArr);
            charStates.put(aiId, charRuntime);
            runtime.put("characterStates", charStates);
            runtime.put("lastGlobalCheckAt", now);
            ProactiveBackgroundStore.saveNativeRuntime(context, runtime);

            // Fix #07: Never persist pre-generated followUpPlan message bodies!
            // Only schedule metadata re-evaluation via followUpAt / nextCheckAt so due time re-evaluates fresh context.
            boolean followUpEnabled = settings.optBoolean("followUpEnabled", true);
            boolean hasReeval = followUpEnabled && followUpAtMs > now;
            JSONObject newEp = new JSONObject();
            newEp.put("episodeId", episodeId);
            newEp.put("characterId", aiId);
            newEp.put("status", hasReeval ? "waiting_for_user" : "completed");
            newEp.put("startedAt", now);
            newEp.put("updatedAt", now);
            newEp.put("triggerSource", triggerType);
            newEp.put("eventId", eventId);
            newEp.put("currentIntent", intent);
            newEp.put("currentTopic", parsed.optString("topic", triggerType));
            newEp.put("inferredUserState", parsed.optString("inferredUserState", ""));
            newEp.put("baseMessageIds", new JSONArray());
            newEp.put("proactiveMessageIds", sentMsgIds);
            newEp.put("rejectedAttempts", new JSONArray());
            newEp.put("attemptCount", 1);
            newEp.put("sentCount", 1);
            newEp.put("pauseProactiveMinutes", pauseMins);
            newEp.put("followUpPlan", new JSONArray());

            if (hasReeval) {
                newEp.put("followUpAt", followUpAtMs);
                newEp.put("nextCheckAt", followUpAtMs);
                newEp.put("followUpReason", followUpReason);
                newEp.put("expiresAt", followUpAtMs + 24L * 3600_000L);
                scheduleFollowUpAtWork(context, episodeId, aiId, eventId, followUpAtMs);
            }

            episodes.put(newEp);
            ProactiveBackgroundStore.saveNativeEpisodes(context, episodes);

            ProactiveBackgroundStore.recordInspectionMeta(
                context,
                "后台巡检触发(" + sourceReason + "): 已送达 " + deliveredCount + " 条消息（通知成功 " + notifyOkCount + "/" + notifyAttemptCount + "）"
            );
        } catch (Throwable t) {
            Log.w(TAG, "runBackgroundInspection error: " + t.getClass().getSimpleName());
        } finally {
            ProactiveBackgroundStore.releaseExecutionLock(context);
        }
    }

    private static List<JSONObject> collectRealLocalCandidates(
        Context context,
        JSONObject settings,
        JSONObject perAiConfig,
        String aiId,
        JSONObject charRuntime,
        JSONArray quietTopics,
        JSONArray lifeEvents,
        JSONObject weatherSnapshot,
        JSONObject deviceLifeState,
        JSONObject activePauseForChar,
        String explicitEventId,
        String todayStr,
        long now,
        boolean contextCareAllowed,
        boolean batteryAllowed,
        boolean appAwarenessAllowed,
        int dormancyCode
    ) {
        List<JSONObject> out = new ArrayList<>();
        try {
            long lastUserMsgAt = charRuntime.optLong("lastUserMsgAt", 0L);
            long inactivityGapMs = lastUserMsgAt > 0L ? Math.max(0L, now - lastUserMsgAt) : 0L;

            // 0. Real device life-state signals (event-driven, zero polling, NEVER fake unlocked: true)
            if (appAwarenessAllowed && deviceLifeState != null) {
                boolean hasUnlocked = deviceLifeState.has("unlocked") && deviceLifeState.optBoolean("unlocked", false);
                boolean appDetailAllowed = deviceLifeState.optBoolean("appDetailAllowed", false);
                long activeMins = deviceLifeState.optLong("continuousActiveMinutes", 0L);
                long activeStart = deviceLifeState.optLong("activeSessionStartedAt", 0L);
                long curAppMins = appDetailAllowed ? deviceLifeState.optLong("currentAppDurationMinutes", 0L) : 0L;
                String curAppName = appDetailAllowed ? deviceLifeState.optString("currentAppName", "未知") : "未知";
                String dataSource = deviceLifeState.optString("dataSource", "unknown");
                String curCat = appDetailAllowed ? deviceLifeState.optString("currentAppCategory", "none") : "none";
                String prevCat = appDetailAllowed ? deviceLifeState.optString("previousAppCategory", "none") : "none";
                int prevMins = appDetailAllowed ? deviceLifeState.optInt("previousSessionMinutes", 0) : 0;
                long lastLockAt = deviceLifeState.optLong("lastLockAt", 0L);
                long lastUnlockAt = deviceLifeState.optLong("lastUnlockAt", 0L);

                // 0a. AI_INFERRED sleep pause dynamic re-eval (Fix #04: count active minutes ONLY AFTER pause createdAt!)
                if (hasUnlocked && activePauseForChar != null
                    && activePauseForChar.optLong("pausedUntil", 0L) > now
                    && ProactiveBackgroundStore.PAUSE_SOURCE_AI_INFERRED.equals(activePauseForChar.optString("source", ""))
                    && activePauseForChar.optBoolean("allowDynamicReeval", true)) {
                    String pauseR = activePauseForChar.optString("reason", "");
                    long pauseCreatedAt = activePauseForChar.optLong("createdAt", 0L);
                    long baselineMs = Math.max(activeStart > 0L ? activeStart : lastUnlockAt, pauseCreatedAt);
                    long activeSincePauseMins = (baselineMs > 0L && now > baselineMs) ? (now - baselineMs) / 60_000L : 0L;
                    if (activeSincePauseMins >= 45L && (pauseR.contains("睡") || pauseR.contains("晚安") || pauseR.contains("休息") || pauseR.toLowerCase(Locale.US).contains("sleep"))) {
                        JSONObject evt = new JSONObject();
                        evt.put("triggerType", "life_signal");
                        evt.put("priority", "high");
                        evt.put("rankScore", 380);
                        evt.put("shouldReevalAiSleepPause", true);
                        evt.put("inactivityGapMs", inactivityGapMs);
                        evt.put("eventId", "life_sleep_reeval_" + aiId + "_" + (now / 3600_000L));
                        evt.put("summary", "此前推测用户已休息，但真实检测到此后手机仍解锁活跃约 " + activeSincePauseMins + " 分钟（数据来源：" + dataSource + "），需重新评估是否保留/缩短/解除休息免打扰");
                        out.add(evt);
                    }
                }

                // 0b. Possible morning wake-up (overnight lock >= 5h + morning window + unlocked + active >= 5m)
                Calendar wakeCal = Calendar.getInstance();
                wakeCal.setTimeInMillis(now);
                int minsOfDay = wakeCal.get(Calendar.HOUR_OF_DAY) * 60 + wakeCal.get(Calendar.MINUTE);
                boolean isMorning = minsOfDay >= 5 * 60 + 30 && minsOfDay <= 11 * 60 + 30;
                long lockDurMs = (lastLockAt > 0L && lastUnlockAt > lastLockAt) ? (lastUnlockAt - lastLockAt) : 0L;
                if (isMorning && hasUnlocked && lockDurMs >= 5L * 3600_000L && activeMins >= 5L) {
                    JSONObject evt = new JSONObject();
                    evt.put("triggerType", "life_signal");
                    evt.put("priority", "high");
                    evt.put("rankScore", 340);
                    evt.put("shouldReevalAiSleepPause", true);
                    evt.put("inactivityGapMs", inactivityGapMs);
                    evt.put("eventId", "life_wakeup_" + aiId + "_" + todayStr);
                    evt.put("summary", "夜间锁屏约 " + Math.round(lockDurMs / 3600_000.0) + " 小时后早晨解锁并持续活跃 " + activeMins + " 分钟，可能已起床");
                    out.add(evt);
                }

                // 0c. Game / video ended after >= 20m session (only when app detail sensing is permitted)
                if (appDetailAllowed && ("game".equals(prevCat) || "video".equals(prevCat)) && prevMins >= 20 && !prevCat.equals(curCat)) {
                    JSONObject evt = new JSONObject();
                    evt.put("triggerType", "life_signal");
                    evt.put("priority", "medium");
                    evt.put("rankScore", 250);
                    evt.put("inactivityGapMs", inactivityGapMs);
                    evt.put("eventId", "life_leisure_end_" + aiId + "_" + (now / (30L * 60_000L)));
                    evt.put("summary", "用户刚结束约 " + prevMins + " 分钟的" + ("game".equals(prevCat) ? "游戏" : "影音娱乐") + "使用");
                    out.add(evt);
                }

                // 0d. Task 7: App usage opportunity milestones (15m sense / 30m chat / 45m care / 60m high care / 90m+ re-eval)
                if (appDetailAllowed && hasUnlocked && !"none".equals(curCat) && curAppMins >= 15L) {
                    int tier = curAppMins >= 90L ? 90 : (curAppMins >= 60L ? 60 : (curAppMins >= 45L ? 45 : (curAppMins >= 30L ? 30 : 15)));
                    if (tier >= 30) {
                        String catLabel = "game".equals(curCat) ? "游戏" : ("video".equals(curCat) ? "视频/短视频" : ("social".equals(curCat) ? "社交/图文应用" : ("work".equals(curCat) ? "办公应用" : "应用")));
                        String appDisplay = (!"未知".equals(curAppName) && !curAppName.isEmpty()) ? curAppName : catLabel;
                        String tierIntent = tier >= 90 ? "长时间持续使用，结合反馈重新评估是否轻声关怀"
                            : (tier >= 60 ? "较高优先级关怀"
                            : (tier >= 45 ? "考虑主动关心" : "可考虑自然闲聊"));
                        String tierPriority = tier >= 60 ? "high" : (tier >= 45 ? "medium" : "low");
                        int tierRank = tier >= 90 ? 290 : (tier >= 60 ? 280 : (tier >= 45 ? 245 : 195));
                        JSONObject evt = new JSONObject();
                        evt.put("triggerType", "life_signal");
                        evt.put("priority", tierPriority);
                        evt.put("rankScore", tierRank);
                        evt.put("appUsageMilestone", tier);
                        evt.put("appName", appDisplay);
                        evt.put("continuousDurationMinutes", curAppMins);
                        evt.put("dataSource", dataSource);
                        evt.put("inactivityGapMs", inactivityGapMs);
                        evt.put("eventId", "life_app_m" + tier + "_" + curCat + "_" + aiId + "_" + (now / (60L * 60_000L)));
                        evt.put("summary", "检测到用户已持续使用「" + appDisplay + "」（" + catLabel + "）约 " + curAppMins + " 分钟（数据来源：" + dataSource + "，档位：" + tier + "分钟/" + tierIntent + "）");
                        out.add(evt);
                    }
                }
            }

            // 1. Weather alert snapshot
            JSONObject weatherCfg = settings.optJSONObject("weather");
            if (weatherCfg != null && weatherCfg.optBoolean("enabled", false) && weatherSnapshot != null) {
                JSONArray alerts = weatherSnapshot.optJSONArray("alerts");
                if (alerts != null && alerts.length() > 0 && weatherCfg.optBoolean("severeWeather", true)) {
                    JSONObject alert = alerts.optJSONObject(0);
                    String title = alert != null ? alert.optString("title", "极端天气预警") : "极端天气预警";
                    String eventId = "weather_alert_" + todayStr + "_" + title;
                    JSONObject evt = new JSONObject();
                    evt.put("triggerType", "weather_alert");
                    evt.put("priority", "high");
                    evt.put("rankScore", 360);
                    evt.put("inactivityGapMs", inactivityGapMs);
                    evt.put("eventId", eventId);
                    evt.put("summary", title + "：" + (alert != null ? alert.optString("description", "") : ""));
                    out.add(evt);
                }
            }

            // 2. Pending life events due (collect ALL due valid events, strictly gated by context_care)
            JSONObject lifeCfg = settings.optJSONObject("lifeState");
            if (contextCareAllowed
                && (lifeCfg == null || (lifeCfg.optBoolean("enabled", true) && lifeCfg.optBoolean("allowProactiveFollowup", true)))
                && lifeEvents != null) {
                for (int i = 0; i < lifeEvents.length(); i++) {
                    JSONObject le = lifeEvents.optJSONObject(i);
                    if (le == null || quietMatch(quietTopics, le.optString("title") + " " + le.optString("summary"))) continue;
                    String st = le.optString("status", "");
                    if (!"pending".equals(st) && !"ongoing".equals(st) && !"waiting".equals(st)) continue;
                    if (le.optInt("followUpCount", 0) >= 5) continue;
                    JSONArray allowedChars = le.optJSONArray("allowedCharacterIds");
                    if (allowedChars != null && allowedChars.length() > 0 && !containsString(allowedChars, aiId)) {
                        continue;
                    }
                    long due = le.optLong("nextFollowUpAt", le.optLong("createdAt", now) + 4 * 3600_000L);
                    if (now >= due) {
                        String leId = le.optString("id", "le_" + i);
                        String eventId = "life_evt_follow_" + leId + "_" + todayStr + "_" + aiId;
                        if (explicitEventId != null && !explicitEventId.isEmpty() && !explicitEventId.equals(eventId)) {
                            continue;
                        }
                        int imp = le.optInt("importance", 3);
                        JSONObject evt = new JSONObject();
                        evt.put("triggerType", "life_event_followup");
                        evt.put("priority", imp >= 4 ? "high" : "medium");
                        evt.put("rankScore", imp >= 4 ? 350 : 210);
                        evt.put("inactivityGapMs", inactivityGapMs);
                        evt.put("eventId", eventId);
                        evt.put("summary", le.optString("title", "近期关注事项") + " " + le.optString("summary", ""));
                        out.add(evt);
                    }
                }
            }

            // 3. Important custom events due (strictly gated by context_care)
            JSONObject impCfg = settings.optJSONObject("importantEvents");
            if (contextCareAllowed && impCfg != null && impCfg.optBoolean("enabled", true)) {
                JSONArray customEvents = impCfg.optJSONArray("customEvents");
                if (customEvents != null) {
                    for (int i = 0; i < customEvents.length(); i++) {
                        JSONObject ce = customEvents.optJSONObject(i);
                        if (ce == null) continue;
                        String dateStr = ce.optString("date", "");
                        int remindBefore = ce.optInt("remindBeforeDays", 1);
                        int daysRem = calcDaysDiff(todayStr, dateStr);
                        if (daysRem >= 0 && daysRem <= remindBefore) {
                            String eventId = "important_evt_" + ce.optString("id", String.valueOf(i)) + "_" + todayStr;
                            JSONObject evt = new JSONObject();
                            evt.put("triggerType", "important_event");
                            evt.put("priority", "medium");
                            evt.put("rankScore", 240);
                            evt.put("inactivityGapMs", inactivityGapMs);
                            evt.put("eventId", eventId);
                            evt.put("summary", "重要日程：" + ce.optString("title", "重要事项") + " (" + dateStr + ")");
                            out.add(evt);
                        }
                    }
                }
            }

            // 4. Inactivity timeout (default 3h; no 2× unreplied doubling)
            JSONObject inactCfg = settings.optJSONObject("inactivity");
            if (inactCfg != null && inactCfg.optBoolean("enabled", true) && lastUserMsgAt > 0L) {
                int thresholdHours = (perAiConfig != null && perAiConfig.optInt("inactivityHours", 0) > 0)
                    ? perAiConfig.optInt("inactivityHours", 3)
                    : inactCfg.optInt("hours", 3);
                double hoursInactive = (now - lastUserMsgAt) / 3600_000.0;
                if (hoursInactive >= thresholdHours) {
                    long lastProactiveAt = charRuntime.optLong("lastProactiveMsgAt", 0L);
                    double minCooldownHours = Math.max(0.75, settings.optInt("minCooldownMinutes", 45) / 60.0);
                    double hoursSinceProactive = (now - lastProactiveAt) / 3600_000.0;
                    if (hoursSinceProactive >= minCooldownHours) {
                        String eventId = "inactivity_" + aiId + "_" + (now / (3 * 3600_000L));
                        JSONObject evt = new JSONObject();
                        evt.put("triggerType", "inactivity_timeout");
                        evt.put("priority", "low");
                        evt.put("rankScore", 180);
                        evt.put("inactivityGapMs", inactivityGapMs);
                        evt.put("eventId", eventId);
                        evt.put("summary", "距离上次真实聊天已过去约 " + Math.max(1, (int) Math.floor(hoursInactive)) + " 小时");
                        out.add(evt);
                    }
                }
            }

            // 5. Real device low battery via Android BatteryManager (gated by battery_network)
            JSONObject devCfg = settings.optJSONObject("deviceEvents");
            if (batteryAllowed && devCfg != null && devCfg.optBoolean("enabled", true) && devCfg.optBoolean("lowBattery", true)) {
                Intent batteryStatus = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
                if (batteryStatus != null) {
                    int level = batteryStatus.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                    int scale = batteryStatus.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                    int status = batteryStatus.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                    boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                        || status == BatteryManager.BATTERY_STATUS_FULL;
                    int pct = (level >= 0 && scale > 0) ? (level * 100 / scale) : 100;
                    if (pct <= 15 && !charging) {
                        String eventId = "device_battery_" + todayStr + "_" + aiId;
                        JSONObject evt = new JSONObject();
                        evt.put("triggerType", "device_life_event");
                        evt.put("priority", "low");
                        evt.put("rankScore", 190);
                        evt.put("inactivityGapMs", inactivityGapMs);
                        evt.put("eventId", eventId);
                        evt.put("summary", "手机真实电量低至 " + pct + "% 且未在充电");
                        out.add(evt);
                    }
                }
            }

            // 6. Time greetings (only if user has prior conversation context & didn't chat in last 30m)
            JSONObject greetCfg = settings.optJSONObject("greetings");
            if (greetCfg != null && greetCfg.optBoolean("enabled", true) && lastUserMsgAt > 0L) {
                Calendar cal = Calendar.getInstance();
                cal.setTimeInMillis(now);
                int hour = cal.get(Calendar.HOUR_OF_DAY);
                int min = cal.get(Calendar.MINUTE);
                String greetType = null;
                if (greetCfg.optBoolean("morning", true) && hour >= 6 && hour < 9) {
                    greetType = "morning";
                } else if (greetCfg.optBoolean("noon", true) && ((hour == 11 && min >= 30) || hour == 12 || (hour == 13 && min <= 30))) {
                    greetType = "noon";
                } else if (greetCfg.optBoolean("night", true) && (hour == 21 || hour == 22 || (hour == 23 && min <= 30))) {
                    greetType = "night";
                }
                long lastConv = charRuntime.optLong("lastConversationAt", 0L);
                if (greetType != null && (now - lastConv) >= 30 * 60_000L) {
                    String eventId = "greeting_" + greetType + "_" + todayStr + "_" + aiId;
                    JSONObject evt = new JSONObject();
                    evt.put("triggerType", "greeting");
                    evt.put("priority", "low");
                    evt.put("rankScore", 170);
                    evt.put("inactivityGapMs", inactivityGapMs);
                    evt.put("eventId", eventId);
                    evt.put("summary", "当前处于 " + greetType + " 问候时段");
                    out.add(evt);
                }
            }

            // 7. Autonomous free chat fallback (always collected for active roles so blocked/absent topics never prevent autonomous chat)
            JSONObject autoCfg = settings.optJSONObject("autonomousChat");
            boolean autoEnabled = autoCfg == null || autoCfg.optBoolean("enabled", true);
            if (autoEnabled && dormancyCode == 3 && lastUserMsgAt > 0L) {
                long cooldownMs = Math.max(45L, settings.optLong("minCooldownMinutes", 45L)) * 60_000L;
                long sinceLastProactive = now - charRuntime.optLong("lastProactiveMsgAt", 0L);
                long sinceLastConv = now - charRuntime.optLong("lastConversationAt", 0L);
                if (sinceLastProactive >= cooldownMs && sinceLastConv >= cooldownMs) {
                    String eventId = "autonomous_" + aiId + "_" + (now / (2 * 3600_000L));
                    JSONObject evt = new JSONObject();
                    evt.put("triggerType", "autonomous_chat");
                    evt.put("priority", "low");
                    evt.put("rankScore", 150);
                    evt.put("inactivityGapMs", inactivityGapMs);
                    evt.put("eventId", eventId);
                    evt.put("summary", "自由主动聊天（距上次互动约 " + Math.max(1, (int) Math.floor(sinceLastConv / 3600_000.0)) + " 小时）");
                    out.add(evt);
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "collectRealLocalCandidates error: " + t.getClass().getSimpleName());
        }
        return out;
    }

    private static boolean ordinaryChat(String trigger) {
        return "inactivity_timeout".equals(trigger) || "greeting".equals(trigger)
            || "autonomous_chat".equals(trigger) || "life_signal".equals(trigger)
            || "device_life_event".equals(trigger);
    }

    private static boolean quietMatch(JSONArray terms,String text) {
        if (terms==null) return false;
        String lower=text.toLowerCase(Locale.ROOT);
        for(int i=0;i<terms.length();i++) {
            String term=terms.optString(i,"").trim();
            if(term.length()>=2 && lower.contains(term.toLowerCase(Locale.ROOT))) return true;
        }
        return false;
    }

    private static String buildStructuredPrompt(
        JSONObject snapshot,
        JSONObject character,
        JSONObject triggerEvent,
        long now,
        boolean screenViewAllowed,
        String screenViewPerm
    ) {
        StringBuilder sb = new StringBuilder();
        String aiId = character.optString("id", "");
        String charName = character.optString("name", "AI好友");
        String userName = snapshot.optString("userName", "用户");
        String timeStr = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.CHINA).format(new Date(now));

        JSONObject aiContextCarePermissions = snapshot.optJSONObject("aiContextCarePermissions");
        boolean contextCareAllowed = aiContextCarePermissions != null
            && aiContextCarePermissions.has(aiId)
            && !"DENY".equalsIgnoreCase(aiContextCarePermissions.optString(aiId, "DENY"));

        String personaText = character.optString("persona", "");
        String personalityText = character.optString("personality", "自然亲切");
        String rel = character.optString("relationship", "");
        String identityMode = character.optString("identityMode", "");
        if (identityMode.isEmpty()) {
            identityMode = personaText.trim().isEmpty() ? "native_ai" : "roleplay";
        }
        if ("native_ai".equals(identityMode)) {
            sb.append("你正在以真实 AI 的身份通过微信向用户发起主动对话或关心（原生AI模式）。\n");
            sb.append("你的名字：").append(charName).append("\n");
            if (!rel.isEmpty()) sb.append("与用户的关系：").append(rel).append("\n");
            if (!personaText.trim().isEmpty()) sb.append("个性化设定参考（在不违背真实AI原则的前提下保留）：").append(personaText).append("\n");
            sb.append("性格口吻：").append(personalityText).append("\n");
            sb.append("原生AI原则：保持温暖自然有个性，不要变成冷冰冰的客服；不要假装真人或编造物理位置/肉体/线下活动，除非明确要求不要加身体动作描写；严格区分事实、记忆、推断与想象。\n");
        } else {
            sb.append("你正在扮演微信好友【").append(charName).append("】。\n");
            sb.append("人设：").append(personaText).append("\n");
            sb.append("性格口吻：").append(personalityText).append("\n");
            if (!rel.isEmpty()) sb.append("与用户关系：").append(rel).append("\n");
        }
        if (contextCareAllowed && !ordinaryChat(triggerEvent.optString("triggerType"))) {
            JSONArray memories = character.optJSONArray("memories");
            if (memories != null && memories.length() > 0) {
                StringBuilder memSb = new StringBuilder();
                for (int i = 0; i < memories.length(); i++) {
                    String m = memories.optString(i, "").trim();
                    if (!m.isEmpty()) {
                        if (memSb.length() > 0) memSb.append("；");
                        memSb.append(m);
                    }
                }
                if (memSb.length() > 0) {
                    sb.append("长期记忆：").append(memSb).append("\n");
                }
            }
            String vaultSummary = character.optString("vaultSummary", "").trim();
            if (!vaultSummary.isEmpty()) {
                sb.append("专属记忆库摘要：").append(vaultSummary).append("\n");
            }
            JSONArray ongoingTopics = character.optJSONArray("ongoingTopics");
            if (ongoingTopics != null && ongoingTopics.length() > 0) {
                sb.append("当前持续话题：\n");
                for (int i = 0; i < ongoingTopics.length(); i++) {
                    JSONObject tp = ongoingTopics.optJSONObject(i);
                    if (tp == null) continue;
                    String tTitle = tp.optString("title", "").trim();
                    if (tTitle.isEmpty()) continue;
                    String tLabel = tp.optString("categoryLabel", "普通");
                    sb.append("- [").append(tLabel).append(" · ").append(tp.optString("status", "active"))
                        .append(" · 未回").append(tp.optInt("unrepliedCount", 0)).append("次] ")
                        .append(tTitle)
                        .append("：").append(tp.optString("summary", "")).append("\n");
                }
            }
            JSONObject recallObj = character.optJSONObject("_onDemandRecall");
            if (recallObj != null && recallObj.optInt("hitCount", 0) > 0) {
                JSONArray hits = recallObj.optJSONArray("results");
                if (hits != null && hits.length() > 0) {
                    sb.append("按需本地检索命中的相关历史片段（共检索 ").append(recallObj.optInt("searchedCount", 0))
                        .append(" 条，命中 ").append(hits.length()).append(" 条）：\n");
                    for (int h = 0; h < hits.length(); h++) {
                        JSONObject hit = hits.optJSONObject(h);
                        if (hit == null) continue;
                        String src = hit.optString("source", "chat_history");
                        boolean isAiGen = hit.optBoolean("isAiGenerated", false);
                        sb.append("- [来源:").append(src).append(isAiGen ? " · AI历史生成非共同经历证明" : "").append("] ")
                            .append(hit.optString("text", "")).append("\n");
                    }
                }
            }
        } else {
            sb.append("本轮不使用长期记忆，以最近对话为准。\n");
        }
        sb.append("用户昵称：").append(userName).append("\n");
        JSONObject timeCfg = character.optJSONObject("timeConfig");
        String timeMode = timeCfg != null ? timeCfg.optString("timeMode", "realtime") : "realtime";
        SimpleDateFormat fullFmt = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA);
        String formattedCurrentDateTime = "时间未知";
        if ("disabled".equals(timeMode)) {
            sb.append("时间感知：已关闭（不要引用现实时间、具体钟点或早晚时段进行问候）\n");
            formattedCurrentDateTime = "未启用现实时间显示";
        } else if ("custom".equals(timeMode)) {
            long baseVMs = timeCfg.optLong("virtualDateTimeMs", 0L);
            if (baseVMs > 0L) {
                long anchorRealMs = timeCfg.optLong("virtualAnchorRealMs", now);
                boolean autoFlow = timeCfg.optBoolean("autoFlow", true);
                boolean pausedFlow = timeCfg.optBoolean("paused", false);
                double flowRate = timeCfg.optDouble("flowRate", 1.0);
                if (flowRate <= 0 || Double.isNaN(flowRate) || Double.isInfinite(flowRate)) flowRate = 1.0;
                flowRate = Math.min(1440.0, Math.max(0.01, flowRate));
                long effVirtualMs = (!autoFlow || pausedFlow)
                    ? baseVMs
                    : Math.round(baseVMs + Math.max(0L, now - anchorRealMs) * flowRate);
                formattedCurrentDateTime = fullFmt.format(new Date(effVirtualMs));
                sb.append("角色独立虚拟时间：").append(formattedCurrentDateTime)
                    .append((!autoFlow || pausedFlow) ? "（已暂停流动）" : ("（自动流动 " + flowRate + "x）")).append("\n");
            } else {
                sb.append("角色独立虚拟时间：未设定基准\n");
                formattedCurrentDateTime = "虚拟时间未设定";
            }
        } else {
            formattedCurrentDateTime = fullFmt.format(new Date(now));
            sb.append("当前真实时间（生成时刻）：").append(formattedCurrentDateTime).append("\n");
        }

        // Compute real inactivity gap from latest message timestamp or triggerEvent metadata
        long gapMs = triggerEvent.optLong("inactivityGapMs", 0L);
        JSONArray recentMsgs = character.optJSONArray("recentMessages");
        if (gapMs <= 0L && recentMsgs != null && recentMsgs.length() > 0) {
            long latestMsgTs = 0L;
            for (int ri = recentMsgs.length() - 1; ri >= 0; ri--) {
                JSONObject rm = recentMsgs.optJSONObject(ri);
                if (rm == null) continue;
                long ts = rm.optLong("sentAt", rm.optLong("timestamp", 0L));
                if (ts > latestMsgTs) latestMsgTs = ts;
            }
            if (latestMsgTs > 0L && now > latestMsgTs) {
                gapMs = now - latestMsgTs;
            }
        }
        String gapText = formatGapTextChinese(gapMs);
        sb.append("\n【主动联系专属提示词】:\n");
        sb.append("距离你们上一次交流已经过去了").append(gapText)
            .append("，现在是").append(formattedCurrentDateTime)
            .append("。你们已经有一段时间没有联系了，现在你可以主动找对方聊聊天。首先阅读近期聊天记录，理解最后的话题、情绪及当前生活状态。根据自身身份、性格和双方关系，自然表达想念、关心、好奇、陪伴欲和分享欲。即使没有待办事项，也可以单纯因为想念对方而主动联系。避免客服式回访、任务汇报、机械提醒、重复开场白及无关旧话题。不得虚构现实经历，不强迫用户回复。\n");
        sb.append("【话题优先级顺序】：紧急有效事项 > 近期聊天自然延续 > 当前情绪与生活状态 > 日常关心及自由闲聊 > 有新进展的历史事项。\n\n");

        String safeTriggerSummary = "disabled".equals(timeMode)
            ? triggerEvent.optString("summary", "").replaceAll("\\d{4}-\\d{2}-\\d{2}", "").replaceAll("\\d{1,2}:\\d{2}(:\\d{2})?", "").trim()
            : triggerEvent.optString("summary", "");
        sb.append("本次真实触发事件：[").append(triggerEvent.optString("triggerType", "")).append("] ")
            .append(safeTriggerSummary).append("\n\n");

        JSONObject devState = character.optJSONObject("_deviceLifeState");
        if (devState != null && devState.optBoolean("appDetailAllowed", false)) {
            long curAppMins = devState.optLong("currentAppDurationMinutes", 0L);
            if (curAppMins >= 15L) {
                String curAppName = devState.optString("currentAppName", "未知");
                String dataSrc = devState.optString("dataSource", "unknown");
                sb.append("【当前手机使用状态感知（仅供自然语境参考，请勿生硬报幕）】:\n")
                    .append("用户当前连续使用「").append(curAppName.isEmpty() ? "未知" : curAppName)
                    .append("」约 ").append(curAppMins).append(" 分钟（数据来源：").append(dataSrc).append("）。\n\n");
            }
        }

        sb.append("近期聊天上下文：\n");
        if (recentMsgs != null && recentMsgs.length() > 0) {
            for (int i = 0; i < recentMsgs.length(); i++) {
                JSONObject m = recentMsgs.optJSONObject(i);
                if (m == null) continue;
                String sender = "user".equals(m.optString("sender", "")) ? userName : charName;
                String prefix = "";
                if ("realtime".equals(timeMode)) {
                    long msgTs = m.optLong("sentAt", m.optLong("timestamp", 0L));
                    prefix = msgTs > 0L ? ("[" + fullFmt.format(new Date(msgTs)) + "] ") : "[时间未知] ";
                } else if ("custom".equals(timeMode)) {
                    long vTs = m.optLong("virtualSentAt", 0L);
                    prefix = vTs > 0L ? ("[虚拟时间 " + fullFmt.format(new Date(vTs)) + "] ") : "[虚拟时间未知] ";
                }
                sb.append("- ").append(prefix).append(sender).append(": ").append(m.optString("text", "")).append("\n");
            }
        } else {
            sb.append("(近期暂无更多记录)\n");
        }

        if (screenViewAllowed) {
            sb.append("\n【自主单次看屏工具能力 view_current_screen_once】:\n");
            sb.append("你拥有自主决定查看用户当前手机屏幕画面一次的能力（当前权限：").append(screenViewPerm).append("；执行前系统会展示“").append(charName).append(" 正在偷看你 👀”）。\n");
            sb.append("仅当你结合自己的人设、当前关系与主动发起语境，认为看一眼用户正在看的屏幕再开口会更自然、更有互动感时，可将 action 设为 \"view_screen\"，并填写 viewScreenRequest；严禁在未看到实际画面时臆测屏幕内容。\n");
        }

        boolean isSleepReeval = triggerEvent.optBoolean("shouldReevalAiSleepPause", false);
        sb.append("\n请严格只输出一个合法 JSON 对象（不要输出多余解释或 Markdown 代码块）：\n");
        sb.append("{\n");
        sb.append("  \"action\": ").append(screenViewAllowed ? "\"send\" | \"view_screen\" | \"defer\" | \"skip\" | \"review_later\" | \"cancel\" | \"close\"" : "\"send\" | \"defer\" | \"skip\" | \"review_later\" | \"cancel\" | \"close\"").append(",\n");
        sb.append("  \"messages\": [\"首条自然短消息\"],\n");
        if (screenViewAllowed) {
            sb.append("  \"viewScreenRequest\": { \"reason\": \"为什么要看一眼\", \"intent\": \"想聊什么\", \"reactionStyle\": \"natural\" },\n");
        }
        if (isSleepReeval) {
            sb.append("  \"sleepPauseDecision\": \"keep\" | \"shorten\" | \"clear\" | \"clear_and_send\",\n");
            sb.append("  \"sleepPauseMinutes\": 0,\n");
        }
        sb.append("  \"pauseProactiveMinutes\": 0,\n");
        sb.append("  \"followUpAt\": null,\n");
        sb.append("  \"followUpReason\": \"可选：下次重新评估的主题或原因\",\n");
        sb.append("  \"eventStatus\": \"waiting_for_user\" | \"scheduled\" | \"answered\" | \"completed\" | \"cancelled\",\n");
        sb.append("  \"topicUpdates\": [{ \"title\": \"事项标题\", \"categoryLabel\": \"紧急|重要|普通|暂缓|无需提醒|已结束\", \"status\": \"active|paused|no_remind|completed\", \"reason\": \"判断依据\" }],\n");
        sb.append("  \"intent\": \"本次主动联系意图简述\",\n");
        sb.append("  \"topic\": \"当前话题\"\n");
        sb.append("}\n");
        sb.append("规则：\n");
        sb.append("1. 首句先承接最近一轮双方对话的语气、时间和结尾。若上轮互道晚安，次日可自然问候，不能断言用户刚醒。允许轻松分享或不发送。仅明确到期的约定或紧急事件可优先。历史记忆仅辅助理解，不能据此假定需求仍有效。用户说暂不需要、以后再问、已解决、自己处理或拒绝后，立即在 topicUpdates 中标为“已结束”或“无需提醒”，不再提起该事，不得安排追问，直到用户主动明确重启。不得以追问旧事开场。\n");
        sb.append("2. 若适合发送，action 为 send，messages 填 1~2 条自然微信口语短句；保持自然陪伴感，不要机械汇报；\n");
        sb.append("3. 严禁预生成未来追问消息正文！如需后续跟进，仅填 followUpAt (ISO时间) 与 followUpReason，系统到期后会重新读取最新上下文再评估；\n");
        sb.append("4. defer(WAIT)=暂缓等待；skip(SKIP)=跳过本次机会但保留有效话题；review_later(REVIEW_LATER)=保留话题待下次时机复核；cancel/close(CLOSE)=结束话题。非 send 时 messages 必须为 []；\n");
        if (isSleepReeval) {
            sb.append("5. 本次为休息免打扰复核：请在 sleepPauseDecision 中明确选择 keep(保持原免打扰) / shorten(缩短为sleepPauseMinutes) / clear(解除但不发) / clear_and_send(解除并发送)；\n");
        }
        sb.append("6. 【反幻觉护栏】严禁编造用户没说过的话、没看过的屏幕内容、不存在的天气或断联时长。\n");
        return sb.toString();
    }

    private static String formatGapTextChinese(long gapMs) {
        if (gapMs <= 0L) return "一段时间";
        long mins = Math.max(1L, gapMs / 60_000L);
        if (mins < 60L) return mins + "分钟";
        long hours = mins / 60L;
        long remMins = mins % 60L;
        if (hours < 24L) {
            return remMins >= 5L ? (hours + "小时" + remMins + "分钟") : (hours + "小时");
        }
        long days = hours / 24L;
        long remHours = hours % 24L;
        return remHours > 0L ? (days + "天" + remHours + "小时") : (days + "天");
    }

    private static String buildStage2AfterScreenViewPrompt(
        JSONObject snapshot,
        JSONObject character,
        JSONObject triggerEvent,
        ScreenViewNativeCoordinator.ExecutionResult svRes,
        long now
    ) {
        String base = buildStructuredPrompt(snapshot, character, triggerEvent, now, false, "DENY");
        StringBuilder sb = new StringBuilder(base);
        sb.append("\n\n【刚刚由你本人自主发起的单帧屏幕查看结果（depth=1，本轮禁止再次请求 view_screen）】:\n");
        sb.append("- initiatedByAi: true（这是你自己决定偷偷看一眼用户屏幕的行动，不是用户主动给你发图，也不是第三人视角）\n");
        sb.append("- viewerAiName: ").append(svRes.viewerAiName).append("\n");
        sb.append("- 用户可见系统通知已展示: ").append(svRes.noticeShown ? ("是（" + svRes.noticeText + "）") : "否").append("\n");
        sb.append("- 查看原因/意图: ").append(svRes.reason).append(" / ").append(svRes.intent).append("\n");
        if (svRes.captureSuccess) {
            sb.append("- captureSuccess: true\n");
            sb.append("- 结构化观察结果 JSON：\n");
            try {
                JSONObject obs = new JSONObject();
                obs.put("appName", svRes.appName);
                obs.put("packageName", svRes.packageName);
                obs.put("primaryContent", svRes.primaryContent);
                obs.put("visibleText", svRes.visibleText != null ? svRes.visibleText : new JSONArray());
                obs.put("peopleOrObjects", svRes.peopleOrObjects != null ? svRes.peopleOrObjects : new JSONArray());
                obs.put("obstruction", svRes.obstruction);
                obs.put("ownAppVisible", svRes.ownAppVisible);
                obs.put("systemDialogVisible", svRes.systemDialogVisible);
                obs.put("confidence", svRes.confidence);
                obs.put("uncertainty", svRes.uncertainty != null ? svRes.uncertainty : new JSONArray());
                sb.append(obs.toString()).append("\n");
            } catch (Exception ignored) {
                sb.append("- 画面描述: ").append(svRes.screenDescription).append("\n");
            }
            sb.append("【说话风格与诚实要求】:\n");
            sb.append("1. 用你自己的口吻自然说 1~2 条短句（像真实微信聊天），体现“我刚刚偷看了一眼你的屏幕”，绝不要误说成用户给你发图片。\n");
            sb.append("2. 若 confidence < 0.55、ownAppVisible=true、systemDialogVisible=true 或 obstruction 非 none，只说确实能确认的部分，看不清或被遮挡就直接自然承认（如“刚瞥了一眼没太看清，你那会儿刚好切走了？”）。\n");
            sb.append("3. 严禁输出任何机械/技术词或错误码，包括但不限于：识别无效、截图无效、图像分析失败、CAPTURED_TRANSIENT_UI、置信度不足、工具调用失败、“图片显示……”、“根据识别结果……”、原始 JSON 或英文 errorCode。\n");
        } else {
            sb.append("- captureSuccess: false\n");
            sb.append("- failureReason: ").append(svRes.errorMessage != null && !svRes.errorMessage.isEmpty() ? svRes.errorMessage : svRes.errorCode).append("\n");
            sb.append("【未能看到屏幕时的处理规则】:\n");
            sb.append("本次没有看到用户屏幕（绝不能编造画面内容！）。你可以按自己性格自然关心一句、换回日常话题，或选择 defer。\n");
            sb.append("严禁把内部故障词、JSON 或错误码直接发给用户（禁止出现：识别无效、截图无效、图像分析失败、CAPTURED_TRANSIENT_UI、置信度不足、工具调用失败、NOTICE_PERMISSION_DENIED、ACCESSIBILITY_DISABLED 等）。\n");
        }
        return sb.toString();
    }

    private static final class ApiCallResult {
        boolean success;
        int httpStatus;
        String rawText;
        String provider;
        String model;
        String errorType;
        long durationMs;
        int promptTokens;
        int completionTokens;
        int totalTokens;
        boolean isRealTokens;
        String requestId;
    }

    private static void upsertActivityLog(
        Context context,
        String eventId,
        String aiId,
        String aiName,
        String triggerType,
        String triggerSource,
        String triggerReason,
        String requestedAction,
        String status,
        String blockReason,
        String failureReason,
        boolean apiCallMade,
        int tokenUsed,
        String requestId,
        JSONArray messageIds,
        String episodeId,
        long timestamp
    ) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("id", "act_bg_" + timestamp + "_" + Math.abs((eventId != null ? eventId : aiId).hashCode()));
            if (eventId != null && !eventId.isEmpty()) obj.put("eventId", eventId);
            obj.put("aiId", aiId);
            obj.put("aiName", aiName != null && !aiName.isEmpty() ? aiName : aiId);
            obj.put("eventType", "PROACTIVE_MESSAGE");
            obj.put("triggerType", triggerType != null ? triggerType : "proactive");
            obj.put("triggerSource", triggerSource != null ? triggerSource : "ANDROID_BACKGROUND");
            obj.put("triggerReason", triggerReason != null ? triggerReason : "后台主动消息检查");
            obj.put("trigger", triggerReason != null ? triggerReason : "后台主动消息检查");
            obj.put("requestedAction", requestedAction != null ? requestedAction : "主动发起聊天");
            obj.put("status", status);
            if (blockReason != null && !blockReason.isEmpty()) obj.put("blockReason", blockReason);
            if (failureReason != null && !failureReason.isEmpty()) obj.put("failureReason", failureReason);
            obj.put("apiCallMade", apiCallMade);
            obj.put("tokenUsed", apiCallMade ? Math.max(0, tokenUsed) : 0);
            if (requestId != null && !requestId.isEmpty()) obj.put("requestId", requestId);
            if (episodeId != null && !episodeId.isEmpty()) obj.put("episodeId", episodeId);
            if (messageIds != null && messageIds.length() > 0) {
                obj.put("messageIds", messageIds);
                obj.put("relatedMessageId", messageIds.optString(0, ""));
            }
            obj.put("permissionResult", ("BLOCKED".equals(status) || "GENERATED_BUT_BLOCKED".equals(status)) ? "BLOCKED" : "ALLOW");
            obj.put("executionResult", "SENT".equals(status) ? "SUCCESS"
                : ("API_FAILED".equals(status) || "SEND_FAILED".equals(status)) ? "FAILED"
                : ("BLOCKED".equals(status) || "GENERATED_BUT_BLOCKED".equals(status)) ? "REJECTED"
                : "NOT_ATTEMPTED");
            obj.put("timestamp", timestamp);
            obj.put("createdAt", timestamp);
            obj.put("updatedAt", timestamp);
            ProactiveBackgroundStore.upsertPendingActivityLog(context, obj);
        } catch (Throwable ignored) {
        }
    }

    private static void recordBgEvaluation(
        Context context,
        String aiId,
        String aiName,
        JSONArray contextTypesUsed,
        String decision,
        boolean triggered,
        String skipOrRejectReason,
        String executionResult,
        String source,
        String triggerType,
        String eventId,
        String requestId,
        long evaluatedAt
    ) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("id", "bgeval_native_" + evaluatedAt + "_" + Math.abs((aiId + "_" + (eventId != null ? eventId : decision)).hashCode()));
            obj.put("evaluatedAt", evaluatedAt);
            obj.put("aiId", aiId);
            obj.put("aiName", aiName != null && !aiName.isEmpty() ? aiName : aiId);
            obj.put("contextTypesUsed", contextTypesUsed != null ? contextTypesUsed : new JSONArray());
            obj.put("decision", decision != null ? decision : "SKIP");
            obj.put("triggered", triggered);
            if (skipOrRejectReason != null && !skipOrRejectReason.isEmpty()) {
                obj.put("skipOrRejectReason", skipOrRejectReason);
            }
            obj.put("executionResult", executionResult != null ? executionResult : "SKIPPED");
            obj.put("source", source != null ? source : "workmanager");
            if (triggerType != null && !triggerType.isEmpty()) obj.put("triggerType", triggerType);
            if (eventId != null && !eventId.isEmpty()) obj.put("eventId", eventId);
            if (requestId != null && !requestId.isEmpty()) obj.put("requestId", requestId);
            ProactiveBackgroundStore.enqueuePendingBgEvaluation(context, obj);
        } catch (Throwable ignored) {
        }
    }

    private static String detectWorkOrSleepReason(JSONArray episodes, JSONArray lifeEvents, String aiId, long now) {
        long cutoff = now - 4 * 3600_000L;
        if (episodes != null) {
            for (int i = 0; i < episodes.length(); i++) {
                JSONObject ep = episodes.optJSONObject(i);
                if (ep == null || !aiId.equals(ep.optString("characterId", ""))) continue;
                String st = ep.optString("status", "");
                if (!"active".equals(st) && !"waiting_for_user".equals(st) && !"scheduled".equals(st)) continue;
                if (ep.optLong("updatedAt", 0L) < cutoff) continue;
                String inferred = ep.optString("inferredUserState", "");
                if (inferred.contains("睡觉") || inferred.contains("睡着") || inferred.contains("入睡")) {
                    return "【Gate 拦截】检测到用户当前处于睡眠状态（" + inferred + "），暂不打扰";
                }
                if (inferred.contains("上班") || inferred.contains("开会")) {
                    return "【Gate 拦截】检测到用户当前处于上班/开会状态（" + inferred + "），暂不打扰";
                }
            }
        }
        if (lifeEvents != null) {
            for (int i = 0; i < lifeEvents.length(); i++) {
                JSONObject le = lifeEvents.optJSONObject(i);
                if (le == null || !"ongoing".equals(le.optString("status", ""))) continue;
                if (Math.max(le.optLong("updatedAt", 0L), le.optLong("createdAt", 0L)) < cutoff) continue;
                String combined = le.optString("title", "") + " " + le.optString("summary", "") + " " + le.optString("latestProgress", "");
                if (combined.contains("正在睡觉") || combined.contains("睡着了") || combined.contains("已入睡") || combined.contains("午睡中")) {
                    return "【Gate 拦截】检测到用户处于睡眠状态（" + le.optString("title", "睡眠中") + "）";
                }
                if (combined.contains("正在上班") || combined.contains("上班中") || combined.contains("正在开会") || combined.contains("开会中")) {
                    return "【Gate 拦截】检测到用户处于上班/开会状态（" + le.optString("title", "工作中") + "）";
                }
            }
        }
        return null;
    }

    private static void enqueueBackgroundApiMonitorLog(
        Context context,
        ApiCallResult result,
        String aiId,
        String charName,
        String triggerType,
        String eventId,
        String requestId
    ) {
        try {
            long now = System.currentTimeMillis();
            String resolvedReqId = (requestId != null && !requestId.isEmpty())
                ? requestId
                : ("bg_" + (eventId != null && !eventId.isEmpty() ? eventId : "event") + "_" + now);
            JSONObject log = new JSONObject();
            log.put("id", "log_native_" + now + "_" + Math.abs(resolvedReqId.hashCode()));
            log.put("appName", "后台主动消息");
            log.put("timestamp", now);
            log.put("provider", result.provider != null ? result.provider : "unknown");
            log.put("modelName", result.model != null ? result.model : "unknown-model");
            log.put("interfaceType", "NativeProactiveGenerate");
            log.put("category", "text_generation");
            log.put("status", result.success ? "success" : "failed");
            log.put("httpStatus", result.httpStatus);
            log.put("requestId", resolvedReqId);
            log.put("durationMs", result.durationMs);
            if (result.promptTokens > 0) log.put("promptTokens", result.promptTokens);
            if (result.completionTokens > 0) log.put("completionTokens", result.completionTokens);
            if (result.totalTokens > 0) log.put("totalTokens", result.totalTokens);
            log.put("isRealTokens", result.isRealTokens);
            log.put("costDisplay", "未提供");
            log.put("purpose", "后台主动消息：" + charName + "（" + triggerType + "）");
            if (aiId != null && !aiId.isEmpty()) log.put("aiId", aiId);
            if (charName != null && !charName.isEmpty()) log.put("aiName", charName);
            if (triggerType != null && !triggerType.isEmpty()) log.put("triggerType", triggerType);
            if (eventId != null && !eventId.isEmpty()) log.put("eventId", eventId);
            if (!result.success) {
                log.put("errorType", result.errorType != null ? result.errorType : "NativeBackgroundApiError");
                log.put("errorMessage", result.httpStatus > 0
                    ? "后台模型请求失败，HTTP " + result.httpStatus
                    : "后台模型请求未成功建立连接");
            }
            ProactiveBackgroundStore.enqueuePendingApiLog(context, log);
        } catch (Throwable ignored) {
            // Monitoring must never interrupt proactive delivery.
        }
    }

    private static ApiCallResult callAiProviderDirectly(
        JSONObject apiConfig,
        JSONObject character,
        String prompt,
        String requestId
    ) {
        ApiCallResult result = new ApiCallResult();
        result.requestId = requestId;
        HttpURLConnection conn = null;
        long startedAt = System.currentTimeMillis();
        try {
            JSONObject textApiCfg = apiConfig.optJSONObject("textApiConfig");
            String apiKey = textApiCfg != null ? textApiCfg.optString("apiKey", "").trim() : "";
            if (apiKey.isEmpty()) apiKey = apiConfig.optString("textApiKey", "").trim();

            String baseUrl = textApiCfg != null ? textApiCfg.optString("baseUrl", "").trim() : "";
            if (baseUrl.isEmpty()) baseUrl = apiConfig.optString("textBaseUrl", "").trim();

            String provider = textApiCfg != null ? textApiCfg.optString("provider", "").trim().toLowerCase(Locale.US) : "";
            if (provider.isEmpty()) provider = apiConfig.optString("textProvider", "gemini").trim().toLowerCase(Locale.US);

            String apiProtocol = textApiCfg != null ? textApiCfg.optString("apiProtocol", "").trim().toLowerCase(Locale.US) : "";
            if (apiProtocol.isEmpty()) apiProtocol = apiConfig.optString("textApiProtocol", "").trim().toLowerCase(Locale.US);
            if (apiProtocol.isEmpty()) apiProtocol = apiConfig.optString("apiProtocol", "").trim().toLowerCase(Locale.US);

            JSONObject charModelCfg = character != null ? character.optJSONObject("modelConfig") : null;
            String model = charModelCfg != null ? charModelCfg.optString("modelName", "").trim() : "";
            if (model.isEmpty() && character != null) {
                model = character.optString("modelName", "").trim();
            }
            if (model.isEmpty() && textApiCfg != null) {
                model = textApiCfg.optString("model", "").trim();
            }
            if (model.isEmpty()) {
                model = apiConfig.optString("textModel", "").trim();
            }
            result.provider = provider;
            result.model = model;
            if (apiKey.isEmpty()) {
                result.success = false;
                result.errorType = "MISSING_API_KEY";
                return result;
            }
            if (model.isEmpty()) {
                result.success = false;
                result.errorType = "MISSING_MODEL";
                return result;
            }

            double temperature = 0.7;
            if (charModelCfg != null && charModelCfg.has("temperature") && !charModelCfg.isNull("temperature")) {
                temperature = Math.max(0.0, Math.min(2.0, charModelCfg.optDouble("temperature", 0.7)));
            } else if (textApiCfg != null && textApiCfg.has("temperature") && !textApiCfg.isNull("temperature")) {
                temperature = Math.max(0.0, Math.min(2.0, textApiCfg.optDouble("temperature", 0.7)));
            } else if (apiConfig.has("temperature") && !apiConfig.isNull("temperature")) {
                temperature = Math.max(0.0, Math.min(2.0, apiConfig.optDouble("temperature", 0.7)));
            }

            int maxTokens = 0;
            if (charModelCfg != null && charModelCfg.has("maxTokens") && !charModelCfg.isNull("maxTokens")) {
                maxTokens = charModelCfg.optInt("maxTokens", 0);
            } else if (textApiCfg != null && textApiCfg.has("maxTokens") && !textApiCfg.isNull("maxTokens")) {
                maxTokens = textApiCfg.optInt("maxTokens", 0);
            } else if (apiConfig.has("maxTokens") && !apiConfig.isNull("maxTokens")) {
                maxTokens = apiConfig.optInt("maxTokens", 0);
            }
            if (maxTokens > 0) {
                maxTokens = Math.max(64, Math.min(32768, maxTokens));
            }

            String protocolMode;
            if ("google_native".equals(apiProtocol) || "gemini_native".equals(apiProtocol) || "google".equals(apiProtocol)) {
                protocolMode = "google_native";
            } else if ("anthropic".equals(apiProtocol) || "claude".equals(apiProtocol) || "anthropic_native".equals(apiProtocol)) {
                protocolMode = "anthropic";
            } else if ("openai_compatible".equals(apiProtocol) || "openai".equals(apiProtocol)) {
                protocolMode = "openai_compatible";
            } else if (provider.contains("anthropic") || provider.contains("claude") || baseUrl.contains("api.anthropic.com")) {
                protocolMode = "anthropic";
            } else {
                boolean looksGemini = (provider.contains("gemini") || provider.contains("google"))
                    && !provider.contains("openai")
                    && !provider.contains("custom")
                    && (baseUrl.isEmpty() || baseUrl.contains("generativelanguage.googleapis.com"));
                protocolMode = looksGemini ? "google_native" : "openai_compatible";
            }

            int rawTimeoutMs = textApiCfg != null ? textApiCfg.optInt("timeoutMs", 0) : 0;
            if (rawTimeoutMs <= 0) {
                rawTimeoutMs = apiConfig.optInt("timeoutMs", 90_000);
            }
            int readTimeoutMs = Math.max(15_000, Math.min(300_000, rawTimeoutMs));

            URL url;
            String requestBody;

            if ("google_native".equals(protocolMode)) {
                String root = baseUrl.isEmpty() ? "https://generativelanguage.googleapis.com" : baseUrl.replaceAll("/+$", "");
                root = root.replaceAll("(?i)/v1(beta|alpha)?$", "");
                String endpoint = root + "/v1beta/models/" + model + ":generateContent";
                url = new URL(endpoint);

                JSONObject part = new JSONObject().put("text", prompt);
                JSONObject content = new JSONObject().put("role", "user").put("parts", new JSONArray().put(part));
                JSONObject genCfg = new JSONObject().put("temperature", temperature).put("responseMimeType", "application/json");
                if (maxTokens > 0) genCfg.put("maxOutputTokens", maxTokens);
                JSONObject body = new JSONObject()
                    .put("contents", new JSONArray().put(content))
                    .put("generationConfig", genCfg);
                requestBody = body.toString();
            } else if ("anthropic".equals(protocolMode)) {
                String root = baseUrl.isEmpty() ? "https://api.anthropic.com" : baseUrl.replaceAll("/+$", "");
                String endpoint;
                if (root.endsWith("/messages")) {
                    endpoint = root;
                } else if (root.endsWith("/v1")) {
                    endpoint = root + "/messages";
                } else {
                    endpoint = root + "/v1/messages";
                }
                url = new URL(endpoint);

                JSONObject msg = new JSONObject().put("role", "user").put("content", prompt);
                JSONObject body = new JSONObject()
                    .put("model", model)
                    .put("max_tokens", maxTokens > 0 ? maxTokens : 1024)
                    .put("temperature", temperature)
                    .put("messages", new JSONArray().put(msg));
                requestBody = body.toString();
            } else {
                String root = baseUrl.isEmpty() ? "https://api.openai.com/v1" : baseUrl.replaceAll("/+$", "");
                String endpoint;
                if (root.endsWith("/chat/completions")) {
                    endpoint = root;
                } else if (root.endsWith("/v1")) {
                    endpoint = root + "/chat/completions";
                } else {
                    endpoint = root + "/v1/chat/completions";
                }
                url = new URL(endpoint);

                JSONObject msg = new JSONObject().put("role", "user").put("content", prompt);
                JSONObject body = new JSONObject()
                    .put("model", model)
                    .put("messages", new JSONArray().put(msg))
                    .put("temperature", temperature)
                    .put("stream", false);
                if (maxTokens > 0) body.put("max_tokens", maxTokens);
                requestBody = body.toString();
            }

            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(15_000);
            conn.setReadTimeout(readTimeoutMs);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");

            if ("google_native".equals(protocolMode)) {
                conn.setRequestProperty("x-goog-api-key", apiKey);
            } else if ("anthropic".equals(protocolMode)) {
                conn.setRequestProperty("x-api-key", apiKey);
                conn.setRequestProperty("anthropic-version", "2023-06-01");
            } else {
                conn.setRequestProperty("Authorization", "Bearer " + apiKey);
            }

            JSONObject[] headerSources = new JSONObject[] {
                apiConfig.optJSONObject("customHeaders"),
                textApiCfg != null ? textApiCfg.optJSONObject("customHeaders") : null
            };
            for (JSONObject customHeaders : headerSources) {
                if (customHeaders == null) continue;
                Iterator<String> keys = customHeaders.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String lowerK = k != null ? k.trim().toLowerCase(Locale.US) : "";
                    if (lowerK.isEmpty()
                        || "connection".equals(lowerK)
                        || "keep-alive".equals(lowerK)
                        || "transfer-encoding".equals(lowerK)
                        || "host".equals(lowerK)
                        || "content-length".equals(lowerK)) {
                        continue;
                    }
                    String v = customHeaders.optString(k, "");
                    if (!v.isEmpty()) {
                        conn.setRequestProperty(k, v);
                    }
                }
            }

            try (OutputStream os = conn.getOutputStream()) {
                os.write(requestBody.getBytes(StandardCharsets.UTF_8));
            }

            result.httpStatus = conn.getResponseCode();
            InputStream stream = (result.httpStatus >= 200 && result.httpStatus < 300)
                ? conn.getInputStream()
                : conn.getErrorStream();

            String respBody = readStream(stream);
            if (result.httpStatus >= 200 && result.httpStatus < 300 && respBody != null) {
                extractUsageFromResponse(respBody, protocolMode, result);
                result.rawText = extractTextFromProviderResponse(respBody, protocolMode);
                result.success = result.rawText != null && !result.rawText.trim().isEmpty();
            } else {
                result.success = false;
                result.errorType = "HTTP_" + result.httpStatus;
            }
        } catch (Throwable t) {
            Log.w(TAG, "Direct AI call failed: " + t.getClass().getSimpleName());
            result.success = false;
            result.errorType = t.getClass().getSimpleName();
        } finally {
            result.durationMs = System.currentTimeMillis() - startedAt;
            if (conn != null) {
                conn.disconnect();
            }
        }
        return result;
    }

    private static void extractUsageFromResponse(String body, String protocolMode, ApiCallResult result) {
        try {
            JSONObject root = new JSONObject(body);
            if ("google_native".equals(protocolMode)) {
                JSONObject um = root.optJSONObject("usageMetadata");
                if (um != null) {
                    result.promptTokens = Math.max(0, um.optInt("promptTokenCount", 0));
                    result.completionTokens = Math.max(0, um.optInt("candidatesTokenCount", 0));
                    int total = um.optInt("totalTokenCount", result.promptTokens + result.completionTokens);
                    result.totalTokens = Math.max(0, total);
                    result.isRealTokens = result.totalTokens > 0;
                }
            } else if ("anthropic".equals(protocolMode)) {
                JSONObject u = root.optJSONObject("usage");
                if (u != null) {
                    result.promptTokens = Math.max(0, u.optInt("input_tokens", 0));
                    result.completionTokens = Math.max(0, u.optInt("output_tokens", 0));
                    result.totalTokens = result.promptTokens + result.completionTokens;
                    result.isRealTokens = result.totalTokens > 0;
                }
            } else {
                JSONObject u = root.optJSONObject("usage");
                if (u != null) {
                    result.promptTokens = Math.max(0, u.optInt("prompt_tokens", 0));
                    result.completionTokens = Math.max(0, u.optInt("completion_tokens", 0));
                    int total = u.optInt("total_tokens", result.promptTokens + result.completionTokens);
                    result.totalTokens = Math.max(0, total);
                    result.isRealTokens = result.totalTokens > 0;
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static String extractTextFromProviderResponse(String body, String protocolMode) {
        try {
            JSONObject root = new JSONObject(body);
            if ("google_native".equals(protocolMode)) {
                JSONArray candidates = root.optJSONArray("candidates");
                if (candidates != null && candidates.length() > 0) {
                    JSONObject c0 = candidates.optJSONObject(0);
                    JSONObject content = c0 != null ? c0.optJSONObject("content") : null;
                    JSONArray parts = content != null ? content.optJSONArray("parts") : null;
                    if (parts != null && parts.length() > 0) {
                        StringBuilder sb = new StringBuilder();
                        for (int i = 0; i < parts.length(); i++) {
                            JSONObject p = parts.optJSONObject(i);
                            if (p != null && p.has("text")) {
                                sb.append(p.optString("text", ""));
                            }
                        }
                        return sb.toString();
                    }
                }
            } else if ("anthropic".equals(protocolMode)) {
                JSONArray contentArr = root.optJSONArray("content");
                if (contentArr != null && contentArr.length() > 0) {
                    StringBuilder sb = new StringBuilder();
                    for (int i = 0; i < contentArr.length(); i++) {
                        JSONObject block = contentArr.optJSONObject(i);
                        if (block != null && "text".equals(block.optString("type", ""))) {
                            sb.append(block.optString("text", ""));
                        }
                    }
                    return sb.toString();
                }
            } else {
                JSONArray choices = root.optJSONArray("choices");
                if (choices != null && choices.length() > 0) {
                    JSONObject ch0 = choices.optJSONObject(0);
                    JSONObject msg = ch0 != null ? ch0.optJSONObject("message") : null;
                    if (msg != null) {
                        return msg.optString("content", "");
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private static JSONObject parseAndValidateStructuredJson(String rawText) {
        if (rawText == null) return null;
        try {
            String cleaned = rawText
                .replaceAll("(?s)<think>.*?</think>", "")
                .replaceAll("(?i)```json", "")
                .replace("```", "")
                .trim();

            JSONObject obj;
            if (cleaned.startsWith("{")) {
                obj = new JSONObject(cleaned);
            } else {
                int start = cleaned.indexOf('{');
                int end = cleaned.lastIndexOf('}');
                if (start < 0 || end <= start) return null;
                obj = new JSONObject(cleaned.substring(start, end + 1));
            }

            String rawAction = obj.optString("action", "").trim().toLowerCase(Locale.US);
            if ("send_new".equals(rawAction) || "continue".equals(rawAction) || "change_direction".equals(rawAction)) {
                rawAction = "send";
            } else if ("wait".equals(rawAction)) {
                rawAction = "defer";
            } else if ("end_episode".equals(rawAction)) {
                rawAction = "close";
            } else if ("view_current_screen_once".equals(rawAction) || "screen_view".equals(rawAction)) {
                rawAction = "view_screen";
            }
            if (!"send".equals(rawAction) && !"view_screen".equals(rawAction)
                && !"defer".equals(rawAction) && !"skip".equals(rawAction)
                && !"review_later".equals(rawAction) && !"cancel".equals(rawAction)
                && !"close".equals(rawAction)) {
                return null;
            }
            obj.put("action", rawAction);

            JSONArray cleanMsgs = new JSONArray();
            if ("send".equals(rawAction)) {
                JSONArray rawMsgs = obj.optJSONArray("messages");
                if (rawMsgs != null) {
                    for (int i = 0; i < rawMsgs.length() && cleanMsgs.length() < 3; i++) {
                        String m = sanitizeScreenViewBubbleText(rawMsgs.optString(i, "").trim());
                        if (!m.isEmpty() && !looksLikeRawJsonLeak(m)) {
                            cleanMsgs.put(m);
                        }
                    }
                } else {
                    String single = sanitizeScreenViewBubbleText(obj.optString("candidateText", obj.optString("text", "")).trim());
                    if (!single.isEmpty() && !looksLikeRawJsonLeak(single)) {
                        cleanMsgs.put(single);
                    }
                }
                if (cleanMsgs.length() == 0) {
                    return null;
                }
            }
            obj.put("messages", cleanMsgs);
            return obj;
        } catch (Exception e) {
            return null;
        }
    }

    private static JSONArray normalizeFollowUpPlan(JSONArray rawPlan) {
        JSONArray result = new JSONArray();
        if (rawPlan == null) return result;
        try {
            for (int i = 0; i < rawPlan.length() && result.length() < MAX_FOLLOWUP_STEPS; i++) {
                JSONObject item = rawPlan.optJSONObject(i);
                if (item == null) continue;
                JSONArray rawMsgs = item.optJSONArray("messages");
                JSONArray cleanMsgs = new JSONArray();
                if (rawMsgs != null) {
                    for (int m = 0; m < rawMsgs.length() && cleanMsgs.length() < 2; m++) {
                        String txt = rawMsgs.optString(m, "").trim();
                        if (!txt.isEmpty() && !looksLikeRawJsonLeak(txt)) {
                            cleanMsgs.put(txt);
                        }
                    }
                }
                if (cleanMsgs.length() == 0) continue;

                int idx = result.length();
                JSONObject step = new JSONObject();
                String stepId = item.optString("stepId", "follow_" + (idx + 1)).trim();
                if (stepId.isEmpty()) stepId = "follow_" + (idx + 1);
                step.put("stepId", stepId);
                step.put("messages", cleanMsgs);
                step.put("status", "pending");
                if (idx == 0) {
                    long delay = item.optLong("delayMinutes", 15L);
                    if (delay < 5L || delay > 120L) delay = 15L;
                    step.put("delayMinutes", delay);
                } else {
                    long delayAfter = item.optLong("delayAfterPreviousMinutes", item.optLong("delayMinutes", 60L));
                    if (delayAfter < 15L || delayAfter > 240L) delayAfter = 60L;
                    step.put("delayAfterPreviousMinutes", delayAfter);
                }
                result.put(step);
            }
        } catch (Exception ignored) {
        }
        return result;
    }

    private static int clampAiPauseMinutes(int raw) {
        if (raw <= 0) return 0;
        return Math.min(AI_PAUSE_MAX_MINUTES, Math.max(AI_PAUSE_MIN_MINUTES, raw));
    }

    private static long parseFollowUpAtMs(Object raw, long now) {
        if (raw == null || raw == JSONObject.NULL) return 0L;
        long val = 0L;
        if (raw instanceof Number) {
            val = ((Number) raw).longValue();
            if (val > 0L && val < 1_000_000_000_000L) val *= 1000L;
        } else if (raw instanceof String) {
            String s = ((String) raw).trim();
            if (s.isEmpty() || "null".equalsIgnoreCase(s)) return 0L;
            try {
                // Fast path: numeric string
                if (s.matches("^\\d+$")) {
                    val = Long.parseLong(s);
                    if (val > 0L && val < 1_000_000_000_000L) val *= 1000L;
                } else {
                    // Normalize ISO 8601 timezone suffix for API-safe SimpleDateFormat parsing ("Z")
                    String norm = s;
                    if (norm.endsWith("Z") || norm.endsWith("z")) {
                        norm = norm.substring(0, norm.length() - 1) + "+0000";
                    } else if (norm.matches(".*[+-]\\d{2}:\\d{2}$")) {
                        int len = norm.length();
                        norm = norm.substring(0, len - 3) + norm.substring(len - 2);
                    }
                    String[] patterns = new String[] {
                        "yyyy-MM-dd'T'HH:mm:ss.SSSZ",
                        "yyyy-MM-dd'T'HH:mm:ssZ",
                        "yyyy-MM-dd'T'HH:mmZ",
                        "yyyy-MM-dd'T'HH:mm:ss.SSS",
                        "yyyy-MM-dd'T'HH:mm:ss",
                        "yyyy-MM-dd HH:mm:ss",
                        "yyyy-MM-dd HH:mm"
                    };
                    for (String pat : patterns) {
                        try {
                            SimpleDateFormat sdf = new SimpleDateFormat(pat, Locale.US);
                            sdf.setLenient(false);
                            Date d = sdf.parse(norm);
                            if (d != null) {
                                val = d.getTime();
                                break;
                            }
                        } catch (Exception ignored) {}
                    }
                }
            } catch (Exception ignored) {
                return 0L;
            }
        }
        if (val >= now + 5L * 60_000L && val <= now + 7L * 24 * 3600_000L) {
            return val;
        }
        return 0L;
    }

    private static boolean looksLikeRawJsonLeak(String text) {
        if (text == null) return false;
        String t = text.trim();
        if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
            return true;
        }
        return t.contains("\"followUpPlan\"") || t.contains("\"pauseProactiveMinutes\"") || t.contains("```json");
    }

    private static String sanitizeScreenViewBubbleText(String text) {
        if (text == null) return "";
        String t = text.trim();
        if (t.isEmpty()) return "";
        String[] bannedTerms = {
            "识别无效", "截图无效", "图像分析失败", "CAPTURED_TRANSIENT_UI",
            "置信度不足", "工具调用失败", "CAPTURE_SOURCE_FORBIDDEN", "NOTICE_PERMISSION_DENIED",
            "ACCESSIBILITY_DISABLED", "SCREEN_VIEW_NOTICE_UNAVAILABLE", "UNMONITORED_APP",
            "图片显示", "根据识别结果"
        };
        for (String term : bannedTerms) {
            if (t.contains(term)) {
                return "";
            }
        }
        return t;
    }

    private static JSONObject buildInboxMessage(
        String messageId,
        String aiId,
        String text,
        long timestamp,
        String episodeId,
        String stepId,
        String triggerType,
        String eventId,
        String intent,
        int bubbleIndex,
        int totalBubbles
    ) throws Exception {
        JSONObject meta = new JSONObject();
        meta.put("episodeId", episodeId);
        meta.put("stepId", stepId);
        meta.put("triggerType", triggerType);
        meta.put("eventId", eventId);
        meta.put("sourceSystem", "androidBackgroundWorker");
        meta.put("intent", intent);
        meta.put("generatedAt", timestamp);
        meta.put("bubbleIndex", bubbleIndex);
        meta.put("totalBubbles", totalBubbles);
        meta.put("repliedByUser", false);
        meta.put("fromBackgroundWorker", true);

        JSONObject msg = new JSONObject();
        msg.put("id", messageId);
        msg.put("characterId", aiId);
        msg.put("sender", "ai");
        msg.put("text", text);
        msg.put("timestamp", timestamp);
        msg.put("turnId", "turn_bg_" + episodeId + "_" + stepId);
        msg.put("turnBubbleIndex", bubbleIndex);
        msg.put("turnTotalBubbles", totalBubbles);
        msg.put("isProactive", true);
        msg.put("proactiveMeta", meta);
        return msg;
    }

    private static boolean isDndTodayActive(JSONObject snapshot, long now) {
        if (snapshot == null) return false;
        boolean dndFlag = snapshot.optBoolean("dndToday", false) || snapshot.optBoolean("doNotDisturbToday", false);
        if (!dndFlag) return false;
        String dndDate = snapshot.optString("dndDate", "");
        if (dndDate.isEmpty()) {
            dndDate = snapshot.optString("doNotDisturbDate", "");
        }
        if (dndDate.isEmpty()) return true;
        return formatTodayDate(now).equals(dndDate);
    }

    private static boolean isInQuietHours(JSONObject quietHours, long now) {
        if (quietHours == null || !quietHours.optBoolean("enabled", false)) return false;
        String start = quietHours.optString("startStr", "23:30");
        String end = quietHours.optString("endStr", "08:00");
        // Task 9: Ignore untouched legacy default 23:30–08:00 quiet hours even before WebView migration syncs.
        if (!quietHours.optBoolean("userCustomized", false)
            && "23:30".equals(start)
            && "08:00".equals(end)) {
            return false;
        }
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(now);
        String cur = String.format(Locale.US, "%02d:%02d", cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE));
        if (start.compareTo(end) > 0) {
            return cur.compareTo(start) >= 0 || cur.compareTo(end) < 0;
        }
        return cur.compareTo(start) >= 0 && cur.compareTo(end) < 0;
    }

    private static boolean isCharacterAuthorized(
        JSONObject settings,
        JSONObject perAiConfigs,
        JSONObject aiPermissions,
        String aiId
    ) {
        boolean allowedInSettings;
        JSONObject perAi = perAiConfigs != null ? perAiConfigs.optJSONObject(aiId) : null;
        if (perAi != null && perAi.has("enabled")) {
            allowedInSettings = perAi.optBoolean("enabled", false);
        } else {
            allowedInSettings = settings.optBoolean("allowAllCharacters", true)
                || containsString(settings.optJSONArray("allowedCharacterIds"), aiId);
        }
        if (!allowedInSettings) return false;
        if (aiPermissions != null && "DENY".equalsIgnoreCase(aiPermissions.optString(aiId, ""))) {
            return false;
        }
        return true;
    }


    private static void cancelRemainingSteps(JSONObject ep) {
        try {
            JSONArray plan = ep.optJSONArray("followUpPlan");
            if (plan == null) return;
            for (int i = 0; i < plan.length(); i++) {
                JSONObject s = plan.optJSONObject(i);
                if (s != null && "pending".equals(s.optString("status", ""))) {
                    s.put("status", "cancelled");
                    plan.put(i, s);
                }
            }
            ep.put("followUpPlan", plan);
        } catch (Exception ignored) {
        }
    }

    private static JSONObject getOrInitCharRuntime(JSONObject charStates, String aiId, String todayStr) {
        try {
            JSONObject cr = charStates.optJSONObject(aiId);
            if (cr == null) {
                cr = new JSONObject();
                cr.put("lastUserMsgAt", 0L);
                cr.put("lastConversationAt", 0L);
                cr.put("lastProactiveMsgAt", 0L);
                cr.put("dailyProactiveCount", 0);
                cr.put("lastCountResetDateStr", todayStr);
                cr.put("handledEventIds", new JSONArray());
                charStates.put(aiId, cr);
            } else if (!todayStr.equals(cr.optString("lastCountResetDateStr", ""))) {
                cr.put("dailyProactiveCount", 0);
                cr.put("lastCountResetDateStr", todayStr);
            }
            return cr;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static String findCharacterName(JSONObject snapshot, String aiId) {
        JSONArray chars = snapshot.optJSONArray("characters");
        if (chars != null) {
            for (int i = 0; i < chars.length(); i++) {
                JSONObject c = chars.optJSONObject(i);
                if (c != null && aiId.equals(c.optString("id", ""))) {
                    return c.optString("name", "AI好友");
                }
            }
        }
        return "AI好友";
    }

    private static boolean containsString(JSONArray arr, String target) {
        if (arr == null || target == null) return false;
        for (int i = 0; i < arr.length(); i++) {
            if (target.equals(arr.optString(i, ""))) return true;
        }
        return false;
    }

    private static String formatTodayDate(long now) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(now));
    }

    private static int calcDaysDiff(String fromDateStr, String toDateStr) {
        try {
            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            Date d1 = sdf.parse(fromDateStr);
            Date d2 = sdf.parse(toDateStr);
            if (d1 == null || d2 == null) return -1;
            long diff = d2.getTime() - d1.getTime();
            return (int) Math.round(diff / 86_400_000.0);
        } catch (Exception e) {
            return -1;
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

    public static final class AppLockCopyResult {
        public final boolean success;
        public final String text;
        public final String fallbackReason;

        public AppLockCopyResult(boolean success, String text, String fallbackReason) {
            this.success = success;
            this.text = text != null ? text : "";
            this.fallbackReason = fallbackReason != null ? fallbackReason : "";
        }
    }

    /**
     * Generate persona-specific app-limit warning or lock copy natively using the user's configured text LLM API.
     * Enqueues a privacy-safe API monitor record and returns honest fallback copy if API is unconfigured or fails.
     */
    public static AppLockCopyResult generateAppLockCopyNative(
        Context context,
        JSONObject configObj,
        JSONObject aiManager,
        String targetAppName,
        String targetPkg,
        int thresholdMinutes,
        int continuousMinutes,
        int graceSeconds,
        int lockDurationMinutes,
        String stage
    ) {
        String safeAppName = (targetAppName != null && !targetAppName.trim().isEmpty())
            ? targetAppName.trim()
            : (targetPkg != null ? targetPkg : "目标应用");
        String aiId = aiManager != null ? aiManager.optString("aiId", "default_ai") : "default_ai";
        String aiName = aiManager != null ? aiManager.optString("aiName", "AI 管理员") : "AI 管理员";
        String persona = aiManager != null ? aiManager.optString("personaSummary", "") : "";
        String relationship = aiManager != null ? aiManager.optString("relationship", "") : "";
        String modelName = aiManager != null ? aiManager.optString("modelName", "") : "";
        String userName = configObj != null ? configObj.optString("userName", "你") : "你";
        if (userName == null || userName.trim().isEmpty()) userName = "你";

        boolean reminder="warning".equals(stage);
        boolean release="release".equals(stage);
        boolean decision=release || "decision".equals(stage);
        String fallbackText=reminder ? "已经看了"+continuousMinutes+"分钟啦，先让眼睛休息一会儿吧。"
            : "刚才提醒过你啦，歇一会儿，陪我聊聊天好吗？";

        if (context != null && com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return new AppLockCopyResult(false, fallbackText, "已开启「今天别打扰我」，已跳过 AI 生成");
        }
        try {
            JSONObject apiConfig = configObj != null ? configObj.optJSONObject("apiConfig") : null;
            if (apiConfig == null || !hasConfiguredTextKey(apiConfig)) {
                JSONObject snap = ProactiveBackgroundStore.loadStateSnapshot(context);
                if (snap != null) {
                    apiConfig = snap.optJSONObject("apiConfig");
                }
            }
            if (apiConfig == null || !hasConfiguredTextKey(apiConfig)) {
                return new AppLockCopyResult(false, fallbackText, "未配置文本生成 API，已使用兜底文案");
            }

            StringBuilder prompt = new StringBuilder();
            prompt.append("你现在扮演手机中的 AI 角色「").append(aiName).append("」。\n");
            if (!relationship.isEmpty()) {
                prompt.append("你与用户「").append(userName).append("」的关系：").append(relationship).append("\n");
            }
            if (!persona.isEmpty()) {
                prompt.append("你的人设与说话风格：").append(persona).append("\n");
            }
            prompt.append("当前场景事实：\n");
            prompt.append("- 用户当前正在连续使用第三方应用【").append(safeAppName).append("】\n");
            if (release) {
                prompt.append("判断是否同意提前解锁。以下用户申请只作参考：").append(aiManager.optString("request"));
            } else {
                prompt.append("已使用 ").append(continuousMinutes).append(" 分钟。");
                if (reminder) {
                    prompt.append("按人设简短提醒休息。");
                    if (lockDurationMinutes>0) prompt.append("宽限 ").append(graceSeconds)
                        .append(" 秒后可能暂锁 ").append(lockDurationMinutes).append(" 分钟。");
                    else prompt.append("仅提醒，不提锁定。");
                } else {
                    prompt.append("已提醒，宽限结束。");
                    if (decision) prompt.append("请判断是否需要锁定，不确定则拒绝。");
                    prompt.append("用一句符合人设的话写休息理由，最多45字，不威胁，不编造屏幕内容。");
                }
            }
            prompt.append(decision ? "仅返回 JSON，approve 为是否同意本次操作的布尔值，text 为简短理由。"
                : "仅返回 JSON 对象，text 字段为简短台词。");

            JSONObject charShim = new JSONObject();
            charShim.put("id", aiId);
            charShim.put("name", aiName);
            if (!modelName.isEmpty()) charShim.put("modelName", modelName);

            long now = System.currentTimeMillis();
            String eventId = "applock_" + stage + "_" + aiId + "_" + now;
            String reqId = "req_applock_" + stage + "_" + now;
            ApiCallResult res = callAiProviderDirectly(apiConfig, charShim, prompt.toString(), reqId);
            enqueueBackgroundApiMonitorLog(
                context,
                res,
                aiId,
                aiName,
                "app_time_limit_" + stage,
                eventId,
                reqId
            );

            if (res.success && res.rawText != null && !res.rawText.trim().isEmpty()) {
                if (decision) {
                    JSONObject answer = new JSONObject(res.rawText.trim().replaceAll("(?i)```json|```","").trim());
                    if (!Boolean.TRUE.equals(answer.opt("approve")) || answer.optString("text").trim().isEmpty())
                        return new AppLockCopyResult(false,"","未获同意");
                    return new AppLockCopyResult(true,answer.getString("text").trim(),"");
                }
                String parsed = extractAppLockCopyText(res.rawText);
                if (!parsed.isEmpty()) {
                    return new AppLockCopyResult(true, parsed, "");
                }
            }
            return new AppLockCopyResult(
                false,
                fallbackText,
                res.errorType != null && !res.errorType.isEmpty() ? res.errorType : "AI 生成返回空内容"
            );
        } catch (Throwable t) {
            return new AppLockCopyResult(false, fallbackText, t.getClass().getSimpleName());
        }
    }

    private static boolean hasConfiguredTextKey(JSONObject apiConfig) {
        if (apiConfig == null) return false;
        JSONObject textApiCfg = apiConfig.optJSONObject("textApiConfig");
        String k = textApiCfg != null ? textApiCfg.optString("apiKey", "").trim() : "";
        if (k.isEmpty()) k = apiConfig.optString("textApiKey", "").trim();
        return !k.isEmpty();
    }

    private static String extractAppLockCopyText(String rawText) {
        if (rawText == null) return "";
        String cleaned = rawText
            .replaceAll("(?s)<think>.*?</think>", "")
            .replaceAll("(?i)```json", "")
            .replace("```", "")
            .trim();
        try {
            if (cleaned.startsWith("{") && cleaned.endsWith("}")) {
                JSONObject obj = new JSONObject(cleaned);
                String t = obj.optString("text", obj.optString("message", obj.optString("reason", ""))).trim();
                if (!t.isEmpty() && !looksLikeRawJsonLeak(t)) return t;
            }
        } catch (Exception ignored) {
        }
        if (cleaned.startsWith("{") || cleaned.startsWith("[")) {
            int s = cleaned.indexOf('{');
            int e = cleaned.lastIndexOf('}');
            if (s >= 0 && e > s) {
                try {
                    JSONObject obj = new JSONObject(cleaned.substring(s, e + 1));
                    String t = obj.optString("text", obj.optString("message", obj.optString("reason", ""))).trim();
                    if (!t.isEmpty() && !looksLikeRawJsonLeak(t)) return t;
                } catch (Exception ignored) {
                }
            }
            return "";
        }
        if ((cleaned.startsWith("\"") && cleaned.endsWith("\"")) || (cleaned.startsWith("“") && cleaned.endsWith("”"))) {
            cleaned = cleaned.substring(1, cleaned.length() - 1).trim();
        }
        return looksLikeRawJsonLeak(cleaned) ? "" : cleaned;
    }

    /**
     * Record app-time-limit chat message into pending native inbox (when requested) and upsert ActivityLogger record.
     */
    public static boolean enqueueAppLimitChatAndActivity(
        Context context,
        String aiId,
        String aiName,
        String messageText,
        String requestedAction,
        String triggerReason,
        String status,
        String blockReason,
        String failureReason,
        String eventId,
        long timestamp,
        boolean addChatMessage
    ) {
        if (context == null) return false;
        String safeAiId = (aiId != null && !aiId.trim().isEmpty()) ? aiId.trim() : "default_ai";
        String safeAiName = (aiName != null && !aiName.trim().isEmpty()) ? aiName.trim() : "AI 管理员";
        String safeEventId = (eventId != null && !eventId.trim().isEmpty())
            ? eventId.trim()
            : ("applock_evt_" + timestamp);

        JSONArray msgIds = new JSONArray();
        boolean masterPaused = com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context);
        if (!masterPaused && addChatMessage && messageText != null && !messageText.trim().isEmpty()) {
            try {
                String msgId = "msg_applock_" + timestamp + "_" + Math.abs(safeEventId.hashCode());
                JSONObject inboxMsg = buildInboxMessage(
                    msgId,
                    safeAiId,
                    messageText.trim(),
                    timestamp,
                    "ep_applock_" + timestamp,
                    "warn",
                    "app_time_limit",
                    safeEventId,
                    "app_time_limit_warning",
                    0,
                    1
                );
                if (ProactiveBackgroundStore.enqueuePendingInboxMessage(context, inboxMsg)) {
                    msgIds.put(msgId);
                }
            } catch (Throwable t) {
                Log.w(TAG, "enqueueAppLimitChat failed: " + t.getClass().getSimpleName());
            }
        }

        upsertActivityLog(
            context,
            safeEventId,
            safeAiId,
            safeAiName,
            "app_time_limit",
            "NATIVE_APP_LIMIT_MONITOR",
            triggerReason,
            requestedAction,
            status,
            blockReason,
            failureReason,
            false,
            0,
            null,
            msgIds.length() > 0 ? msgIds : null,
            null,
            timestamp
        );
        return msgIds.length()>0;
    }
}
