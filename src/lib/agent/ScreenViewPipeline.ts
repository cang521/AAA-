/**
 * ScreenViewPipeline
 *
 * Implements the strict single-frame screen viewing & vision recognition chain:
 *   DND check -> Global autonomous check -> Tier 2 AI `screen_view` permission (DENY/ASK/ALLOW)
 *   -> Tier 1 `screen_capture` system readiness (AccessibilityService Android 11+)
 *   -> Tier 3 current Scene rule `allowScreen` check
 *   -> Per-AI cooldown check
 *   -> Visible User Notice ("{AI名} 正在偷看你 👀") [ABORT if unavailable!]
 *   -> Wait 750ms
 *   -> Ephemeral single-frame capture via AccessibilityService.takeScreenshot()
 *      (MediaProjection strictly ONLY when manualMediaProjectionFallback === true)
 *   -> /api/gemini/analyze-image
 *   -> Immediate disposal of temporary Base64 image data (NEVER written to storage, gallery, or logs)
 *   -> Structured privacy-safe log written to ActivityLogger & ScreenViewAccessLogs
 */

import { permissionManager } from './PermissionManager';
import { systemCapabilityManager } from './SystemCapabilityManager';
import { activityLogger } from './ActivityLogger';
import {
  androidPermissionBridgeClient,
  ScreenViewErrorCode,
} from './AndroidPermissionBridgeClient';
import { askPromptBridge } from './askPromptBridge';
import { apiFetch, ensureBackendReady } from '../localBackend';
import { getApiConfigForEngine, loadApiSettings } from '../apiConfigStore';
import { sanitizeSensitiveText } from '../apiCapabilities';
import { loadCharacters } from '../storage';

export interface ScreenViewRequestOptions {
  aiId: string;
  aiName: string;
  trigger: string;
  reason?: string;
  intent?: string;
  reactionStyle?: string;
  customPrompt?: string;
  source?: string;
  /** Set true ONLY when caller (e.g. ActionExecutor) already enforced 4-tier checks & ASK dialog */
  skipPermissionCheck?: boolean;
  /** True when initiated autonomously by AI (enforces globalAutonomousEnabled & cooldown) */
  isAutonomous?: boolean;
  /** True strictly when user explicitly clicks the manual MediaProjection fallback button in UI */
  manualMediaProjectionFallback?: boolean;
  /** Bypass cooldown / global toggle ONLY for explicit manual diagnostic test button */
  isManualDiagnosticTest?: boolean;
}

export interface ScreenViewResult {
  success: boolean;
  blockedByTier?: 'DND_TODAY' | 'AI_PERMISSION' | 'SYSTEM_CAPABILITY' | 'SCENE_RULE' | 'COOLDOWN' | 'POLICY';
  cancelled?: boolean;
  errorCode?: ScreenViewErrorCode | string;
  description?: string;
  detectedText?: string;
  objects?: string[];
  scene?: string;
  provider?: string;
  model?: string;
  captureSource?: string;
  width?: number;
  height?: number;
  latencyMs?: number;
  capturedAt?: number;
  noticeShown?: boolean;
  noticeText?: string;
  noticeChannel?: 'NOTIFICATION' | 'ACCESSIBILITY_BANNER' | 'WEB_BANNER' | 'NONE' | string;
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
      return '系统通知权限被拒绝。';
    case 'SCREEN_VIEW_NOTICE_UNAVAILABLE':
      return '无法向用户展示“正在偷看你”可见提醒，为保障隐私知情权已中止查看屏幕。';
    case 'SERVICE_UNAVAILABLE':
      return fallback || '当前运行环境不支持无障碍屏幕截屏（需 Android 11+ 真机 APK）。';
    case 'UNSUPPORTED_ANDROID_VERSION':
      return '当前 Android 版本低于 11 (API 30)，不支持无障碍静默单帧截图。';
    case 'DND_ACTIVE':
      return '当前已开启【今天别管我】静默模式，禁止查看屏幕。';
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
    opts?: { isAutonomous?: boolean; isManualDiagnosticTest?: boolean; manualMediaProjectionFallback?: boolean }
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
    const isAutonomous = opts?.isAutonomous !== false && !opts?.isManualDiagnosticTest && !opts?.manualMediaProjectionFallback;

    if (permissionManager.isDoNotDisturbToday()) {
      return {
        allowed: false,
        requiresAsk: false,
        permLevel: 'DENY',
        blockedByTier: 'DND_TODAY',
        errorCode: 'DND_ACTIVE',
        blockedReason: '当前已开启【今天别管我】静默模式，禁止查看屏幕。',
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
    const permLevel = opts?.isManualDiagnosticTest || opts?.manualMediaProjectionFallback
      ? aiConfig?.permissions?.screen_view || 'ALLOW'
      : aiConfig?.permissions?.screen_view || 'DENY';

    if (!opts?.isManualDiagnosticTest && !opts?.manualMediaProjectionFallback && permLevel === 'DENY') {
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

    if (!opts?.manualMediaProjectionFallback) {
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
      }
    }

    if (!sceneRule.allowScreen) {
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
      requiresAsk: !opts?.isManualDiagnosticTest && !opts?.manualMediaProjectionFallback && permLevel === 'ASK',
      permLevel,
      sceneName: sceneRule.sceneName,
    };
  }

  public async captureAndAnalyzeScreenOnce(options: ScreenViewRequestOptions): Promise<ScreenViewResult> {
    const startedAt = Date.now();
    const {
      aiId,
      aiName,
      trigger,
      reason,
      intent,
      customPrompt,
      source = 'AI单次屏幕查看',
      skipPermissionCheck,
      isAutonomous = true,
      manualMediaProjectionFallback = false,
      isManualDiagnosticTest = false,
    } = options;

    const effectiveReason = reason || trigger || '查看当前屏幕画面';
    const captureMethodLabel = manualMediaProjectionFallback
      ? 'MediaProjection(手动备用)'
      : 'AccessibilityService.takeScreenshot()';
    let permLevel: string = permissionManager.getAiConfig(aiId)?.permissions?.screen_view || 'DENY';

    const recordFailure = (params: {
      errorCode?: string;
      errorMessage: string;
      permResult: 'ALLOW' | 'DENY' | 'BLOCKED';
      execResult: 'FAILED' | 'REJECTED';
      noticeShown?: boolean;
      noticeChannel?: string;
      extraMeta?: Record<string, any>;
    }) => {
      const latencyMs = Date.now() - startedAt;
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: '查看当前手机屏幕',
        trigger,
        permissionResult: params.permResult,
        executionResult: params.execResult,
        failureReason: params.errorMessage,
        metadata: {
          actionId: 'screen_view',
          errorCode: params.errorCode,
          captureMethod: captureMethodLabel,
          noticeShown: Boolean(params.noticeShown),
          noticeChannel: params.noticeChannel,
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
        captureMethod: captureMethodLabel,
        success: false,
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
        latencyMs,
        source,
      });
    };

    if (!skipPermissionCheck) {
      const check = this.getPermissionStatusForAi(aiId, {
        isAutonomous,
        isManualDiagnosticTest,
        manualMediaProjectionFallback,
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
          noticeShown: false,
          initiatedByAi: isAutonomous,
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
              noticeShown: false,
              initiatedByAi: isAutonomous,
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
              noticeShown: false,
              initiatedByAi: isAutonomous,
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
          noticeShown: false,
          initiatedByAi: isAutonomous,
          error: msg,
        };
      }

      if (!manualMediaProjectionFallback) {
        // Step 1: Must visibly notify user BEFORE taking screenshot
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

        if (!noticeShown) {
          const msg = getFriendlyErrorMessage(
            noticeRes.errorCode || 'SCREEN_VIEW_NOTICE_UNAVAILABLE',
            noticeRes.message
          );
          recordFailure({
            errorCode: noticeRes.errorCode || 'SCREEN_VIEW_NOTICE_UNAVAILABLE',
            errorMessage: msg,
            permResult: 'ALLOW',
            execResult: 'FAILED',
            noticeShown: false,
            noticeChannel,
          });
          return {
            success: false,
            errorCode: noticeRes.errorCode || 'SCREEN_VIEW_NOTICE_UNAVAILABLE',
            noticeShown: false,
            noticeText,
            noticeChannel,
            initiatedByAi: isAutonomous,
            error: msg,
          };
        }

        // Dispatch Web preview pill banner event when running in browser preview
        if (noticeChannel === 'WEB_BANNER' && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('ai_screen_view_notice_banner', {
              detail: { aiId, aiName, avatarDataUrl: avatarThumb, noticeText, durationMs: 4000 },
            })
          );
        }

        // Step 2: Visible pause (750ms) so user sees the peeking notice before capture
        await new Promise((resolve) => setTimeout(resolve, 750));

        // Step 3: AccessibilityService.takeScreenshot() single-frame capture (NO MediaProjection fallback)
        const capture = await androidPermissionBridgeClient.captureScreenWithAccessibility();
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
            extraMeta: { captureSource: capture.source },
          });
          return {
            success: false,
            errorCode: errCode,
            captureSource: capture.source || 'android_accessibility',
            noticeShown,
            noticeText,
            noticeChannel,
            initiatedByAi: isAutonomous,
            error: errMsg,
          };
        }

        ephemeralImageDataUrl = capture.dataUrl;
        const captureSource = capture.source || 'android_accessibility';
        const capW = capture.width;
        const capH = capture.height;

        return await this.analyzeCapturedFrame({
          startedAt,
          aiId,
          aiName,
          trigger,
          reason: effectiveReason,
          intent,
          customPrompt,
          source,
          permLevel,
          ephemeralImageDataUrl,
          captureSource,
          captureMethodLabel,
          width: capW,
          height: capH,
          noticeShown,
          noticeText,
          noticeChannel,
          isAutonomous,
          recCfg,
        });
      } else {
        // Strictly manual-only MediaProjection / Web getDisplayMedia fallback
        const capture = await androidPermissionBridgeClient.captureScreenOnce();
        if (!capture.success || !capture.dataUrl) {
          const errMsg = capture.message || '未能获取到单帧屏幕画面';
          recordFailure({
            errorCode: capture.cancelled ? 'PERMISSION_DENIED' : 'CAPTURE_FAILED',
            errorMessage: errMsg,
            permResult: 'ALLOW',
            execResult: capture.cancelled ? 'REJECTED' : 'FAILED',
            noticeShown: false,
            noticeChannel: 'NONE',
            extraMeta: { captureSource: capture.source, cancelled: Boolean(capture.cancelled) },
          });
          return {
            success: false,
            cancelled: Boolean(capture.cancelled),
            errorCode: capture.cancelled ? 'PERMISSION_DENIED' : 'CAPTURE_FAILED',
            captureSource: capture.source,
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
          trigger,
          reason: effectiveReason,
          intent,
          customPrompt,
          source,
          permLevel,
          ephemeralImageDataUrl,
          captureSource: capture.source || 'android_media_projection_manual_fallback',
          captureMethodLabel,
          width: capture.width,
          height: capture.height,
          noticeShown: false,
          noticeText: '',
          noticeChannel: 'NONE',
          isAutonomous: false,
          recCfg,
        });
      }
    } catch (e: any) {
      const safeErr = sanitizeSensitiveText(e?.message || '单次屏幕查看与识别异常');
      recordFailure({
        errorCode: 'RECOGNITION_FAILED',
        errorMessage: safeErr,
        permResult: 'ALLOW',
        execResult: 'FAILED',
        noticeShown,
        noticeChannel,
      });
      return {
        success: false,
        errorCode: 'RECOGNITION_FAILED',
        noticeShown,
        noticeText,
        noticeChannel,
        initiatedByAi: isAutonomous,
        error: safeErr,
      };
    } finally {
      // Strictly discard in-memory Base64 reference immediately
      ephemeralImageDataUrl = null;
    }
  }

  private async analyzeCapturedFrame(params: {
    startedAt: number;
    aiId: string;
    aiName: string;
    trigger: string;
    reason: string;
    intent?: string;
    customPrompt?: string;
    source: string;
    permLevel: string;
    ephemeralImageDataUrl: string;
    captureSource: string;
    captureMethodLabel: string;
    width?: number;
    height?: number;
    noticeShown: boolean;
    noticeText: string;
    noticeChannel: string;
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
          prompt:
            params.customPrompt ||
            '这是一张用户手机当前屏幕的单次截屏画面。请客观、准确、简洁地描述画面当前正在展示的应用界面、主体内容以及清晰可见的关键文字，不要猜测屏幕外的信息。',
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

      if (!res.ok || !data?.success || !data?.description) {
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
          permissionResult: 'ALLOW',
          executionResult: 'FAILED',
          failureReason: errMsg,
          metadata: {
            actionId: 'screen_view',
            errorCode: 'RECOGNITION_FAILED',
            captureSource: params.captureSource,
            captureMethod: params.captureMethodLabel,
            noticeShown: params.noticeShown,
            noticeChannel: params.noticeChannel,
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
          captureMethod: params.captureMethodLabel,
          success: false,
          errorCode: 'RECOGNITION_FAILED',
          errorMessage: errMsg,
          latencyMs,
          source: params.source,
        });
        return {
          success: false,
          errorCode: 'RECOGNITION_FAILED',
          captureSource: params.captureSource,
          noticeShown: params.noticeShown,
          noticeText: params.noticeText,
          noticeChannel: params.noticeChannel,
          initiatedByAi: params.isAutonomous,
          error: errMsg,
        };
      }

      const description = String(data.description || '').trim();
      const detectedText = typeof data.detectedText === 'string' ? data.detectedText.trim() : '';
      const objects = Array.isArray(data.objects) ? data.objects : [];
      const scene = typeof data.scene === 'string' ? data.scene.trim() : '';
      const capturedAt = Date.now();
      const latencyMs = capturedAt - params.startedAt;

      permissionManager.recordScreenViewCaptureTimestamp(params.aiId, capturedAt);

      // Log structured summary ONLY (zero Base64 / raw image retained)
      activityLogger.log({
        aiId: params.aiId,
        aiName: params.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: '查看当前手机屏幕',
        trigger: params.trigger,
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: {
          actionId: 'screen_view',
          captureSource: params.captureSource,
          captureMethod: params.captureMethodLabel,
          noticeShown: params.noticeShown,
          noticeChannel: params.noticeChannel,
          width: params.width,
          height: params.height,
          scene,
          summarySnippet: description.slice(0, 140),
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
        captureMethod: params.captureMethodLabel,
        success: true,
        latencyMs,
        source: params.source,
      });

      return {
        success: true,
        description,
        detectedText,
        objects,
        scene,
        provider: data.provider || params.recCfg.provider,
        model: data.model || params.recCfg.model,
        captureSource: params.captureSource,
        width: params.width,
        height: params.height,
        latencyMs,
        capturedAt,
        noticeShown: params.noticeShown,
        noticeText: params.noticeText,
        noticeChannel: params.noticeChannel,
        initiatedByAi: params.isAutonomous,
      };
    } finally {
      localDataUrl = null;
    }
  }
}

export const screenViewPipeline = ScreenViewPipeline.getInstance();
