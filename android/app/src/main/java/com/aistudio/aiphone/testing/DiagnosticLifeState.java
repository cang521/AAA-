package com.aistudio.aiphone.testing;

import org.json.JSONObject;

/**
 * Pure simulated device life-state container for the removable Testing Center.
 * Never modifies Android UsageStats or real screen-state history.
 */
public class DiagnosticLifeState {
    public final boolean screenOn;
    public final boolean unlocked;
    public final long lockDurationMinutes;
    public final long unlockDurationMinutes;
    public final long continuousActiveMinutes;
    public final String appCategory;
    public final long appDurationMinutes;
    public final String previousAppCategory;

    public DiagnosticLifeState(
        boolean screenOn,
        boolean unlocked,
        long lockDurationMinutes,
        long unlockDurationMinutes,
        long continuousActiveMinutes,
        String appCategory,
        long appDurationMinutes,
        String previousAppCategory
    ) {
        this.screenOn = screenOn;
        this.unlocked = unlocked;
        this.lockDurationMinutes = Math.max(0L, lockDurationMinutes);
        this.unlockDurationMinutes = Math.max(0L, unlockDurationMinutes);
        this.continuousActiveMinutes = Math.max(0L, continuousActiveMinutes);
        this.appCategory = appCategory != null ? appCategory : "none";
        this.appDurationMinutes = Math.max(0L, appDurationMinutes);
        this.previousAppCategory = previousAppCategory != null ? previousAppCategory : "none";
    }

    public static DiagnosticLifeState fromJson(JSONObject obj) {
        if (obj == null) {
            return new DiagnosticLifeState(false, false, 0, 0, 0, "none", 0, "none");
        }
        return new DiagnosticLifeState(
            obj.optBoolean("screenOn", false),
            obj.optBoolean("unlocked", false),
            obj.optLong("lockDurationMinutes", 0L),
            obj.optLong("unlockDurationMinutes", 0L),
            obj.optLong("continuousActiveMinutes", 0L),
            obj.optString("appCategory", "none"),
            obj.optLong("appDurationMinutes", 0L),
            obj.optString("previousAppCategory", "none")
        );
    }
}
