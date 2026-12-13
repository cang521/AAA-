/**
 * AppLockManager.ts
 *
 * Coordinates Web-side reconciliation, visual full-screen overlay testing,
 * threshold simulation, and Android native ASK forwarding.
 *
 * IMPORTANT:
 * - On native Android, automatic timed monitoring (`NativeAppLimitMonitor.java`),
 *   grace countdowns, LLM copy generation, and full-screen overlays (`AppLockOverlayController.java`)
 *   run independently in Android Java without relying on WebView/JS timers.
 */

import {
  appTimeLimitStore,
  ActiveAppLock,
  AppTimeLimitRule,
  getAppUsageMonitoringConfig,
} from './AppTimeLimitStore';
import { permissionManager } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import { activityLogger } from './ActivityLogger';
import { askPromptBridge } from './askPromptBridge';
import {
  androidPermissionBridgeClient,
  SimulateAppLimitResult,
} from './AndroidPermissionBridgeClient';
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
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private isTicking = false;
  private activeGraceTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private currentOverlay: OverlayViewState | null = null;
  private overlayListeners: Set<OverlayListener> = new Set();
  private unsubCharacters: (() => void) | null = null;
  private unsubNativeAsk: (() => void) | null = null;

  private constructor() {
    aiCapabilityGuard.registerLifecycleHooks({
      onPauseImmediate: () => {
        this.pauseAndClearActiveState();
      },
    });
  }

  public static getInstance(): AppLockManager {
    if (!AppLockManager.instance) {
      AppLockManager.instance = new AppLockManager();
    }
    return AppLockManager.instance;
  }

  public pauseAndClearActiveState(): void {
    this.activeGraceTimers.forEach((t) => clearTimeout(t));
    this.activeGraceTimers.clear();
    if (this.currentOverlay && !this.currentOverlay.lock.isVisualTest) {
      this.setOverlay(null);
    }
    void appTimeLimitStore.syncToNative();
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
    if (this.reconcileTimer) {
      return () => this.stopMonitoring();
    }

    appTimeLimitStore.syncWithCharacters(loadCharacters());
    void appTimeLimitStore.syncToNative();

    if (!this.unsubCharacters) {
      this.unsubCharacters = subscribeCharactersChange((chars) => {
        appTimeLimitStore.syncWithCharacters(chars);
      });
    }

    if (androidPermissionBridgeClient.isNativeAndroid() && !this.unsubNativeAsk) {
      void androidPermissionBridgeClient
        .addAppLimitAskListener((payload) => {
          if (aiCapabilityGuard.isPaused()) {
            void androidPermissionBridgeClient.respondToNativeAppLockAsk(payload.askId, 'DENY');
            return;
          }
          const currentScene = permissionManager.getCurrentScene();
          const sceneRule = permissionManager.getSceneRule(currentScene);
          void askPromptBridge
            .requestUserConfirmation({
              aiId: payload.aiId,
              aiName: payload.aiName,
              actionType: 'app_time_limit',
              permissionId: 'app_time_limit',
              actionTitle: `限时提醒并锁定【${payload.targetAppName}】`,
              sceneName: sceneRule.sceneName,
              description: `你已连续使用【${payload.targetAppName}】达到预设阈值（${payload.thresholdMinutes} 分钟），允许【${payload.aiName}】发送提醒并在宽限期后锁定 ${payload.lockDurationMinutes} 分钟吗？`,
            })
            .then((decision) =>
              androidPermissionBridgeClient.respondToNativeAppLockAsk(
                payload.askId,
                decision.allowed ? 'ALLOW' : 'DENY'
              )
            );
        })
        .then((unsub) => {
          if (unsub) {
            this.unsubNativeAsk = unsub;
          }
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

    // Lightweight lock-expiration reconciliation ONLY (no JS foreground polling)
    this.reconcileTimer = setInterval(() => {
      void this.reconcileExpiredLocks();
    }, 5000);

    return () => {
      this.stopMonitoring();
      if (typeof window !== 'undefined') {
        window.removeEventListener('app_lock_expired_alarm', handleExpiredAlarm);
      }
    };
  }

  public stopMonitoring(): void {
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    this.activeGraceTimers.forEach((t) => clearTimeout(t));
    this.activeGraceTimers.clear();
    if (this.unsubCharacters) {
      this.unsubCharacters();
      this.unsubCharacters = null;
    }
    if (this.unsubNativeAsk) {
      this.unsubNativeAsk();
      this.unsubNativeAsk = null;
    }
  }

  public async reconcileExpiredLocks(): Promise<void> {
    if (this.isTicking) return;
    this.isTicking = true;
    try {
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

      if (
        this.currentOverlay &&
        this.currentOverlay.mode === 'active' &&
        Date.now() >= this.currentOverlay.lock.lockEndTime
      ) {
        this.beginUnlockOverlayAnimation(
          this.currentOverlay.lock,
          '定时锁定时间已到，正在恢复访问...'
        );
      }
    } finally {
      this.isTicking = false;
    }
  }

  private selectManagingAi(allowedAiIds: string[]): AiCharacter | null {
    const characters = loadCharacters();
    if (characters.length === 0) return null;

    const candidates =
      allowedAiIds.length > 0 ? characters.filter((c) => allowedAiIds.includes(c.id)) : characters;

    for (const char of candidates) {
      const cfg = permissionManager.getAiConfig(char.id);
      const level = cfg?.permissions?.app_time_limit || 'ASK';
      if (level !== 'DENY') {
        return char;
      }
    }
    return null;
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

  private buildPreviewLockPayload(
    mode: 'lock' | 'unlock',
    preferredAi?: AiCharacter
  ): ActiveAppLock {
    const config = appTimeLimitStore.getConfig();
    const usageCfg = getAppUsageMonitoringConfig();
    const characters = loadCharacters();
    const ai =
      preferredAi ||
      characters.find((c) => config.allowedAiIds.includes(c.id)) ||
      characters[0] ||
      ({
        id: 'default_ai',
        name: 'AI 管理员',
        avatar: '',
        wxid: 'ai_admin',
        persona: '细心关心用户休息的好友',
      } as AiCharacter);

    const now = Date.now();
    const lockDurationMinutes = Math.max(1, config.globalRule.lockDurationMinutes || 15);
    const firstMonitoredPkg = usageCfg.monitoredPackages[0] || 'com.aistudio.aiphone.preview';
    const targetAppName = usageCfg.monitoredPackages[0] ? usageCfg.monitoredPackages[0] : '示例应用';

    return {
      lockId: `lock_preview_${mode}_${now}`,
      targetPackage: firstMonitoredPkg,
      targetAppName,
      aiId: ai.id,
      aiName: ai.name,
      aiAvatar: this.buildCompactAvatar(ai.avatar),
      reason: '连续使用时间已达到预设上限，先放下手机休息片刻吧。',
      lockStartTime: now,
      lockEndTime: now + lockDurationMinutes * 60_000,
      introPlayed: mode === 'unlock',
      earlyUnlockAllowed: true,
      emergencyExitEnabled: false,
      isVisualTest: true,
      visualTestMode: mode,
    };
  }

  /**
   * Plays the ~4s lock animation directly on the production full-screen overlay
   * and automatically exits once settled.
   */
  public async triggerLockAnimationTest(preferredAi?: AiCharacter): Promise<{
    success: boolean;
    message: string;
  }> {
    const payload = this.buildPreviewLockPayload('lock', preferredAi);

    if (androidPermissionBridgeClient.isNativeAndroid()) {
      const res = await androidPermissionBridgeClient.showVisualTestAppLock(payload);
      if (res.success) {
        return {
          success: true,
          message: res.message || '正在真实全屏锁层上播放上锁动画',
        };
      }
      this.setOverlay({ lock: payload, mode: 'active' });
      return {
        success: false,
        message: `${res.message || '原生锁层未就绪'}，已在应用内展示真实全屏锁层与上锁动画`,
      };
    }

    this.setOverlay({ lock: payload, mode: 'active' });
    return {
      success: true,
      message: '正在真实全屏锁层上播放上锁动画',
    };
  }

  /**
   * Plays the ~4s unlock animation directly on the production full-screen overlay
   * and automatically exits back to the original screen.
   */
  public async triggerUnlockAnimationTest(preferredAi?: AiCharacter): Promise<{
    success: boolean;
    message: string;
  }> {
    const payload = this.buildPreviewLockPayload('unlock', preferredAi);

    if (androidPermissionBridgeClient.isNativeAndroid()) {
      const res = await androidPermissionBridgeClient.showVisualTestAppLock(payload);
      if (res.success) {
        return {
          success: true,
          message: res.message || '正在真实全屏锁层上播放解锁动画',
        };
      }
      this.beginUnlockOverlayAnimation(payload, '');
      return {
        success: false,
        message: `${res.message || '原生锁层未就绪'}，已在应用内展示真实全屏锁层与解锁动画`,
      };
    }

    this.beginUnlockOverlayAnimation(payload, '');
    return {
      success: true,
      message: '正在真实全屏锁层上播放解锁动画',
    };
  }

  public async triggerVisualTestOverlay(preferredAi?: AiCharacter): Promise<{
    success: boolean;
    message: string;
  }> {
    return this.triggerLockAnimationTest(preferredAi);
  }

  /**
   * 2) Real threshold simulation: validates unified `monitoredPackages`, master switches,
   * AI selection, Tier-2 `app_time_limit` permission (including ASK), AI warning copy,
   * grace countdown, and final foreground re-check -> lock.
   */
  public async simulateThresholdFlow(preferredPkg?: string): Promise<SimulateAppLimitResult> {
    const usageCfg = getAppUsageMonitoringConfig();
    const config = appTimeLimitStore.getConfig();

    if (!usageCfg.enabled) {
      return {
        success: false,
        errorCode: 'MONITORING_DISABLED',
        message: '「应用使用监测」总开关未开启，请先前往开启监测。',
      };
    }
    if (!config.enabled) {
      return {
        success: false,
        errorCode: 'APP_LIMIT_DISABLED',
        message: '「AI 限时锁定」开关已关闭，请先开启后再模拟。',
      };
    }
    const guard = aiCapabilityGuard.canExecute('app_time_limit');
    if (!guard.allowed) {
      return {
        success: false,
        errorCode: 'PAUSED_BY_USER',
        message: guard.reason || '「今天别打扰我」总暂停开关已开启，已拦截限时提醒与锁定。',
      };
    }
    if (usageCfg.monitoredPackages.length === 0) {
      return {
        success: false,
        errorCode: 'NO_MONITORED_APPS',
        message: '当前「应用使用监测」尚未勾选任何受管控 APP，请前往勾选后再测试。',
      };
    }

    if (androidPermissionBridgeClient.isNativeAndroid()) {
      await appTimeLimitStore.syncToNative();
      return await androidPermissionBridgeClient.simulateNativeAppLimitThreshold({
        preferredPackage: preferredPkg,
      });
    }

    // Web preview fallback executing the same unified rule -> permission -> warning -> grace -> lock steps
    const targetPkg =
      preferredPkg && usageCfg.monitoredPackages.includes(preferredPkg)
        ? preferredPkg
        : usageCfg.monitoredPackages[0];
    const rule = appTimeLimitStore.buildRuntimeRule(targetPkg, targetPkg);
    const managingAi = this.selectManagingAi(config.allowedAiIds);
    if (!managingAi) {
      const reason = '没有可用且未被禁止(app_time_limit != DENY)的 AI 管理员';
      activityLogger.log({
        aiId: 'system',
        aiName: '系统主控',
        eventType: 'ACTION_REQUEST',
        requestedAction: `模拟阈值检查【${rule.appName}】`,
        trigger: `连续使用达 ${rule.thresholdMinutes} 分钟`,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: reason,
        metadata: { actionId: 'app_time_limit', packageName: targetPkg },
      });
      return {
        success: false,
        errorCode: 'NO_PERMITTED_AI',
        message: reason,
      };
    }

    const started = await this.startWarningAndGraceSequence(
      rule,
      managingAi,
      rule.thresholdMinutes,
      true
    );
    if (!started) {
      return {
        success: false,
        errorCode: 'PERMISSION_REJECTED',
        message: '权限检查未通过或用户拒绝授权，未进入宽限期倒计时。',
      };
    }
    return {
      success: true,
      targetPackage: rule.packageName,
      targetAppName: rule.appName,
      graceSeconds: rule.graceSeconds,
      message: `已通过【${managingAi.name}】发送提醒，正在倒计时 ${rule.graceSeconds} 秒宽限期...`,
    };
  }

  private async verifyAppLimitPermission(ai: AiCharacter, rule: AppTimeLimitRule): Promise<boolean> {
    const guard = aiCapabilityGuard.canExecute('app_time_limit');
    if (!guard.allowed) {
      activityLogger.log({
        aiId: ai.id,
        aiName: ai.name,
        eventType: 'ACTION_REQUEST',
        requestedAction: `限时锁定【${rule.appName}】`,
        trigger: `连续使用达 ${rule.thresholdMinutes} 分钟`,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: guard.reason || '今天别打扰我总暂停开关已开启，拦截应用限时锁屏',
        metadata: { actionId: 'app_time_limit', packageName: rule.packageName, errorCode: 'PAUSED_BY_USER' },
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
    continuousMinutes: number,
    isWebSimulation = false
  ): Promise<boolean> {
    const allowed = await this.verifyAppLimitPermission(ai, rule);
    if (!allowed) return false;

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

    const existing = this.activeGraceTimers.get(rule.packageName);
    if (existing) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      this.activeGraceTimers.delete(rule.packageName);
      void this.completeLockAfterGrace(rule, ai, continuousMinutes, isWebSimulation);
    }, Math.max(5, rule.graceSeconds) * 1000);

    this.activeGraceTimers.set(rule.packageName, timer);
    return true;
  }

  private async completeLockAfterGrace(
    rule: AppTimeLimitRule,
    ai: AiCharacter,
    continuousMinutes: number,
    isWebSimulation = false
  ): Promise<void> {
    if (aiCapabilityGuard.isPaused()) return;

    if (!isWebSimulation || androidPermissionBridgeClient.isNativeAndroid()) {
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
    }

    await this.activateLockNow(rule, ai, continuousMinutes, true);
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
    const {
      character,
      targetAppName,
      targetPackageName,
      thresholdMinutes,
      continuousMinutes,
      lockDurationMinutes,
      stage,
    } = params;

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

    if (stage === 'warning') {
      return `你已经连续刷了 ${continuousMinutes} 分钟【${targetAppName}】啦，再不停下来休息的话，过一会儿我就要帮你暂时锁上 ${lockDurationMinutes} 分钟咯。`;
    }
    return `因为你连续使用【${targetAppName}】超过了 ${thresholdMinutes} 分钟，我先把这个应用暂时锁住 ${lockDurationMinutes} 分钟，先歇一歇或者过来和我聊会儿天吧。`;
  }

  /**
   * Activate a timed lock (used by ActionExecutor `app_time_limit` and Web simulation).
   */
  public async activateLockNow(
    rule: AppTimeLimitRule,
    ai: AiCharacter,
    continuousMinutes: number,
    showInAppModal = true
  ): Promise<ActiveAppLock> {
    const guard = aiCapabilityGuard.canExecute('app_time_limit');
    if (!guard.allowed) {
      throw new Error(guard.reason || '已开启「今天别打扰我」，应用限时锁定已暂停');
    }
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
      aiAvatar: this.buildCompactAvatar(ai.avatar),
      reason,
      lockStartTime: now,
      lockEndTime,
      introPlayed: false,
      earlyUnlockAllowed: rule.earlyUnlockAllowed,
      emergencyExitEnabled: rule.emergencyExitEnabled,
      emergencyPin: rule.emergencyPin,
    };

    await appTimeLimitStore.upsertActiveLock(lock);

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
      trigger: showInAppModal ? '手动/模拟达到限时阈值' : `连续使用达 ${continuousMinutes} 分钟`,
      permissionResult: 'ALLOW',
      executionResult: 'SUCCESS',
      metadata: {
        actionId: 'app_time_limit',
        lockId: lock.lockId,
        targetPackage: rule.packageName,
        lockEndTime,
      },
    });

    if (!androidPermissionBridgeClient.isNativeAndroid() && showInAppModal) {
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
    if (this.currentOverlay?.lock.lockId === lockId) {
      if (this.currentOverlay.mode === 'unlocking') return;
      this.beginUnlockOverlayAnimation(this.currentOverlay.lock, unlockReason);
      return;
    }
    const active = appTimeLimitStore.getActiveLocks().find((l) => l.lockId === lockId);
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
      if (!lock.isVisualTest) {
        void appTimeLimitStore.removeActiveLock(lock.lockId, false);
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
      }
      if (this.currentOverlay?.lock.lockId === lock.lockId) {
        this.setOverlay(null);
      }
    }, 4000);
  }

  public dismissVisualTestLock(lockId: string): void {
    if (this.currentOverlay?.lock.lockId === lockId && this.currentOverlay.lock.isVisualTest) {
      this.setOverlay(null);
    }
  }

  public dismissInAppOverlayWithoutUnlock(): void {
    this.setOverlay(null);
  }
}

export const appLockManager = AppLockManager.getInstance();
