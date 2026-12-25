package com.aistudio.aiphone.testing;

import android.content.Context;

import com.aistudio.aiphone.proactive.ProactiveBackgroundStore;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Centralized native diagnostic runner for the removable Testing Center.
 * Strictly read-only: NEVER writes fake chat messages, NEVER mutates real pauses,
 * NEVER bypasses real OS/app-awareness permissions, and NEVER calls paid APIs.
 */
public class DiagnosticTestRunner {
    public static DiagnosticResult runScenario(Context context, DiagnosticTestContext ctx) {
        long start = System.currentTimeMillis();
        JSONArray steps = new JSONArray();
        try {
            if ("life_state".equals(ctx.moduleId)) {
                boolean appDetailPermitted = false;
                try {
                    JSONObject realState = ProactiveBackgroundStore.getDeviceLifeState(
                        context,
                        ctx.clock.now()
                    );
                    appDetailPermitted = realState != null && realState.optBoolean("appDetailAllowed", false);
                } catch (Throwable ignored) {
                    appDetailPermitted = false;
                }
                addStep(
                    steps,
                    "perm_boundary",
                    "原生应用感知权限边界检查（默认拒绝）",
                    appDetailPermitted ? "pass" : "info",
                    "appDetailAllowed=" + appDetailPermitted
                );
                addStep(
                    steps,
                    "sim_state",
                    "模拟设备状态读取",
                    "pass",
                    "unlocked=" + ctx.lifeState.unlocked +
                        ", activeMins=" + ctx.lifeState.continuousActiveMinutes +
                        ", category=" + ctx.lifeState.appCategory
                );
                return new DiagnosticResult(
                    ctx.testId,
                    ctx.moduleId,
                    "PASS",
                    "原生环境只读诊断完成（未读取未授权应用内容，未修改真实状态）",
                    System.currentTimeMillis() - start,
                    steps
                );
            }

            if ("memory_index".equals(ctx.moduleId)) {
                boolean snapshotReady = ProactiveBackgroundStore.hasStateSnapshot(context);
                addStep(
                    steps,
                    "snapshot",
                    "后台状态快照存在性检查",
                    snapshotReady ? "pass" : "blocked",
                    snapshotReady ? "已同步后台快照" : "尚未同步快照"
                );
                String status = snapshotReady ? "PASS" : "BLOCKED";
                String summary = snapshotReady
                    ? "原生后台记忆索引可参与只读巡检"
                    : "尚未同步后台快照，请先在微信或测试APP触发同步";
                if (snapshotReady && ctx.characterId != null && !ctx.characterId.isEmpty()) {
                    try {
                        JSONObject searchRes = ProactiveBackgroundStore.searchMemoryIndexForCharacter(
                            context,
                            ctx.characterId,
                            ctx.scenarioId,
                            5,
                            ctx.contextCareAllowed
                        );
                        JSONArray hits = searchRes != null ? searchRes.optJSONArray("hits") : null;
                        int hitCount = hits != null ? hits.length() : (searchRes != null ? searchRes.optInt("hitCount", 0) : 0);
                        String blockedByPerm = searchRes != null && searchRes.optBoolean("blocked", false) ? "（被权限屏蔽）" : "";
                        addStep(
                            steps,
                            "search",
                            "原生按需记忆索引只读检索",
                            ctx.contextCareAllowed ? "pass" : "blocked",
                            "命中 " + hitCount + " 条" + blockedByPerm
                        );
                        summary = "原生记忆索引命中 " + hitCount + " 条" + blockedByPerm + "（未写入任何测试记录）";
                        if (!ctx.contextCareAllowed) {
                            status = "BLOCKED";
                        }
                    } catch (Throwable t) {
                        addStep(
                            steps,
                            "search",
                            "原生记忆索引检索异常",
                            "fail",
                            t.getClass().getSimpleName()
                        );
                        status = "FAIL";
                        summary = "原生索引检索异常: " + t.getClass().getSimpleName();
                    }
                }
                return new DiagnosticResult(
                    ctx.testId,
                    ctx.moduleId,
                    status,
                    summary,
                    System.currentTimeMillis() - start,
                    steps
                );
            }

            addStep(
                steps,
                "unsupported",
                "未匹配的原生场景",
                "skipped",
                "moduleId=" + ctx.moduleId
            );
            return new DiagnosticResult(
                ctx.testId,
                ctx.moduleId,
                "UNSUPPORTED",
                "当前原生测试模块未注册该场景",
                System.currentTimeMillis() - start,
                steps
            );
        } catch (Throwable t) {
            addStep(steps, "error", "执行异常", "fail", t.getClass().getSimpleName());
            return new DiagnosticResult(
                ctx.testId,
                ctx.moduleId,
                "FAIL",
                "原生诊断异常: " + t.getClass().getSimpleName(),
                System.currentTimeMillis() - start,
                steps
            );
        }
    }

    private static void addStep(
        JSONArray steps,
        String id,
        String label,
        String status,
        String detail
    ) {
        try {
            JSONObject s = new JSONObject();
            s.put("id", id);
            s.put("label", label);
            s.put("status", status);
            s.put("detail", detail != null ? detail : "");
            steps.put(s);
        } catch (Throwable ignored) {
            // ignore
        }
    }
}
