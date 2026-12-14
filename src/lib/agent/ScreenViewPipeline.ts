/**
 * ScreenViewPipeline
 *
 * Strictly enforces AccessibilityService.takeScreenshot()-only autonomous single-frame screen viewing:
 *   DND check -> Global autonomous check -> Tier 2 AI `screen_view` permission (DENY/ASK/ALLOW)
 *   -> Tier 1 `screen_capture` system readiness (AccessibilityService Android 11+)
 *   -> Mandatory OS notification channel `ai_screen_view_notice_v2` availability check (NO fallback banners!)
 *   -> Optional external monitored-app whitelist check (`appTimeLimitStore.getMonitoredPackages()`)
 *   -> Tier 3 current Scene rule `allowScreen` check -> Per-AI cooldown check
 *   -> Post real Android OS notification ("{AI名} 正在偷看你 👀")
 *   -> Display notice (~1500ms) -> retract heads-up banner & suspend own overlay -> settle 420ms -> takeScreenshot()
 *   -> Restore overlay immediately in finally
 *   -> /api/gemini/analyze-image (mode='screen_view', fixed system prompt + focusHint)
 *   -> Immediate disposal of temporary Base64 image data (never persisted to disk/gallery)
 *   -> Full audit metadata logged to ActivityLogger & ScreenViewAccessLogs
 *
 * Manual MediaProjection is physically isolated in `runManualMediaProjectionDiagnostic()` and is
 * strictly forbidden from being invoked by autonomous/background AI paths.
 */

import { permissionManager } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import { systemCapabilityManager } from './SystemCapabilityManager';
import { activityLogger } from './ActivityLogger';
import {
  androidPermissionBridgeClient,
  ScreenViewErrorCode,
} from './AndroidPermissionBridgeClient';
import { askPromptBridge } from './askPromptBridge';
import { appTimeLimitStore } from './AppTimeLimitStore';
import { apiFetch, ensureBackendReady } from '../localBackend';
import { getApiConfigForEngine, loadApiSettings } from '../apiConfigStore';
import { sanitizeSensitiveText } from '../apiCapabilities';
import { loadCharacters } from '../storage';

const OWN_APP_PACKAGE = 'com.aistudio.aiphone';
const CAPTURE_SOURCE_ACCESSIBILITY = 'android_accessibility';
const CAPTURE_METHOD_ACCESSIBILITY = 'AccessibilityService.takeScreenshot()';
const PRE_CAPTURE_NOTICE_DISPLAY_MS = 1500;

function resolveFrontendBuildTrace(): { buildVersion: string; commitSha: string } {
  const env = (import.meta as any)?.env || {};
  const verName = String(env.VITE_APP_VERSION_NAME || '1.1.1');
  const verCode = String(env.VITE_APP_VERSION_CODE || '3');
  const commitSha = String(env.VITE_GIT_COMMIT_SHA || 'local-workspace');
  return {
    buildVersion: `${verName} (${verCode})`,
    commitSha,
  };
}

export interface ScreenViewRequestOptions {
  aiId: string;
  aiName: string;
  trigger: string;
  triggerType?: string;
  callSite?: string;
  reason?: string;
  intent?: string;
  reactionStyle?: string;
  focusHint?: string;
  customPrompt?: string;
  source?: string;
  /** Set true ONLY when caller (e.g. ActionExecutor) already enforced 4-tier checks & ASK dialog */
  skipPermissionCheck?: boolean;
  /** True when initiated autonomously by AI (enforces globalAutonomousEnabled & cooldown) */
  isAutonomous?: boolean;
  /** Bypass cooldown / global toggle ONLY for explicit manual Accessibility diagnostic button */
  isManualDiagnosticTest?: boolean;
}

export interface ScreenViewResult {
  success: boolean;
  blockedByTier?: 'DND_TODAY' | 'AI_PERMISSION' | 'SYSTEM_CAPABILITY' | 'SCENE_RULE' | 'COOLDOWN' | 'POLICY';
  cancelled?: boolean;
  errorCode?: ScreenViewErrorCode | string;
  appName?: string;
  packageName?: string;
  primaryContent?: string;
  visibleText?: string[];
  peopleOrObjects?: string[];
  obstruction?: string;
  ownAppVisible?: boolean;
  systemDialogVisible?: boolean;
  confidence?: number;
  uncertainty?: string[];
  description?: string;
  detectedText?: string;
  objects?: string[];
  scene?: string;
  provider?: string;
  model?: string;
  captureSource?: string;
  captureMethod?: string;
  triggerType?: string;
  callSite?: string;
  buildVersion?: string;
  commitSha?: string;
  failureReason?: string;
  width?: number;
  height?: number;
  latencyMs?: number;
  capturedAt?: number;
  noticeShown?: boolean;
  noticeText?: string;
  noticeChannel?: 'NOTIFICATION' | 'NONE' | string;
  noticeChannelId?: string;
  initiatedByAi?: boolean;
  error?: string;
}

function getFriendlyErrorMessage(errorCode?: string, fallback?: string): string {
  switch (errorCode) {
    case 'ACCESSIBILITY_DISABLED':
      return '小手机无障碍服务未开启，请先前往系统设置开启无障碍服务。';
    case 'SCREENSHOT_BUSY':
      return '屏幕截屏正在进行中，请稍后再试。';
    case 'SCREEN_OFF':
      return '当前设备屏幕处于熄屏状态，无法查看屏幕。';
    case 'DEVICE_LOCKED':
      return '当前设备处于锁屏状态，已阻止截屏以保护隐私。';
    case 'SECURE_WINDOW':
      return '当前界面为安全/隐私窗口（如银行支付、密码或验证码界面），已自动跳过。';
    case 'SCREENSHOT_TIMEOUT':
      return '无障碍单帧截屏超时，未获取到屏幕画面。';
    case 'CAPTURE_FAILED':
      return '系统未能完成当前屏幕单帧截取。';
    case 'RECOGNITION_FAILED':
      return '未配置【识别API → 图像识别】密钥或识别服务返回失败。';
    case 'NOTICE_PERMISSION_DENIED':
      return '系统通知权限或“AI屏幕查看提示”通知渠道未开启，为保障知情权已禁止静默查看屏幕。';
    case 'SCREEN_VIEW_NOTICE_UNAVAILABLE':
      return '无法发送真实 Android 系统通知“正在偷看你”，已中止查看屏幕。';
    case 'CAPTURE_SOURCE_FORBIDDEN':
      return 'AI 自主看屏严格禁止调用 MediaProjection 录屏或共享屏幕。';
    case 'UNMONITORED_APP':
      return '当前前台外部应用不在“应用使用监测”已勾选范围内，已跳过查看屏幕。';
    case 'SERVICE_UNAVAILABLE':
      return fallback || '当前运行环境不支持无障碍屏幕截屏（需 Android 11+ 真机 APK）。';
    case 'UNSUPPORTED_ANDROID_VERSION':
      return '当前 Android 版本低于 11 (API 30)，不支持无障碍静默单帧截图。';
    case 'DND_ACTIVE':
    case 'PAUSED_BY_USER':
      return '当前已开启【今天别打扰我】总暂停开关，禁止 AI 查看屏幕。';
    case 'AUTONOMOUS_DISABLED':
      return '全局【允许 AI 自主查看当前屏幕】总开关已关闭。';
    case 'COOLDOWN_ACTIVE':
      return fallback || '单次屏幕查看冷却中，请稍后再试。';
    default:
      return fallback || '单次屏幕查看与识别未成功。';
  }
}

class ScreenViewPipeline {
  private static instance: ScreenViewPipeline;

  private constructor() {}

  public static getInstance(): ScreenViewPipeline {
    if (!ScreenViewPipeline.instance) {
      ScreenViewPipeline.instance = new ScreenViewPipeline();
    }
    return ScreenViewPipeline.instance;
  }

  public getPermissionStatusForAi(
    aiId: string,
    opts?: { isAutonomous?: boolean; isManualDiagnosticTest?: boolean }
  ): {
    allowed: boolean;
    requiresAsk: boolean;
    permLevel: string;
    blockedReason?: string;
    blockedByTier?: 'DND_TODAY' | 'AI_PERMISSION' | 'SYSTEM_CAPABILITY' | 'SCENE_RULE' | 'COOLDOWN' | 'POLICY';
    errorCode?: ScreenViewErrorCode;
    cooldownRemainingSeconds?: number;
    sceneName: string;
  } {
    const currentScene = permissionManager.getCurrentScene();
    const sceneRule = permissionManager.getSceneRule(currentScene);
    const policy = permissionManager.getScreenViewPolicy();
    const isAutonomous = opts?.isAutonomous !== false && !opts?.isManualDiagnosticTest;

    if (!opts?.isManualDiagnosticTest && aiCapabilityGuard.isPaused()) {
      return {
        allowed: false,
        requiresAsk: false,
        permLevel: 'DENY',
        blockedByTier: 'DND_TODAY',
        errorCode: 'PAUSED_BY_USER',
        blockedReason: '当前已开启【今天别打扰我】总暂停开关，禁止查看屏幕。',
        sceneName: sceneRule.sceneName,
      };
    }

    if (isAutonomous && !policy.globalAutonomousEnabled) {
      return {
        allowed: false,
        requiresAsk: false,
        permLevel: 'DENY',
        blockedByTier: 'POLICY',
        errorCode: 'AUTONOMOUS_DISABLED',
        blockedReason: '全局【允许 AI 自主查看当前屏幕】开关已关闭。',
        sceneName: sceneRule.sceneName,
      };
    }

    const aiConfig = permissionManager.getAiConfig(aiId);
    const permLevel = opts?.isManualDiagnosticTest
      ? aiConfig?.permissions?.screen_view || 'ALLOW'
      : aiConfig?.permissions?.screen_view || 'DENY';

    if (!opts?.isManualDiagnosticTest && permLevel === 'DENY') {
      return {
        allowed: false,
        requiresAsk: false,
        permLevel,
        blockedByTier: 'AI_PERMISSION',
        errorCode: 'PERMISSION_DENIED',
        blockedReason: '当前 AI 角色【查看当前手机屏幕】权限为禁止 (DENY)。',
        sceneName: sceneRule.sceneName,
      };
    }

    if (androidPermissionBridgeClient.isNativeAndroid()) {
      const capStatus = systemCapabilityManager.getStatus('screen_capture');
      if (capStatus === 'UNSUPPORTED') {
        return {
          allowed: false,
          requiresAsk: false,
          permLevel,
          blockedByTier: 'SYSTEM_CAPABILITY',
          errorCode: 'UNSUPPORTED_ANDROID_VERSION',
          blockedReason: '当前 Android 版本低于 11 (API 30)，不支持无障碍单帧截屏。',
          sceneName: sceneRule.sceneName,
        };
      }
      if (capStatus !== 'GRANTED' && capStatus !== 'TEMPORARY') {
        return {
          allowed: false,
          requiresAsk: false,
          permLevel,
          blockedByTier: 'SYSTEM_CAPABILITY',
          errorCode: 'ACCESSIBILITY_DISABLED',
          blockedReason: '小手机无障碍服务未开启，无法使用无障碍单帧查看屏幕。',
          sceneName: sceneRule.sceneName,
        };
      }
      const notifStatus = systemCapabilityManager.getStatus('notification');
      if (notifStatus === 'DENIED') {
        return {
          allowed: false,
          requiresAsk: false,
          permLevel,
          blockedByTier: 'SYSTEM_CAPABILITY',
          errorCode: 'NOTICE_PERMISSION_DENIED',
          blockedReason: '系统通知权限未开启，禁止静默查看屏幕。',
          sceneName: sceneRule.sceneName,
        };
      }
    }

    if (!sceneRule.allowScreen || !sceneRule.allowNotification) {
      return {
        allowed: false,
        requiresAsk: false,
        permLevel,
        blockedByTier: 'SCENE_RULE',
        errorCode: 'SECURE_WINDOW',
        blockedReason: `当前处于【${sceneRule.sceneName}】场景，场景规则禁止查看屏幕。`,
        sceneName: sceneRule.sceneName,
      };
    }

    if (isAutonomous) {
      const remaining = permissionManager.getScreenViewCooldownRemainingSeconds(aiId);
      if (remaining > 0) {
        return {
          allowed: false,
          requiresAsk: false,
          permLevel,
          blockedByTier: 'COOLDOWN',
          errorCode: 'COOLDOWN_ACTIVE',
          cooldownRemainingSeconds: remaining,
          blockedReason: `AI 自主看屏冷却中（还需等待 ${remaining} 秒）。`,
          sceneName: sceneRule.sceneName,
        };
      }
    }

    return {
      allowed: true,
      requiresAsk: !opts?.isManualDiagnosticTest && permLevel === 'ASK',
      permLevel,
      sceneName: sceneRule.sceneName,
    };
  }

  public async captureAndAnalyzeScreenOnce(options: ScreenViewRequestOptions): Promise<ScreenViewResult> {
    const startedAt = Date.now();
    const trace = resolveFrontendBuildTrace();
    const {
      aiId,
      aiName,
      trigger,
      triggerType = options.isManualDiagnosticTest ? 'manual_accessibility_diagnostic' : 'chat_autonomous_screen_view',
      callSite = 'ScreenViewPipeline.captureAndAnalyzeScreenOnce',
      reason,
      intent,
      focusHint,
      customPrompt,
      source = 'AI单次屏幕查看',
      skipPermissionCheck,
      isAutonomous = true,
      isManualDiagnosticTest = false,
    } = options;

    const effectiveAutonomous = isAutonomous && !isManualDiagnosticTest;
    const effectiveReason = reason || trigger || '查看当前屏幕画面';
    const effectiveFocusHint = (focusHint || customPrompt || '').trim();
    let permLevel: string = permissionManager.getAiConfig(aiId)?.permissions?.screen_view || 'DENY';

    const recordFailure = (params: {
      errorCode?: string;
      errorMessage: string;
      permResult: 'ALLOW' | 'DENY' | 'BLOCKED';
      execResult: 'FAILED' | 'REJECTED';
      noticeShown?: boolean;
      noticeChannel?: string;
      noticeChannelId?: string;
      captureSource?: string;
      extraMeta?: Record<string, any>;
    }) => {
      const latencyMs = Date.now() - startedAt;
      const usedSource = params.captureSource || CAPTURE_SOURCE_ACCESSIBILITY;
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: '查看当前手机屏幕',
        trigger,
        triggerType,
        callSite,
        captureSource: usedSource,
        captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
        isAutonomous: effectiveAutonomous,
        buildVersion: trace.buildVersion,
        commitSha: trace.commitSha,
        permissionResult: params.permResult,
        executionResult: params.execResult,
        failureReason: params.errorMessage,
        metadata: {
          actionId: 'screen_view',
          errorCode: params.errorCode,
          triggerType,
          callSite,
          captureSource: usedSource,
          captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
          isAutonomous: effectiveAutonomous,
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          failureReason: params.errorMessage,
          noticeShown: Boolean(params.noticeShown),
          noticeChannel: params.noticeChannel,
          noticeChannelId: params.noticeChannelId || 'ai_screen_view_notice_v2',
          latencyMs,
          imageRetained: false,
          ...(params.extraMeta || {}),
        },
      });

      permissionManager.addScreenViewAccessLog({
        aiId,
        aiName,
        reason: effectiveReason,
        intent,
        permission: permLevel,
        noticeShown: Boolean(params.noticeShown),
        noticeChannel: params.noticeChannel,
        noticeChannelId: params.noticeChannelId || 'ai_screen_view_notice_v2',
        captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
        captureSource: usedSource,
        triggerType,
        callSite,
        isAutonomous: effectiveAutonomous,
        buildVersion: trace.buildVersion,
        commitSha: trace.commitSha,
        success: false,
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
        failureReason: params.errorMessage,
        latencyMs,
        source,
      });
    };

    if (!isManualDiagnosticTest) {
      const guard = aiCapabilityGuard.canExecute('screen_view');
      if (!guard.allowed) {
        const msg = guard.reason || '当前已开启【今天别打扰我】总暂停开关，禁止 AI 查看屏幕。';
        recordFailure({
          errorCode: 'PAUSED_BY_USER',
          errorMessage: msg,
          permResult: 'DENY',
          execResult: 'REJECTED',
          extraMeta: { blockedByTier: 'DND_TODAY' },
        });
        return {
          success: false,
          blockedByTier: 'DND_TODAY',
          errorCode: 'PAUSED_BY_USER',
          captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
          captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
          triggerType,
          callSite,
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          failureReason: msg,
          noticeShown: false,
          initiatedByAi: effectiveAutonomous,
          error: msg,
        };
      }
    }

    if (!isManualDiagnosticTest && androidPermissionBridgeClient.isNativeAndroid()) {
      const fg=await androidPermissionBridgeClient.getForegroundAppStatus();
      permissionManager.resolveScene(fg.packageName || '');
    }
    if (!skipPermissionCheck) {
      const check = this.getPermissionStatusForAi(aiId, {
        isAutonomous: effectiveAutonomous,
        isManualDiagnosticTest,
      });
      permLevel = check.permLevel;

      if (!check.allowed) {
        const msg = check.blockedReason || getFriendlyErrorMessage(check.errorCode);
        recordFailure({
          errorCode: check.errorCode || 'PERMISSION_DENIED',
          errorMessage: msg,
          permResult: check.blockedByTier === 'SYSTEM_CAPABILITY' ? 'BLOCKED' : 'DENY',
          execResult: check.blockedByTier === 'SYSTEM_CAPABILITY' ? 'FAILED' : 'REJECTED',
          extraMeta: { blockedByTier: check.blockedByTier },
        });
        return {
          success: false,
          blockedByTier: check.blockedByTier,
          errorCode: check.errorCode,
          captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
          captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
          triggerType,
          callSite,
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          failureReason: msg,
          noticeShown: false,
          initiatedByAi: effectiveAutonomous,
          error: msg,
        };
      }

      if (check.requiresAsk) {
        const isForeground = typeof document === 'undefined' ? true : document.visibilityState === 'visible';
        if (androidPermissionBridgeClient.isNativeAndroid() && !isForeground) {
          const bgAsk = await androidPermissionBridgeClient.requestBackgroundScreenAsk({
            aiId,
            aiName,
            reason: effectiveReason,
          });
          if (!bgAsk.allowed) {
            const msg = bgAsk.message || '用户在后台通知中拒绝或未响应本次屏幕查看询问';
            recordFailure({
              errorCode: bgAsk.errorCode || 'PERMISSION_ASK_PENDING',
              errorMessage: msg,
              permResult: 'DENY',
              execResult: 'REJECTED',
            });
            return {
              success: false,
              blockedByTier: 'AI_PERMISSION',
              cancelled: true,
              errorCode: bgAsk.errorCode || 'PERMISSION_ASK_PENDING',
              captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
              captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
              triggerType,
              callSite,
              buildVersion: trace.buildVersion,
              commitSha: trace.commitSha,
              failureReason: msg,
              noticeShown: false,
              initiatedByAi: effectiveAutonomous,
              error: msg,
            };
          }
        } else {
          const decision = await askPromptBridge.requestUserConfirmation({
            aiId,
            aiName,
            actionType: 'screen_view',
            permissionId: 'screen_view',
            actionTitle: '单次查看当前手机屏幕',
            sceneName: check.sceneName,
            description: `【${aiName}】请求单次查看你当前的屏幕画面并调用图像识别理解内容（不保存任何截图）。`,
          });
          if (!decision.allowed) {
            const msg = '你拒绝了本次屏幕查看请求。';
            recordFailure({
              errorCode: 'PERMISSION_DENIED',
              errorMessage: '权限为【每次询问】，用户在确认弹窗中拒绝了屏幕查看',
              permResult: 'DENY',
              execResult: 'REJECTED',
            });
            return {
              success: false,
              blockedByTier: 'AI_PERMISSION',
              cancelled: true,
              errorCode: 'PERMISSION_DENIED',
              captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
              captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
              triggerType,
              callSite,
              buildVersion: trace.buildVersion,
              commitSha: trace.commitSha,
              failureReason: msg,
              noticeShown: false,
              initiatedByAi: effectiveAutonomous,
              error: msg,
            };
          }
        }
      }
    }

    let ephemeralImageDataUrl: string | null = null;
    let noticeShown = false;
    let noticeText = `${aiName} 正在偷看你 👀`;
    let noticeChannel: string = 'NONE';
    let noticeChannelId = 'ai_screen_view_notice_v2';

    try {
      const settings = loadApiSettings();
      const recCfg = settings.recognition?.image;
      if (!recCfg || !recCfg.apiKey?.trim()) {
        const msg = '未配置【识别API → 图像识别】密钥，请前往 设置 → API设置 → 识别API → 图像识别 配置后再使用查看屏幕。';
        recordFailure({
          errorCode: 'RECOGNITION_FAILED',
          errorMessage: msg,
          permResult: 'ALLOW',
          execResult: 'FAILED',
        });
        return {
          success: false,
          errorCode: 'RECOGNITION_FAILED',
          captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
          captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
          triggerType,
          callSite,
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          failureReason: msg,
          noticeShown: false,
          initiatedByAi: effectiveAutonomous,
          error: msg,
        };
      }

      // Preflight diagnostics on native Android: check v2 OS notification + monitored package gate before showing notice
      const diag = await androidPermissionBridgeClient.getScreenViewDiagnostics().catch(() => null);
      if (diag && diag.isNativeAndroid) {
        if (!diag.notificationsAvailable || !diag.noticeChannelEnabled) {
          const errCode = !diag.notificationsAvailable ? 'NOTICE_PERMISSION_DENIED' : 'SCREEN_VIEW_NOTICE_UNAVAILABLE';
          const msg = getFriendlyErrorMessage(errCode);
          recordFailure({
            errorCode: errCode,
            errorMessage: msg,
            permResult: 'BLOCKED',
            execResult: 'FAILED',
          });
          return {
            success: false,
            blockedByTier: 'SYSTEM_CAPABILITY',
            errorCode: errCode,
            captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
            captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
            triggerType,
            callSite,
            buildVersion: diag.buildVersion || trace.buildVersion,
            commitSha: diag.commitSha || trace.commitSha,
            failureReason: msg,
            noticeShown: false,
            noticeChannel: 'NONE',
            noticeChannelId: diag.noticeChannelId || noticeChannelId,
            initiatedByAi: effectiveAutonomous,
            error: msg,
          };
        }

        if (!isManualDiagnosticTest) {
          const monitoredPkgs = appTimeLimitStore.getMonitoredPackages();
          const fgPkg = (diag.foregroundPackage || '').trim();
          if (
            monitoredPkgs.length > 0 &&
            fgPkg.length > 0 &&
            fgPkg !== OWN_APP_PACKAGE &&
            !monitoredPkgs.includes(fgPkg)
          ) {
            const msg = getFriendlyErrorMessage('UNMONITORED_APP');
            recordFailure({
              errorCode: 'UNMONITORED_APP',
              errorMessage: msg,
              permResult: 'DENY',
              execResult: 'REJECTED',
              extraMeta: { foregroundPackage: fgPkg },
            });
            return {
              success: false,
              blockedByTier: 'POLICY',
              errorCode: 'UNMONITORED_APP',
              captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
              captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
              triggerType,
              callSite,
              buildVersion: diag.buildVersion || trace.buildVersion,
              commitSha: diag.commitSha || trace.commitSha,
              failureReason: msg,
              noticeShown: false,
              initiatedByAi: effectiveAutonomous,
              error: msg,
            };
          }
        }
      }

      // Step 1: Must post REAL Android OS notification via channel ai_screen_view_notice_v2 BEFORE capture
      const targetChar = loadCharacters().find((c) => c.id === aiId);
      const avatarThumb =
        targetChar?.notificationAvatar ||
        (targetChar?.avatar && targetChar.avatar.length < 32000 ? targetChar.avatar : '');

      const noticeRes = await androidPermissionBridgeClient.showScreenViewNotice({
        aiId,
        aiName,
        avatarDataUrl: avatarThumb,
        durationMs: 4000,
      });

      noticeShown = Boolean(noticeRes.shown);
      noticeText = noticeRes.noticeText || `${aiName} 正在偷看你 👀`;
      noticeChannel = noticeRes.noticeChannel || 'NONE';
      noticeChannelId = noticeRes.noticeChannelId || 'ai_screen_view_notice_v2';

      if (!noticeShown || noticeChannel !== 'NOTIFICATION') {
        const errCode = noticeRes.errorCode || 'SCREEN_VIEW_NOTICE_UNAVAILABLE';
        const msg = getFriendlyErrorMessage(errCode, noticeRes.message);
        recordFailure({
          errorCode: errCode,
          errorMessage: msg,
          permResult: 'BLOCKED',
          execResult: 'FAILED',
          noticeShown: false,
          noticeChannel: 'NONE',
          noticeChannelId,
        });
        return {
          success: false,
          errorCode: errCode,
          captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
          captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
          triggerType,
          callSite,
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          failureReason: msg,
          noticeShown: false,
          noticeText,
          noticeChannel: 'NONE',
          noticeChannelId,
          initiatedByAi: effectiveAutonomous,
          error: msg,
        };
      }

      // Step 2: Visible display window (~1500ms) so user perceives the OS notification before retraction + screenshot
      await new Promise((resolve) => setTimeout(resolve, PRE_CAPTURE_NOTICE_DISPLAY_MS));

      // Step 3: AccessibilityService.takeScreenshot() single-frame capture (retracts heads-up banner & suspends own overlays)
      const capture = await androidPermissionBridgeClient.captureScreenWithAccessibility({
        aiId,
        retractNotice: true,
        caller: isManualDiagnosticTest ? 'user_diagnostic' : 'ai',
      });

      const resolvedBuild = capture.buildVersion || diag?.buildVersion || trace.buildVersion;
      const resolvedCommit = capture.commitSha || diag?.commitSha || trace.commitSha;

      // Hard invariant assertion: AI autonomous capture MUST ONLY accept android_accessibility
      if (capture.source && capture.source !== CAPTURE_SOURCE_ACCESSIBILITY) {
        const msg = getFriendlyErrorMessage('CAPTURE_SOURCE_FORBIDDEN');
        recordFailure({
          errorCode: 'CAPTURE_SOURCE_FORBIDDEN',
          errorMessage: msg,
          permResult: 'DENY',
          execResult: 'REJECTED',
          noticeShown,
          noticeChannel,
          noticeChannelId,
          captureSource: capture.source,
        });
        return {
          success: false,
          errorCode: 'CAPTURE_SOURCE_FORBIDDEN',
          captureSource: capture.source,
          captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
          triggerType,
          callSite,
          buildVersion: resolvedBuild,
          commitSha: resolvedCommit,
          failureReason: msg,
          noticeShown,
          noticeText,
          noticeChannel,
          noticeChannelId,
          initiatedByAi: effectiveAutonomous,
          error: msg,
        };
      }

      if (!capture.success || !capture.dataUrl) {
        const errCode = capture.errorCode || 'CAPTURE_FAILED';
        const errMsg = getFriendlyErrorMessage(errCode, capture.message);
        recordFailure({
          errorCode: errCode,
          errorMessage: errMsg,
          permResult: 'ALLOW',
          execResult: 'FAILED',
          noticeShown,
          noticeChannel,
          noticeChannelId,
          captureSource: capture.source || CAPTURE_SOURCE_ACCESSIBILITY,
          extraMeta: { foregroundPackage: capture.foregroundPackage },
        });
        return {
          success: false,
          errorCode: errCode,
          captureSource: capture.source || CAPTURE_SOURCE_ACCESSIBILITY,
          captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
          triggerType,
          callSite,
          buildVersion: resolvedBuild,
          commitSha: resolvedCommit,
          failureReason: errMsg,
          noticeShown,
          noticeText,
          noticeChannel,
          noticeChannelId,
          initiatedByAi: effectiveAutonomous,
          error: errMsg,
        };
      }

      // Post-capture external monitored-app verification before calling vision API
      if (!isManualDiagnosticTest) {
        const monitoredPkgs = appTimeLimitStore.getMonitoredPackages();
        const capPkg = (capture.foregroundPackage || '').trim();
        if (
          monitoredPkgs.length > 0 &&
          capPkg.length > 0 &&
          capPkg !== OWN_APP_PACKAGE &&
          !monitoredPkgs.includes(capPkg)
        ) {
          const msg = getFriendlyErrorMessage('UNMONITORED_APP');
          recordFailure({
            errorCode: 'UNMONITORED_APP',
            errorMessage: msg,
            permResult: 'DENY',
            execResult: 'REJECTED',
            noticeShown,
            noticeChannel,
            noticeChannelId,
            extraMeta: { foregroundPackage: capPkg },
          });
          return {
            success: false,
            blockedByTier: 'POLICY',
            errorCode: 'UNMONITORED_APP',
            captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
            captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
            triggerType,
            callSite,
            buildVersion: resolvedBuild,
            commitSha: resolvedCommit,
            failureReason: msg,
            noticeShown,
            noticeText,
            noticeChannel,
            noticeChannelId,
            initiatedByAi: effectiveAutonomous,
            error: msg,
          };
        }
      }

      ephemeralImageDataUrl = capture.dataUrl;

      return await this.analyzeCapturedFrame({
        startedAt,
        aiId,
        aiName,
        trigger,
        triggerType,
        callSite,
        reason: effectiveReason,
        intent,
        focusHint: effectiveFocusHint,
        foregroundPackageHint: capture.foregroundPackage || '',
        source,
        permLevel,
        ephemeralImageDataUrl,
        captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
        captureMethodLabel: CAPTURE_METHOD_ACCESSIBILITY,
        buildVersion: resolvedBuild,
        commitSha: resolvedCommit,
        width: capture.width,
        height: capture.height,
        noticeShown,
        noticeText,
        noticeChannel,
        noticeChannelId,
        isAutonomous: effectiveAutonomous,
        recCfg,
      });
    } catch (e: any) {
      const safeErr = sanitizeSensitiveText(e?.message || '单次屏幕查看与识别异常');
      recordFailure({
        errorCode: 'RECOGNITION_FAILED',
        errorMessage: safeErr,
        permResult: 'ALLOW',
        execResult: 'FAILED',
        noticeShown,
        noticeChannel,
        noticeChannelId,
      });
      return {
        success: false,
        errorCode: 'RECOGNITION_FAILED',
        captureSource: CAPTURE_SOURCE_ACCESSIBILITY,
        captureMethod: CAPTURE_METHOD_ACCESSIBILITY,
        triggerType,
        callSite,
        buildVersion: trace.buildVersion,
        commitSha: trace.commitSha,
        failureReason: safeErr,
        noticeShown,
        noticeText,
        noticeChannel,
        noticeChannelId,
        initiatedByAi: effectiveAutonomous,
        error: safeErr,
      };
    } finally {
      ephemeralImageDataUrl = null;
    }
  }

  /**
   * Isolated manual-only diagnostic entry for legacy MediaProjection / Web getDisplayMedia.
   * NEVER invoked by autonomous AI decision paths or background checks.
   */
  public async runManualMediaProjectionDiagnostic(options: {
    aiId: string;
    aiName: string;
    reason?: string;
    focusHint?: string;
  }): Promise<ScreenViewResult> {
    const startedAt = Date.now();
    const trace = resolveFrontendBuildTrace();
    const { aiId, aiName, reason = '用户在权限中心手动触发备用单帧测试', focusHint = '' } = options;
    const captureMethodLabel = 'MediaProjection(手动诊断备用)';

    let ephemeralImageDataUrl: string | null = null;
    try {
      const settings = loadApiSettings();
      const recCfg = settings.recognition?.image;
      if (!recCfg || !recCfg.apiKey?.trim()) {
        return {
          success: false,
          errorCode: 'RECOGNITION_FAILED',
          captureSource: 'android_media_projection_manual_fallback',
          captureMethod: captureMethodLabel,
          triggerType: 'manual_diagnostic_button',
          callSite: 'ScreenViewPipeline.runManualMediaProjectionDiagnostic',
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          failureReason: '未配置【识别API → 图像识别】密钥',
          initiatedByAi: false,
          error: '未配置【识别API → 图像识别】密钥，请前往 设置 → API设置 → 识别API → 图像识别 配置。',
        };
      }

      const capture = await androidPermissionBridgeClient.captureScreenOnce({
        manualUserConfirmation: true,
        triggerSource: 'manual_diagnostic_button',
        caller: 'user_diagnostic',
      });

      if (!capture.success || !capture.dataUrl) {
        const errMsg = capture.message || '手动备用捕获未完成';
        permissionManager.addScreenViewAccessLog({
          aiId,
          aiName,
          reason,
          permission: 'MANUAL',
          noticeShown: false,
          noticeChannel: 'NONE',
          captureMethod: captureMethodLabel,
          captureSource: capture.source || 'android_media_projection_manual_fallback',
          triggerType: 'manual_diagnostic_button',
          callSite: 'ScreenViewPipeline.runManualMediaProjectionDiagnostic',
          isAutonomous: false,
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          success: false,
          errorCode: capture.errorCode || (capture.cancelled ? 'PERMISSION_DENIED' : 'CAPTURE_FAILED'),
          errorMessage: errMsg,
          failureReason: errMsg,
          latencyMs: Date.now() - startedAt,
          source: '手动诊断备用MediaProjection',
        });
        return {
          success: false,
          cancelled: Boolean(capture.cancelled),
          errorCode: capture.errorCode || (capture.cancelled ? 'PERMISSION_DENIED' : 'CAPTURE_FAILED'),
          captureSource: capture.source || 'android_media_projection_manual_fallback',
          captureMethod: captureMethodLabel,
          triggerType: 'manual_diagnostic_button',
          callSite: 'ScreenViewPipeline.runManualMediaProjectionDiagnostic',
          buildVersion: trace.buildVersion,
          commitSha: trace.commitSha,
          failureReason: errMsg,
          noticeShown: false,
          initiatedByAi: false,
          error: errMsg,
        };
      }

      ephemeralImageDataUrl = capture.dataUrl;
      return await this.analyzeCapturedFrame({
        startedAt,
        aiId,
        aiName,
        trigger: '手动备用 MediaProjection 诊断',
        triggerType: 'manual_diagnostic_button',
        callSite: 'ScreenViewPipeline.runManualMediaProjectionDiagnostic',
        reason,
        focusHint,
        foregroundPackageHint: '',
        source: '手动诊断备用MediaProjection',
        permLevel: 'MANUAL',
        ephemeralImageDataUrl,
        captureSource: capture.source || 'android_media_projection_manual_fallback',
        captureMethodLabel,
        buildVersion: trace.buildVersion,
        commitSha: trace.commitSha,
        width: capture.width,
        height: capture.height,
        noticeShown: false,
        noticeText: '',
        noticeChannel: 'NONE',
        noticeChannelId: 'NONE',
        isAutonomous: false,
        recCfg,
      });
    } finally {
      ephemeralImageDataUrl = null;
    }
  }

  private async analyzeCapturedFrame(params: {
    startedAt: number;
    aiId: string;
    aiName: string;
    trigger: string;
    triggerType: string;
    callSite: string;
    reason: string;
    intent?: string;
    focusHint?: string;
    foregroundPackageHint?: string;
    source: string;
    permLevel: string;
    ephemeralImageDataUrl: string;
    captureSource: string;
    captureMethodLabel: string;
    buildVersion: string;
    commitSha: string;
    width?: number;
    height?: number;
    noticeShown: boolean;
    noticeText: string;
    noticeChannel: string;
    noticeChannelId: string;
    isAutonomous: boolean;
    recCfg: any;
  }): Promise<ScreenViewResult> {
    let localDataUrl: string | null = params.ephemeralImageDataUrl;
    try {
      await ensureBackendReady('image_recognition');

      const requestId = `screenview_${params.aiId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const res = await apiFetch('/api/gemini/analyze-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          characterId: params.aiId,
          imageUrl: localDataUrl,
          mode: 'screen_view',
          focusHint: params.focusHint || undefined,
          foregroundPackageHint: params.foregroundPackageHint || undefined,
          apiConfig: getApiConfigForEngine(),
          source: params.source,
        }),
      });

      const rawText = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        data = null;
      }

      if (!res.ok || !data?.success || (!data?.primaryContent && !data?.description)) {
        const errMsg = sanitizeSensitiveText(
          data?.error || data?.message || `屏幕画面图像识别失败 (HTTP ${res.status})`
        );
        const latencyMs = Date.now() - params.startedAt;
        activityLogger.log({
          aiId: params.aiId,
          aiName: params.aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: '查看当前手机屏幕',
          trigger: params.trigger,
          triggerType: params.triggerType,
          callSite: params.callSite,
          captureSource: params.captureSource,
          captureMethod: params.captureMethodLabel,
          isAutonomous: params.isAutonomous,
          buildVersion: params.buildVersion,
          commitSha: params.commitSha,
          permissionResult: 'ALLOW',
          executionResult: 'FAILED',
          failureReason: errMsg,
          metadata: {
            actionId: 'screen_view',
            errorCode: 'RECOGNITION_FAILED',
            triggerType: params.triggerType,
            callSite: params.callSite,
            captureSource: params.captureSource,
            captureMethod: params.captureMethodLabel,
            isAutonomous: params.isAutonomous,
            buildVersion: params.buildVersion,
            commitSha: params.commitSha,
            failureReason: errMsg,
            noticeShown: params.noticeShown,
            noticeChannel: params.noticeChannel,
            noticeChannelId: params.noticeChannelId,
            width: params.width,
            height: params.height,
            latencyMs,
            imageRetained: false,
          },
        });
        permissionManager.addScreenViewAccessLog({
          aiId: params.aiId,
          aiName: params.aiName,
          reason: params.reason,
          intent: params.intent,
          permission: params.permLevel,
          noticeShown: params.noticeShown,
          noticeChannel: params.noticeChannel,
          noticeChannelId: params.noticeChannelId,
          captureMethod: params.captureMethodLabel,
          captureSource: params.captureSource,
          triggerType: params.triggerType,
          callSite: params.callSite,
          isAutonomous: params.isAutonomous,
          buildVersion: params.buildVersion,
          commitSha: params.commitSha,
          success: false,
          errorCode: 'RECOGNITION_FAILED',
          errorMessage: errMsg,
          failureReason: errMsg,
          latencyMs,
          source: params.source,
        });
        return {
          success: false,
          errorCode: 'RECOGNITION_FAILED',
          captureSource: params.captureSource,
          captureMethod: params.captureMethodLabel,
          triggerType: params.triggerType,
          callSite: params.callSite,
          buildVersion: params.buildVersion,
          commitSha: params.commitSha,
          failureReason: errMsg,
          noticeShown: params.noticeShown,
          noticeText: params.noticeText,
          noticeChannel: params.noticeChannel,
          noticeChannelId: params.noticeChannelId,
          initiatedByAi: params.isAutonomous,
          error: errMsg,
        };
      }

      const appName = typeof data.appName === 'string' ? data.appName.trim() : 'unknown';
      const packageName =
        typeof data.packageName === 'string' && data.packageName.trim()
          ? data.packageName.trim()
          : params.foregroundPackageHint || '';
      const primaryContent = String(data.primaryContent || data.description || '').trim();
      const visibleText = Array.isArray(data.visibleText) ? data.visibleText : [];
      const peopleOrObjects = Array.isArray(data.peopleOrObjects) ? data.peopleOrObjects : [];
      const obstruction = typeof data.obstruction === 'string' ? data.obstruction.trim() : 'none';
      const ownAppVisible = data.ownAppVisible === true;
      const systemDialogVisible = data.systemDialogVisible === true;
      const confidence = typeof data.confidence === 'number' ? data.confidence : 0.78;
      const uncertainty = Array.isArray(data.uncertainty) ? data.uncertainty : [];

      const description = String(data.description || primaryContent).trim();
      const detectedText =
        typeof data.detectedText === 'string' && data.detectedText.trim()
          ? data.detectedText.trim()
          : visibleText.join(' / ');
      const objects = Array.isArray(data.objects) && data.objects.length > 0 ? data.objects : peopleOrObjects;
      const scene = typeof data.scene === 'string' && data.scene.trim() ? data.scene.trim() : appName;
      const capturedAt = Date.now();
      const latencyMs = capturedAt - params.startedAt;

      permissionManager.recordScreenViewCaptureTimestamp(params.aiId, capturedAt);

      activityLogger.log({
        aiId: params.aiId,
        aiName: params.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: '查看当前手机屏幕',
        trigger: params.trigger,
        triggerType: params.triggerType,
        callSite: params.callSite,
        captureSource: params.captureSource,
        captureMethod: params.captureMethodLabel,
        isAutonomous: params.isAutonomous,
        buildVersion: params.buildVersion,
        commitSha: params.commitSha,
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: {
          actionId: 'screen_view',
          triggerType: params.triggerType,
          callSite: params.callSite,
          captureSource: params.captureSource,
          captureMethod: params.captureMethodLabel,
          isAutonomous: params.isAutonomous,
          buildVersion: params.buildVersion,
          commitSha: params.commitSha,
          noticeShown: params.noticeShown,
          noticeChannel: params.noticeChannel,
          noticeChannelId: params.noticeChannelId,
          width: params.width,
          height: params.height,
          appName,
          packageName,
          obstruction,
          ownAppVisible,
          systemDialogVisible,
          confidence,
          scene,
          summarySnippet: primaryContent.slice(0, 140),
          hasDetectedText: Boolean(detectedText),
          provider: data.provider || params.recCfg.provider,
          model: data.model || params.recCfg.model,
          latencyMs,
          imageRetained: false,
        },
      });

      permissionManager.addScreenViewAccessLog({
        aiId: params.aiId,
        aiName: params.aiName,
        timestamp: capturedAt,
        reason: params.reason,
        intent: params.intent,
        permission: params.permLevel,
        noticeShown: params.noticeShown,
        noticeChannel: params.noticeChannel,
        noticeChannelId: params.noticeChannelId,
        captureMethod: params.captureMethodLabel,
        captureSource: params.captureSource,
        triggerType: params.triggerType,
        callSite: params.callSite,
        isAutonomous: params.isAutonomous,
        buildVersion: params.buildVersion,
        commitSha: params.commitSha,
        success: true,
        latencyMs,
        source: params.source,
      });

      return {
        success: true,
        appName,
        packageName,
        primaryContent,
        visibleText,
        peopleOrObjects,
        obstruction,
        ownAppVisible,
        systemDialogVisible,
        confidence,
        uncertainty,
        description,
        detectedText,
        objects,
        scene,
        provider: data.provider || params.recCfg.provider,
        model: data.model || params.recCfg.model,
        captureSource: params.captureSource,
        captureMethod: params.captureMethodLabel,
        triggerType: params.triggerType,
        callSite: params.callSite,
        buildVersion: params.buildVersion,
        commitSha: params.commitSha,
        width: params.width,
        height: params.height,
        latencyMs,
        capturedAt,
        noticeShown: params.noticeShown,
        noticeText: params.noticeText,
        noticeChannel: params.noticeChannel,
        noticeChannelId: params.noticeChannelId,
        initiatedByAi: params.isAutonomous,
      };
    } finally {
      localDataUrl = null;
    }
  }
}

export const screenViewPipeline = ScreenViewPipeline.getInstance();
