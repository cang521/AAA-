/**
 * AppLockManager.ts
 *
 * Orchestrates the complete AI Timed App Lock pipeline:
 * 1. Monitors real foreground app + continuous usage minutes from Android native / DeviceContextManager.
 * 2. Enforces DND_TODAY, allowedAiIds, Tier 2 `app_time_limit` (DENY / ASK / ALLOW), and SceneRules.
 * 3. Sends an in-persona warning message via `/api/gemini/app-lock-reason` (`stage: 'warning'`)
 *    and enters a grace period countdown (`rule.graceSeconds`).
 * 4. When grace expires, re-checks foreground app; if user is still on the target app,
 *    generates AI lock reason (`stage: 'lock'`), persists ActiveAppLock, schedules backup
 *    `unlock_app_lock` alarm, and activates Android native overlay (+ Web preview overlay).
 */

import { appTimeLimitStore, ActiveAppLock, AppTimeLimitRule } from './AppTimeLimitStore';
import { permissionManager } from './PermissionManager';
import { activityLogger } from './ActivityLogger';
import { askPromptBridge } from './askPromptBridge';
import { deviceContextManager } from './DeviceContextManager';
import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';
import { scheduledWakeupStore } from './ScheduledWakeupStore';
import { apiFetch, ensureBackendReady } from '../localBackend';
import { getApiConfigForEngine } from '../apiConfigStore';
import { persistApiLog } from '../apiLogger';
import { loadCharacters, loadUserProfile } from '../storage';
import { subscribeCharactersChange } from '../characterPersistence';
import { chatMessageBridge } from './ChatMessageBridge';
import { nativeNotificationService } from '../NativeNotificationService';
import { AiCharacter } from '../../types';

export interface OverlayViewState {
  lock: ActiveAppLock;
  mode: 'active' | 'unlocking';
  unlockReason?: string;
}

type OverlayListener = (overlay: OverlayViewState | null) => void;

class AppLockManager {
  private static instance: AppLockManager;
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private isTicking = false;
  private activeGraceTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private sessionCooldowns: Map<string, number> = new Map();
  private currentOverlay: OverlayViewState | null = null;
  private overlayListeners: Set<OverlayListener> = new Set();
  private unsubCharacters: (() => void) | null = null;

  private constructor() {}

  public static getInstance(): AppLockManager {
    if (!AppLockManager.instance) {
      AppLockManager.instance = new AppLockManager();
    }
    return AppLockManager.instance;
  }

  public subscribeOverlay(listener: OverlayListener): () => void {
    this.overlayListeners.add(listener);
    listener(this.currentOverlay);
    return () => {
      this.overlayListeners.delete(listener);
    };
  }

  private setOverlay(next: OverlayViewState | null): void {
    this.currentOverlay = next;
    this.overlayListeners.forEach((fn) => {
      try {
        fn(next);
      } catch {
        // ignore listener errors
      }
    });
  }

  public startMonitoring(): () => void {
    if (this.monitorTimer) {
      return () => this.stopMonitoring();
    }

    appTimeLimitStore.syncWithCharacters(loadCharacters());
    void appTimeLimitStore.syncToNative();

    if (!this.unsubCharacters) {
      this.unsubCharacters = subscribeCharactersChange((chars) => {
        appTimeLimitStore.syncWithCharacters(chars);
      });
    }

    const handleExpiredAlarm = (e: Event) => {
      const detail = (e as CustomEvent<{ alarmId?: string; lockId?: string }>).detail;
      const lockId = detail?.lockId;
      if (lockId) {
        void this.handleLockExpiredOrEarlyUnlock(lockId, '定时锁定时间已到，正在恢复访问...');
      } else {
        const expired = appTimeLimitStore.pruneExpiredLocks(true);
        expired.forEach((l) => {
          if (this.currentOverlay?.lock.lockId === l.lockId) {
            this.beginUnlockOverlayAnimation(l, '定时锁定时间已到，正在恢复访问...');
          }
        });
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('app_lock_expired_alarm', handleExpiredAlarm);
    }

    this.monitorTimer = setInterval(() => {
      void this.tick();
    }, 5000);

    return () => {
      this.stopMonitoring();
      if (typeof window !== 'undefined') {
        window.removeEventListener('app_lock_expired_alarm', handleExpiredAlarm);
      }
    };
  }

  public stopMonitoring(): void {
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    this.activeGraceTimers.forEach((t) => clearTimeout(t));
    this.activeGraceTimers.clear();
    if (this.unsubCharacters) {
      this.unsubCharacters();
      this.unsubCharacters = null;
    }
  }

  public async tick(): Promise<void> {
    if (this.isTicking) return;
    this.isTicking = true;
    try {
      // 1. Reconcile expired locks first (always runs even under DND)
      const expired = appTimeLimitStore.pruneExpiredLocks(true);
      for (const exp of expired) {
        if (this.currentOverlay?.lock.lockId === exp.lockId && this.currentOverlay.mode === 'active') {
          this.beginUnlockOverlayAnimation(exp, '定时锁定时间已到，正在恢复访问...');
        }
        activityLogger.log({
          aiId: exp.aiId,
          aiName: exp.aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: `到期自动解除锁定【${exp.targetAppName}】`,
          trigger: '限时锁屏到期结算',
          permissionResult: 'ALLOW',
          executionResult: 'SUCCESS',
          metadata: { actionId: 'app_time_limit', lockId: exp.lockId, targetPackage: exp.targetPackage },
        });
      }

      // Check current preview overlay expiration
      if (
        this.currentOverlay &&
        this.currentOverlay.mode === 'active' &&
        Date.now() >= this.currentOverlay.lock.lockEndTime
      ) {
        this.beginUnlockOverlayAnimation(this.currentOverlay.lock, '定时锁定时间已到，正在恢复访问...');
      }

      // 2. Check master enabled + DND
      const config = appTimeLimitStore.getConfig();
      if (!config.enabled || config.rules.length === 0) return;
      if (permissionManager.isDoNotDisturbToday()) return;

      // 3. Check real foreground app status
      const diag = await deviceContextManager.getDiagnosticsSnapshot(false);
      const fg = diag.foregroundApp;
      if (!fg.available || !fg.packageName) return;

      const rule = config.rules.find(
        (r) => r.enabled && r.packageName.toLowerCase() === fg.packageName!.toLowerCase()
      );
      if (!rule) return;

      // Already locked?
      if (appTimeLimitStore.getActiveLockByPackage(rule.packageName)) return;

      // Already in grace countdown or cooldown?
      if (this.activeGraceTimers.has(rule.packageName)) return;
      const lastAttempt = this.sessionCooldowns.get(rule.packageName) || 0;
      if (Date.now() - lastAttempt < 2 * 60_000) return;

      const continuousMinutes = Number(fg.continuousUsageMinutes || 0);
      if (continuousMinutes < rule.thresholdMinutes) return;

      const managingAi = this.selectManagingAi(config.allowedAiIds);
      if (!managingAi) return;

      this.sessionCooldowns.set(rule.packageName, Date.now());
      await this.startWarningAndGraceSequence(rule, managingAi, continuousMinutes);
    } finally {
      this.isTicking = false;
    }
  }

  private selectManagingAi(allowedAiIds: string[]): AiCharacter | null {
    const characters = loadCharacters();
    if (characters.length === 0) return null;

    const candidates = allowedAiIds.length > 0
      ? characters.filter((c) => allowedAiIds.includes(c.id))
      : characters;

    for (const char of candidates) {
      const cfg = permissionManager.getAiConfig(char.id);
      const level = cfg?.permissions?.app_time_limit || 'ASK';
      if (level !== 'DENY') {
        return char;
      }
    }
    return null;
  }

  private async verifyAppLimitPermission(ai: AiCharacter, rule: AppTimeLimitRule): Promise<boolean> {
    if (permissionManager.isDoNotDisturbToday()) {
      activityLogger.log({
        aiId: ai.id,
        aiName: ai.name,
        eventType: 'ACTION_REQUEST',
        requestedAction: `限时锁定【${rule.appName}】`,
        trigger: `连续使用达 ${rule.thresholdMinutes} 分钟`,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: '今天别管我静默模式开启，拦截应用限时锁屏',
        metadata: { actionId: 'app_time_limit', packageName: rule.packageName },
      });
      return false;
    }

    const aiCfg = permissionManager.getAiConfig(ai.id);
    const level = aiCfg?.permissions?.app_time_limit || 'ASK';
    const currentScene = permissionManager.getCurrentScene();
    const sceneRule = permissionManager.getSceneRule(currentScene);

    if (level === 'DENY') {
      activityLogger.log({
        aiId: ai.id,
        aiName: ai.name,
        eventType: 'ACTION_REQUEST',
        requestedAction: `限时锁定【${rule.appName}】`,
        trigger: `连续使用达 ${rule.thresholdMinutes} 分钟`,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: 'AI 独立权限【限制指定App的使用时间】为禁止 (DENY)',
        metadata: { actionId: 'app_time_limit', packageName: rule.packageName },
      });
      return false;
    }

    if (level === 'ASK') {
      const decision = await askPromptBridge.requestUserConfirmation({
        aiId: ai.id,
        aiName: ai.name,
        actionType: 'app_time_limit',
        permissionId: 'app_time_limit',
        actionTitle: `限时提醒并锁定【${rule.appName}】`,
        sceneName: sceneRule.sceneName,
        description: `你已连续使用【${rule.appName}】达到预设阈值（${rule.thresholdMinutes} 分钟），允许【${ai.name}】发送提醒并在宽限期后锁定 ${rule.lockDurationMinutes} 分钟吗？`,
      });
      if (!decision.allowed) {
        activityLogger.log({
          aiId: ai.id,
          aiName: ai.name,
          eventType: 'ACTION_REQUEST',
          requestedAction: `限时锁定【${rule.appName}】`,
          trigger: `连续使用达 ${rule.thresholdMinutes} 分钟`,
          permissionResult: 'DENY',
          executionResult: 'REJECTED',
          failureReason: '权限为【每次询问】，用户拒绝了应用限时锁定请求',
          metadata: { actionId: 'app_time_limit', packageName: rule.packageName },
        });
        return false;
      }
    }

    return true;
  }

  private async startWarningAndGraceSequence(
    rule: AppTimeLimitRule,
    ai: AiCharacter,
    continuousMinutes: number
  ): Promise<void> {
    const allowed = await this.verifyAppLimitPermission(ai, rule);
    if (!allowed) return;

    // 1. Generate AI Warning copy and send WeChat message + notification
    const warningText = await this.generateAiLimitCopy({
      character: ai,
      targetAppName: rule.appName,
      targetPackageName: rule.packageName,
      thresholdMinutes: rule.thresholdMinutes,
      continuousMinutes,
      lockDurationMinutes: rule.lockDurationMinutes,
      stage: 'warning',
    });

    await chatMessageBridge.postProactiveMessage(
      ai.id,
      warningText,
      `应用限时前提醒：【${rule.appName}】已连续使用 ${continuousMinutes} 分钟`,
      {
        notifySystem: true,
        triggerSource: 'app_time_limit_warning',
        triggerType: 'app_time_limit_warning',
        eventId: `app_warn_${rule.packageName}_${Date.now()}`,
        sourceSystem: 'agent',
      }
    );

    activityLogger.log({
      aiId: ai.id,
      aiName: ai.name,
      eventType: 'ACTION_REQUEST',
      requestedAction: `发送应用限时预警提醒【${rule.appName}】`,
      trigger: `连续使用 ${continuousMinutes} 分钟 >= ${rule.thresholdMinutes} 分钟`,
      permissionResult: 'ALLOW',
      executionResult: 'SUCCESS',
      metadata: { actionId: 'app_time_limit', graceSeconds: rule.graceSeconds, warningText },
    });

    // 2. Grace countdown timer; when finished, re-check foreground app before locking
    const timer = setTimeout(() => {
      this.activeGraceTimers.delete(rule.packageName);
      void this.completeLockAfterGrace(rule, ai, continuousMinutes);
    }, Math.max(5, rule.graceSeconds) * 1000);

    this.activeGraceTimers.set(rule.packageName, timer);
  }

  private async completeLockAfterGrace(
    rule: AppTimeLimitRule,
    ai: AiCharacter,
    continuousMinutes: number
  ): Promise<void> {
    if (permissionManager.isDoNotDisturbToday()) return;

    const fg = await androidPermissionBridgeClient.getForegroundAppStatus();
    if (!fg.available || !fg.packageName) return;
    if (fg.packageName.toLowerCase() !== rule.packageName.toLowerCase()) {
      activityLogger.log({
        aiId: ai.id,
        aiName: ai.name,
        eventType: 'ACTION_REQUEST',
        requestedAction: `结束限时宽限期检查【${rule.appName}】`,
        trigger: '宽限倒计时结束',
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: { actionId: 'app_time_limit', outcome: 'user_exited_app' },
      });
      return;
    }

    await this.activateLockNow(rule, ai, continuousMinutes, false);
  }

  /**
   * Generate AI warning or lock reason from backend `/api/gemini/app-lock-reason`.
   */
  public async generateAiLimitCopy(params: {
    character: AiCharacter;
    targetAppName: string;
    targetPackageName: string;
    thresholdMinutes: number;
    continuousMinutes: number;
    lockDurationMinutes: number;
    stage: 'warning' | 'lock';
  }): Promise<string> {
    const { character, targetAppName, targetPackageName, thresholdMinutes, continuousMinutes, lockDurationMinutes, stage } =
      params;

    try {
      await ensureBackendReady();
      const userProfile = loadUserProfile();
      const apiConfig = getApiConfigForEngine();
      const res = await apiFetch('/api/gemini/app-lock-reason', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character,
          userProfile,
          targetAppName,
          targetPackageName,
          thresholdMinutes,
          continuousMinutes,
          lockDurationMinutes,
          stage,
          apiConfig,
        }),
      });
      const data = await res.json().catch(() => null);
      if (data?.apiLog) {
        persistApiLog(data.apiLog);
      }
      if (res.ok && data?.success && typeof data.text === 'string' && data.text.trim()) {
        return data.text.trim();
      }
    } catch (e) {
      console.warn('[AppLockManager] generateAiLimitCopy fallback:', e);
    }

    // Minimal honest fallback only if AI API is unconfigured/unreachable
    if (stage === 'warning') {
      return `你已经连续刷了 ${continuousMinutes} 分钟【${targetAppName}】啦，再不停下来休息的话，过一会儿我就要帮你暂时锁上 ${lockDurationMinutes} 分钟咯。`;
    }
    return `因为你连续使用【${targetAppName}】超过了 ${thresholdMinutes} 分钟，我先把这个应用暂时锁住 ${lockDurationMinutes} 分钟，先歇一歇或者过来和我聊会儿天吧。`;
  }

  /**
   * Activate a timed lock immediately (called after grace period or by test/preview trigger).
   */
  public async activateLockNow(
    rule: AppTimeLimitRule,
    ai: AiCharacter,
    continuousMinutes: number,
    showInAppModal = true
  ): Promise<ActiveAppLock> {
    const now = Date.now();
    const lockEndTime = now + Math.max(1, rule.lockDurationMinutes) * 60_000;
    const reason = await this.generateAiLimitCopy({
      character: ai,
      targetAppName: rule.appName,
      targetPackageName: rule.packageName,
      thresholdMinutes: rule.thresholdMinutes,
      continuousMinutes,
      lockDurationMinutes: rule.lockDurationMinutes,
      stage: 'lock',
    });

    const lock: ActiveAppLock = {
      lockId: `lock_${now}_${Math.random().toString(36).slice(2, 7)}`,
      targetPackage: rule.packageName,
      targetAppName: rule.appName,
      aiId: ai.id,
      aiName: ai.name,
      reason,
      lockStartTime: now,
      lockEndTime,
      introPlayed: false,
      earlyUnlockAllowed: rule.earlyUnlockAllowed,
      emergencyExitEnabled: rule.emergencyExitEnabled,
      emergencyPin: rule.emergencyPin,
    };

    await appTimeLimitStore.upsertActiveLock(lock);

    // Register backup OS alarm for guaranteed expiration cleanup
    await scheduledWakeupStore.createTask({
      aiId: ai.id,
      aiName: ai.name,
      title: `到期解锁 ${rule.appName}`,
      message: `${rule.appName} 的限时锁定已到期`,
      timeOfDay: new Date(lockEndTime).toTimeString().slice(0, 5),
      delayMinutes: rule.lockDurationMinutes,
      repeatDaily: false,
      actionType: 'unlock_app_lock',
      lockId: lock.lockId,
    });

    // Notify user cleanly
    void nativeNotificationService.notifyAiMessage(
      { id: ai.id, name: ai.name, avatar: ai.avatar },
      `已为你暂时锁定【${rule.appName}】${rule.lockDurationMinutes} 分钟：${reason}`,
      {
        messageId: `applock_${lock.lockId}`,
        bubbleIndex: 0,
        timestamp: now,
        triggerSource: 'app_time_limit',
      }
    );

    activityLogger.log({
      aiId: ai.id,
      aiName: ai.name,
      eventType: 'ACTION_REQUEST',
      requestedAction: `限时锁定【${rule.appName}】${rule.lockDurationMinutes} 分钟`,
      trigger: showInAppModal ? '权限中心锁屏测试 / 即时锁定' : `连续使用达 ${continuousMinutes} 分钟`,
      permissionResult: 'ALLOW',
      executionResult: 'SUCCESS',
      metadata: {
        actionId: 'app_time_limit',
        lockId: lock.lockId,
        targetPackage: rule.packageName,
        lockEndTime,
      },
    });

    if (showInAppModal || !androidPermissionBridgeClient.isNativeAndroid()) {
      this.setOverlay({ lock, mode: 'active' });
    }

    return lock;
  }

  public showInAppLockPreview(lock: ActiveAppLock): void {
    this.setOverlay({ lock, mode: 'active' });
  }

  public async handleLockExpiredOrEarlyUnlock(
    lockId: string,
    unlockReason = '已解除应用限时锁定，正在恢复访问...'
  ): Promise<void> {
    const active = appTimeLimitStore.getActiveLocks().find((l) => l.lockId === lockId);
    if (this.currentOverlay?.lock.lockId === lockId) {
      this.beginUnlockOverlayAnimation(this.currentOverlay.lock, unlockReason);
      return;
    }
    await appTimeLimitStore.removeActiveLock(lockId, true);
    if (active) {
      activityLogger.log({
        aiId: active.aiId,
        aiName: active.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: `解除锁定【${active.targetAppName}】`,
        trigger: unlockReason,
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: { actionId: 'app_time_limit', lockId },
      });
    }
  }

  private beginUnlockOverlayAnimation(lock: ActiveAppLock, unlockReason: string): void {
    this.setOverlay({ lock, mode: 'unlocking', unlockReason });
    setTimeout(() => {
      void appTimeLimitStore.removeActiveLock(lock.lockId, false);
      if (this.currentOverlay?.lock.lockId === lock.lockId) {
        this.setOverlay(null);
      }
      activityLogger.log({
        aiId: lock.aiId,
        aiName: lock.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: `解除锁定【${lock.targetAppName}】`,
        trigger: unlockReason,
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: { actionId: 'app_time_limit', lockId: lock.lockId },
      });
    }, 4000);
  }

  public dismissInAppOverlayWithoutUnlock(): void {
    this.setOverlay(null);
  }
}

export const appLockManager = AppLockManager.getInstance();
