export interface AiPauseStateSnapshot {
  paused: boolean;
  pausedDateLocal: string;
  pausedAtMs: number;
  autoResumeAtMs: number;
  reason: string;
  updatedAt: number;
}

export interface CapabilityCheckResult {
  allowed: boolean;
  capabilityName: string;
  errorCode?: 'PAUSED_BY_USER';
  reason?: string;
  pausedDateLocal?: string;
  autoResumeAtMs?: number;
}

export type UnpauseCause = 'manual_resume' | 'midnight_reset' | 'native_sync';

export interface NativePauseStatePayload {
  paused: boolean;
  pausedDateLocal: string;
  pausedAtMs: number;
  autoResumeAtMs: number;
  reason: string;
  updatedAt?: number;
  pendingResumeSync?: boolean;
  resumeCause?: string;
}

export interface GuardLifecycleHooks {
  onPauseImmediate?: (reason: string) => void | Promise<void>;
  onUnpauseRecalculate?: (cause: UnpauseCause) => void | Promise<void>;
  syncPauseToNative?: (paused: boolean, reason: string, state: AiPauseStateSnapshot) => Promise<void>;
  fetchNativePauseState?: () => Promise<NativePauseStatePayload | null>;
  acknowledgeNativePauseSync?: () => Promise<void>;
}

const GUARD_STORAGE_KEY = 'aiphone_ai_capability_guard_v1';
const LEGACY_DND_STORAGE_KEY = 'mobile_ai_dnd_today_v1';
const DEFAULT_PAUSE_REASON = '已开启「今天别打扰我」，所有 AI 系统能力与主动行为已暂停，今日 24:00 自动恢复。';

export function getLocalDateStr(ms = Date.now()): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getNextLocalMidnightMs(nowMs = Date.now()): number {
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

function emptyState(updatedAt = 0): AiPauseStateSnapshot {
  return {
    paused: false,
    pausedDateLocal: '',
    pausedAtMs: 0,
    autoResumeAtMs: 0,
    reason: '',
    updatedAt,
  };
}

class AiCapabilityGuard {
  private state: AiPauseStateSnapshot;
  private listeners: Set<(state: AiPauseStateSnapshot) => void> = new Set();
  private midnightTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseHooks: Array<(reason: string) => void | Promise<void>> = [];
  private unpauseHooks: Array<(cause: UnpauseCause) => void | Promise<void>> = [];
  private syncPauseToNativeHook: GuardLifecycleHooks['syncPauseToNative'] | null = null;
  private fetchNativePauseStateHook: GuardLifecycleHooks['fetchNativePauseState'] | null = null;
  private acknowledgeNativePauseSyncHook: GuardLifecycleHooks['acknowledgeNativePauseSync'] | null = null;
  private reconcilingNative = false;

  constructor() {
    this.state = this.loadState();
    this.reconcileIfExpired(false);
    if (this.state.paused) {
      this.scheduleMidnightResetTimer();
    }
  }

  private loadState(): AiPauseStateSnapshot {
    try {
      const raw = localStorage.getItem(GUARD_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AiPauseStateSnapshot>;
        if (parsed && typeof parsed.paused === 'boolean') {
          const pausedDateLocal = typeof parsed.pausedDateLocal === 'string' ? parsed.pausedDateLocal : '';
          const pausedAtMs = typeof parsed.pausedAtMs === 'number' ? parsed.pausedAtMs : 0;
          const autoResumeAtMs =
            typeof parsed.autoResumeAtMs === 'number' && parsed.autoResumeAtMs > 0
              ? parsed.autoResumeAtMs
              : pausedAtMs > 0
                ? getNextLocalMidnightMs(pausedAtMs)
                : 0;
          return {
            paused: parsed.paused,
            pausedDateLocal,
            pausedAtMs,
            autoResumeAtMs,
            reason: typeof parsed.reason === 'string' ? parsed.reason : '',
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
          };
        }
      }

      // Migrate legacy DND key using local date only
      const legacyDate = localStorage.getItem(LEGACY_DND_STORAGE_KEY);
      const todayLocal = getLocalDateStr();
      if (legacyDate && legacyDate === todayLocal) {
        const now = Date.now();
        const migrated: AiPauseStateSnapshot = {
          paused: true,
          pausedDateLocal: todayLocal,
          pausedAtMs: now,
          autoResumeAtMs: getNextLocalMidnightMs(now),
          reason: DEFAULT_PAUSE_REASON,
          updatedAt: now,
        };
        this.persistState(migrated);
        return migrated;
      }
    } catch {
      // ignore storage errors
    }
    return emptyState();
  }

  private persistState(next: AiPauseStateSnapshot): void {
    this.state = next;
    try {
      localStorage.setItem(GUARD_STORAGE_KEY, JSON.stringify(next));
      if (next.paused && next.pausedDateLocal) {
        localStorage.setItem(LEGACY_DND_STORAGE_KEY, next.pausedDateLocal);
      } else {
        localStorage.removeItem(LEGACY_DND_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  private clearMidnightTimer(): void {
    if (this.midnightTimer !== null) {
      clearTimeout(this.midnightTimer);
      this.midnightTimer = null;
    }
  }

  private scheduleMidnightResetTimer(): void {
    this.clearMidnightTimer();
    if (!this.state.paused) return;
    const now = Date.now();
    const targetMs = this.state.autoResumeAtMs > 0 ? this.state.autoResumeAtMs : getNextLocalMidnightMs(now);
    const delay = Math.max(50, Math.min(targetMs - now + 100, 24 * 60 * 60 * 1000 + 5000));
    this.midnightTimer = setTimeout(() => {
      this.midnightTimer = null;
      this.reconcileIfExpired(true);
    }, delay);
  }

  private notifyListeners(): void {
    const snap = { ...this.state };
    this.listeners.forEach((listener) => {
      try {
        listener(snap);
      } catch (err) {
        console.warn('[AiCapabilityGuard] listener error:', err);
      }
    });
  }

  private triggerPauseHooks(reason: string): void {
    for (const hook of this.pauseHooks) {
      try {
        const res = hook(reason);
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch((err) => console.warn('[AiCapabilityGuard] onPause hook error:', err));
        }
      } catch (err) {
        console.warn('[AiCapabilityGuard] onPause hook error:', err);
      }
    }
  }

  private triggerUnpauseHooks(cause: UnpauseCause): void {
    for (const hook of this.unpauseHooks) {
      try {
        const res = hook(cause);
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch((err) => console.warn('[AiCapabilityGuard] onUnpause hook error:', err));
        }
      } catch (err) {
        console.warn('[AiCapabilityGuard] onUnpause hook error:', err);
      }
    }
  }

  private reconcileIfExpired(triggerSideEffects = true): boolean {
    if (!this.state.paused) return false;
    const now = Date.now();
    const todayLocal = getLocalDateStr(now);
    const expiredByTime = this.state.autoResumeAtMs > 0 && now >= this.state.autoResumeAtMs;
    const expiredByDate = Boolean(this.state.pausedDateLocal) && this.state.pausedDateLocal !== todayLocal;

    if (!expiredByTime && !expiredByDate) {
      return false;
    }

    const next = emptyState(now);
    this.persistState(next);
    this.clearMidnightTimer();

    if (triggerSideEffects) {
      this.notifyListeners();
      queueMicrotask(() => {
        this.triggerUnpauseHooks('midnight_reset');
        if (this.syncPauseToNativeHook) {
          this.syncPauseToNativeHook(false, 'midnight_reset', { ...next }).catch((err) =>
            console.warn('[AiCapabilityGuard] native midnight reset sync failed:', err),
          );
        }
      });
    }
    return true;
  }

  registerLifecycleHooks(hooks: GuardLifecycleHooks): () => void {
    if (hooks.onPauseImmediate) {
      this.pauseHooks.push(hooks.onPauseImmediate);
    }
    if (hooks.onUnpauseRecalculate) {
      this.unpauseHooks.push(hooks.onUnpauseRecalculate);
    }
    if (hooks.syncPauseToNative) {
      this.syncPauseToNativeHook = hooks.syncPauseToNative;
    }
    if (hooks.fetchNativePauseState) {
      this.fetchNativePauseStateHook = hooks.fetchNativePauseState;
    }
    if (hooks.acknowledgeNativePauseSync) {
      this.acknowledgeNativePauseSyncHook = hooks.acknowledgeNativePauseSync;
    }

    return () => {
      if (hooks.onPauseImmediate) {
        this.pauseHooks = this.pauseHooks.filter((h) => h !== hooks.onPauseImmediate);
      }
      if (hooks.onUnpauseRecalculate) {
        this.unpauseHooks = this.unpauseHooks.filter((h) => h !== hooks.onUnpauseRecalculate);
      }
      if (hooks.syncPauseToNative && this.syncPauseToNativeHook === hooks.syncPauseToNative) {
        this.syncPauseToNativeHook = null;
      }
      if (hooks.fetchNativePauseState && this.fetchNativePauseStateHook === hooks.fetchNativePauseState) {
        this.fetchNativePauseStateHook = null;
      }
      if (hooks.acknowledgeNativePauseSync && this.acknowledgeNativePauseSyncHook === hooks.acknowledgeNativePauseSync) {
        this.acknowledgeNativePauseSyncHook = null;
      }
    };
  }

  subscribe(listener: (state: AiPauseStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  isPaused(): boolean {
    this.reconcileIfExpired(true);
    return this.state.paused;
  }

  getStateSnapshot(): AiPauseStateSnapshot {
    this.reconcileIfExpired(true);
    return { ...this.state };
  }

  getPausedDateLocal(): string {
    this.reconcileIfExpired(true);
    return this.state.paused ? this.state.pausedDateLocal : '';
  }

  canExecute(capabilityName: string): CapabilityCheckResult {
    this.reconcileIfExpired(true);
    if (!this.state.paused) {
      return {
        allowed: true,
        capabilityName,
      };
    }
    return {
      allowed: false,
      capabilityName,
      errorCode: 'PAUSED_BY_USER',
      reason: this.state.reason || DEFAULT_PAUSE_REASON,
      pausedDateLocal: this.state.pausedDateLocal,
      autoResumeAtMs: this.state.autoResumeAtMs,
    };
  }

  async setPaused(paused: boolean, customReason?: string): Promise<AiPauseStateSnapshot> {
    const now = Date.now();
    const todayLocal = getLocalDateStr(now);

    if (paused) {
      const reason = customReason?.trim() || DEFAULT_PAUSE_REASON;
      const next: AiPauseStateSnapshot = {
        paused: true,
        pausedDateLocal: todayLocal,
        pausedAtMs: now,
        autoResumeAtMs: getNextLocalMidnightMs(now),
        reason,
        updatedAt: now,
      };
      this.persistState(next);
      this.scheduleMidnightResetTimer();
      this.notifyListeners();
      this.triggerPauseHooks(reason);
      if (this.syncPauseToNativeHook) {
        try {
          await this.syncPauseToNativeHook(true, reason, { ...next });
        } catch (err) {
          console.warn('[AiCapabilityGuard] syncPauseToNative(true) failed:', err);
        }
      }
      return { ...next };
    }

    const next = emptyState(now);
    this.persistState(next);
    this.clearMidnightTimer();
    this.notifyListeners();
    this.triggerUnpauseHooks('manual_resume');
    if (this.syncPauseToNativeHook) {
      try {
        await this.syncPauseToNativeHook(false, 'manual_resume', { ...next });
      } catch (err) {
        console.warn('[AiCapabilityGuard] syncPauseToNative(false) failed:', err);
      }
    }
    return { ...next };
  }

  async reconcileWithNativeOnResume(): Promise<AiPauseStateSnapshot> {
    this.reconcileIfExpired(true);
    if (this.reconcilingNative || !this.fetchNativePauseStateHook) {
      return this.getStateSnapshot();
    }

    this.reconcilingNative = true;
    try {
      const nativeState = await this.fetchNativePauseStateHook();
      if (!nativeState) {
        return this.getStateSnapshot();
      }

      const now = Date.now();
      const todayLocal = getLocalDateStr(now);

      if (nativeState.pendingResumeSync && !nativeState.paused) {
        const wasPaused = this.state.paused;
        if (wasPaused) {
          const next = emptyState(now);
          this.persistState(next);
          this.clearMidnightTimer();
          this.notifyListeners();
          const cause: UnpauseCause =
            nativeState.resumeCause === 'midnight_reset' ? 'midnight_reset' : 'native_sync';
          this.triggerUnpauseHooks(cause);
        }
        if (this.acknowledgeNativePauseSyncHook) {
          await this.acknowledgeNativePauseSyncHook().catch(() => undefined);
        }
        return this.getStateSnapshot();
      }

      const nativeUpdatedAt = typeof nativeState.updatedAt === 'number' ? nativeState.updatedAt : 0;

      if (
        nativeState.paused &&
        !this.state.paused &&
        nativeState.pausedDateLocal === todayLocal &&
        nativeUpdatedAt > this.state.updatedAt
      ) {
        const adopted: AiPauseStateSnapshot = {
          paused: true,
          pausedDateLocal: nativeState.pausedDateLocal,
          pausedAtMs: nativeState.pausedAtMs || now,
          autoResumeAtMs: nativeState.autoResumeAtMs || getNextLocalMidnightMs(now),
          reason: nativeState.reason || DEFAULT_PAUSE_REASON,
          updatedAt: nativeUpdatedAt || now,
        };
        this.persistState(adopted);
        this.scheduleMidnightResetTimer();
        this.notifyListeners();
        this.triggerPauseHooks(adopted.reason);
        return this.getStateSnapshot();
      }

      if (this.state.paused !== nativeState.paused && this.syncPauseToNativeHook) {
        if (this.state.updatedAt >= nativeUpdatedAt) {
          await this.syncPauseToNativeHook(
            this.state.paused,
            this.state.paused ? this.state.reason : 'reconcile_resume',
            { ...this.state },
          ).catch(() => undefined);
        } else if (!nativeState.paused && this.state.paused) {
          const next = emptyState(now);
          this.persistState(next);
          this.clearMidnightTimer();
          this.notifyListeners();
          this.triggerUnpauseHooks('native_sync');
        }
      }
    } catch (err) {
      console.warn('[AiCapabilityGuard] reconcileWithNativeOnResume error:', err);
    } finally {
      this.reconcilingNative = false;
    }

    return this.getStateSnapshot();
  }
}

export const aiCapabilityGuard = new AiCapabilityGuard();
