/**
 * ScreenViewPipeline
 *
 * Implements the strict single-frame screen viewing & vision recognition chain:
 *   DND check -> Tier 2 AI `screen_view` permission (DENY/ASK/ALLOW)
 *   -> Tier 1 `screen_capture` system readiness
 *   -> Tier 3 current Scene rule `allowScreen` check
 *   -> Ephemeral single-frame capture (Android MediaProjection or Web getDisplayMedia)
 *   -> /api/gemini/analyze-image
 *   -> Immediate disposal of temporary Base64 image data (NEVER written to storage or ActivityLogger)
 *   -> Structured summary written to ActivityLogger
 */

import { permissionManager } from './PermissionManager';
import { systemCapabilityManager } from './SystemCapabilityManager';
import { activityLogger } from './ActivityLogger';
import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';
import { askPromptBridge } from './askPromptBridge';
import { apiFetch, ensureBackendReady } from '../localBackend';
import { getApiConfigForEngine, loadApiSettings } from '../apiConfigStore';
import { sanitizeSensitiveText } from '../apiCapabilities';

export interface ScreenViewRequestOptions {
  aiId: string;
  aiName: string;
  trigger: string;
  customPrompt?: string;
  source?: string;
  /** Set true ONLY when caller (e.g. ActionExecutor) already enforced 4-tier checks & ASK dialog */
  skipPermissionCheck?: boolean;
}

export interface ScreenViewResult {
  success: boolean;
  blockedByTier?: 'DND_TODAY' | 'AI_PERMISSION' | 'SYSTEM_CAPABILITY' | 'SCENE_RULE';
  cancelled?: boolean;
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
  error?: string;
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

  public getPermissionStatusForAi(aiId: string): {
    allowed: boolean;
    requiresAsk: boolean;
    blockedReason?: string;
    blockedByTier?: 'DND_TODAY' | 'AI_PERMISSION' | 'SYSTEM_CAPABILITY' | 'SCENE_RULE';
    sceneName: string;
  } {
    const currentScene = permissionManager.getCurrentScene();
    const sceneRule = permissionManager.getSceneRule(currentScene);

    if (permissionManager.isDoNotDisturbToday()) {
      return {
        allowed: false,
        requiresAsk: false,
        blockedByTier: 'DND_TODAY',
        blockedReason: '当前已开启【今天别管我】静默模式，禁止查看屏幕。',
        sceneName: sceneRule.sceneName,
      };
    }

    const aiConfig = permissionManager.getAiConfig(aiId);
    const permLevel = aiConfig?.permissions?.screen_view || 'DENY';
    if (permLevel === 'DENY') {
      return {
        allowed: false,
        requiresAsk: false,
        blockedByTier: 'AI_PERMISSION',
        blockedReason: '当前 AI 角色【查看当前手机屏幕】权限为禁止 (DENY)。',
        sceneName: sceneRule.sceneName,
      };
    }

    const capStatus = systemCapabilityManager.getStatus('screen_capture');
    if (capStatus !== 'GRANTED' && capStatus !== 'TEMPORARY') {
      return {
        allowed: false,
        requiresAsk: false,
        blockedByTier: 'SYSTEM_CAPABILITY',
        blockedReason: `底层系统能力 screen_capture 状态为 ${capStatus}，无法发起截屏。`,
        sceneName: sceneRule.sceneName,
      };
    }

    if (!sceneRule.allowScreen) {
      return {
        allowed: false,
        requiresAsk: false,
        blockedByTier: 'SCENE_RULE',
        blockedReason: `当前处于【${sceneRule.sceneName}】场景，场景规则禁止查看屏幕。`,
        sceneName: sceneRule.sceneName,
      };
    }

    return {
      allowed: true,
      requiresAsk: permLevel === 'ASK',
      sceneName: sceneRule.sceneName,
    };
  }

  public async captureAndAnalyzeScreenOnce(options: ScreenViewRequestOptions): Promise<ScreenViewResult> {
    const startedAt = Date.now();
    const { aiId, aiName, trigger, customPrompt, source = 'AI单次屏幕查看', skipPermissionCheck } = options;

    if (!skipPermissionCheck) {
      const check = this.getPermissionStatusForAi(aiId);
      if (!check.allowed) {
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: '查看当前手机屏幕',
          trigger,
          permissionResult: check.blockedByTier === 'SYSTEM_CAPABILITY' ? 'BLOCKED' : 'DENY',
          executionResult: check.blockedByTier === 'SYSTEM_CAPABILITY' ? 'FAILED' : 'REJECTED',
          failureReason: check.blockedReason,
          metadata: { actionId: 'screen_view', blockedByTier: check.blockedByTier },
        });
        return {
          success: false,
          blockedByTier: check.blockedByTier,
          error: check.blockedReason || '权限或场景规则不允许查看屏幕',
        };
      }

      if (check.requiresAsk) {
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
          activityLogger.log({
            aiId,
            aiName,
            eventType: 'ACTION_REQUEST',
            requestedAction: '查看当前手机屏幕',
            trigger,
            permissionResult: 'DENY',
            executionResult: 'REJECTED',
            failureReason: '权限为【每次询问】，用户在确认弹窗中拒绝了屏幕查看',
            metadata: { actionId: 'screen_view' },
          });
          return {
            success: false,
            blockedByTier: 'AI_PERMISSION',
            cancelled: true,
            error: '你拒绝了本次屏幕查看请求。',
          };
        }
      }
    }

    let ephemeralImageDataUrl: string | null = null;
    try {
      const settings = loadApiSettings();
      const recCfg = settings.recognition?.image;
      if (!recCfg || !recCfg.apiKey?.trim()) {
        const msg = '未配置【识别API → 图像识别】密钥，请前往 设置 → API设置 → 识别API → 图像识别 配置后再使用查看屏幕。';
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: '查看当前手机屏幕',
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'FAILED',
          failureReason: msg,
          metadata: { actionId: 'screen_view', code: 'MISSING_IMAGE_RECOGNITION_API' },
        });
        return { success: false, error: msg };
      }

      const capture = await androidPermissionBridgeClient.captureScreenOnce();
      if (!capture.success || !capture.dataUrl) {
        const errMsg = capture.message || '未能获取到单帧屏幕画面';
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: '查看当前手机屏幕',
          trigger,
          permissionResult: 'ALLOW',
          executionResult: capture.cancelled ? 'REJECTED' : 'FAILED',
          failureReason: errMsg,
          metadata: {
            actionId: 'screen_view',
            captureSource: capture.source,
            cancelled: Boolean(capture.cancelled),
          },
        });
        return {
          success: false,
          cancelled: Boolean(capture.cancelled),
          captureSource: capture.source,
          error: errMsg,
        };
      }

      ephemeralImageDataUrl = capture.dataUrl;
      await ensureBackendReady('image_recognition');

      const requestId = `screenview_${aiId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const res = await apiFetch('/api/gemini/analyze-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          characterId: aiId,
          imageUrl: ephemeralImageDataUrl,
          prompt:
            customPrompt ||
            '这是一张用户手机当前屏幕的单次截屏画面。请客观、准确、简洁地描述画面当前正在展示的应用界面、主体内容以及清晰可见的关键文字，不要猜测屏幕外的信息。',
          apiConfig: getApiConfigForEngine(),
          source,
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
        activityLogger.log({
          aiId,
          aiName,
          eventType: 'ACTION_REQUEST',
          requestedAction: '查看当前手机屏幕',
          trigger,
          permissionResult: 'ALLOW',
          executionResult: 'FAILED',
          failureReason: errMsg,
          metadata: {
            actionId: 'screen_view',
            captureSource: capture.source,
            width: capture.width,
            height: capture.height,
          },
        });
        return {
          success: false,
          captureSource: capture.source,
          error: errMsg,
        };
      }

      const description = String(data.description || '').trim();
      const detectedText = typeof data.detectedText === 'string' ? data.detectedText.trim() : '';
      const objects = Array.isArray(data.objects) ? data.objects : [];
      const scene = typeof data.scene === 'string' ? data.scene.trim() : '';
      const latencyMs = Date.now() - startedAt;

      // Log structured summary ONLY (zero Base64 / raw image retained)
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: '查看当前手机屏幕',
        trigger,
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: {
          actionId: 'screen_view',
          captureSource: capture.source,
          width: capture.width,
          height: capture.height,
          scene,
          summarySnippet: description.slice(0, 140),
          hasDetectedText: Boolean(detectedText),
          provider: data.provider || recCfg.provider,
          model: data.model || recCfg.model,
          latencyMs,
          imageRetained: false,
        },
      });

      return {
        success: true,
        description,
        detectedText,
        objects,
        scene,
        provider: data.provider || recCfg.provider,
        model: data.model || recCfg.model,
        captureSource: capture.source,
        width: capture.width,
        height: capture.height,
        latencyMs,
      };
    } catch (e: any) {
      const safeErr = sanitizeSensitiveText(e?.message || '单次屏幕查看与识别异常');
      activityLogger.log({
        aiId,
        aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: '查看当前手机屏幕',
        trigger,
        permissionResult: 'ALLOW',
        executionResult: 'FAILED',
        failureReason: safeErr,
        metadata: { actionId: 'screen_view' },
      });
      return {
        success: false,
        error: safeErr,
      };
    } finally {
      // Strictly discard in-memory Base64 reference immediately
      ephemeralImageDataUrl = null;
    }
  }
}

export const screenViewPipeline = ScreenViewPipeline.getInstance();
