/**
 * AppTimeLimitStore.ts
 *
 * Persistent store for AI timed app limits & active timed locks:
 * - Stored in localStorage (`mobile_ai_app_time_limits_v1`)
 * - Two-way sync with Android native `AppLockStore.java`
 * - Handles character deletion/rename gracefully without leaving orphaned locks
 */

import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';
import { AiCharacter } from '../../types';

const STORAGE_KEY = 'mobile_ai_app_time_limits_v1';

export interface AppTimeLimitRule {
  id: string;
  packageName: string;
  appName: string;
  iconDataUrl?: string;
  thresholdMinutes: number;
  graceSeconds: number;
  lockDurationMinutes: number;
  earlyUnlockAllowed: boolean;
  emergencyExitEnabled: boolean;
  emergencyPin?: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ActiveAppLock {
  lockId: string;
  targetPackage: string;
  targetAppName: string;
  aiId: string;
  aiName: string;
  reason: string;
  lockStartTime: number;
  lockEndTime: number;
  introPlayed: boolean;
  earlyUnlockAllowed: boolean;
  emergencyExitEnabled: boolean;
  emergencyPin?: string;
}

export interface AppTimeLimitConfig {
  enabled: boolean;
  allowedAiIds: string[];
  rules: AppTimeLimitRule[];
}

interface PersistedState {
  config: AppTimeLimitConfig;
  activeLocks: ActiveAppLock[];
}

type Listener = (state: PersistedState) => void;

const DEFAULT_CONFIG: AppTimeLimitConfig = {
  enabled: true,
  allowedAiIds: [],
  rules: [],
};

class AppTimeLimitStore {
  private static instance: AppTimeLimitStore;
  private state: PersistedState;
  private listeners: Set<Listener> = new Set();

  private constructor() {
    this.state = this.readFromStorage();
    this.pruneExpiredLocks(false);
  }

  public static getInstance(): AppTimeLimitStore {
    if (!AppTimeLimitStore.instance) {
      AppTimeLimitStore.instance = new AppTimeLimitStore();
    }
    return AppTimeLimitStore.instance;
  }

  private readFromStorage(): PersistedState {
    try {
      if (typeof localStorage === 'undefined') {
        return { config: { ...DEFAULT_CONFIG }, activeLocks: [] };
      }
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return { config: { ...DEFAULT_CONFIG }, activeLocks: [] };
      }
      const parsed = JSON.parse(raw);
      const cfg = parsed?.config || {};
      const rules = Array.isArray(cfg.rules) ? cfg.rules : [];
      const allowedAiIds = Array.isArray(cfg.allowedAiIds) ? cfg.allowedAiIds : [];
      const activeLocks = Array.isArray(parsed?.activeLocks) ? parsed.activeLocks : [];
      return {
        config: {
          enabled: cfg.enabled !== false,
          allowedAiIds,
          rules,
        },
        activeLocks,
      };
    } catch {
      return { config: { ...DEFAULT_CONFIG }, activeLocks: [] };
    }
  }

  private persist(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      }
    } catch {
      // ignore quota errors
    }
  }

  private notify(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // ignore listener errors
      }
    });
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): PersistedState {
    return {
      config: {
        enabled: this.state.config.enabled,
        allowedAiIds: [...this.state.config.allowedAiIds],
        rules: this.state.config.rules.map((r) => ({ ...r })),
      },
      activeLocks: this.state.activeLocks.map((l) => ({ ...l })),
    };
  }

  public getConfig(): AppTimeLimitConfig {
    return this.getSnapshot().config;
  }

  public getActiveLocks(): ActiveAppLock[] {
    this.pruneExpiredLocks(false);
    return this.state.activeLocks.map((l) => ({ ...l }));
  }

  public getActiveLockByPackage(packageName: string): ActiveAppLock | undefined {
    this.pruneExpiredLocks(false);
    return this.state.activeLocks.find((l) => l.targetPackage === packageName);
  }

  public async setMasterEnabled(enabled: boolean): Promise<void> {
    this.state.config.enabled = enabled;
    this.persist();
    this.notify();
    await this.syncToNative();
  }

  public async toggleAllowedAi(aiId: string, allowed: boolean): Promise<void> {
    const set = new Set(this.state.config.allowedAiIds);
    if (allowed) {
      set.add(aiId);
    } else {
      set.delete(aiId);
    }
    this.state.config.allowedAiIds = Array.from(set);
    this.persist();
    this.notify();
    await this.syncToNative();
  }

  public async createOrUpdateRule(input: {
    id?: string;
    packageName: string;
    appName: string;
    iconDataUrl?: string;
    thresholdMinutes: number;
    graceSeconds?: number;
    lockDurationMinutes: number;
    earlyUnlockAllowed?: boolean;
    emergencyExitEnabled?: boolean;
    emergencyPin?: string;
    enabled?: boolean;
  }): Promise<AppTimeLimitRule> {
    const now = Date.now();
    const pkg = input.packageName.trim();
    const existingIdx = this.state.config.rules.findIndex(
      (r) => (input.id && r.id === input.id) || r.packageName === pkg
    );
    const rule: AppTimeLimitRule = {
      id: existingIdx >= 0 ? this.state.config.rules[existingIdx].id : `rule_${now}_${Math.random().toString(36).slice(2, 6)}`,
      packageName: pkg,
      appName: input.appName.trim() || pkg,
      iconDataUrl: input.iconDataUrl,
      thresholdMinutes: Math.max(1, Number(input.thresholdMinutes) || 30),
      graceSeconds: Math.max(10, Number(input.graceSeconds) || 45),
      lockDurationMinutes: Math.max(1, Number(input.lockDurationMinutes) || 15),
      earlyUnlockAllowed: input.earlyUnlockAllowed !== false,
      emergencyExitEnabled: input.emergencyExitEnabled !== false,
      emergencyPin: (input.emergencyPin || '').trim(),
      enabled: input.enabled !== false,
      createdAt: existingIdx >= 0 ? this.state.config.rules[existingIdx].createdAt : now,
      updatedAt: now,
    };

    if (existingIdx >= 0) {
      this.state.config.rules[existingIdx] = rule;
    } else {
      this.state.config.rules.unshift(rule);
    }
    this.persist();
    this.notify();
    await this.syncToNative();
    return rule;
  }

  public async toggleRule(ruleId: string, enabled: boolean): Promise<void> {
    this.state.config.rules = this.state.config.rules.map((r) =>
      r.id === ruleId ? { ...r, enabled, updatedAt: Date.now() } : r
    );
    this.persist();
    this.notify();
    await this.syncToNative();
  }

  public async deleteRule(ruleId: string): Promise<void> {
    const target = this.state.config.rules.find((r) => r.id === ruleId);
    this.state.config.rules = this.state.config.rules.filter((r) => r.id !== ruleId);
    if (target) {
      this.state.activeLocks = this.state.activeLocks.filter((l) => l.targetPackage !== target.packageName);
      await androidPermissionBridgeClient.clearNativeAppLock({ packageName: target.packageName, withAnimation: false });
    }
    this.persist();
    this.notify();
    await this.syncToNative();
  }

  public async upsertActiveLock(lock: ActiveAppLock): Promise<void> {
    this.pruneExpiredLocks(false);
    this.state.activeLocks = [
      ...this.state.activeLocks.filter(
        (l) => l.lockId !== lock.lockId && l.targetPackage !== lock.targetPackage
      ),
      lock,
    ];
    this.persist();
    this.notify();
    await androidPermissionBridgeClient.activateNativeAppLock(lock);
  }

  public markLockIntroPlayed(lockId: string): void {
    let changed = false;
    this.state.activeLocks = this.state.activeLocks.map((l) => {
      if (l.lockId === lockId && !l.introPlayed) {
        changed = true;
        return { ...l, introPlayed: true };
      }
      return l;
    });
    if (changed) {
      this.persist();
      this.notify();
      void this.syncToNative();
    }
  }

  public async removeActiveLock(lockId: string, withAnimation = true): Promise<void> {
    const target = this.state.activeLocks.find((l) => l.lockId === lockId);
    this.state.activeLocks = this.state.activeLocks.filter((l) => l.lockId !== lockId);
    this.persist();
    this.notify();
    await androidPermissionBridgeClient.clearNativeAppLock({
      lockId,
      packageName: target?.targetPackage,
      withAnimation,
    });
  }

  public pruneExpiredLocks(syncIfChanged = true): ActiveAppLock[] {
    const now = Date.now();
    const expired = this.state.activeLocks.filter((l) => l.lockEndTime <= now);
    if (expired.length === 0) return [];
    this.state.activeLocks = this.state.activeLocks.filter((l) => l.lockEndTime > now);
    this.persist();
    this.notify();
    if (syncIfChanged) {
      void this.syncToNative();
    }
    return expired;
  }

  /**
   * Reconcile character deletions or renames without leaving orphaned locks or stale names.
   */
  public syncWithCharacters(characters: AiCharacter[]): void {
    if (!Array.isArray(characters)) return;
    const map = new Map(characters.map((c) => [c.id, c]));
    let dirty = false;

    const validAllowed = this.state.config.allowedAiIds.filter((id) => map.has(id));
    if (validAllowed.length !== this.state.config.allowedAiIds.length) {
      this.state.config.allowedAiIds = validAllowed;
      dirty = true;
    }

    const updatedLocks: ActiveAppLock[] = [];
    for (const lock of this.state.activeLocks) {
      const char = map.get(lock.aiId);
      if (!char) {
        // Character was deleted: release lock cleanly
        dirty = true;
        void androidPermissionBridgeClient.clearNativeAppLock({ lockId: lock.lockId, withAnimation: false });
        continue;
      }
      if (char.name !== lock.aiName) {
        dirty = true;
        updatedLocks.push({ ...lock, aiName: char.name });
      } else {
        updatedLocks.push(lock);
      }
    }
    if (dirty) {
      this.state.activeLocks = updatedLocks;
      this.persist();
      this.notify();
      void this.syncToNative();
    }
  }

  public async syncToNative(): Promise<void> {
    this.pruneExpiredLocks(false);
    try {
      await androidPermissionBridgeClient.syncAppLockState(
        JSON.stringify(this.state.config),
        JSON.stringify(this.state.activeLocks)
      );
    } catch {
      // non-fatal on web preview
    }
  }
}

export const appTimeLimitStore = AppTimeLimitStore.getInstance();
