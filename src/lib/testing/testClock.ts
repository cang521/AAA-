/**
 * testClock.ts
 * Pure virtual clock utility for isolated test simulations.
 * Never mutates Date.now, global timers, or real system timestamps.
 */

export interface TestClock {
  now(): number;
  advanceByMs(deltaMs: number): number;
  setNow(tsMs: number): number;
  reset(tsMs?: number): number;
  snapshot(): {
    baseRealNowMs: number;
    currentMs: number;
    offsetMs: number;
    frozen: boolean;
  };
}

export function createTestClock(initialMs: number = Date.now(), frozen = true): TestClock {
  const baseRealNowMs = Date.now();
  let currentMs = initialMs;
  let offsetMs = initialMs - baseRealNowMs;

  return {
    now(): number {
      return frozen ? currentMs : Date.now() + offsetMs;
    },
    advanceByMs(deltaMs: number): number {
      if (!Number.isFinite(deltaMs)) return this.now();
      currentMs += deltaMs;
      offsetMs += deltaMs;
      return this.now();
    },
    setNow(tsMs: number): number {
      if (!Number.isFinite(tsMs)) return this.now();
      currentMs = tsMs;
      offsetMs = tsMs - Date.now();
      return this.now();
    },
    reset(tsMs: number = Date.now()): number {
      currentMs = tsMs;
      offsetMs = tsMs - Date.now();
      return this.now();
    },
    snapshot() {
      return {
        baseRealNowMs,
        currentMs: this.now(),
        offsetMs,
        frozen,
      };
    },
  };
}

export function formatTestDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}秒`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return rem > 0 ? `${mins}分${rem}秒` : `${mins}分钟`;
}

export function formatTestTimestamp(tsMs: number | undefined | null): string {
  if (!tsMs || !Number.isFinite(tsMs)) return '无';
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}
