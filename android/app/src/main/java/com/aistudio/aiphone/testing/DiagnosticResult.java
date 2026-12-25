package com.aistudio.aiphone.testing;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Structured result payload returned by native DiagnosticTestRunner.
 * Strictly free of API keys, authorization headers, or private user content.
 */
public class DiagnosticResult {
    public final String testId;
    public final String moduleId;
    public final String status;
    public final String actualResult;
    public final long durationMs;
    public final JSONArray steps;

    public DiagnosticResult(
        String testId,
        String moduleId,
        String status,
        String actualResult,
        long durationMs,
        JSONArray steps
    ) {
        this.testId = testId;
        this.moduleId = moduleId;
        this.status = status;
        this.actualResult = actualResult;
        this.durationMs = Math.max(0L, durationMs);
        this.steps = steps != null ? steps : new JSONArray();
    }

    public JSONObject toJson() {
        JSONObject out = new JSONObject();
        try {
            out.put("testId", testId);
            out.put("moduleId", moduleId);
            out.put("status", status);
            out.put("actualResult", actualResult);
            out.put("durationMs", durationMs);
            out.put("steps", steps);
        } catch (Throwable ignored) {
            // ignore
        }
        return out;
    }
}
