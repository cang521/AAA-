/**
 * AppTimeLimitStore.ts
 *
 * Persistent store for AI timed app limits & active timed locks:
 * - Stored in localStorage (`mobile_ai_app_time_limits_v1`)
 * - Single authoritative target app list read directly from `phone_app_usage_monitoring_config_v1` (`monitoredPackages`)
 * - Two-way sync with Android native `AppLockStore.java` / `NativeAppLimitMonitor.java`
 * - Handles character deletion/rename gracefully without leaving orphaned locks
 */

import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';
import { permissionManager } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import { getApiConfigForEngine } from '../apiConfigStore';
import { loadCharacters, loadUserProfile } from '../storage';
import { AiCharacter, AppUsageMonitoringConfig } from '../../types';

const STORAGE_KEY = 'mobile_ai_app_time_limits_v1';
export const APP_USAGE_MONITORING_STORAGE_KEY = 'phone_app_usage_monitoring_config_v1';

export interface AppTimeLimitGlobalRule {
  thresholdMinutes: number;
  graceSeconds: number;
  lockDurationMinutes: number;
  earlyUnlockAllowed: boolean;
  emergencyExitEnabled: boolean;
  emergencyPin?: string;
}

/**
 * Runtime lock specification passed to lock activation / preview.
 */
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
}

export interface ActiveAppLock {
  lockId: string;
  targetPackage: string;
  targetAppName: string;
  aiId: string;
  aiName: string;
  aiAvatar?: string;
  reason: string;
  lockStartTime: number;
  lockEndTime: number;
  introPlayed: boolean;
  earlyUnlockAllowed: boolean;
  emergencyExitEnabled: boolean;
  emergencyPin?: string;
  isVisualTest?: boolean;
  visualTestMode?: 'lock' | 'unlock';
}

export interface AppTimeLimitConfig {
  enabled: boolean;
  allowedAiIds: string[];
  globalRule: AppTimeLimitGlobalRule;
}

interface PersistedState {
  config: AppTimeLimitConfig;
  activeLocks: ActiveAppLock[];
}

type Listener = (state: PersistedState) => void;
type UsageConfigListener = (cfg: AppUsageMonitoringConfig) => void;

const DEFAULT_GLOBAL_RULE: AppTimeLimitGlobalRule = {
  thresholdMinutes: 30,
  graceSeconds: 45,
  lockDurationMinutes: 15,
  earlyUnlockAllowed: true,
  emergencyExitEnabled: true,
  emergencyPin: '',
};

const DEFAULT_CONFIG: AppTimeLimitConfig = {
  enabled: true,
  allowedAiIds: [],
  globalRule: { ...DEFAULT_GLOBAL_RULE },
};

const DEFAULT_USAGE_MONITORING_CONFIG: AppUsageMonitoringConfig = {
  enabled: true,
  monitoredPackages: [],
  autoRefreshIntervalSeconds: 30,
};

const usageConfigListeners: Set<UsageConfigListener> = new Set();

function normalizePackages(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function getAppUsageMonitoringConfig(): AppUsageMonitoringConfig {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_USAGE_MONITORING_CONFIG, monitoredPackages: [] };
    }
    const raw = localStorage.getItem(APP_USAGE_MONITORING_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_USAGE_MONITORING_CONFIG, monitoredPackages: [] };
    }
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed?.enabled !== false,
      monitoredPackages: normalizePackages(parsed?.monitoredPackages),
      autoRefreshIntervalSeconds: Math.max(
        5,
        Number(parsed?.autoRefreshIntervalSeconds) || DEFAULT_USAGE_MONITORING_CONFIG.autoRefreshIntervalSeconds
      ),
    };
  } catch {
    return { ...DEFAULT_USAGE_MONITORING_CONFIG, monitoredPackages: [] };
  }
}

export function updateAppUsageMonitoringConfig(
  updates: Partial<AppUsageMonitoringConfig>
): AppUsageMonitoringConfig {
  const current = getAppUsageMonitoringConfig();
  const next: AppUsageMonitoringConfig = {
    enabled: updates.enabled !== undefined ? Boolean(updates.enabled) : current.enabled,
    monitoredPackages:
      updates.monitoredPackages !== undefined
        ? normalizePackages(updates.monitoredPackages)
        : current.monitoredPackages,
    autoRefreshIntervalSeconds:
      updates.autoRefreshIntervalSeconds !== undefined
        ? Math.max(5, Number(updates.autoRefreshIntervalSeconds) || 30)
        : current.autoRefreshIntervalSeconds,
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(APP_USAGE_MONITORING_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors
  }
  usageConfigListeners.forEach((fn) => {
    try {
      fn({ ...next, monitoredPackages: [...next.monitoredPackages] });
    } catch {
      // ignore listener errors
    }
  });
  void appTimeLimitStore.syncToNative();
  return next;
}

export function subscribeAppUsageMonitoringConfig(listener: UsageConfigListener): () => void {
  usageConfigListeners.add(listener);
  listener(getAppUsageMonitoringConfig());
  return () => {
    usageConfigListeners.delete(listener);
  };
}

class AppTimeLimitStore {
  private static instance: AppTimeLimitStore;
  private state: PersistedState;
  private listeners: Set<Listener> = new Set();
  private dependencyListenerBound = false;

  private constructor() {
    this.state = this.readFromStorage();
    this.pruneExpiredLocks(false);
    this.bindDependencySyncListeners();
    aiCapabilityGuard.registerLifecycleHooks({
      onPauseImmediate: () => {
        const hadRealLocks = this.state.activeLocks.some((l) => !l.isVisualTest);
        if (hadRealLocks) {
          this.state.activeLocks = this.state.activeLocks.filter((l) => Boolean(l.isVisualTest));
          this.persist();
          this.notify();
        }
        void this.syncToNative();
      },
      onUnpauseRecalculate: () => {
        void this.syncToNative();
      },
    });
  }

  public static getInstance(): AppTimeLimitStore {
    if (!AppTimeLimitStore.instance) {
      AppTimeLimitStore.instance = new AppTimeLimitStore();
    }
    return AppTimeLimitStore.instance;
  }

  private bindDependencySyncListeners(): void {
    if (this.dependencyListenerBound || typeof window === 'undefined') return;
    this.dependencyListenerBound = true;
    window.addEventListener('app_lock_sync_requested', () => {
      void this.syncToNative();
    });
  }

  private sanitizeGlobalRule(raw: any): AppTimeLimitGlobalRule {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      thresholdMinutes: Math.max(1, Math.min(720, Math.round(Number(src.thresholdMinutes) || 30))),
      graceSeconds: Math.max(10, Math.min(600, Math.round(Number(src.graceSeconds) || 45))),
      lockDurationMinutes: Math.max(1, Math.min(720, Math.round(Number(src.lockDurationMinutes) || 15))),
      earlyUnlockAllowed: src.earlyUnlockAllowed !== false,
      emergencyExitEnabled: src.emergencyExitEnabled !== false,
      emergencyPin: typeof src.emergencyPin === 'string' ? src.emergencyPin.trim() : '',
    };
  }

  private readFromStorage(): PersistedState {
    try {
      if (typeof localStorage === 'undefined') {
        return {
          config: { ...DEFAULT_CONFIG, globalRule: { ...DEFAULT_GLOBAL_RULE } },
          activeLocks: [],
        };
      }
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return {
          config: { ...DEFAULT_CONFIG, globalRule: { ...DEFAULT_GLOBAL_RULE } },
          activeLocks: [],
        };
      }
      const parsed = JSON.parse(raw);
      const cfg = parsed?.config || {};
      const legacyFirstRule = Array.isArray(cfg.rules) && cfg.rules.length > 0 ? cfg.rules[0] : null;
      const globalRule = this.sanitizeGlobalRule(cfg.globalRule || legacyFirstRule);
      const allowedAiIds = Array.isArray(cfg.allowedAiIds)
        ? cfg.allowedAiIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
      const activeLocks = Array.isArray(parsed?.activeLocks) ? parsed.activeLocks : [];
      return {
        config: {
          enabled: cfg.enabled !== false,
          allowedAiIds,
          globalRule,
        },
        activeLocks,
      };
    } catch {
      return {
        config: { ...DEFAULT_CONFIG, globalRule: { ...DEFAULT_GLOBAL_RULE } },
        activeLocks: [],
      };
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
        globalRule: { ...this.state.config.globalRule },
      },
      activeLocks: this.state.activeLocks.map((l) => ({ ...l })),
    };
  }

  public getConfig(): AppTimeLimitConfig {
    return this.getSnapshot().config;
  }

  public getGlobalRule(): AppTimeLimitGlobalRule {
    return { ...this.state.config.globalRule };
  }

  public buildRuntimeRule(packageName: string, appName?: string): AppTimeLimitRule {
    const gr = this.state.config.globalRule;
    const pkg = packageName.trim();
    return {
      id: 'global_rule',
      packageName: pkg,
      appName: (appName || '').trim() || pkg,
      thresholdMinutes: gr.thresholdMinutes,
      graceSeconds: gr.graceSeconds,
      lockDurationMinutes: gr.lockDurationMinutes,
      earlyUnlockAllowed: gr.earlyUnlockAllowed,
      emergencyExitEnabled: gr.emergencyExitEnabled,
      emergencyPin: gr.emergencyPin || '',
      enabled: this.state.config.enabled,
    };
  }

  public getMonitoredPackages(): string[] {
    return getAppUsageMonitoringConfig().monitoredPackages;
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

  public async updateGlobalRule(updates: Partial<AppTimeLimitGlobalRule>): Promise<AppTimeLimitGlobalRule> {
    this.state.config.globalRule = this.sanitizeGlobalRule({
      ...this.state.config.globalRule,
      ...updates,
    });
    this.persist();
    this.notify();
    await this.syncToNative();
    return { ...this.state.config.globalRule };
  }

  public async upsertActiveLock(lock: ActiveAppLock): Promise<void> {
    if (aiCapabilityGuard.isPaused() && !lock.isVisualTest) {
      return;
    }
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
    }
    void this.syncToNative();
  }

  private buildCompactAvatar(rawAvatar?: string): string {
    if (!rawAvatar || typeof rawAvatar !== 'string') return '';
    const trimmed = rawAvatar.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('data:')) {
      return trimmed.length <= 42000 ? trimmed : '';
    }
    return trimmed.length <= 2048 ? trimmed : '';
  }

  public async syncToNative(): Promise<void> {
    this.pruneExpiredLocks(false);
    try {
      const usageCfg = getAppUsageMonitoringConfig();
      const characters = loadCharacters();
      const userProfile = loadUserProfile();
      const apiCfg = getApiConfigForEngine();
      const dndToday = aiCapabilityGuard.isPaused();

      const aiManagers = characters.map((ch) => {
        const aiCfg = permissionManager.getAiConfig(ch.id);
        const rawLevel = aiCfg?.permissions?.app_time_limit || 'ASK';
        const inAllowedList =
          this.state.config.allowedAiIds.length === 0 ||
          this.state.config.allowedAiIds.includes(ch.id);
        return {
          aiId: ch.id,
          aiName: ch.name,
          avatar: this.buildCompactAvatar(ch.avatar),
          personaSummary: (ch.persona || ch.personality || '').slice(0, 320),
          relationship: (ch.relationship || '').slice(0, 80),
          modelName: ch.modelConfig?.modelName || '',
          appTimeLimitPermission: rawLevel,
          exists: true,
          inAllowedList,
        };
      });

      const nativeConfig = {
        monitoringEnabled: usageCfg.enabled !== false,
        appLimitEnabled: this.state.config.enabled !== false,
        enabled: this.state.config.enabled !== false,
        monitoredPackages: usageCfg.monitoredPackages,
        thresholdMinutes: this.state.config.globalRule.thresholdMinutes,
        graceSeconds: this.state.config.globalRule.graceSeconds,
        lockDurationMinutes: this.state.config.globalRule.lockDurationMinutes,
        earlyUnlockAllowed: this.state.config.globalRule.earlyUnlockAllowed,
        emergencyExitEnabled: this.state.config.globalRule.emergencyExitEnabled,
        emergencyPin: this.state.config.globalRule.emergencyPin || '',
        allowedAiIds: this.state.config.allowedAiIds,
        aiManagers,
        userName: (userProfile?.name || '').trim() || '你',
        dndToday,
        apiConfig: {
          textApiConfig: apiCfg.textApiConfig,
          textApiKey: apiCfg.textApiKey,
          textBaseUrl: apiCfg.textBaseUrl,
          textModel: apiCfg.textModel,
          textProvider: apiCfg.textProvider,
          textApiProtocol: apiCfg.textApiProtocol,
          customHeaders: apiCfg.customHeaders,
          timeoutMs: apiCfg.timeoutMs,
        },
        updatedAt: Date.now(),
      };

      const nativeLocks = this.state.activeLocks.filter((l) => !l.isVisualTest);

      await androidPermissionBridgeClient.syncAppLockState(
        JSON.stringify(nativeConfig),
        JSON.stringify(nativeLocks)
      );
    } catch {
      // non-fatal on web preview
    }
  }
}

export const appTimeLimitStore = AppTimeLimitStore.getInstance();
