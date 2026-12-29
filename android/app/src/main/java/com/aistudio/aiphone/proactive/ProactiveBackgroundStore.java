package com.aistudio.aiphone.proactive;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;

/**
 * Thread-safe Android native persistent store for the Proactive Message System.
 * Accessible by WorkManager Workers even when the WebView / Activity is completely closed.
 *
 * Security & Privacy:
 * - Stored in MODE_PRIVATE SharedPreferences.
 * - Never logs API keys, private chat content, or Base64 image data.
 */
public final class ProactiveBackgroundStore {
    private static final String TAG = "ProactiveBgStore";
    private static final String PREFS_NAME = "aiphone_proactive_native_v1";

    private static final String KEY_STATE_SNAPSHOT = "state_snapshot_json";
    private static final String KEY_PENDING_INBOX = "pending_inbox_json";
    private static final String KEY_PENDING_API_LOGS = "pending_api_logs_json";
    private static final String KEY_PENDING_ACTIVITY_LOGS = "pending_activity_logs_json";
    private static final String KEY_PENDING_BG_EVALUATIONS = "pending_bg_evaluations_json";
    private static final String KEY_EXECUTED_MSG_IDS = "executed_message_ids_json";
    private static final String KEY_EXECUTED_STEP_IDS = "executed_step_ids_json";
    private static final String KEY_HANDLED_EVENT_IDS = "handled_event_ids_json";
    private static final String KEY_QUOTA_EXHAUSTED_UNTIL = "quota_exhausted_until";
    private static final String KEY_BACKOFF_UNTIL = "backoff_until";
    private static final String KEY_CONSECUTIVE_FAILURES = "consecutive_failures";
    private static final String KEY_LAST_INSPECTION_AT = "last_inspection_at";
    private static final String KEY_LAST_INSPECTION_SUMMARY = "last_inspection_summary";
    private static final String KEY_EXECUTION_LOCK_AT = "execution_lock_at";
    private static final String KEY_NATIVE_PAUSED_UNTIL = "native_paused_until";
    private static final String KEY_NATIVE_PAUSE_REASON = "native_pause_reason";
    private static final String KEY_NATIVE_PAUSE_STATE = "native_pause_state_json";
    private static final String KEY_NATIVE_PAUSE_CLEARED_AT = "native_pause_cleared_at";
    private static final String KEY_NATIVE_PAUSE_VERSION = "native_pause_version";
    private static final String KEY_NATIVE_CHAR_PAUSES = "native_char_pauses_json";
    private static final String KEY_NATIVE_DORMANCY = "native_dormancy_json";
    private static final String KEY_NATIVE_EPISODES = "native_episodes_json";
    private static final String KEY_NATIVE_RUNTIME = "native_runtime_json";
    private static final String KEY_FG_SERVICE_ENABLED = "fg_service_enabled";
    private static final String KEY_LAST_LIGHT_TICK_AT = "last_light_tick_at";
    private static final String KEY_LAST_SELECTED_AI_ID = "last_selected_ai_id";
    private static final String KEY_LIFE_SIGNALS_STATE = "life_signals_state_json";
    private static final String KEY_DEVICE_LIFE_STATE = "device_life_state_json";

    public static final String PAUSE_SOURCE_USER_MANUAL = "USER_MANUAL";
    public static final String PAUSE_SOURCE_USER_EXPLICIT = "USER_EXPLICIT";
    public static final String PAUSE_SOURCE_AI_INFERRED = "AI_INFERRED";

    private static final long LOCK_TTL_MS = 90_000L; // 90s stale-lock protection
    private static final int MAX_ID_HISTORY = 300;
    private static final Object LOCK = new Object();

    private ProactiveBackgroundStore() {}

    public static boolean hasStateSnapshot(Context context) {
        synchronized (LOCK) {
            String raw = prefs(context).getString(KEY_STATE_SNAPSHOT, "");
            return raw != null && !raw.trim().isEmpty();
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void setForegroundServiceEnabled(Context context, boolean enabled) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putBoolean(KEY_FG_SERVICE_ENABLED, enabled).commit();
        }
    }

    public static boolean isForegroundServiceEnabled(Context context) {
        if (context == null) return false;
        synchronized (LOCK) {
            return prefs(context).getBoolean(KEY_FG_SERVICE_ENABLED, false);
        }
    }

    public static long getLastLightTickAt(Context context) {
        if (context == null) return 0L;
        synchronized (LOCK) {
            return prefs(context).getLong(KEY_LAST_LIGHT_TICK_AT, 0L);
        }
    }

    public static void setLastLightTickAt(Context context, long atMs) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putLong(KEY_LAST_LIGHT_TICK_AT, atMs).commit();
        }
    }

    public static String getLastSelectedAiId(Context context) {
        if (context == null) return "";
        synchronized (LOCK) {
            return prefs(context).getString(KEY_LAST_SELECTED_AI_ID, "");
        }
    }

    public static void setLastSelectedAiId(Context context, String aiId) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_LAST_SELECTED_AI_ID, aiId != null ? aiId : "").commit();
        }
    }

    public static JSONObject loadLifeSignalsState(Context context) {
        if (context == null) return new JSONObject();
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_LIFE_SIGNALS_STATE, "{}");
                return new JSONObject(raw != null ? raw : "{}");
            } catch (Exception ignored) {
                return new JSONObject();
            }
        }
    }

    public static void saveLifeSignalsState(Context context, JSONObject state) {
        if (context == null || state == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_LIFE_SIGNALS_STATE, state.toString()).commit();
        }
    }

    public static boolean tryAcquireExecutionLock(Context context) {
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            long now = System.currentTimeMillis();
            long lockAt = sp.getLong(KEY_EXECUTION_LOCK_AT, 0L);
            if (lockAt > 0L && (now - lockAt) < LOCK_TTL_MS) {
                return false;
            }
            return sp.edit().putLong(KEY_EXECUTION_LOCK_AT, now).commit();
        }
    }

    public static void releaseExecutionLock(Context context) {
        synchronized (LOCK) {
            prefs(context).edit().putLong(KEY_EXECUTION_LOCK_AT, 0L).commit();
        }
    }

    public static int pauseSourcePriority(String source) {
        if (PAUSE_SOURCE_USER_MANUAL.equals(source)) return 3;
        if (PAUSE_SOURCE_USER_EXPLICIT.equals(source)) return 2;
        return 1; // AI_INFERRED
    }

    public static String inferSourceFromCategory(String category) {
        if ("manual".equals(category)) return PAUSE_SOURCE_USER_MANUAL;
        if ("explicit_time".equals(category)) return PAUSE_SOURCE_USER_EXPLICIT;
        return PAUSE_SOURCE_AI_INFERRED;
    }

    /**
     * Save state snapshot synced from WebView. Non-destructive and source-aware:
     * honors explicit clears via clearedAt/version instead of blind max(pausedUntil).
     */
    public static void saveStateSnapshot(Context context, String snapshotJson) {
        if (context == null || snapshotJson == null || snapshotJson.trim().isEmpty()) {
            return;
        }
        synchronized (LOCK) {
            try {
                long now = System.currentTimeMillis();
                JSONObject incoming = new JSONObject(snapshotJson);
                SharedPreferences sp = prefs(context);

                boolean explicitlyCleared = incoming.optBoolean("pauseExplicitlyCleared", false);
                long incomingClearedAt = incoming.optLong("pauseClearedAt", 0L);
                long nativeClearedAt = sp.getLong(KEY_NATIVE_PAUSE_CLEARED_AT, 0L);
                JSONObject incomingPauseState = incoming.optJSONObject("pauseState");
                long incomingPausedUntil = Math.max(
                    incoming.optLong("pausedUntil", 0L),
                    incomingPauseState != null ? incomingPauseState.optLong("pausedUntil", 0L) : 0L
                );
                long incomingVersion = incomingPauseState != null
                    ? incomingPauseState.optLong("version", incomingPauseState.optLong("updatedAt", 0L))
                    : incoming.optLong("pauseVersion", 0L);
                String incomingSource = incomingPauseState != null
                    ? incomingPauseState.optString("source", inferSourceFromCategory(incomingPauseState.optString("category", "manual")))
                    : incoming.optString("pauseSource", PAUSE_SOURCE_USER_MANUAL);
                String incomingReason = incoming.optString(
                    "pauseReason",
                    incomingPauseState != null ? incomingPauseState.optString("reason", "") : ""
                );

                long nativePausedUntil = sp.getLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
                long nativeVersion = sp.getLong(KEY_NATIVE_PAUSE_VERSION, 0L);
                String nativeReason = sp.getString(KEY_NATIVE_PAUSE_REASON, "");
                JSONObject nativePauseObj = null;
                String nativePauseRaw = sp.getString(KEY_NATIVE_PAUSE_STATE, null);
                if (nativePauseRaw != null && !nativePauseRaw.trim().isEmpty()) {
                    try {
                        nativePauseObj = new JSONObject(nativePauseRaw);
                    } catch (Exception ignored) {
                    }
                }
                String nativeSource = nativePauseObj != null
                    ? nativePauseObj.optString("source", inferSourceFromCategory(nativePauseObj.optString("category", "ai_inferred")))
                    : PAUSE_SOURCE_AI_INFERRED;

                // Expire stale native pause automatically
                if (nativePausedUntil > 0L && nativePausedUntil <= now) {
                    nativePausedUntil = 0L;
                    nativePauseObj = null;
                }
                if (incomingPausedUntil > 0L && incomingPausedUntil <= now) {
                    incomingPausedUntil = 0L;
                }

                long effectivePausedUntil = 0L;
                String effectiveReason = "";
                String effectiveSource = PAUSE_SOURCE_AI_INFERRED;
                long effectiveVersion = Math.max(incomingVersion, nativeVersion);
                long effectiveClearedAt = Math.max(incomingClearedAt, nativeClearedAt);
                JSONObject effectivePauseObj = null;

                if (explicitlyCleared || (incomingClearedAt > 0L && incomingClearedAt >= nativeVersion)) {
                    // Explicit clear wins over any older pause
                    effectiveClearedAt = Math.max(effectiveClearedAt, now);
                    if (incomingPausedUntil > now) {
                        effectivePausedUntil = incomingPausedUntil;
                        effectiveReason = incomingReason;
                        effectiveSource = incomingSource;
                        effectiveVersion = Math.max(incomingVersion, now);
                        effectivePauseObj = incomingPauseState;
                    } else {
                        effectivePausedUntil = 0L;
                        effectiveReason = "";
                        effectivePauseObj = null;
                    }
                } else if (nativePausedUntil > now && incomingPausedUntil > now) {
                    // Both active: prefer higher source priority, then newer version
                    int np = pauseSourcePriority(nativeSource);
                    int ip = pauseSourcePriority(incomingSource);
                    boolean takeNative = (np > ip) || (np == ip && nativeVersion > incomingVersion);
                    if (takeNative) {
                        effectivePausedUntil = nativePausedUntil;
                        effectiveReason = nativeReason;
                        effectiveSource = nativeSource;
                        effectiveVersion = nativeVersion;
                        effectivePauseObj = nativePauseObj;
                    } else {
                        effectivePausedUntil = incomingPausedUntil;
                        effectiveReason = incomingReason;
                        effectiveSource = incomingSource;
                        effectiveVersion = incomingVersion > 0L ? incomingVersion : now;
                        effectivePauseObj = incomingPauseState;
                    }
                } else if (incomingPausedUntil > now) {
                    if (nativeClearedAt > 0L && incomingVersion > 0L && incomingVersion <= nativeClearedAt) {
                        // Incoming is stale (older than native clear tombstone)
                        effectivePausedUntil = 0L;
                        effectiveReason = "";
                    } else {
                        effectivePausedUntil = incomingPausedUntil;
                        effectiveReason = incomingReason;
                        effectiveSource = incomingSource;
                        effectiveVersion = incomingVersion > 0L ? incomingVersion : now;
                        effectivePauseObj = incomingPauseState;
                    }
                } else if (nativePausedUntil > now) {
                    if (incomingClearedAt > 0L && nativeVersion <= incomingClearedAt) {
                        effectivePausedUntil = 0L;
                        effectiveReason = "";
                    } else {
                        effectivePausedUntil = nativePausedUntil;
                        effectiveReason = nativeReason;
                        effectiveSource = nativeSource;
                        effectiveVersion = nativeVersion;
                        effectivePauseObj = nativePauseObj;
                    }
                }

                incoming.put("pausedUntil", effectivePausedUntil);
                incoming.put("pauseReason", effectiveReason);
                incoming.put("pauseSource", effectivePausedUntil > now ? effectiveSource : "");

                // Reconcile dndToday / doNotDisturbToday against native AiCapabilityGuard (device local timezone)
                com.aistudio.aiphone.guard.AiCapabilityGuard.PauseStateSnapshot guardSnap =
                    com.aistudio.aiphone.guard.AiCapabilityGuard.getStateSnapshot(context);
                if (guardSnap.paused) {
                    incoming.put("dndToday", true);
                    incoming.put("dndDate", guardSnap.pausedDateLocal);
                    incoming.put("doNotDisturbToday", true);
                    incoming.put("doNotDisturbDate", guardSnap.pausedDateLocal);
                } else {
                    String todayLocal = com.aistudio.aiphone.guard.AiCapabilityGuard.getLocalDateStr(now);
                    String incomingDndDate = incoming.optString("dndDate", incoming.optString("doNotDisturbDate", ""));
                    long incomingPauseTs = incoming.optLong("masterPauseUpdatedAt", 0L);
                    long nativeChangeTs = Math.max(guardSnap.lastAutoResumedAtMs, guardSnap.lastManualChangedAtMs);
                    if (incoming.optBoolean("dndToday", false) || incoming.optBoolean("doNotDisturbToday", false)) {
                        if ((!incomingDndDate.isEmpty() && !todayLocal.equals(incomingDndDate))
                            || (nativeChangeTs > 0L && incomingPauseTs <= nativeChangeTs)) {
                            incoming.put("dndToday", false);
                            incoming.put("dndDate", "");
                            incoming.put("doNotDisturbToday", false);
                            incoming.put("doNotDisturbDate", "");
                        }
                    }
                }

                // Merge quotaExhaustedUntil
                long incomingQuota = incoming.optLong("quotaExhaustedUntil", 0L);
                long nativeQuota = sp.getLong(KEY_QUOTA_EXHAUSTED_UNTIL, 0L);
                long effectiveQuota = Math.max(incomingQuota, nativeQuota);

                SharedPreferences.Editor editor = sp.edit();
                editor.putString(KEY_STATE_SNAPSHOT, incoming.toString());
                editor.putLong(KEY_NATIVE_PAUSED_UNTIL, effectivePausedUntil);
                editor.putString(KEY_NATIVE_PAUSE_REASON, effectiveReason != null ? effectiveReason : "");
                editor.putLong(KEY_NATIVE_PAUSE_VERSION, effectiveVersion);
                editor.putLong(KEY_NATIVE_PAUSE_CLEARED_AT, effectiveClearedAt);

                if (effectivePausedUntil <= now) {
                    editor.remove(KEY_NATIVE_PAUSE_STATE);
                } else {
                    JSONObject ps = effectivePauseObj != null ? effectivePauseObj : new JSONObject();
                    ps.put("pausedUntil", effectivePausedUntil);
                    ps.put("expiresAt", effectivePausedUntil);
                    ps.put("reason", effectiveReason != null ? effectiveReason : "");
                    ps.put("source", effectiveSource);
                    ps.put("version", effectiveVersion);
                    ps.put("allowDynamicReeval", PAUSE_SOURCE_AI_INFERRED.equals(effectiveSource));
                    if (!ps.has("createdAt")) ps.put("createdAt", now);
                    ps.put("updatedAt", now);
                    editor.putString(KEY_NATIVE_PAUSE_STATE, ps.toString());
                }
                editor.putLong(KEY_QUOTA_EXHAUSTED_UNTIL, effectiveQuota);

                // Merge per-character AI pauses (never wipe active newer native entries)
                JSONObject incomingCharPauses = incoming.optJSONObject("characterPauses");
                if (incomingCharPauses != null) {
                    JSONObject mergedCharPauses = new JSONObject(sp.getString(KEY_NATIVE_CHAR_PAUSES, "{}"));
                    Iterator<String> cpKeys = incomingCharPauses.keys();
                    while (cpKeys.hasNext()) {
                        String cid = cpKeys.next();
                        JSONObject incCp = incomingCharPauses.optJSONObject(cid);
                        if (incCp == null || incCp.optLong("pausedUntil", 0L) <= now) {
                            // Explicit null or expired in incoming clears older entry if no newer native entry
                            JSONObject exCp = mergedCharPauses.optJSONObject(cid);
                            long incVer = incCp != null ? incCp.optLong("version", incCp.optLong("clearedAt", now)) : now;
                            if (exCp == null || exCp.optLong("version", 0L) <= incVer) {
                                mergedCharPauses.remove(cid);
                            }
                            continue;
                        }
                        JSONObject exCp = mergedCharPauses.optJSONObject(cid);
                        if (exCp == null || incCp.optLong("version", 0L) >= exCp.optLong("version", 0L)) {
                            mergedCharPauses.put(cid, incCp);
                        }
                    }
                    editor.putString(KEY_NATIVE_CHAR_PAUSES, mergedCharPauses.toString());
                }

                // Merge character dormancy states (strictly keep highest lastUserMsgAt and latest manualDormant toggle)
                JSONObject incomingDormancy = incoming.optJSONObject("dormancyStates");
                if (incomingDormancy != null) {
                    JSONObject mergedDorm = new JSONObject(sp.getString(KEY_NATIVE_DORMANCY, "{}"));
                    Iterator<String> dKeys = incomingDormancy.keys();
                    while (dKeys.hasNext()) {
                        String cid = dKeys.next();
                        JSONObject incD = incomingDormancy.optJSONObject(cid);
                        if (incD == null) continue;
                        JSONObject exD = mergedDorm.optJSONObject(cid);
                        if (exD == null) {
                            mergedDorm.put(cid, incD);
                        } else {
                            long maxLastUser = Math.max(exD.optLong("lastUserMsgAt", 0L), incD.optLong("lastUserMsgAt", 0L));
                            exD.put("lastUserMsgAt", maxLastUser);
                            long incManualTs = incD.optLong("manualDormantUpdatedAt", 0L);
                            long exManualTs = exD.optLong("manualDormantUpdatedAt", 0L);
                            if (incManualTs >= exManualTs) {
                                exD.put("manualDormant", incD.optBoolean("manualDormant", false));
                                exD.put("manualDormantUpdatedAt", incManualTs);
                            }
                            exD.put("updatedAt", Math.max(exD.optLong("updatedAt", 0L), incD.optLong("updatedAt", now)));
                            mergedDorm.put(cid, exD);
                        }
                    }
                    editor.putString(KEY_NATIVE_DORMANCY, mergedDorm.toString());
                }

                if (incoming.has("episodes") && incoming.optJSONArray("episodes") != null) {
                    editor.putString(KEY_NATIVE_EPISODES, incoming.optJSONArray("episodes").toString());
                }
                if (incoming.has("runtimeState") && incoming.optJSONObject("runtimeState") != null) {
                    editor.putString(KEY_NATIVE_RUNTIME, incoming.optJSONObject("runtimeState").toString());
                }
                editor.commit();
                syncMemoryIndicesFromSnapshot(context, incoming);
            } catch (Exception e) {
                Log.w(TAG, "saveStateSnapshot parse error: " + e.getClass().getSimpleName());
            }
        }
    }

    public static void setMasterDndState(Context context, boolean paused, String pausedDateLocal) {
        if (context == null) return;
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                String raw = sp.getString(KEY_STATE_SNAPSHOT, null);
                if (raw == null || raw.trim().isEmpty()) {
                    return;
                }
                JSONObject obj = new JSONObject(raw);
                String dateVal = paused && pausedDateLocal != null ? pausedDateLocal : "";
                obj.put("dndToday", paused);
                obj.put("dndDate", dateVal);
                obj.put("doNotDisturbToday", paused);
                obj.put("doNotDisturbDate", dateVal);
                obj.put("masterPauseUpdatedAt", System.currentTimeMillis());
                sp.edit().putString(KEY_STATE_SNAPSHOT, obj.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "setMasterDndState failed: " + e.getClass().getSimpleName());
            }
        }
    }

    public static JSONObject loadStateSnapshot(Context context) {
        synchronized (LOCK) {
            try {
                long now = System.currentTimeMillis();
                SharedPreferences sp = prefs(context);
                String raw = sp.getString(KEY_STATE_SNAPSHOT, null);
                if (raw == null || raw.trim().isEmpty()) {
                    return null;
                }
                JSONObject obj = new JSONObject(raw);
                long nativePaused = sp.getLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
                if (nativePaused <= now) {
                    nativePaused = 0L;
                }
                obj.put("pausedUntil", nativePaused);
                obj.put("pauseReason", nativePaused > 0L ? sp.getString(KEY_NATIVE_PAUSE_REASON, "") : "");
                if (nativePaused > 0L) {
                    String pauseStateRaw = sp.getString(KEY_NATIVE_PAUSE_STATE, null);
                    if (pauseStateRaw != null && !pauseStateRaw.trim().isEmpty()) {
                        obj.put("pauseState", new JSONObject(pauseStateRaw));
                    }
                } else {
                    obj.remove("pauseState");
                }
                String charPausesRaw = sp.getString(KEY_NATIVE_CHAR_PAUSES, "{}");
                obj.put("characterPauses", new JSONObject(charPausesRaw != null ? charPausesRaw : "{}"));
                String dormancyRaw = sp.getString(KEY_NATIVE_DORMANCY, "{}");
                obj.put("dormancyStates", new JSONObject(dormancyRaw != null ? dormancyRaw : "{}"));
                String nativeEpisodes = sp.getString(KEY_NATIVE_EPISODES, null);
                if (nativeEpisodes != null) {
                    obj.put("episodes", new JSONArray(nativeEpisodes));
                }
                String nativeRuntime = sp.getString(KEY_NATIVE_RUNTIME, null);
                if (nativeRuntime != null) {
                    obj.put("runtimeState", new JSONObject(nativeRuntime));
                }
                return obj;
            } catch (Exception e) {
                Log.w(TAG, "loadStateSnapshot error: " + e.getClass().getSimpleName());
                return null;
            }
        }
    }

    public static void updateNativePausedUntil(Context context, long candidateUntilMs, String reason) {
        updateNativePausedUntil(context, candidateUntilMs, reason, null, "ai_inferred");
    }

    /**
     * Apply a pause update.
     * - AI_INFERRED pauses scoped to a character (`sourceAiId != null`) are stored in KEY_NATIVE_CHAR_PAUSES
     *   so one character never blocks other characters, and NEVER override USER_MANUAL / USER_EXPLICIT.
     * - USER_MANUAL / USER_EXPLICIT pauses are stored globally.
     */
    public static void updateNativePausedUntil(
        Context context,
        long candidateUntilMs,
        String reason,
        String sourceAiId,
        String category
    ) {
        long now = System.currentTimeMillis();
        if (candidateUntilMs <= now) return;
        String source = inferSourceFromCategory(category);
        if (PAUSE_SOURCE_AI_INFERRED.equals(source) && sourceAiId != null && !sourceAiId.trim().isEmpty()) {
            setCharacterAiInferredPause(context, sourceAiId.trim(), candidateUntilMs, reason, category);
            return;
        }
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            long existingUntil = sp.getLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
            String existingRaw = sp.getString(KEY_NATIVE_PAUSE_STATE, null);
            String existingSource = PAUSE_SOURCE_AI_INFERRED;
            if (existingRaw != null && !existingRaw.trim().isEmpty()) {
                try {
                    JSONObject ex = new JSONObject(existingRaw);
                    existingSource = ex.optString("source", inferSourceFromCategory(ex.optString("category", "ai_inferred")));
                } catch (Exception ignored) {
                }
            }
            if (existingUntil > now && pauseSourcePriority(existingSource) > pauseSourcePriority(source)) {
                // Never allow lower-priority pause to overwrite USER_MANUAL/USER_EXPLICIT
                return;
            }
            if (candidateUntilMs > existingUntil || existingUntil <= now || pauseSourcePriority(source) > pauseSourcePriority(existingSource)) {
                String finalReason = reason != null ? reason : "临时免打扰";
                SharedPreferences.Editor ed = sp.edit()
                    .putLong(KEY_NATIVE_PAUSED_UNTIL, candidateUntilMs)
                    .putString(KEY_NATIVE_PAUSE_REASON, finalReason)
                    .putLong(KEY_NATIVE_PAUSE_VERSION, now);
                try {
                    JSONObject ps = new JSONObject();
                    ps.put("pausedUntil", candidateUntilMs);
                    ps.put("expiresAt", candidateUntilMs);
                    ps.put("reason", finalReason);
                    ps.put("source", source);
                    ps.put("allowDynamicReeval", PAUSE_SOURCE_AI_INFERRED.equals(source));
                    if (sourceAiId != null && !sourceAiId.isEmpty()) {
                        ps.put("sourceAiId", sourceAiId);
                    }
                    ps.put("category", category != null ? category : "ai_inferred");
                    ps.put("createdAt", now);
                    ps.put("updatedAt", now);
                    ps.put("version", now);
                    ed.putString(KEY_NATIVE_PAUSE_STATE, ps.toString());
                } catch (Exception ignored) {
                }
                ed.commit();
            }
        }
    }

    public static void setCharacterAiInferredPause(
        Context context,
        String aiId,
        long candidateUntilMs,
        String reason,
        String category
    ) {
        if (context == null || aiId == null || aiId.trim().isEmpty()) return;
        long now = System.currentTimeMillis();
        // AI-inferred pause must always have a finite upper bound (max 24h)
        long cappedUntil = Math.min(candidateUntilMs, now + 24L * 3600_000L);
        if (cappedUntil <= now) return;
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONObject map = new JSONObject(sp.getString(KEY_NATIVE_CHAR_PAUSES, "{}"));
                JSONObject ps = new JSONObject();
                ps.put("characterId", aiId);
                ps.put("pausedUntil", cappedUntil);
                ps.put("expiresAt", cappedUntil);
                ps.put("reason", reason != null ? reason : "AI 推测暂时不宜打扰");
                ps.put("source", PAUSE_SOURCE_AI_INFERRED);
                ps.put("category", category != null ? category : "ai_inferred");
                ps.put("allowDynamicReeval", true);
                ps.put("createdAt", now);
                ps.put("updatedAt", now);
                ps.put("version", now);
                map.put(aiId, ps);
                sp.edit().putString(KEY_NATIVE_CHAR_PAUSES, map.toString()).commit();
            } catch (Exception ignored) {
            }
        }
    }

    public static void clearCharacterAiInferredPause(Context context, String aiId, String reason) {
        if (context == null || aiId == null || aiId.trim().isEmpty()) return;
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONObject map = new JSONObject(sp.getString(KEY_NATIVE_CHAR_PAUSES, "{}"));
                JSONObject existing = map.optJSONObject(aiId);
                if (existing != null && PAUSE_SOURCE_AI_INFERRED.equals(existing.optString("source", PAUSE_SOURCE_AI_INFERRED))) {
                    map.remove(aiId);
                    sp.edit().putString(KEY_NATIVE_CHAR_PAUSES, map.toString()).commit();
                    Log.i(TAG, "Cleared AI_INFERRED pause for " + aiId + ": " + reason);
                }
            } catch (Exception ignored) {
            }
        }
    }

    public static JSONObject getEffectivePauseForCharacter(Context context, String aiId, long now) {
        if (context == null) return null;
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                long globalUntil = sp.getLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
                if (globalUntil > now) {
                    String raw = sp.getString(KEY_NATIVE_PAUSE_STATE, null);
                    JSONObject g = (raw != null && !raw.trim().isEmpty()) ? new JSONObject(raw) : new JSONObject();
                    g.put("pausedUntil", globalUntil);
                    if (!g.has("reason")) g.put("reason", sp.getString(KEY_NATIVE_PAUSE_REASON, ""));
                    if (!g.has("source")) g.put("source", PAUSE_SOURCE_USER_MANUAL);
                    return g;
                }
                if (aiId != null && !aiId.trim().isEmpty()) {
                    JSONObject map = new JSONObject(sp.getString(KEY_NATIVE_CHAR_PAUSES, "{}"));
                    JSONObject cp = map.optJSONObject(aiId);
                    if (cp != null && cp.optLong("pausedUntil", 0L) > now) {
                        return cp;
                    }
                }
            } catch (Exception ignored) {
            }
            return null;
        }
    }

    public static JSONObject loadDormancyStates(Context context) {
        if (context == null) return new JSONObject();
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_NATIVE_DORMANCY, "{}");
                return new JSONObject(raw != null ? raw : "{}");
            } catch (Exception ignored) {
                return new JSONObject();
            }
        }
    }

    public static void saveDormancyStates(Context context, JSONObject states) {
        if (context == null || states == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_NATIVE_DORMANCY, states.toString()).commit();
        }
    }

    public static void recordMinimalDailyEval(Context context, String aiId, String dateStr, long nowMs) {
        if (context == null || aiId == null || aiId.isEmpty()) return;
        synchronized (LOCK) {
            try {
                JSONObject all = loadDormancyStates(context);
                JSONObject st = all.optJSONObject(aiId);
                if (st == null) {
                    st = new JSONObject();
                    st.put("characterId", aiId);
                }
                st.put("lastDailyEvalDate", dateStr);
                st.put("lastMinimalEvalAt", nowMs);
                st.put("updatedAt", nowMs);
                all.put(aiId, st);
                prefs(context).edit().putString(KEY_NATIVE_DORMANCY, all.toString()).commit();
            } catch (Exception ignored) {
            }
        }
    }

    /**
     * Idempotent startup / worker / upgrade cleanup:
     * - Removes expired global & per-character pauses
     * - Closes expired WAIT episodes so they never block future triggers
     * - Cancels orphaned pending follow-up steps on closed/cancelled/answered episodes
     * - Releases stale execution locks older than LOCK_TTL_MS
     */
    public static void cleanupExpiredAndStaleState(Context context, long now) {
        if (context == null) return;
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                SharedPreferences.Editor ed = sp.edit();
                boolean dirty = false;

                // 1. Stale execution lock
                long lockAt = sp.getLong(KEY_EXECUTION_LOCK_AT, 0L);
                if (lockAt > 0L && (now - lockAt) >= LOCK_TTL_MS) {
                    ed.putLong(KEY_EXECUTION_LOCK_AT, 0L);
                    dirty = true;
                }

                // 2. Expired global pause
                long globalUntil = sp.getLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
                if (globalUntil > 0L && globalUntil <= now) {
                    ed.putLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
                    ed.putString(KEY_NATIVE_PAUSE_REASON, "");
                    ed.remove(KEY_NATIVE_PAUSE_STATE);
                    dirty = true;
                }

                // 3. Expired per-character AI pauses
                JSONObject charPauses = new JSONObject(sp.getString(KEY_NATIVE_CHAR_PAUSES, "{}"));
                JSONArray expiredCharKeys = new JSONArray();
                Iterator<String> cpIt = charPauses.keys();
                while (cpIt.hasNext()) {
                    String k = cpIt.next();
                    JSONObject cp = charPauses.optJSONObject(k);
                    if (cp == null || cp.optLong("pausedUntil", 0L) <= now) {
                        expiredCharKeys.put(k);
                    }
                }
                if (expiredCharKeys.length() > 0) {
                    for (int i = 0; i < expiredCharKeys.length(); i++) {
                        charPauses.remove(expiredCharKeys.optString(i));
                    }
                    ed.putString(KEY_NATIVE_CHAR_PAUSES, charPauses.toString());
                    dirty = true;
                }

                // 4. Clean expired WAIT episodes & orphaned pending follow-ups
                JSONArray episodes = new JSONArray(sp.getString(KEY_NATIVE_EPISODES, "[]"));
                boolean epChanged = false;
                for (int i = 0; i < episodes.length(); i++) {
                    JSONObject ep = episodes.optJSONObject(i);
                    if (ep == null) continue;
                    String status = ep.optString("status", "");
                    boolean isTerminal = "answered".equals(status) || "completed".equals(status)
                        || "cancelled".equals(status) || "closed".equals(status);
                    JSONArray plan = ep.optJSONArray("followUpPlan");

                    if (isTerminal && plan != null) {
                        for (int j = 0; j < plan.length(); j++) {
                            JSONObject s = plan.optJSONObject(j);
                            if (s != null && "pending".equals(s.optString("status", ""))) {
                                s.put("status", "cancelled");
                                s.put("cancelReason", "migrated_orphan_terminal_episode");
                                plan.put(j, s);
                                epChanged = true;
                            }
                        }
                        ep.put("followUpPlan", plan);
                    } else if ("scheduled".equals(status) || "active".equals(status) || "waiting_for_user".equals(status)) {
                        long waitExpiresAt = ep.optLong("waitExpiresAt", ep.optLong("nextCheckAt", 0L));
                        long startedAt = ep.optLong("startedAt", ep.optLong("updatedAt", now));
                        boolean expiredWait = "scheduled".equals(status) && waitExpiresAt > 0L && waitExpiresAt <= now;
                        boolean staleActive = ("active".equals(status) || "waiting_for_user".equals(status))
                            && (now - startedAt) > 24L * 3600_000L;
                        if (expiredWait || staleActive) {
                            ep.put("status", "closed");
                            ep.put("closedAt", now);
                            ep.put("updatedAt", now);
                            ep.put("endReason", expiredWait ? "wait_expired" : "stale_episode_cleaned");
                            if (plan != null) {
                                for (int j = 0; j < plan.length(); j++) {
                                    JSONObject s = plan.optJSONObject(j);
                                    if (s != null && "pending".equals(s.optString("status", ""))) {
                                        s.put("status", "cancelled");
                                        s.put("cancelReason", expiredWait ? "wait_expired" : "stale_episode_cleaned");
                                        plan.put(j, s);
                                    }
                                }
                                ep.put("followUpPlan", plan);
                            }
                            epChanged = true;
                        }
                    }
                    episodes.put(i, ep);
                }
                if (epChanged) {
                    ed.putString(KEY_NATIVE_EPISODES, episodes.toString());
                    dirty = true;
                }

                // 5. Expired backoff / quota timestamps
                if (sp.getLong(KEY_BACKOFF_UNTIL, 0L) > 0L && sp.getLong(KEY_BACKOFF_UNTIL, 0L) <= now) {
                    ed.putLong(KEY_BACKOFF_UNTIL, 0L);
                    dirty = true;
                }

                if (dirty) {
                    ed.commit();
                }
            } catch (Exception e) {
                Log.w(TAG, "cleanupExpiredAndStaleState warning: " + e.getClass().getSimpleName());
            }
        }
    }

    public static long getNativePausedUntil(Context context) {
        synchronized (LOCK) {
            long until = prefs(context).getLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
            return until > System.currentTimeMillis() ? until : 0L;
        }
    }

    public static String getNativePauseReason(Context context) {
        synchronized (LOCK) {
            return getNativePausedUntil(context) > 0L ? prefs(context).getString(KEY_NATIVE_PAUSE_REASON, "") : "";
        }
    }

    public static JSONArray loadNativeEpisodes(Context context) {
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_NATIVE_EPISODES, "[]");
                return new JSONArray(raw != null ? raw : "[]");
            } catch (Exception e) {
                return new JSONArray();
            }
        }
    }

    public static void saveNativeEpisodes(Context context, JSONArray episodes) {
        if (episodes == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_NATIVE_EPISODES, episodes.toString()).commit();
        }
    }

    public static JSONObject loadNativeRuntime(Context context) {
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_NATIVE_RUNTIME, "{}");
                return new JSONObject(raw != null ? raw : "{}");
            } catch (Exception e) {
                return new JSONObject();
            }
        }
    }

    public static void saveNativeRuntime(Context context, JSONObject runtime) {
        if (runtime == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_NATIVE_RUNTIME, runtime.toString()).commit();
        }
    }

    private static Set<String> loadIdSet(Context context, String key) {
        Set<String> set = new HashSet<>();
        try {
            String raw = prefs(context).getString(key, "[]");
            JSONArray arr = new JSONArray(raw != null ? raw : "[]");
            for (int i = 0; i < arr.length(); i++) {
                String val = arr.optString(i, "");
                if (!val.isEmpty()) set.add(val);
            }
        } catch (Exception ignored) {
        }
        return set;
    }

    private static void addIdToSet(Context context, String key, String id) {
        if (id == null || id.trim().isEmpty()) return;
        try {
            String raw = prefs(context).getString(key, "[]");
            JSONArray arr = new JSONArray(raw != null ? raw : "[]");
            for (int i = 0; i < arr.length(); i++) {
                if (id.equals(arr.optString(i, ""))) {
                    return;
                }
            }
            arr.put(id);
            JSONArray trimmed = arr;
            if (arr.length() > MAX_ID_HISTORY) {
                trimmed = new JSONArray();
                for (int i = arr.length() - MAX_ID_HISTORY; i < arr.length(); i++) {
                    trimmed.put(arr.optString(i, ""));
                }
            }
            prefs(context).edit().putString(key, trimmed.toString()).commit();
        } catch (Exception ignored) {
        }
    }

    public static boolean isMessageIdExecuted(Context context, String messageId) {
        synchronized (LOCK) {
            return loadIdSet(context, KEY_EXECUTED_MSG_IDS).contains(messageId);
        }
    }

    public static void markMessageIdExecuted(Context context, String messageId) {
        synchronized (LOCK) {
            addIdToSet(context, KEY_EXECUTED_MSG_IDS, messageId);
        }
    }

    public static boolean isStepIdExecuted(Context context, String compositeStepKey) {
        synchronized (LOCK) {
            return loadIdSet(context, KEY_EXECUTED_STEP_IDS).contains(compositeStepKey);
        }
    }

    public static void markStepIdExecuted(Context context, String compositeStepKey) {
        synchronized (LOCK) {
            addIdToSet(context, KEY_EXECUTED_STEP_IDS, compositeStepKey);
        }
    }

    public static boolean isEventIdHandled(Context context, String eventId) {
        synchronized (LOCK) {
            return loadIdSet(context, KEY_HANDLED_EVENT_IDS).contains(eventId);
        }
    }

    public static void markEventIdHandled(Context context, String eventId) {
        synchronized (LOCK) {
            addIdToSet(context, KEY_HANDLED_EVENT_IDS, eventId);
        }
    }

    /**
     * Atomically append a confirmed background message to the pending inbox queue.
     * Returns true ONLY if messageId was not previously executed/enqueued.
     */
    public static boolean enqueuePendingInboxMessage(Context context, JSONObject messageObj) {
        if (context == null || messageObj == null) return false;
        String msgId = messageObj.optString("id", "");
        if (msgId.isEmpty()) return false;

        synchronized (LOCK) {
            if (loadIdSet(context, KEY_EXECUTED_MSG_IDS).contains(msgId)) {
                return false;
            }
            try {
                SharedPreferences sp = prefs(context);
                JSONArray queue = new JSONArray(sp.getString(KEY_PENDING_INBOX, "[]"));
                for (int i = 0; i < queue.length(); i++) {
                    JSONObject existing = queue.optJSONObject(i);
                    if (existing != null && msgId.equals(existing.optString("id", ""))) {
                        return false;
                    }
                }
                queue.put(messageObj);
                boolean committed = sp.edit().putString(KEY_PENDING_INBOX, queue.toString()).commit();
                if (committed) {
                    addIdToSet(context, KEY_EXECUTED_MSG_IDS, msgId);
                }
                return committed;
            } catch (Exception e) {
                Log.w(TAG, "enqueuePendingInboxMessage failed: " + e.getClass().getSimpleName());
                return false;
            }
        }
    }

    /** Store a privacy-safe API monitor entry created while the WebView is closed. */
    public static boolean enqueuePendingApiLog(Context context, JSONObject logObj) {
        if (context == null || logObj == null) return false;
        String logId = logObj.optString("id", "");
        if (logId.isEmpty()) return false;
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONArray queue = new JSONArray(sp.getString(KEY_PENDING_API_LOGS, "[]"));
                for (int i = 0; i < queue.length(); i++) {
                    JSONObject existing = queue.optJSONObject(i);
                    if (existing != null && logId.equals(existing.optString("id", ""))) return false;
                }
                queue.put(logObj);
                JSONArray trimmed = queue;
                if (queue.length() > 200) {
                    trimmed = new JSONArray();
                    for (int i = queue.length() - 200; i < queue.length(); i++) {
                        trimmed.put(queue.optJSONObject(i));
                    }
                }
                return sp.edit().putString(KEY_PENDING_API_LOGS, trimmed.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "enqueuePendingApiLog failed: " + e.getClass().getSimpleName());
                return false;
            }
        }
    }

    public static boolean attachMessageIdsToApiLog(Context context, String requestId, JSONArray messageIds) {
        if (context == null || requestId == null || requestId.isEmpty() || messageIds == null || messageIds.length() == 0) {
            return false;
        }
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONArray queue = new JSONArray(sp.getString(KEY_PENDING_API_LOGS, "[]"));
                boolean updated = false;
                for (int i = 0; i < queue.length(); i++) {
                    JSONObject existing = queue.optJSONObject(i);
                    if (existing != null && requestId.equals(existing.optString("requestId", ""))) {
                        existing.put("messageIds", messageIds);
                        queue.put(i, existing);
                        updated = true;
                        break;
                    }
                }
                if (updated) {
                    return sp.edit().putString(KEY_PENDING_API_LOGS, queue.toString()).commit();
                }
            } catch (Exception e) {
                Log.w(TAG, "attachMessageIdsToApiLog failed: " + e.getClass().getSimpleName());
            }
            return false;
        }
    }

    /**
     * Upsert a privacy-safe AI activity log record keyed by eventId (or id).
     * Guarantees 1 proactive attempt (eventId) = 1 AiActivityLog record across its lifecycle.
     */
    public static boolean upsertPendingActivityLog(Context context, JSONObject logObj) {
        if (context == null || logObj == null) return false;
        String eventId = logObj.optString("eventId", "").trim();
        String logId = logObj.optString("id", "").trim();
        if (eventId.isEmpty() && logId.isEmpty()) return false;

        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONArray queue = new JSONArray(sp.getString(KEY_PENDING_ACTIVITY_LOGS, "[]"));
                int existingIdx = -1;
                JSONObject existing = null;

                for (int i = 0; i < queue.length(); i++) {
                    JSONObject item = queue.optJSONObject(i);
                    if (item == null) continue;
                    if (!eventId.isEmpty() && eventId.equals(item.optString("eventId", ""))) {
                        existingIdx = i;
                        existing = item;
                        break;
                    }
                    if (!logId.isEmpty() && logId.equals(item.optString("id", ""))) {
                        existingIdx = i;
                        existing = item;
                        break;
                    }
                }

                if (existing != null && existingIdx >= 0) {
                    JSONObject merged = new JSONObject(existing.toString());
                    Iterator<String> keys = logObj.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        if ("id".equals(k) || "createdAt".equals(k) || "timestamp".equals(k)) continue;
                        Object val = logObj.opt(k);
                        if (val != null && val != JSONObject.NULL) {
                            merged.put(k, val);
                        }
                    }
                    boolean apiMade = existing.optBoolean("apiCallMade", false) || logObj.optBoolean("apiCallMade", false);
                    merged.put("apiCallMade", apiMade);
                    if (!apiMade) {
                        merged.put("tokenUsed", 0);
                    } else if (logObj.has("tokenUsed") && logObj.optInt("tokenUsed", 0) > 0) {
                        merged.put("tokenUsed", logObj.optInt("tokenUsed", 0));
                    }
                    if ("SENT".equals(logObj.optString("status", ""))) {
                        merged.remove("failureReason");
                        merged.remove("blockReason");
                    }
                    queue.put(existingIdx, merged);
                } else {
                    queue.put(logObj);
                }

                JSONArray trimmed = queue;
                if (queue.length() > 300) {
                    trimmed = new JSONArray();
                    for (int i = queue.length() - 300; i < queue.length(); i++) {
                        trimmed.put(queue.optJSONObject(i));
                    }
                }
                return sp.edit().putString(KEY_PENDING_ACTIVITY_LOGS, trimmed.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "upsertPendingActivityLog failed: " + e.getClass().getSimpleName());
                return false;
            }
        }
    }

    /**
     * Non-destructive read of pending inbox items & delta state for WebView sync.
     * Caller MUST invoke ackPendingInbox() ONLY AFTER IndexedDB persistence succeeds.
     */
    public static JSONObject peekPendingInbox(Context context) {
        synchronized (LOCK) {
            JSONObject result = new JSONObject();
            try {
                long now = System.currentTimeMillis();
                SharedPreferences sp = prefs(context);
                result.put("messages", new JSONArray(sp.getString(KEY_PENDING_INBOX, "[]")));
                result.put("apiLogs", new JSONArray(sp.getString(KEY_PENDING_API_LOGS, "[]")));
                result.put("activityLogs", new JSONArray(sp.getString(KEY_PENDING_ACTIVITY_LOGS, "[]")));
                result.put("backgroundEvaluations", new JSONArray(sp.getString(KEY_PENDING_BG_EVALUATIONS, "[]")));
                long pausedUntil = sp.getLong(KEY_NATIVE_PAUSED_UNTIL, 0L);
                result.put("pausedUntil", pausedUntil > now ? pausedUntil : 0L);
                result.put("pauseReason", pausedUntil > now ? sp.getString(KEY_NATIVE_PAUSE_REASON, "") : "");
                result.put("pauseClearedAt", sp.getLong(KEY_NATIVE_PAUSE_CLEARED_AT, 0L));
                result.put("pauseVersion", sp.getLong(KEY_NATIVE_PAUSE_VERSION, 0L));
                String pauseStateRaw = sp.getString(KEY_NATIVE_PAUSE_STATE, null);
                if (pausedUntil > now && pauseStateRaw != null && !pauseStateRaw.trim().isEmpty()) {
                    result.put("pauseState", new JSONObject(pauseStateRaw));
                }
                result.put("characterPauses", new JSONObject(sp.getString(KEY_NATIVE_CHAR_PAUSES, "{}")));
                result.put("dormancyStates", new JSONObject(sp.getString(KEY_NATIVE_DORMANCY, "{}")));
                result.put("episodes", new JSONArray(sp.getString(KEY_NATIVE_EPISODES, "[]")));
                result.put("runtimeState", new JSONObject(sp.getString(KEY_NATIVE_RUNTIME, "{}")));
                result.put("quotaExhaustedUntil", sp.getLong(KEY_QUOTA_EXHAUSTED_UNTIL, 0L));
                result.put("lastInspectionAt", sp.getLong(KEY_LAST_INSPECTION_AT, 0L));
                result.put("lastInspectionSummary", sp.getString(KEY_LAST_INSPECTION_SUMMARY, ""));
                result.put("executedStepIds", new JSONArray(sp.getString(KEY_EXECUTED_STEP_IDS, "[]")));
                result.put("executedMessageIds", new JSONArray(sp.getString(KEY_EXECUTED_MSG_IDS, "[]")));
                result.put("handledEventIds", new JSONArray(sp.getString(KEY_HANDLED_EVENT_IDS, "[]")));
            } catch (Exception e) {
                Log.w(TAG, "peekPendingInbox error: " + e.getClass().getSimpleName());
            }
            return result;
        }
    }

    /**
     * Remove ONLY the explicitly ACKed IDs from pending native queues.
     * Unconfirmed items remain safely persisted until next successful sync.
     */
    public static int ackPendingInbox(
        Context context,
        JSONArray ackMsgIds,
        JSONArray ackApiLogIds,
        JSONArray ackActivityLogIds,
        JSONArray ackEvalIds
    ) {
        if (context == null) return 0;
        synchronized (LOCK) {
            int removedTotal = 0;
            try {
                SharedPreferences sp = prefs(context);
                SharedPreferences.Editor ed = sp.edit();
                boolean changed = false;

                int r1 = removeAckedFromQueue(sp, ed, KEY_PENDING_INBOX, "id", ackMsgIds);
                if (r1 > 0) { removedTotal += r1; changed = true; }

                int r2 = removeAckedFromQueue(sp, ed, KEY_PENDING_API_LOGS, "id", ackApiLogIds);
                if (r2 > 0) { removedTotal += r2; changed = true; }

                int r3 = removeAckedFromQueue(sp, ed, KEY_PENDING_ACTIVITY_LOGS, "id", ackActivityLogIds);
                if (r3 > 0) { removedTotal += r3; changed = true; }

                int r4 = removeAckedFromQueue(sp, ed, KEY_PENDING_BG_EVALUATIONS, "id", ackEvalIds);
                if (r4 > 0) { removedTotal += r4; changed = true; }

                if (changed) {
                    ed.commit();
                }
            } catch (Exception e) {
                Log.w(TAG, "ackPendingInbox error: " + e.getClass().getSimpleName());
            }
            return removedTotal;
        }
    }

    private static int removeAckedFromQueue(
        SharedPreferences sp,
        SharedPreferences.Editor ed,
        String key,
        String idField,
        JSONArray ackIds
    ) {
        if (ackIds == null || ackIds.length() == 0) return 0;
        Set<String> ackSet = new HashSet<>();
        for (int i = 0; i < ackIds.length(); i++) {
            String val = ackIds.optString(i, "");
            if (!val.isEmpty()) ackSet.add(val);
        }
        if (ackSet.isEmpty()) return 0;
        try {
            JSONArray queue = new JSONArray(sp.getString(key, "[]"));
            JSONArray kept = new JSONArray();
            int removed = 0;
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item == null) {
                    removed++;
                    continue;
                }
                String idVal = item.optString(idField, "");
                if (!idVal.isEmpty() && ackSet.contains(idVal)) {
                    removed++;
                } else if (idVal.isEmpty() && "id".equals(idField) && ackSet.contains(item.optString("eventId", ""))) {
                    removed++;
                } else {
                    kept.put(item);
                }
            }
            if (removed > 0) {
                ed.putString(key, kept.toString());
            }
            return removed;
        } catch (Exception ignored) {
            return 0;
        }
    }

    /**
     * Kept for compatibility: non-destructive peek (no longer wipes unconfirmed items).
     */
    public static JSONObject drainPendingInbox(Context context) {
        return peekPendingInbox(context);
    }

    public static boolean enqueuePendingBgEvaluation(Context context, JSONObject evalObj) {
        if (context == null || evalObj == null) return false;
        synchronized (LOCK) {
            try {
                if (!evalObj.has("id") || evalObj.optString("id", "").isEmpty()) {
                    evalObj.put("id", "bgeval_" + System.currentTimeMillis() + "_" + Math.abs(evalObj.toString().hashCode()));
                }
                SharedPreferences sp = prefs(context);
                JSONArray queue = new JSONArray(sp.getString(KEY_PENDING_BG_EVALUATIONS, "[]"));
                queue.put(evalObj);
                JSONArray trimmed = queue;
                if (queue.length() > 200) {
                    trimmed = new JSONArray();
                    for (int i = queue.length() - 200; i < queue.length(); i++) {
                        trimmed.put(queue.optJSONObject(i));
                    }
                }
                return sp.edit().putString(KEY_PENDING_BG_EVALUATIONS, trimmed.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "enqueuePendingBgEvaluation failed: " + e.getClass().getSimpleName());
                return false;
            }
        }
    }

    public static void markQuotaExhausted(Context context, long cooldownMs) {
        synchronized (LOCK) {
            long until = System.currentTimeMillis() + Math.max(60_000L, cooldownMs);
            prefs(context).edit().putLong(KEY_QUOTA_EXHAUSTED_UNTIL, until).commit();
        }
    }

    public static long getQuotaExhaustedUntil(Context context) {
        synchronized (LOCK) {
            return prefs(context).getLong(KEY_QUOTA_EXHAUSTED_UNTIL, 0L);
        }
    }

    public static void recordApiFailureBackoff(Context context) {
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            int failures = Math.min(5, sp.getInt(KEY_CONSECUTIVE_FAILURES, 0) + 1);
            // Exponential backoff: 10m, 20m, 40m, 60m, 60m
            long delayMs = Math.min(60L, 10L * (1L << (failures - 1))) * 60_000L;
            sp.edit()
                .putInt(KEY_CONSECUTIVE_FAILURES, failures)
                .putLong(KEY_BACKOFF_UNTIL, System.currentTimeMillis() + delayMs)
                .commit();
        }
    }

    public static void resetApiFailureBackoff(Context context) {
        synchronized (LOCK) {
            prefs(context).edit()
                .putInt(KEY_CONSECUTIVE_FAILURES, 0)
                .putLong(KEY_BACKOFF_UNTIL, 0L)
                .commit();
        }
    }

    public static long getBackoffUntil(Context context) {
        synchronized (LOCK) {
            return prefs(context).getLong(KEY_BACKOFF_UNTIL, 0L);
        }
    }

    public static void recordInspectionMeta(Context context, String summary) {
        recordLastInspection(context, System.currentTimeMillis(), summary);
    }

    public static void recordLastInspection(Context context, long atMs, String summary) {
        synchronized (LOCK) {
            prefs(context).edit()
                .putLong(KEY_LAST_INSPECTION_AT, atMs)
                .putString(KEY_LAST_INSPECTION_SUMMARY, summary != null ? summary : "")
                .commit();
        }
    }

    public static long getLastInspectionAt(Context context) {
        synchronized (LOCK) {
            return prefs(context).getLong(KEY_LAST_INSPECTION_AT, 0L);
        }
    }

    public static String getLastInspectionSummary(Context context) {
        synchronized (LOCK) {
            return prefs(context).getString(KEY_LAST_INSPECTION_SUMMARY, "等待首次后台巡检");
        }
    }

    // ==================== Module 01: Real Device Life State Perception ====================

    /** Classify Android package name into coarse non-sensitive category without logging app contents. */
    public static String classifyAppCategory(String packageName) {
        if (packageName == null || packageName.trim().isEmpty()) return "none";
        String pkg = packageName.trim().toLowerCase(java.util.Locale.US);
        if (pkg.contains("launcher") || pkg.contains("systemui") || pkg.contains("home")) {
            return "none";
        }
        if (pkg.contains("xhs") || pkg.contains("xingin") || pkg.contains("xiaohongshu")
            || pkg.contains("weibo") || pkg.contains("zhihu") || pkg.contains("douban")
            || pkg.contains("twitter") || pkg.contains("instagram") || pkg.contains("reddit")
            || pkg.contains("tieba") || pkg.contains("wechat") || pkg.contains("tencent.mm")
            || pkg.contains("mobileqq") || pkg.contains("telegram") || pkg.contains("discord")) {
            return "social";
        }
        if (pkg.contains("aweme") || pkg.contains("tiktok") || pkg.contains("douyin")
            || pkg.contains("bilibili") || pkg.contains("bili") || pkg.contains("kuaishou")
            || pkg.contains("youtube") || pkg.contains("netflix") || pkg.contains("youku")
            || pkg.contains("iqiyi") || pkg.contains("qqlive") || pkg.contains("video")) {
            return "video";
        }
        if (pkg.contains("game") || pkg.contains("tmgp") || pkg.contains("mihoyo")
            || pkg.contains("genshin") || pkg.contains("starrail") || pkg.contains("pubgm")
            || pkg.contains("sgame") || pkg.contains("netease.dwrg") || pkg.contains("clash")
            || pkg.contains("unity") || pkg.contains("epicgames")) {
            return "game";
        }
        if (pkg.contains("feishu") || pkg.contains("lark") || pkg.contains("dingtalk")
            || pkg.contains("wework") || pkg.contains("office") || pkg.contains("docs")
            || pkg.contains("notion") || pkg.contains("slack") || pkg.contains("teams")
            || pkg.contains("wps") || pkg.contains("outlook") || pkg.contains("mail")) {
            return "work";
        }
        return "other";
    }

    private static JSONObject loadRawDeviceLifeStateLocked(SharedPreferences sp) {
        try {
            String raw = sp.getString(KEY_DEVICE_LIFE_STATE, "{}");
            return new JSONObject(raw != null ? raw : "{}");
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    /** Check whether OS-level foreground app sensing permission (Accessibility or UsageStats) is granted. */
    private static boolean hasSystemAppSensingGrant(Context context) {
        if (context == null) return false;
        try {
            if (com.aistudio.aiphone.services.AiAccessibilityService.getInstance() != null) {
                return true;
            }
        } catch (Throwable ignored) {
        }
        try {
            android.app.AppOpsManager appOps = (android.app.AppOpsManager) context.getSystemService(Context.APP_OPS_SERVICE);
            if (appOps != null) {
                int mode;
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                    mode = appOps.unsafeCheckOpNoThrow(
                        android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
                        android.os.Process.myUid(),
                        context.getPackageName()
                    );
                } else {
                    mode = appOps.checkOpNoThrow(
                        android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
                        android.os.Process.myUid(),
                        context.getPackageName()
                    );
                }
                return mode == android.app.AppOpsManager.MODE_ALLOWED;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    /** Re-verify full app-detail sensing gate for a specific package (default DENY). */
    private static boolean canSensePackageDetail(Context context, String pkg) {
        if (context == null || pkg == null || pkg.trim().isEmpty()) return false;
        try {
            if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) return false;
            if (!com.aistudio.aiphone.applock.AppLockStore.isMonitoringEnabled(context)) return false;
            if (!hasSystemAppSensingGrant(context)) return false;
            java.util.Set<String> allowSet = com.aistudio.aiphone.applock.AppLockStore.getMonitoredPackagesSet(context);
            // Default DENY: empty monitored list MUST NOT permit all apps!
            if (allowSet == null || allowSet.isEmpty() || !allowSet.contains(pkg)) return false;
            return com.aistudio.aiphone.applock.SceneSession.rule(context, pkg).optBoolean("allowSense", false);
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** Event-driven recorder called from ACTION_SCREEN_OFF / ACTION_SCREEN_ON / ACTION_USER_PRESENT. */
    public static void recordDeviceScreenEvent(Context context, String action, long nowMs) {
        if (context == null || action == null) return;
        boolean paused = false;
        try {
            paused = com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context);
        } catch (Throwable ignored) {
        }
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONObject st = loadRawDeviceLifeStateLocked(sp);
                if (android.content.Intent.ACTION_SCREEN_OFF.equals(action)) {
                    // Record previous foreground session duration only if still allowed
                    String curPkg = st.optString("currentAppPackage", "");
                    long curStart = st.optLong("currentAppEnteredAt", 0L);
                    if (!paused && !curPkg.isEmpty() && canSensePackageDetail(context, curPkg)) {
                        if (curStart > 0L && nowMs > curStart) {
                            int prevMin = (int) Math.max(0L, (nowMs - curStart) / 60_000L);
                            st.put("previousAppPackage", curPkg);
                            st.put("previousAppCategory", st.optString("currentAppCategory", classifyAppCategory(curPkg)));
                            st.put("previousSessionMinutes", prevMin);
                        }
                    } else if (paused || (!curPkg.isEmpty() && !canSensePackageDetail(context, curPkg))) {
                        st.remove("currentAppPackage");
                        st.put("currentAppCategory", "none");
                        st.remove("previousAppPackage");
                        st.put("previousAppCategory", "none");
                        st.put("previousSessionMinutes", 0);
                    }
                    st.put("screenOn", false);
                    st.put("unlocked", false);
                    st.put("lastScreenOffAt", nowMs);
                    st.put("lastLockAt", nowMs);
                    st.put("activeSessionStartedAt", 0L);
                    st.put("currentAppEnteredAt", 0L);
                } else if (android.content.Intent.ACTION_SCREEN_ON.equals(action)) {
                    if (paused) return;
                    st.put("screenOn", true);
                    st.put("lastScreenOnAt", nowMs);
                    // Do NOT assume unlocked on SCREEN_ON alone (brief time check stays locked)
                } else if (android.content.Intent.ACTION_USER_PRESENT.equals(action)) {
                    if (paused) return;
                    st.put("screenOn", true);
                    st.put("unlocked", true);
                    st.put("lastUnlockAt", nowMs);
                    st.put("activeSessionStartedAt", nowMs);
                }
                st.put("updatedAt", nowMs);
                sp.edit().putString(KEY_DEVICE_LIFE_STATE, st.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "recordDeviceScreenEvent failed: " + e.getClass().getSimpleName());
            }
        }
    }

    /**
     * Event-driven recorder called on foreground package change (respects global pause & strict default-deny app sensing).
     * Basic screen/unlock active state is tracked independently of AppLock; package/category details require full permission chain.
     */
    public static void recordForegroundTransition(Context context, String packageName, boolean interactiveUnlocked, long nowMs) {
        if (context == null) return;
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return;
        }
        String pkg = packageName != null ? packageName.trim() : "";
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONObject st = loadRawDeviceLifeStateLocked(sp);
                st.put("screenOn", interactiveUnlocked || st.optBoolean("screenOn", false));
                st.put("unlocked", interactiveUnlocked);
                if (!interactiveUnlocked) {
                    st.put("updatedAt", nowMs);
                    sp.edit().putString(KEY_DEVICE_LIFE_STATE, st.toString()).commit();
                    return;
                }
                if (st.optLong("activeSessionStartedAt", 0L) <= 0L) {
                    st.put("activeSessionStartedAt", nowMs);
                }
                String prevPkg = st.optString("currentAppPackage", "");
                // Default DENY: require monitoring enabled + non-paused + OS grant + non-empty allowlist + scene allowSense
                boolean canRecordAppDetail = canSensePackageDetail(context, pkg);

                if (!canRecordAppDetail) {
                    // Unmonitored app or permission revoked: clear stale current details; keep previous ONLY if previous is still permitted
                    boolean prevStillPermitted = !prevPkg.isEmpty() && canSensePackageDetail(context, prevPkg);
                    if (prevStillPermitted) {
                        long enteredAt = st.optLong("currentAppEnteredAt", 0L);
                        if (enteredAt > 0L && nowMs > enteredAt) {
                            int prevMinutes = (int) Math.max(0L, (nowMs - enteredAt) / 60_000L);
                            st.put("previousAppPackage", prevPkg);
                            st.put("previousAppCategory", st.optString("currentAppCategory", classifyAppCategory(prevPkg)));
                            st.put("previousSessionMinutes", prevMinutes);
                        }
                    } else if (!prevPkg.isEmpty()) {
                        st.remove("previousAppPackage");
                        st.put("previousAppCategory", "none");
                        st.put("previousSessionMinutes", 0);
                    }
                    st.remove("currentAppPackage");
                    st.put("currentAppCategory", "none");
                    st.put("currentAppEnteredAt", 0L);
                } else if (!pkg.equals(prevPkg)) {
                    boolean prevStillPermitted = !prevPkg.isEmpty() && canSensePackageDetail(context, prevPkg);
                    long enteredAt = st.optLong("currentAppEnteredAt", 0L);
                    if (prevStillPermitted && enteredAt > 0L && nowMs > enteredAt) {
                        int prevMinutes = (int) Math.max(0L, (nowMs - enteredAt) / 60_000L);
                        st.put("previousAppPackage", prevPkg);
                        st.put("previousAppCategory", st.optString("currentAppCategory", classifyAppCategory(prevPkg)));
                        st.put("previousSessionMinutes", prevMinutes);
                    } else if (!prevStillPermitted) {
                        st.remove("previousAppPackage");
                        st.put("previousAppCategory", "none");
                        st.put("previousSessionMinutes", 0);
                    }
                    st.put("currentAppPackage", pkg);
                    st.put("currentAppCategory", classifyAppCategory(pkg));
                    st.put("currentAppEnteredAt", nowMs);
                }
                st.put("updatedAt", nowMs);
                sp.edit().putString(KEY_DEVICE_LIFE_STATE, st.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "recordForegroundTransition failed: " + e.getClass().getSimpleName());
            }
        }
    }

    /**
     * Build a real device life state snapshot without fake defaults.
     * Re-checks permissions live on read so revoked monitoring / allowlist / scene rules never leak stale app details!
     * Basic screenOn/unlocked state is separated from app-detail sensing (`appDetailAllowed`).
     */
    public static JSONObject getDeviceLifeState(Context context, long nowMs) {
        JSONObject out = new JSONObject();
        if (context == null) return out;
        try {
            out.put("nowMs", nowMs);
            boolean paused = false;
            try {
                paused = com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context);
            } catch (Throwable ignored) {
            }
            if (paused) {
                out.put("pausedByUser", true);
                out.put("appDetailAllowed", false);
                out.put("continuousActiveMinutes", 0L);
                out.put("currentAppDurationMinutes", 0L);
                out.put("hasLiveScreenState", false);
                return out;
            }

            boolean hasLiveScreenState = false;
            boolean screenOn = false;
            boolean unlocked = false;
            try {
                android.os.PowerManager pm = (android.os.PowerManager) context.getSystemService(Context.POWER_SERVICE);
                android.app.KeyguardManager km = (android.app.KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
                if (pm != null && km != null) {
                    screenOn = pm.isInteractive();
                    unlocked = screenOn && !km.isKeyguardLocked();
                    hasLiveScreenState = true;
                }
            } catch (Throwable ignored) {
            }

            JSONObject st;
            synchronized (LOCK) {
                st = loadRawDeviceLifeStateLocked(prefs(context));
            }
            if (hasLiveScreenState) {
                out.put("screenOn", screenOn);
                out.put("unlocked", unlocked);
            } else if (st.has("screenOn")) {
                out.put("screenOn", st.optBoolean("screenOn", false));
                if (st.has("unlocked")) {
                    out.put("unlocked", st.optBoolean("unlocked", false));
                }
            }
            long lastLockAt = st.optLong("lastLockAt", 0L);
            long lastUnlockAt = st.optLong("lastUnlockAt", 0L);
            long lastScreenOnAt = st.optLong("lastScreenOnAt", 0L);
            long lastScreenOffAt = st.optLong("lastScreenOffAt", 0L);
            long activeStart = st.optLong("activeSessionStartedAt", 0L);
            if (lastLockAt > 0L) out.put("lastLockAt", lastLockAt);
            if (lastUnlockAt > 0L) out.put("lastUnlockAt", lastUnlockAt);
            if (lastScreenOnAt > 0L) out.put("lastScreenOnAt", lastScreenOnAt);
            if (lastScreenOffAt > 0L) out.put("lastScreenOffAt", lastScreenOffAt);
            if (activeStart > 0L) out.put("activeSessionStartedAt", activeStart);

            // Re-check app-detail permission live before exposing ANY package or category
            boolean globalAppDetailPermitted = false;
            try {
                java.util.Set<String> allowSet = com.aistudio.aiphone.applock.AppLockStore.getMonitoredPackagesSet(context);
                globalAppDetailPermitted = com.aistudio.aiphone.applock.AppLockStore.isMonitoringEnabled(context)
                    && hasSystemAppSensingGrant(context)
                    && allowSet != null && !allowSet.isEmpty();
            } catch (Throwable ignored) {
                globalAppDetailPermitted = false;
            }
            out.put("appDetailAllowed", globalAppDetailPermitted);

            long currentAppDurationMins = 0L;
            String dataSource = "unknown";
            String curAppName = "未知";
            if (globalAppDetailPermitted) {
                String curPkg = "";
                String prevPkg = st.optString("previousAppPackage", "");
                long trackedContMs = 0L;
                boolean confirmedByUsageEvents = false;
                try {
                    com.aistudio.aiphone.applock.AppUsageSessionTracker.Snapshot uSnap =
                        com.aistudio.aiphone.applock.AppUsageSessionTracker.computeSnapshot(context, nowMs);
                    if (uSnap != null) {
                        if (uSnap.activePackageName != null && !uSnap.activePackageName.isEmpty()
                            && canSensePackageDetail(context, uSnap.activePackageName)
                            && (!hasLiveScreenState || unlocked)) {
                            curPkg = uSnap.activePackageName;
                            trackedContMs = Math.max(0L, uSnap.activeContinuousMs);
                            confirmedByUsageEvents = true;
                            dataSource = "ok".equals(uSnap.dataStatus) ? "usage_events" : "usage_events_incomplete";
                        } else if ("ok".equals(uSnap.dataStatus)) {
                            dataSource = "usage_events_idle";
                        }
                    }
                } catch (Throwable ignored) {
                    // Fall back to accessibility transition state below with explicit source label
                }

                String accPkg = st.optString("currentAppPackage", "");
                if (!confirmedByUsageEvents && !accPkg.isEmpty() && canSensePackageDetail(context, accPkg)) {
                    // Cross-check: avoid stale accessibility values when UsageEvents clearly says idle on an unlocked screen
                    long accUpdatedAt = st.optLong("updatedAt", 0L);
                    boolean accFresh = accUpdatedAt > 0L && (nowMs - accUpdatedAt) <= 15L * 60_000L;
                    if (!"usage_events_idle".equals(dataSource) && accFresh) {
                        curPkg = accPkg;
                        if ((!hasLiveScreenState || unlocked) && st.optLong("currentAppEnteredAt", 0L) > 0L && nowMs > st.optLong("currentAppEnteredAt", 0L)) {
                            trackedContMs = nowMs - st.optLong("currentAppEnteredAt", 0L);
                        }
                        dataSource = "accessibility";
                    } else if ("usage_events_idle".equals(dataSource)) {
                        dataSource = "unknown";
                    }
                } else if (confirmedByUsageEvents && !accPkg.isEmpty() && accPkg.equals(curPkg)) {
                    dataSource = "usage_events+accessibility";
                }

                if (!curPkg.isEmpty() && canSensePackageDetail(context, curPkg)) {
                    out.put("currentAppPackage", curPkg);
                    out.put("currentAppCategory", classifyAppCategory(curPkg));
                    currentAppDurationMins = Math.max(0L, trackedContMs / 60_000L);
                    try {
                        android.content.pm.PackageManager pm = context.getPackageManager();
                        if (pm != null) {
                            android.content.pm.ApplicationInfo ai = pm.getApplicationInfo(curPkg, 0);
                            CharSequence lbl = ai != null ? pm.getApplicationLabel(ai) : null;
                            if (lbl != null && lbl.length() > 0) {
                                curAppName = lbl.toString().trim();
                            }
                        }
                    } catch (Throwable ignored) {
                        curAppName = "未知";
                    }
                }
                if (!prevPkg.isEmpty() && canSensePackageDetail(context, prevPkg)) {
                    out.put("previousAppPackage", prevPkg);
                    out.put("previousAppCategory", st.optString("previousAppCategory", classifyAppCategory(prevPkg)));
                    out.put("previousSessionMinutes", st.optInt("previousSessionMinutes", 0));
                }
            }
            out.put("currentAppName", curAppName);
            out.put("dataSource", dataSource);

            long continuousMins = 0L;
            if ((!hasLiveScreenState || unlocked) && activeStart > 0L && nowMs > activeStart) {
                continuousMins = (nowMs - activeStart) / 60_000L;
            }
            out.put("continuousActiveMinutes", continuousMins);
            out.put("currentAppDurationMinutes", currentAppDurationMins);
            out.put("hasLiveScreenState", hasLiveScreenState);
            out.put("updatedAt", st.optLong("updatedAt", 0L));
        } catch (Exception e) {
            Log.w(TAG, "getDeviceLifeState failed: " + e.getClass().getSimpleName());
        }
        return out;
    }

    // ==================== Module 08 & 09: On-Demand Local Memory Index & Native Topic Review ====================

    private static java.io.File getMemoryIndexDir(Context context) {
        java.io.File dir = new java.io.File(context.getApplicationContext().getFilesDir(), "proactive_memory_index_v1");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private static String safeFileToken(String aiId) {
        return aiId.replaceAll("[^a-zA-Z0-9_-]", "_");
    }

    /**
     * Persist compact per-character memory index files (strictly isolated by characterId).
     * Immediately deletes index files for revoked (context_care=DENY) or deleted characters.
     */
    public static void syncMemoryIndicesFromSnapshot(Context context, JSONObject snapshot) {
        if (context == null || snapshot == null) return;
        try {
            java.io.File dir = getMemoryIndexDir(context);
            Set<String> validFiles = new HashSet<>();
            JSONArray chars = snapshot.optJSONArray("characters");
            if (chars != null) {
                for (int i = 0; i < chars.length(); i++) {
                    JSONObject ch = chars.optJSONObject(i);
                    if (ch == null) continue;
                    String aiId = ch.optString("id", "").trim();
                    if (aiId.isEmpty()) continue;
                    String fileName = safeFileToken(aiId) + ".json";
                    java.io.File idxFile = new java.io.File(dir, fileName);
                    if (ch.optBoolean("memoryIndexRevoked", false)) {
                        if (idxFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            idxFile.delete();
                        }
                        continue;
                    }
                    validFiles.add(fileName);
                    JSONArray idxArr = ch.optJSONArray("memoryIndex");
                    if (idxArr != null) {
                        java.io.FileOutputStream fos = null;
                        try {
                            fos = new java.io.FileOutputStream(idxFile);
                            fos.write(idxArr.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                            fos.flush();
                        } finally {
                            if (fos != null) {
                                try { fos.close(); } catch (Exception ignored) {}
                            }
                        }
                    }
                }
            }
            // Purge orphaned index files belonging to deleted or revoked characters
            java.io.File[] existing = dir.listFiles();
            if (existing != null) {
                for (java.io.File f : existing) {
                    if (f != null && f.isFile() && f.getName().endsWith(".json") && !validFiles.contains(f.getName())) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "syncMemoryIndicesFromSnapshot failed: " + t.getClass().getSimpleName());
        }
    }

    /**
     * Real on-demand local memory retrieval for Android background execution (works without WebView!).
     * Never accesses another character's index file; returns empty when contextCareAllowed is false.
     */
    public static JSONObject searchMemoryIndexForCharacter(
        Context context,
        String aiId,
        String queryText,
        int maxResults,
        boolean contextCareAllowed
    ) {
        JSONObject res = new JSONObject();
        JSONArray results = new JSONArray();
        JSONArray sources = new JSONArray();
        JSONArray failedSources = new JSONArray();
        int searchedCount = 0;
        try {
            res.put("results", results);
            res.put("sources", sources);
            res.put("failedSources", failedSources);
            res.put("hitCount", 0);
            res.put("searchedCount", 0);
            if (context == null || aiId == null || aiId.trim().isEmpty() || !contextCareAllowed) {
                return res;
            }
            java.io.File idxFile = new java.io.File(getMemoryIndexDir(context), safeFileToken(aiId.trim()) + ".json");
            if (!idxFile.exists()) {
                return res;
            }
            StringBuilder sb = new StringBuilder();
            java.io.BufferedReader br = null;
            try {
                br = new java.io.BufferedReader(new java.io.InputStreamReader(
                    new java.io.FileInputStream(idxFile), java.nio.charset.StandardCharsets.UTF_8));
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            } finally {
                if (br != null) {
                    try { br.close(); } catch (Exception ignored) {}
                }
            }
            JSONArray entries = new JSONArray(sb.toString());
            searchedCount = entries.length();
            res.put("searchedCount", searchedCount);

            // Tokenize query into CJK bigrams + alphanumeric tokens
            String cleanQ = (queryText != null ? queryText : "").toLowerCase(java.util.Locale.US)
                .replaceAll("[^\\u4e00-\\u9fa5a-z0-9]", " ").trim();
            Set<String> tokens = new HashSet<>();
            for (String part : cleanQ.split("\\s+")) {
                if (part.length() >= 2) {
                    if (part.length() <= 4) {
                        tokens.add(part);
                    } else {
                        for (int k = 0; k <= part.length() - 2 && tokens.size() < 24; k++) {
                            tokens.add(part.substring(k, k + 2));
                        }
                    }
                }
            }
            if (tokens.isEmpty()) return res;

            java.util.List<JSONObject> scored = new java.util.ArrayList<>();
            for (int i = 0; i < entries.length(); i++) {
                JSONObject e = entries.optJSONObject(i);
                if (e == null) continue;
                String text = e.optString("text", "").trim();
                if (text.isEmpty()) continue;
                String lower = text.toLowerCase(java.util.Locale.US);
                int score = 0;
                for (String tk : tokens) {
                    if (lower.contains(tk)) score += tk.length() >= 3 ? 3 : 2;
                }
                if (score <= 0) continue;
                String src = e.optString("source", "chat_history");
                if ("memory_vault".equals(src) || "long_term_memory".equals(src) || "offline_session".equals(src)) {
                    score += 1;
                }
                JSONObject item = new JSONObject(e.toString());
                item.put("_score", score);
                scored.add(item);
            }
            java.util.Collections.sort(scored, (a, b) -> Integer.compare(b.optInt("_score", 0), a.optInt("_score", 0)));

            Set<String> hitSourceSet = new HashSet<>();
            int limit = Math.max(1, Math.min(12, maxResults));
            for (int i = 0; i < scored.size() && i < limit; i++) {
                JSONObject item = scored.get(i);
                item.remove("_score");
                results.put(item);
                hitSourceSet.add(item.optString("source", "chat_history"));
            }
            for (String s : hitSourceSet) sources.put(s);
            res.put("hitCount", results.length());
        } catch (Throwable t) {
            failedSources.put("native_memory_index");
            Log.w(TAG, "searchMemoryIndexForCharacter failed: " + t.getClass().getSimpleName());
        }
        return res;
    }

    /**
     * Independent Android native update for ongoingTopics (never suppresses whole character on 1 unreplied message!).
     * outcome: "prompted" | "closed" | "cancelled"
     */
    public static void updateNativeOngoingTopic(
        Context context,
        String aiId,
        String topicTitleOrId,
        String outcome,
        long nowMs
    ) {
        updateNativeOngoingTopic(context, aiId, topicTitleOrId, outcome, null, nowMs);
    }

    /**
     * Extended Android native update for ongoingTopics supporting 6 dynamic category labels
     * and minimal terminal tombstones so ended/no_remind items never reactivate silently.
     */
    public static void updateNativeOngoingTopic(
        Context context,
        String aiId,
        String topicTitleOrId,
        String outcome,
        String categoryLabel,
        long nowMs
    ) {
        if (context == null || aiId == null || aiId.isEmpty() || topicTitleOrId == null || topicTitleOrId.trim().isEmpty()) {
            return;
        }
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                String raw = sp.getString(KEY_STATE_SNAPSHOT, null);
                if (raw == null || raw.trim().isEmpty()) return;
                JSONObject snap = new JSONObject(raw);
                JSONArray chars = snap.optJSONArray("characters");
                if (chars == null) return;
                String target = topicTitleOrId.trim().toLowerCase(java.util.Locale.US);
                boolean modified = false;
                for (int i = 0; i < chars.length(); i++) {
                    JSONObject ch = chars.optJSONObject(i);
                    if (ch == null || !aiId.equals(ch.optString("id", ""))) continue;
                    JSONArray topics = ch.optJSONArray("ongoingTopics");
                    if (topics == null) break;
                    for (int j = 0; j < topics.length(); j++) {
                        JSONObject tp = topics.optJSONObject(j);
                        if (tp == null) continue;
                        String tid = tp.optString("topicId", "").trim().toLowerCase(java.util.Locale.US);
                        String title = tp.optString("title", "").trim().toLowerCase(java.util.Locale.US);
                        String semKey = tp.optString("semanticKey", "").trim().toLowerCase(java.util.Locale.US);
                        boolean matched = tid.equals(target)
                            || title.equals(target)
                            || (!semKey.isEmpty() && semKey.equals(target))
                            || (target.length() >= 2 && (title.contains(target) || target.contains(title) && title.length() >= 2));
                        if (!matched) continue;

                        if ("closed".equals(outcome) || "cancelled".equals(outcome) || "no_remind".equals(outcome)) {
                            boolean isCancel = "cancelled".equals(outcome) || "no_remind".equals(outcome);
                            tp.put("status", isCancel ? "cancelled" : "completed");
                            tp.put("categoryLabel", "no_remind".equals(outcome) ? "无需提醒" : "已结束");
                            tp.put("suppressedByIgnore", true);
                            tp.put("terminalTombstone", true);
                            tp.put("endedAt", nowMs);
                        } else if ("paused".equals(outcome)) {
                            tp.put("status", "paused");
                            tp.put("categoryLabel", (categoryLabel != null && !categoryLabel.trim().isEmpty()) ? categoryLabel.trim() : "暂缓");
                        } else if ("prompted".equals(outcome)) {
                            // Never reactivate a tombstoned/ended topic
                            if (tp.optBoolean("terminalTombstone", false)) {
                                continue;
                            }
                            int unreplied = tp.optInt("unrepliedCount", 0) + 1;
                            tp.put("unrepliedCount", unreplied);
                            // Single unreplied greeting (==1) does NOT suppress; repeated ignore (>=2) lowers ONLY this topic
                            if (unreplied >= 2) {
                                tp.put("priority", "low");
                                tp.put("suppressedByIgnore", true);
                            }
                        } else if (categoryLabel != null && !categoryLabel.trim().isEmpty()
                            && !tp.optBoolean("terminalTombstone", false)) {
                            tp.put("categoryLabel", categoryLabel.trim());
                            if ("紧急".equals(categoryLabel.trim()) || "重要".equals(categoryLabel.trim())) {
                                tp.put("priority", "high");
                            } else if ("暂缓".equals(categoryLabel.trim())) {
                                tp.put("status", "paused");
                            } else if ("无需提醒".equals(categoryLabel.trim()) || "已结束".equals(categoryLabel.trim())) {
                                tp.put("status", "无需提醒".equals(categoryLabel.trim()) ? "cancelled" : "completed");
                                tp.put("terminalTombstone", true);
                                tp.put("endedAt", nowMs);
                                tp.put("suppressedByIgnore", true);
                            }
                        }
                        tp.put("updatedAt", nowMs);
                        topics.put(j, tp);
                        modified = true;
                    }
                    ch.put("ongoingTopics", topics);
                    chars.put(i, ch);
                    break;
                }
                if (modified) {
                    snap.put("characters", chars);
                    sp.edit().putString(KEY_STATE_SNAPSHOT, snap.toString()).commit();
                }
            } catch (Throwable t) {
                Log.w(TAG, "updateNativeOngoingTopic failed: " + t.getClass().getSimpleName());
            }
        }
    }

    /**
     * Task 1: Autonomous native resource cleanup when an item ends or becomes no_remind.
     * - Marks matching lifeEvents in KEY_STATE_SNAPSHOT as completed/cancelled.
     * - Cancels matching scheduled WAIT episodes in KEY_NATIVE_EPISODES (returns "episodeId|eventId" tokens for WorkManager cancellation).
     * - Strips matching derived ongoing_topic / life_event entries from proactive_memory_index_v1/<aiId>.json.
     * Strictly preserves raw chat_history and unrelated memories.
     */
    public static java.util.List<String> cleanupEndedTopicResources(
        Context context,
        String aiId,
        String topicTitle,
        String targetStatus,
        long nowMs
    ) {
        java.util.List<String> cancelledWorkTokens = new java.util.ArrayList<>();
        if (context == null || aiId == null || aiId.trim().isEmpty() || topicTitle == null || topicTitle.trim().isEmpty()) {
            return cancelledWorkTokens;
        }
        String normTarget = topicTitle.trim().toLowerCase(java.util.Locale.US);
        String finalStatus = ("cancelled".equals(targetStatus) || "no_remind".equals(targetStatus)) ? "cancelled" : "completed";
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                // 1) Clean matching lifeEvents in KEY_STATE_SNAPSHOT
                String rawSnap = sp.getString(KEY_STATE_SNAPSHOT, null);
                if (rawSnap != null && !rawSnap.trim().isEmpty()) {
                    JSONObject snap = new JSONObject(rawSnap);
                    JSONArray lifeEvents = snap.optJSONArray("lifeEvents");
                    boolean snapChanged = false;
                    if (lifeEvents != null) {
                        for (int i = 0; i < lifeEvents.length(); i++) {
                            JSONObject ev = lifeEvents.optJSONObject(i);
                            if (ev == null) continue;
                            String evAi = ev.optString("characterId", ev.optString("aiId", ""));
                            if (!evAi.isEmpty() && !aiId.equals(evAi)) continue;
                            String st = ev.optString("status", "");
                            if ("completed".equals(st) || "cancelled".equals(st)) continue;
                            String hay = (ev.optString("title", "") + " " + ev.optString("summary", "") + " " + ev.optString("description", "")).toLowerCase(java.util.Locale.US);
                            if (normTarget.length() >= 2 && hay.contains(normTarget)) {
                                ev.put("status", finalStatus);
                                ev.put("endedAt", nowMs);
                                ev.put("updatedAt", nowMs);
                                ev.put("endReason", "topic_autonomous_cleanup");
                                lifeEvents.put(i, ev);
                                snapChanged = true;
                            }
                        }
                        if (snapChanged) {
                            snap.put("lifeEvents", lifeEvents);
                            sp.edit().putString(KEY_STATE_SNAPSHOT, snap.toString()).commit();
                        }
                    }
                }

                // 2) Cancel matching scheduled WAIT episodes (and pending steps)
                JSONArray episodes = loadNativeEpisodes(context);
                boolean epsChanged = false;
                for (int i = 0; i < episodes.length(); i++) {
                    JSONObject ep = episodes.optJSONObject(i);
                    if (ep == null || !aiId.equals(ep.optString("characterId", ""))) continue;
                    String st = ep.optString("status", "");
                    if (!"scheduled".equals(st) && !"waiting_for_user".equals(st) && !"active".equals(st)) continue;
                    String hay = (ep.optString("triggerReason", "") + " " + ep.optString("followUpReason", "") + " " + ep.optString("eventId", "") + " " + ep.optString("topic", "")).toLowerCase(java.util.Locale.US);
                    if (normTarget.length() >= 2 && hay.contains(normTarget)) {
                        ep.put("status", finalStatus);
                        ep.put("closedAt", nowMs);
                        ep.put("endReason", "topic_autonomous_cleanup");
                        ep.put("followUpAt", 0L);
                        JSONArray plan = ep.optJSONArray("followUpPlan");
                        if (plan != null) {
                            for (int j = 0; j < plan.length(); j++) {
                                JSONObject step = plan.optJSONObject(j);
                                if (step != null && "pending".equals(step.optString("status", ""))) {
                                    step.put("status", "cancelled");
                                    step.put("cancelReason", "topic_autonomous_cleanup");
                                    plan.put(j, step);
                                }
                            }
                            ep.put("followUpPlan", plan);
                        }
                        episodes.put(i, ep);
                        epsChanged = true;
                        String epId = ep.optString("episodeId", "");
                        String evId = ep.optString("eventId", "");
                        if (!epId.isEmpty()) {
                            cancelledWorkTokens.add(epId + "|" + (evId.isEmpty() ? aiId : evId));
                        }
                    }
                }
                if (epsChanged) {
                    saveNativeEpisodes(context, episodes);
                }

                // 3) Strip matching derived entries (ongoing_topic / life_event) from memory index; preserve raw chat_history & unrelated memories
                java.io.File idxFile = new java.io.File(getMemoryIndexDir(context), safeFileToken(aiId.trim()) + ".json");
                if (idxFile.exists() && idxFile.isFile()) {
                    StringBuilder sb = new StringBuilder();
                    java.io.BufferedReader br = null;
                    try {
                        br = new java.io.BufferedReader(new java.io.InputStreamReader(new java.io.FileInputStream(idxFile), java.nio.charset.StandardCharsets.UTF_8));
                        String line;
                        while ((line = br.readLine()) != null) {
                            sb.append(line);
                        }
                    } finally {
                        if (br != null) {
                            try { br.close(); } catch (Exception ignored) {}
                        }
                    }
                    JSONArray entries = new JSONArray(sb.toString());
                    JSONArray kept = new JSONArray();
                    boolean idxChanged = false;
                    for (int i = 0; i < entries.length(); i++) {
                        JSONObject e = entries.optJSONObject(i);
                        if (e == null) continue;
                        String src = e.optString("source", "chat_history");
                        boolean isDerived = "ongoing_topic".equals(src) || "life_event".equals(src) || "derived_topic".equals(src);
                        String txt = e.optString("text", "").toLowerCase(java.util.Locale.US);
                        if (isDerived && normTarget.length() >= 2 && txt.contains(normTarget)) {
                            idxChanged = true;
                            continue;
                        }
                        kept.put(e);
                    }
                    if (idxChanged) {
                        java.io.FileOutputStream fos = null;
                        try {
                            fos = new java.io.FileOutputStream(idxFile);
                            fos.write(kept.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                            fos.flush();
                        } finally {
                            if (fos != null) {
                                try { fos.close(); } catch (Exception ignored) {}
                            }
                        }
                    }
                }
            } catch (Throwable t) {
                Log.w(TAG, "cleanupEndedTopicResources failed: " + t.getClass().getSimpleName());
            }
        }
        return cancelledWorkTokens;
    }
}
