package com.aistudio.aiphone.testing;

/**
 * Immutable context passed to native diagnostic checks.
 * Separates simulated test identity from real production execution.
 */
public class DiagnosticTestContext {
    public final String testId;
    public final String moduleId;
    public final String scenarioId;
    public final String characterId;
    public final DiagnosticClock clock;
    public final DiagnosticLifeState lifeState;
    public final boolean contextCareAllowed;

    public DiagnosticTestContext(
        String testId,
        String moduleId,
        String scenarioId,
        String characterId,
        DiagnosticClock clock,
        DiagnosticLifeState lifeState
    ) {
        this(testId, moduleId, scenarioId, characterId, clock, lifeState, false);
    }

    public DiagnosticTestContext(
        String testId,
        String moduleId,
        String scenarioId,
        String characterId,
        DiagnosticClock clock,
        DiagnosticLifeState lifeState,
        boolean contextCareAllowed
    ) {
        this.testId = testId != null ? testId : "tc_native_" + System.currentTimeMillis();
        this.moduleId = moduleId != null ? moduleId : "unknown";
        this.scenarioId = scenarioId != null ? scenarioId : "default";
        this.characterId = characterId != null ? characterId : "";
        this.clock = clock != null ? clock : new DiagnosticClock(System.currentTimeMillis());
        this.lifeState = lifeState != null ? lifeState : DiagnosticLifeState.fromJson(null);
        this.contextCareAllowed = contextCareAllowed;
    }
}
