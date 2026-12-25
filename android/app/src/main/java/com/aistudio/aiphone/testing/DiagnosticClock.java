package com.aistudio.aiphone.testing;

/**
 * Removable pure virtual clock used exclusively by the Testing Center.
 * Never mutates Android system time or AlarmManager/WorkManager schedules.
 */
public class DiagnosticClock {
    private long currentMs;
    private final long baseRealNowMs;

    public DiagnosticClock(long initialMs) {
        this.baseRealNowMs = System.currentTimeMillis();
        this.currentMs = initialMs > 0 ? initialMs : this.baseRealNowMs;
    }

    public long now() {
        return currentMs;
    }

    public long advanceByMs(long deltaMs) {
        currentMs += deltaMs;
        return currentMs;
    }

    public long getBaseRealNowMs() {
        return baseRealNowMs;
    }
}
