/**
 * ActionExecutor - Action Execution Engine (Phase 1)
 *
 * Verifies 4-tier permissions before executing any AI action:
 * Tier 1: System Capability
 * Tier 2: AI Independent Permission
 * Tier 3: Scene Rules
 * Tier 4: Runtime Verification
 *
 * Logs execution outcome to ActivityLogger.
 */

import { permissionManager, AI_PERMISSION_ITEMS } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import { systemCapabilityManager } from './SystemCapabilityManager';
import { activityLogger } from './ActivityLogger';
import { nativeNotificationService } from '../NativeNotificationService';
import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';
import { askPromptBridge } from './askPromptBridge';
import { screenViewPipeline } from './ScreenViewPipeline';
import { navigationExecutor, NavigationTarget } from './NavigationExecutor';
import { appTimeLimitStore } from './AppTimeLimitStore';
import { appLockManager } from './AppLockManager';
import { loadCharacters } from '../storage';

export interface ActionRequest {
  aiId: string;
  aiName: string;
  actionId: string;
  actionName: string;
  trigger: string;
  payload?: any;
}

export interface ActionResult {
  success: boolean;
  blockedByTier?: 'DND_TODAY' | 'SYSTEM_CAPABILITY' | 'AI_PERMISSION' | 'SCENE_RULE' | 'COOLDOWN' | 'POLICY';
  errorCode?: string;
  message: string;
}

class ActionExecutor {
  private static instance: ActionExecutor;

  private constructor() {}

  public static getInstance(): ActionExecutor {
    if (!ActionExecutor.instance) {
      ActionExecutor.instance = new ActionExecutor();
    }
    return ActionExecutor.instance;
  }

  /**
   * Safe execution entry point enforcing 4-tier verification
   */
  public async executeAction(request: ActionRequest): Promise<ActionResult> {
    const { aiId, aiName, actionId, actionName, trigger, payload } = request;

    // 0. Check Unified Master Pause ("今天别打扰我")
    const guard = aiCapabilityGuard.canExecute(actionId);
    if (!guard.allowed) {
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionName,
        trigger,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: guard.reason || '当前已开启【今天别打扰我】总暂停开关，拦截所有 AI 系统与主动能力',
        metadata: { actionId, payload, errorCode: 'PAUSED_BY_USER' },
      });
      return {
        success: false,
        blockedByTier: 'DND_TODAY',
        errorCode: 'PAUSED_BY_USER',
        message: guard.reason || '今天别打扰我模式已开启，已静默拦截。',
      };
    }

    // 1. Tier 2: AI Independent Permission Check
    const aiConfig = permissionManager.getAiConfig(aiId);
    const permLevel = aiConfig?.permissions[actionId] || 'DENY';
    if (permLevel === 'DENY') {
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionName,
        trigger,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: `AI 独立权限配置为【DENY (禁止)】`,
        metadata: { actionId, payload },
      });
      return {
        success: false,
        blockedByTier: 'AI_PERMISSION',
        message: `AI角色未获得该动作的授权 (当前权限为禁止)。`,
      };
    }

    // 2. Tier 1: System Capability Check
    const itemDef = AI_PERMISSION_ITEMS.find((i) => i.id === actionId);
    if (itemDef?.requiredCapabilityId) {
      const capStatus = systemCapabilityManager.getStatus(itemDef.requiredCapabilityId);
      if (capStatus !== 'GRANTED' && capStatus !== 'TEMPORARY') {
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionName,
          trigger,
          permissionResult: 'BLOCKED',
          executionResult: 'FAILED',
          failureReason: `底层系统能力状态为【${capStatus}】，系统无法执行该原生动作`,
          metadata: { actionId, requiredCapabilityId: itemDef.requiredCapabilityId, capStatus },
        });
        return {
          success: false,
          blockedByTier: 'SYSTEM_CAPABILITY',
          message: `手机底层系统能力未就绪 (${capStatus})。`,
        };
      }
    }

    // 3. Tier 3: Scene Rules Check
    const currentScene = permissionManager.getCurrentScene();
    const sceneRule = permissionManager.getSceneRule(currentScene);

    if (actionId === 'screen_view' && !sceneRule.allowScreen) {
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionName,
        trigger,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: `当前处于【${sceneRule.sceneName}】场景，场景规则禁止查看屏幕`,
        metadata: { currentScene },
      });
      return {
        success: false,
        blockedByTier: 'SCENE_RULE',
        message: `当前场景禁止查看屏幕。`,
      };
    }

    if (actionId === 'proactive_chat' && !sceneRule.allowProactiveMessage) {
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionName,
        trigger,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: `当前处于【${sceneRule.sceneName}】场景，场景规则禁止主动发送消息`,
        metadata: { currentScene },
      });
      return {
        success: false,
        blockedByTier: 'SCENE_RULE',
        message: `当前场景禁止主动发消息。`,
      };
    }

    if (actionId === 'screen_view') {
      const svCheck = screenViewPipeline.getPermissionStatusForAi(aiId, {
        isAutonomous: payload?.isAutonomous !== false,
      });
      if (!svCheck.allowed) {
        return {
          success: false,
          blockedByTier: svCheck.blockedByTier,
          errorCode: svCheck.errorCode,
          message: svCheck.blockedReason || '当前不可查看屏幕。',
        };
      }
    }

    // 4. If action requires user confirmation (ASK), open interactive confirmation dialog
    if (permLevel === 'ASK') {
      const decision = await askPromptBridge.requestUserConfirmation({
        aiId,
        aiName,
        actionType: actionId,
        permissionId: actionId,
        actionTitle: actionName,
        sceneName: sceneRule.sceneName,
        description:
          payload?.askDescription ||
          `【${aiName}】请求在当前【${sceneRule.sceneName}】场景下执行【${actionName}】。`,
      });
      if (!decision.allowed) {
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionName,
          trigger,
          permissionResult: 'DENY',
          executionResult: 'REJECTED',
          failureReason: '权限为【每次询问】，用户在确认弹窗中选择拒绝',
          metadata: { actionId, payload },
        });
        return {
          success: false,
          blockedByTier: 'AI_PERMISSION',
          message: '用户拒绝了本次动作授权。',
        };
      }
    }

    // 5. Execution
    try {
      let executionMessage = '';
      if (actionId === 'system_notification' && typeof window !== 'undefined') {
        const ts = Date.now();
        const result = await nativeNotificationService.notifyAiMessage(
          { id: aiId, name: aiName, avatar: payload?.avatar },
          payload?.text || '点击进入小手机查看详情',
          {
            messageId: payload?.messageId || `action_${ts}`,
            bubbleIndex: 0,
            timestamp: ts,
            triggerSource: 'action_executor',
          }
        );
        if (!result.success) throw new Error(result.message || result.code || '系统通知发送失败');
        executionMessage = '真实系统通知已发送';
      } else if (actionId === 'haptic_vibration') {
        const result = await androidPermissionBridgeClient.vibrateDevice(payload?.durationMs || 120);
        if (!result.success) throw new Error(result.message || '设备振动执行失败');
        executionMessage = result.message || '设备振动已执行';
      } else if (actionId === 'applet_navigation' && typeof window !== 'undefined') {
        const targetType = String(payload?.targetType || '').trim();
        let target: NavigationTarget;
        if (targetType === 'external_app') {
          target = {
            type: 'external_app',
            packageNameOrName: String(payload?.packageNameOrName || payload?.appId || '').trim(),
          };
        } else if (targetType === 'battery_settings') {
          target = { type: 'battery_settings' };
        } else if (targetType === 'alarm_settings') {
          target = { type: 'alarm_settings' };
        } else if (targetType === 'home_screen') {
          target = { type: 'home_screen' };
        } else if (targetType === 'open_ai_chat') {
          target = { type: 'open_ai_chat', targetAiId: String(payload?.targetAiId || aiId).trim() };
        } else {
          const appId = String(payload?.appId || '').trim();
          if (!appId) throw new Error('缺少需要打开的小手机应用ID');
          target = { type: 'internal_app', appId };
        }
        const navRes = await navigationExecutor.executeNavigation({
          aiId,
          aiName,
          target,
          trigger,
          userRequested: Boolean(payload?.userRequested),
          skipPermissionCheck: true,
        });
        if (!navRes.success) throw new Error(navRes.message);
        executionMessage = navRes.message;
      } else if (actionId === 'screen_view') {
        const result = await screenViewPipeline.captureAndAnalyzeScreenOnce({
          aiId,
          aiName,
          trigger,
          triggerType: payload?.triggerType || 'action_executor_screen_view',
          callSite: payload?.callSite || 'ActionExecutor.executeAction',
          reason: payload?.reason || trigger,
          intent: payload?.intent,
          reactionStyle: payload?.reactionStyle,
          focusHint: payload?.focusHint || payload?.prompt,
          source: payload?.source || 'AI动作调度-屏幕查看',
          isAutonomous: payload?.isAutonomous !== false,
          skipPermissionCheck: true,
        });
        if (!result.success) {
          return {
            success: false,
            blockedByTier: result.blockedByTier,
            errorCode: result.errorCode,
            message: result.error || '单次屏幕查看与识别失败',
          };
        }
        executionMessage = `已完成单次屏幕查看：${(result.primaryContent || result.description || '').slice(0, 60)}`;
      } else if (actionId === 'app_time_limit') {
        const monitored = appTimeLimitStore.getMonitoredPackages();
        const pkg = String(payload?.packageName || '').trim() || monitored[0] || '';
        if (!pkg) {
          throw new Error('尚未在「应用使用监测」中勾选需要限时管控的目标应用');
        }
        if (monitored.length > 0 && !monitored.includes(pkg)) {
          throw new Error(`应用【${pkg}】不在「应用使用监测」已勾选名单中`);
        }
        const rule = appTimeLimitStore.buildRuntimeRule(pkg, String(payload?.appName || pkg));
        const ai = loadCharacters().find((c) => c.id === aiId) || {
          id: aiId,
          name: aiName,
          avatar: '',
          wxid: aiId,
          persona: '',
        };
        const lock = await appLockManager.activateLockNow(
          rule,
          ai as any,
          Number(payload?.continuousMinutes) || rule.thresholdMinutes,
          true
        );
        executionMessage = `已激活【${lock.targetAppName}】限时锁定（${rule.lockDurationMinutes} 分钟）`;
      } else {
        const notImplementedMessage = `动作【${actionName || actionId}】尚未接入真实执行器`;
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: actionName,
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'FAILED',
          failureReason: notImplementedMessage,
          metadata: { actionId, payload, code: 'NOT_IMPLEMENTED' },
        });
        return { success: false, message: notImplementedMessage };
      }

      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionName,
        trigger,
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: { actionId, payload },
      });

      return {
        success: true,
        message: executionMessage || '执行成功',
      };
    } catch (e: any) {
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: actionName,
        trigger,
        permissionResult: 'ALLOW',
        executionResult: 'FAILED',
        failureReason: e?.message || '运行时执行异常',
        metadata: { actionId, payload },
      });
      return {
        success: false,
        message: e?.message || '执行遇到错误',
      };
    }
  }
}

export const actionExecutor = ActionExecutor.getInstance();
