/**
 * AppLockManager.ts
 *
 * Coordinates local full-screen animation previews,
 * threshold simulation, and Android native ASK forwarding.
 *
 * IMPORTANT:
 * - On native Android, automatic timed monitoring (`NativeAppLimitMonitor.java`),
 *   grace countdowns, LLM copy generation, and dismissible activities (`SceneBreakActivity.java`)
 *   run independently in Android Java without relying on WebView/JS timers.
 */

import {
  appTimeLimitStore,
  LockPreview,
} from './AppTimeLimitStore';
import { permissionManager } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import { askPromptBridge } from './askPromptBridge';
import {
  androidPermissionBridgeClient,
  SimulateAppLimitResult,
} from './AndroidPermissionBridgeClient';
import { loadCharacters } from '../storage';
import { subscribeCharactersChange } from '../characterPersistence';
import { AiCharacter } from '../../types';

export interface BreakPreviewState {
  lock: LockPreview;
  mode: 'active' | 'unlocking';
  unlockReason?: string;
}

type PreviewListener = (preview: BreakPreviewState | null) => void;

class AppLockManager {
  private static instance: AppLockManager;
  private currentPreview: BreakPreviewState | null = null;
  private previewListeners: Set<PreviewListener> = new Set();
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
    this.setPreview(null);
    void appTimeLimitStore.syncToNative();
  }

  public subscribePreview(listener: PreviewListener): () => void {
    this.previewListeners.add(listener);
    listener(this.currentPreview);
    return () => {
      this.previewListeners.delete(listener);
    };
  }

  private setPreview(next: BreakPreviewState | null): void {
    this.currentPreview = next;
    this.previewListeners.forEach((fn) => {
      try {
        fn(next);
      } catch {
        // ignore listener errors
      }
    });
  }

  public startMonitoring(): () => void {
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
              actionTitle: `申请本次限时管理【${payload.targetAppName}】`,
              sceneName: sceneRule.sceneName,
              description: `你已连续使用【${payload.targetAppName}】达到预设阈值（${payload.thresholdMinutes} 分钟），允许【${payload.aiName}】读取本次使用时长、后台判断并发送聊天提醒${payload.lockDurationMinutes ? "，宽限后可锁定 "+payload.lockDurationMinutes+" 分钟" : ""}吗？`,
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

    return () => this.stopMonitoring();
  }

  public stopMonitoring(): void {
    if (this.unsubCharacters) {
      this.unsubCharacters();
      this.unsubCharacters = null;
    }
    if (this.unsubNativeAsk) {
      this.unsubNativeAsk();
      this.unsubNativeAsk = null;
    }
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
  ): LockPreview {
    const config = appTimeLimitStore.getConfig();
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
    const previewPackage = 'com.aistudio.aiphone.preview';
    const targetAppName = '示例应用';

    return {
      lockId: `lock_preview_${mode}_${now}`,
      targetPackage: previewPackage,
      targetAppName,
      aiId: ai.id,
      aiName: ai.name,
      aiAvatar: this.buildCompactAvatar(ai.avatar),
      reason: '连续使用时间已达到预设上限，先放下手机休息片刻吧。',
      lockStartTime: now,
      lockEndTime: now + lockDurationMinutes * 60_000,
      introPlayed: mode === 'unlock',
      earlyUnlockAllowed: true,
      visualTestMode: mode,
    };
  }

  /**
   * Plays the 1.28s lock animation directly on the full-screen preview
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
      this.setPreview({ lock: payload, mode: 'active' });
      return {
        success: false,
        message: `${res.message || '原生锁层未就绪'}，已在应用内展示真实全屏锁层与上锁动画`,
      };
    }

    this.setPreview({ lock: payload, mode: 'active' });
    return {
      success: true,
      message: '正在真实全屏锁层上播放上锁动画',
    };
  }

  /**
   * Plays the 1.28s unlock animation directly on the full-screen preview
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
      this.beginUnlockPreviewAnimation(payload, '');
      return {
        success: false,
        message: `${res.message || '原生锁层未就绪'}，已在应用内展示真实全屏锁层与解锁动画`,
      };
    }

    this.beginUnlockPreviewAnimation(payload, '');
    return {
      success: true,
      message: '正在真实全屏锁层上播放解锁动画',
    };
  }

  // Manual test uses one selected Android app. Web remains preview-only.
  public async simulateThresholdFlow(target?: {packageName:string; appName:string}): Promise<SimulateAppLimitResult> {
    if (aiCapabilityGuard.isPaused()) return {success:false,message:'今天别管我已开启，限时测试已暂停'};
    const allowed = appTimeLimitStore.getConfig().allowedAiIds;
    const admin = loadCharacters().find(c => (!allowed.length || allowed.includes(c.id))
      && permissionManager.checkAiPermission(c.id, 'app_time_limit') !== 'DENY');
    const preview = this.buildPreviewLockPayload('lock', admin);
    if (androidPermissionBridgeClient.isNativeAndroid()) {
      if (!target?.packageName) return {success:false,message:'请先选择测试应用'};
      if (!admin) return {success:false,message:"请先选择允许执行锁定的 AI 管理员"};
      return androidPermissionBridgeClient.simulateNativeAppLimitThreshold({
        aiId:preview.aiId, aiName:preview.aiName, preferredPackage: target.packageName, preferredAppName: target.appName,
      });
    }
    this.showInAppLockPreview({...preview, timedTest:true,
      lockEndTime:preview.lockStartTime+60_000,reason:'休息一分钟吧，我在这儿等你。'});
    return {success:true,message:'已开始一分钟测试'};
  }

  private showInAppLockPreview(lock: LockPreview): void {
    this.setPreview({ lock, mode: 'active' });
  }

  public finishTimedPreview(lockId: string): void {
    const current=this.currentPreview;
    if (current?.lock.lockId === lockId && current.lock.timedTest && current.mode === 'active') {
      this.beginUnlockPreviewAnimation(current.lock, '');
    }
  }

  private beginUnlockPreviewAnimation(lock: LockPreview, unlockReason: string): void {
    this.setPreview({lock, mode: 'unlocking', unlockReason});
    setTimeout(() => this.dismissVisualTestLock(lock.lockId), 2000);
  }

  public dismissVisualTestLock(lockId: string): void {
    if (this.currentPreview?.lock.lockId === lockId) {
      this.setPreview(null);
    }
  }

}

export const appLockManager = AppLockManager.getInstance();
