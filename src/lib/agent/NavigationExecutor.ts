/**
 * NavigationExecutor
 *
 * Real navigation executor for AI-initiated / permission-gated transitions:
 * 1. Whitelisted internal AI-phone apps (`ai_navigate_app`)
 * 2. Deep-link to a specific AI character WeChat conversation (`open_ai_chat`)
 * 3. External installed Android app launch (`openInstalledApp`, NO auto-click/swipe/input)
 * 4. System battery / alarm settings (`openSystemSettings`)
 * 5. Android system Home screen (`goToAndroidHomeScreen`)
 *
 * Enforces DND_TODAY, Tier 2 `applet_navigation` (DENY / ASK / ALLOW), and Scene Rules,
 * and logs every outcome to ActivityLogger.
 */

import { permissionManager } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import { activityLogger } from './ActivityLogger';
import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';
import { askPromptBridge } from './askPromptBridge';

export const WHITELISTED_INTERNAL_APPS: Record<string, string> = {
  wechat: '微信聊天',
  offline: '线下见面模式',
  weather: '天气',
  worldbook: '世界书',
  gamecenter: '游戏中心',
  menstrual: '生理期记录',
  settings: '系统设置',
  beautification: '主题美化',
  connectivity: '联网与设备',
  permissions: 'AI 权限调度中心',
  ai_activity_logs: 'AI 活动记录',
  apimonitor: 'API 监控',
  memo: '备忘录',
  theater: '小剧场',
  testing: '诊断测试',
};

export type NavigationTarget =
  | { type: 'internal_app'; appId: string }
  | { type: 'open_ai_chat'; targetAiId: string }
  | { type: 'external_app'; packageNameOrName: string }
  | { type: 'battery_settings' }
  | { type: 'alarm_settings' }
  | { type: 'home_screen' };

export interface NavigationExecutionRequest {
  aiId: string;
  aiName: string;
  target: NavigationTarget;
  trigger: string;
  userRequested?: boolean;
  skipPermissionCheck?: boolean;
}

export interface NavigationExecutionResult {
  success: boolean;
  blockedByTier?: 'DND_TODAY' | 'AI_PERMISSION' | 'SCENE_RULE' | 'INVALID_TARGET';
  message: string;
  packageName?: string;
  appName?: string;
}

class NavigationExecutor {
  private static instance: NavigationExecutor;

  private constructor() {}

  public static getInstance(): NavigationExecutor {
    if (!NavigationExecutor.instance) {
      NavigationExecutor.instance = new NavigationExecutor();
    }
    return NavigationExecutor.instance;
  }

  public isWhitelistedAppId(appId: string): boolean {
    return Object.prototype.hasOwnProperty.call(WHITELISTED_INTERNAL_APPS, (appId || '').trim());
  }

  public getPermissionSummaryForAi(aiId: string): {
    allowed: boolean;
    level: 'DENY' | 'ASK' | 'ALLOW';
    blockedReason?: string;
  } {
    if (aiCapabilityGuard.isPaused()) {
      return {
        allowed: false,
        level: 'DENY',
        blockedReason: '当前已开启【今天别打扰我】总暂停开关，暂停所有页面与外部应用跳转。',
      };
    }
    const aiConfig = permissionManager.getAiConfig(aiId);
    const level = aiConfig?.permissions?.applet_navigation || 'DENY';
    if (level === 'DENY') {
      return {
        allowed: false,
        level,
        blockedReason: '当前 AI 角色的【小手机内部页面主动跳转】权限设为禁止 (DENY)。',
      };
    }
    return { allowed: true, level };
  }

  private describeTarget(target: NavigationTarget): string {
    switch (target.type) {
      case 'internal_app':
        return `打开小手机内部应用【${WHITELISTED_INTERNAL_APPS[target.appId] || target.appId}】`;
      case 'open_ai_chat':
        return `进入与角色(${target.targetAiId})的微信聊天页`;
      case 'external_app':
        return `打开手机外部应用【${target.packageNameOrName}】`;
      case 'battery_settings':
        return '打开手机系统电池设置页';
      case 'alarm_settings':
        return '打开系统精确闹钟权限设置页';
      case 'home_screen':
        return '返回系统主屏幕';
    }
  }

  public async executeNavigation(request: NavigationExecutionRequest): Promise<NavigationExecutionResult> {
    const { aiId, aiName, target, trigger, userRequested, skipPermissionCheck } = request;
    const actionLabel = this.describeTarget(target);

    const guard = aiCapabilityGuard.canExecute('applet_navigation');
    if (!guard.allowed) {
      const msg = guard.reason || '当前已开启【今天别打扰我】总暂停开关，已拦截页面/应用跳转动作。';
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionLabel,
        trigger,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: msg,
        metadata: { actionId: 'applet_navigation', target, errorCode: 'PAUSED_BY_USER' },
      });
      return { success: false, blockedByTier: 'DND_TODAY', message: msg };
    }

    if (!userRequested) {
      const fg=await androidPermissionBridgeClient.getForegroundAppStatus();
      const rule=permissionManager.getSceneRule(permissionManager.resolveScene(fg.packageName || ''));
      const external=target.type==='external_app' || target.type==='home_screen';
      if ((external && !rule.allowExternalControl) || (!external &&
          !(document.hidden ? rule.allowForceOpenPhone : rule.allowRequestOpenPhone))) {
        return {success:false,blockedByTier:'SCENE_RULE',message:'当前场景禁止主动切换页面'};
      }
    }
    if (!skipPermissionCheck) {

      const aiConfig = permissionManager.getAiConfig(aiId);
      const level = aiConfig?.permissions?.applet_navigation || 'DENY';
      if (level === 'DENY') {
        const msg = `角色【${aiName}】的页面/应用跳转权限为禁止 (DENY)。`;
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'DENY',
          executionResult: 'REJECTED',
          failureReason: msg,
          metadata: { actionId: 'applet_navigation', target },
        });
        return { success: false, blockedByTier: 'AI_PERMISSION', message: msg };
      }

      const currentScene = permissionManager.getCurrentScene();
      const sceneRule = permissionManager.getSceneRule(currentScene);
      if (!userRequested && !sceneRule.allowRequestOpenPhone && (target.type === 'external_app' || target.type === 'home_screen')) {
        const msg = `当前【${sceneRule.sceneName}】场景规则禁止主动切走或切换界面。`;
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'DENY',
          executionResult: 'REJECTED',
          failureReason: msg,
          metadata: { actionId: 'applet_navigation', currentScene, target },
        });
        return { success: false, blockedByTier: 'SCENE_RULE', message: msg };
      }

      if (level === 'ASK') {
        const decision = await askPromptBridge.requestUserConfirmation({
          aiId,
          aiName,
          actionType: 'applet_navigation',
          permissionId: 'applet_navigation',
          actionTitle: actionLabel,
          sceneName: sceneRule.sceneName,
          description: `【${aiName}】请求${actionLabel}，是否允许立即跳转？`,
        });
        if (!decision.allowed) {
          activityLogger.log({
            aiId,
            aiName,
            eventType: 'ACTION_REQUEST',
            requestedAction: actionLabel,
            trigger,
            permissionResult: 'DENY',
            executionResult: 'REJECTED',
            failureReason: '权限为【每次询问】，用户在确认弹窗中拒绝了跳转',
            metadata: { actionId: 'applet_navigation', target },
          });
          return {
            success: false,
            blockedByTier: 'AI_PERMISSION',
            message: '你拒绝了本次跳转请求。',
          };
        }
      }
    }

    try {
      if (target.type === 'internal_app') {
        const appId = (target.appId || '').trim();
        if (!this.isWhitelistedAppId(appId)) {
          const msg = `不支持的小手机内部页面ID：${appId || '(空)'}`;
          activityLogger.log({
            aiId,
            aiName,
            eventType: 'ACTION_REQUEST',
            requestedAction: actionLabel,
            trigger,
            permissionResult: 'ALLOW',
            executionResult: 'FAILED',
            failureReason: msg,
            metadata: { actionId: 'applet_navigation', target },
          });
          return { success: false, blockedByTier: 'INVALID_TARGET', message: msg };
        }
        if (typeof window === 'undefined') {
          return { success: false, message: '当前无可用窗口环境' };
        }
        window.dispatchEvent(new CustomEvent('ai_navigate_app', { detail: { appId, aiId } }));
        const okMsg = `已跳转到小手机页面：${WHITELISTED_INTERNAL_APPS[appId]}`;
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'SUCCESS',
          metadata: { actionId: 'applet_navigation', target },
        });
        return { success: true, appName: WHITELISTED_INTERNAL_APPS[appId], message: okMsg };
      }

      if (target.type === 'open_ai_chat') {
        const targetId = (target.targetAiId || aiId).trim();
        if (!targetId || typeof window === 'undefined') {
          return { success: false, blockedByTier: 'INVALID_TARGET', message: '缺少目标聊天角色 ID' };
        }
        window.dispatchEvent(new CustomEvent('open_ai_chat', { detail: { aiId: targetId } }));
        const okMsg = `已定位打开微信聊天会话`;
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'SUCCESS',
          metadata: { actionId: 'applet_navigation', target },
        });
        return { success: true, message: okMsg };
      }

      if (target.type === 'external_app') {
        const res = await androidPermissionBridgeClient.openInstalledApp(target.packageNameOrName);
        if (!res.success) {
          activityLogger.log({
            aiId,
            aiName,
            eventType: 'ACTION_REQUEST',
            requestedAction: actionLabel,
            trigger,
            permissionResult: 'ALLOW',
            executionResult: 'FAILED',
            failureReason: res.message || '未能拉起外部应用',
            metadata: { actionId: 'applet_navigation', target },
          });
          return {
            success: false,
            message: res.message || `无法打开外部应用：${target.packageNameOrName}`,
          };
        }
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'SUCCESS',
          metadata: {
            actionId: 'applet_navigation',
            target,
            packageName: res.packageName,
            appName: res.appName,
          },
        });
        return {
          success: true,
          packageName: res.packageName,
          appName: res.appName,
          message: res.message || `已真实打开外部应用：${res.appName || res.packageName}`,
        };
      }

      if (target.type === 'battery_settings') {
        const res = await androidPermissionBridgeClient.openSystemSettings('battery_settings');
        if (!res.success) {
          activityLogger.log({
            aiId,
            aiName,
            eventType: 'ACTION_REQUEST',
            requestedAction: actionLabel,
            trigger,
            permissionResult: 'ALLOW',
            executionResult: 'FAILED',
            failureReason: res.message || '无法打开电池设置',
            metadata: { actionId: 'applet_navigation', target },
          });
          return { success: false, message: res.message || '无法打开系统电池设置' };
        }
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'SUCCESS',
          metadata: { actionId: 'applet_navigation', target },
        });
        return { success: true, message: res.message || '已打开系统电池设置' };
      }

      if (target.type === 'alarm_settings') {
        const res = await androidPermissionBridgeClient.openSystemSettings('alarm_settings');
        if (!res.success) {
          activityLogger.log({
            aiId,
            aiName,
            eventType: 'ACTION_REQUEST',
            requestedAction: actionLabel,
            trigger,
            permissionResult: 'ALLOW',
            executionResult: 'FAILED',
            failureReason: res.message || '无法打开闹钟授权设置',
            metadata: { actionId: 'applet_navigation', target },
          });
          return { success: false, message: res.message || '无法打开精确闹钟设置' };
        }
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'SUCCESS',
          metadata: { actionId: 'applet_navigation', target },
        });
        return { success: true, message: res.message || '已打开系统精确闹钟设置' };
      }

      if (target.type === 'home_screen') {
        if (androidPermissionBridgeClient.isNativeAndroid()) {
          const res = await androidPermissionBridgeClient.goToAndroidHomeScreen();
          if (!res.success) {
            activityLogger.log({
              aiId,
              aiName,
              eventType: 'ACTION_REQUEST',
              requestedAction: actionLabel,
              trigger,
              permissionResult: 'ALLOW',
              executionResult: 'FAILED',
              failureReason: res.message || '返回系统桌面失败',
              metadata: { actionId: 'applet_navigation', target },
            });
            return { success: false, message: res.message || '返回系统主屏幕失败' };
          }
          activityLogger.log({
            aiId,
            aiName,
            eventType: 'ACTION_REQUEST',
            requestedAction: actionLabel,
            trigger,
            permissionResult: 'ALLOW',
            executionResult: 'SUCCESS',
            metadata: { actionId: 'applet_navigation', method: res.method },
          });
          return { success: true, message: res.message || '已返回系统主屏幕' };
        }
        // Web preview fallback: navigate to AI phone desktop
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('ai_navigate_app', { detail: { appId: '__home__', aiId } }));
        }
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionLabel,
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'SUCCESS',
          metadata: { actionId: 'applet_navigation', method: 'web_desktop_home' },
        });
        return { success: true, message: '已返回小手机桌面' };
      }

      return { success: false, message: '未知跳转目标类型' };
    } catch (e: any) {
      const errMsg = e?.message || '页面或应用跳转异常';
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionLabel,
        trigger,
        permissionResult: 'ALLOW',
        executionResult: 'FAILED',
        failureReason: errMsg,
        metadata: { actionId: 'applet_navigation', target },
      });
      return { success: false, message: errMsg };
    }
  }
}

export const navigationExecutor = NavigationExecutor.getInstance();
