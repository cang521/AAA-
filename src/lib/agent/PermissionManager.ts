import { effective, assignedScene, sceneAllows } from './ScenePolicy';
/**
 * PermissionManager - Tier 2 (AI Independent Permissions) & Tier 3 (Scene Rules)
 *
 * Implements:
 * 1. AI independent permission configurations across 7 categories
 * 2. 3-level permission model (DENY, ASK, ALLOW)
 * 3. AI permission change events (PERMISSION_CHANGED) and history
 * 4. AI-restricted self permission query (getMyPermissions, getMyAvailableActions)
 * 5. Scene rules management with 10 predefined scenes & Gaming / Short video defaults
 * 6. Global "今天别打扰我" (Unified AI Capability Master Pause Switch)
 * 7. Synchronized with existing AI characters from storage
 */

import {
  AiPermissionLevel,
  AiPermissionCategory,
  AiPermissionItemDef,
  AiAgentPermissionConfig,
  PermissionChangedEvent,
  SceneId,
  SceneRuleConfig,
  AiSelfPermissionView,
} from './types';
import { systemCapabilityManager } from './SystemCapabilityManager';
import { activityLogger } from './ActivityLogger';
import { androidPermissionBridgeClient, NativeScreenViewLogEntry } from './AndroidPermissionBridgeClient';
import { aiCapabilityGuard, getLocalDateStr } from './AiCapabilityGuard';
import { loadCharacters } from '../storage';

export interface ScreenViewPolicy {
  globalAutonomousEnabled: boolean;
  cooldownSeconds: number;
  perAiLastCaptureAt: Record<string, number>;
}

export interface ScreenViewAccessLog {
  id: string;
  aiId: string;
  aiName: string;
  timestamp: number;
  reason: string;
  intent?: string;
  permission: string;
  noticeShown: boolean;
  noticeChannel?: string;
  noticeChannelId?: string;
  captureMethod?: string;
  captureSource?: string;
  triggerType?: string;
  callSite?: string;
  isAutonomous?: boolean;
  buildVersion?: string;
  commitSha?: string;
  success: boolean;
  errorCode?: string;
  errorMessage?: string;
  failureReason?: string;
  latencyMs?: number;
  tempDataReleased: true;
  source?: string;
}

const STORAGE_KEYS = {
  AI_PERMS: 'mobile_ai_independent_perms_v1',
  PERM_EVENTS: 'mobile_ai_perm_changed_events_v1',
  SCENE_RULES: 'mobile_ai_scene_rules_v1',
  SCENE_RULES_SCREEN_MIGRATED: 'mobile_ai_scene_rules_screen_migrated_v1',
  DND_TODAY: 'mobile_ai_dnd_today_v1',
  CURRENT_SCENE: 'mobile_ai_current_scene_v1',
  SCREEN_VIEW_POLICY: 'mobile_ai_screen_view_policy_v1',
  SCREEN_VIEW_LOGS: 'mobile_ai_screen_view_logs_v1',
};

// 7 Categories of AI Items
export const AI_PERMISSION_ITEMS: AiPermissionItemDef[] = [
  // 1. 基础感知
  {
    id: 'time_weather',
    category: 'basic_sense',
    name: '读取时间与环境天气',
    description: '感知当前时间段与本地气温、降水、天气状况',
    defaultLevel: 'ALLOW',
    requiredCapabilityId: 'geolocation',
    isSensitive: false,
  },
  {
    id: 'battery_network',
    category: 'basic_sense',
    name: '感知手机电量',
    description: '感知当前电池电量、充电状态与省电模式',
    defaultLevel: 'ALLOW',
    isSensitive: false,
  },
  {
    id: 'app_awareness',
    category: 'basic_sense',
    name: '感知当前前台应用与使用时长',
    description: '知道用户正在使用什么 App 以及持续了多长时间',
    defaultLevel: 'ASK',
    requiredCapabilityId: 'usage_stats',
    isSensitive: true,
  },
  {
    id: 'menstrual_health',
    category: 'basic_sense',
    name: '读取生理期与健康隐私',
    description: '允许 AI 读取经期记录与健康关怀数据（敏感隐私，默认禁止，需单独授权）',
    defaultLevel: 'DENY',
    isSensitive: true,
  },

  // 2. 屏幕感知
  {
    id: 'screen_view',
    category: 'screen_sense',
    name: '查看当前手机屏幕',
    description: '在用户需要或允许的场景下读取当前手机屏幕画面',
    defaultLevel: 'DENY',
    requiredCapabilityId: 'screen_capture',
    isSensitive: true,
  },

  // 3. 主动参与
  {
    id: 'proactive_chat',
    category: 'proactive_engagement',
    name: '主动发送聊天消息',
    description: 'AI 根据日常日程或关怀规则主动发起微信聊天',
    defaultLevel: 'ASK',
    isSensitive: false,
  },
  {
    id: 'context_care',
    category: 'proactive_engagement',
    name: '结合长期记忆与状态主动关怀',
    description: '结合用户历史记忆与当前情境生成温情提醒',
    defaultLevel: 'ALLOW',
    isSensitive: false,
  },

  // 4. 界面控制
  {
    id: 'applet_navigation',
    category: 'ui_control',
    name: '小手机内部页面主动跳转',
    description: '在小手机内部由 AI 引导打开备忘录、天气或经期页面',
    defaultLevel: 'ASK',
    isSensitive: false,
  },
  {
    id: 'external_app_interaction',
    category: 'ui_control',
    name: '辅助点击与外部 App 控制 (Phase 2)',
    description: '通过无障碍服务辅助点击、滑动或输入',
    defaultLevel: 'DENY',
    requiredCapabilityId: 'accessibility',
    isSensitive: true,
  },
  {
    id: 'app_time_limit',
    category: 'ui_control',
    name: '限制指定App的使用时间',
    description: '在指定第三方App超时使用后先聊天劝导并实施限时锁定遮罩',
    defaultLevel: 'ASK',
    requiredCapabilityId: 'accessibility',
    isSensitive: true,
  },

  // 5. 通知能力
  {
    id: 'system_notification',
    category: 'notification_power',
    name: '发送系统通知栏消息',
    description: '在 Android 通知栏推送常驻或临时通知消息',
    defaultLevel: 'ALLOW',
    requiredCapabilityId: 'notification',
    isSensitive: false,
  },
  {
    id: 'floating_bubble',
    category: 'notification_power',
    name: '弹出桌面悬浮气泡 / 挂件',
    description: '以轻量级悬浮气泡形式展示动态对话或情绪小挂件',
    defaultLevel: 'ASK',
    requiredCapabilityId: 'floating_window',
    isSensitive: true,
  },
  {
    id: 'haptic_vibration',
    category: 'notification_power',
    name: '触觉震动马达反馈',
    description: '在微信表达心跳、惊喜或重要提醒时调用手机震动',
    defaultLevel: 'ALLOW',
    isSensitive: false,
  },

  // 6. 设备能力
  {
    id: 'camera_use',
    category: 'device_power',
    name: '拍摄照片与图库识别',
    description: '在聊天中拍摄现实生活照片供 AI 观看',
    defaultLevel: 'DENY',
    requiredCapabilityId: 'camera',
    isSensitive: true,
  },
  {
    id: 'mic_listen',
    category: 'device_power',
    name: '麦克风语音录制与实时通话',
    description: '录制用户说话语音或建立实时双向语音通话',
    defaultLevel: 'DENY',
    requiredCapabilityId: 'microphone',
    isSensitive: true,
  },
  {
    id: 'iot_device_control',
    category: 'device_power',
    name: '联动控制已连接的智能设备',
    description: '协助开关空调、调暗台灯或读取手环健康数据',
    defaultLevel: 'ASK',
    isSensitive: false,
  },

  // 7. 后台能力
  {
    id: 'background_ai_decision',
    category: 'background_power',
    name: '后台 AI 评估与状态关怀决策',
    description: '在手机待机或后台运行时定期评估是否需要关怀',
    defaultLevel: 'ASK',
    requiredCapabilityId: 'background_execution',
    isSensitive: true,
  },
  {
    id: 'scheduled_alarm_wake',
    category: 'background_power',
    name: '定时唤醒与闹钟备忘服务',
    description: '按照设定时间点准时触发早晚安或日程备忘提醒',
    defaultLevel: 'ALLOW',
    isSensitive: false,
  },
];

// Predefined 10 Scene Rules
export const DEFAULT_SCENE_RULES: Record<SceneId, SceneRuleConfig> = {
  short_video: {
    sceneId: 'short_video',
    sceneName: '短视频 (抖音/快手等)',
    description: '按连续使用时间提醒，宽限后可限时锁定',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: true,
    allowNotification: true,
    allowFloating: true,
    allowRequestOpenPhone: true,
    allowForceOpenPhone: false,
    allowExternalControl: false,
    interventionThresholds: {
      minutesForProactiveMessage: 20,
      minutesForFloatingNotice: 30,
      minutesForRequestOpenPhone: 45,
      minutesForForceOpenPhone: 60,
    },
  },
  gaming: {
    sceneId: 'gaming',
    sceneName: '游戏场景 (王者/原神等)',
    description: '游戏对战中，默认允许感知、单次查看与发消息，严禁强制切走或抢占前台',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: true,
    allowNotification: true,
    allowFloating: true,
    allowRequestOpenPhone: false,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  browser: {
    sceneId: 'browser',
    sceneName: '网页浏览',
    description: '日常查阅网页资料，可适度进行辅助阅读',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: true,
    allowNotification: true,
    allowFloating: true,
    allowRequestOpenPhone: true,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  social: {
    sceneId: 'social',
    sceneName: '社交聊天',
    description: '日常使用微信、微博、小红书等社交应用',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: true,
    allowNotification: true,
    allowFloating: true,
    allowRequestOpenPhone: true,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  media_video: {
    sceneId: 'media_video',
    sceneName: '影音播放',
    description: '观看电影、长视频或听音乐中，避免突兀打断',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: false,
    allowNotification: true,
    allowFloating: false,
    allowRequestOpenPhone: false,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  study: {
    sceneId: 'study',
    sceneName: '学习 / 办公',
    description: '专注工作或阅读学习场景，鼓励提供高效辅助',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: true,
    allowNotification: true,
    allowFloating: true,
    allowRequestOpenPhone: true,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  general_app: {
    sceneId: 'general_app',
    sceneName: '普通 App',
    description: '其他常规工具类、生活类应用场景',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: true,
    allowNotification: true,
    allowFloating: true,
    allowRequestOpenPhone: true,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  finance_payment: {
    sceneId: 'finance_payment',
    sceneName: '银行 / 支付安全',
    description: '银行手机网银、支付宝、微信支付等财务敏感场景（严格禁看屏幕）',
    allowSense: true,
    allowScreen: false,
    allowProactiveMessage: false,
    allowNotification: false,
    allowFloating: false,
    allowRequestOpenPhone: false,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  password_auth: {
    sceneId: 'password_auth',
    sceneName: '密码 / 验证场景',
    description: '输入锁屏密码、动态短信验证码等高私密场景（严格禁看屏幕）',
    allowSense: false,
    allowScreen: false,
    allowProactiveMessage: false,
    allowNotification: false,
    allowFloating: false,
    allowRequestOpenPhone: false,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
  custom: {
    sceneId: 'custom',
    sceneName: '自定义场景',
    description: '用户根据个人日常习惯自定义配置的场景规则',
    allowSense: true,
    allowScreen: true,
    allowProactiveMessage: true,
    allowNotification: true,
    allowFloating: true,
    allowRequestOpenPhone: true,
    allowForceOpenPhone: false,
    allowExternalControl: false,
  },
};

class PermissionManager {
  private static instance: PermissionManager;
  private aiConfigs: Record<string, AiAgentPermissionConfig> = {};
  private permChangeEvents: PermissionChangedEvent[] = [];
  private sceneRules: Record<SceneId, SceneRuleConfig> = { ...DEFAULT_SCENE_RULES };
  private currentScene: SceneId = 'general_app';
  private doNotDisturbToday: boolean = false;
  private dndDate: string = '';
  private screenViewPolicy: ScreenViewPolicy = {
    globalAutonomousEnabled: true,
    cooldownSeconds: 30,
    perAiLastCaptureAt: {},
  };
  private screenViewLogs: ScreenViewAccessLog[] = [];
  private listeners: Array<() => void> = [];

  private constructor() {
    this.loadAll();
    this.syncWithExistingCharacters();
    aiCapabilityGuard.subscribe((snap) => {
      this.doNotDisturbToday = snap.paused;
      this.dndDate = snap.pausedDateLocal || getLocalDateStr();
      this.notify();
    });
  }

  public static getInstance(): PermissionManager {
    if (!PermissionManager.instance) {
      PermissionManager.instance = new PermissionManager();
    }
    return PermissionManager.instance;
  }

  private loadAll() {
    if (typeof window === 'undefined') return;
    try {
      // 1. AI Independent Permissions
      const rawAi = localStorage.getItem(STORAGE_KEYS.AI_PERMS);
      if (rawAi) {
        this.aiConfigs = JSON.parse(rawAi);
      }

      // 2. Permission Change Events
      const rawEvents = localStorage.getItem(STORAGE_KEYS.PERM_EVENTS);
      if (rawEvents) {
        this.permChangeEvents = JSON.parse(rawEvents);
      }

      // 3. Scene Rules + One-time non-destructive migration for allowScreen default fix
      const rawRules = localStorage.getItem(STORAGE_KEYS.SCENE_RULES);
      if (rawRules) {
        this.sceneRules = { ...DEFAULT_SCENE_RULES, ...JSON.parse(rawRules) };
      }
      const alreadyMigrated = localStorage.getItem(STORAGE_KEYS.SCENE_RULES_SCREEN_MIGRATED) === '1';
      if (!alreadyMigrated) {
        const sensitiveScenes = new Set<SceneId>(['finance_payment', 'password_auth']);
        (Object.keys(DEFAULT_SCENE_RULES) as SceneId[]).forEach((sid) => {
          if (!this.sceneRules[sid]) {
            this.sceneRules[sid] = { ...DEFAULT_SCENE_RULES[sid] };
          } else if (sensitiveScenes.has(sid)) {
            this.sceneRules[sid] = { ...this.sceneRules[sid], allowScreen: false };
          }
        });
        localStorage.setItem(STORAGE_KEYS.SCENE_RULES_SCREEN_MIGRATED, '1');
        localStorage.setItem(STORAGE_KEYS.SCENE_RULES, JSON.stringify(this.sceneRules));
      }

      // 4. Current Scene
      const rawCurrentScene = localStorage.getItem(STORAGE_KEYS.CURRENT_SCENE);
      if (rawCurrentScene && DEFAULT_SCENE_RULES[rawCurrentScene as SceneId]) {
        this.currentScene = rawCurrentScene as SceneId;
      }

      // 5. DND Today (authoritative source: AiCapabilityGuard using local timezone)
      const snap = aiCapabilityGuard.getStateSnapshot();
      this.doNotDisturbToday = snap.paused;
      this.dndDate = snap.pausedDateLocal || getLocalDateStr();

      // 6. ScreenViewPolicy
      const rawPolicy = localStorage.getItem(STORAGE_KEYS.SCREEN_VIEW_POLICY);
      if (rawPolicy) {
        const parsed = JSON.parse(rawPolicy);
        this.screenViewPolicy = {
          globalAutonomousEnabled: parsed.globalAutonomousEnabled !== false,
          cooldownSeconds:
            typeof parsed.cooldownSeconds === 'number' && parsed.cooldownSeconds >= 5
              ? Math.min(600, Math.round(parsed.cooldownSeconds))
              : 30,
          perAiLastCaptureAt:
            parsed.perAiLastCaptureAt && typeof parsed.perAiLastCaptureAt === 'object'
              ? parsed.perAiLastCaptureAt
              : {},
        };
      }

      // 7. ScreenViewAccessLogs (metadata only, zero Base64)
      const rawScreenLogs = localStorage.getItem(STORAGE_KEYS.SCREEN_VIEW_LOGS);
      if (rawScreenLogs) {
        const parsed = JSON.parse(rawScreenLogs);
        if (Array.isArray(parsed)) {
          this.screenViewLogs = parsed.filter((x) => x && typeof x === 'object' && x.id).slice(0, 120);
        }
      }
    } catch (e) {
      console.warn('Failed to load PermissionManager storage:', e);
    }
  }

  private persist() {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEYS.AI_PERMS, JSON.stringify(this.aiConfigs));
      localStorage.setItem(STORAGE_KEYS.PERM_EVENTS, JSON.stringify(this.permChangeEvents.slice(0, 200)));
      localStorage.setItem(STORAGE_KEYS.SCENE_RULES, JSON.stringify(this.sceneRules));
      localStorage.setItem(STORAGE_KEYS.CURRENT_SCENE, this.currentScene);
      localStorage.setItem(STORAGE_KEYS.SCREEN_VIEW_POLICY, JSON.stringify(this.screenViewPolicy));
      localStorage.setItem(STORAGE_KEYS.SCREEN_VIEW_LOGS, JSON.stringify(this.screenViewLogs.slice(0, 120)));
    } catch (e) {
      console.warn('Failed to persist PermissionManager:', e);
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private notify() {
    this.listeners.forEach((l) => {
      try {
        l();
      } catch (e) {
        console.warn('PermissionManager listener error:', e);
      }
    });
  }

  /**
   * Reads existing AI characters from storage and ensures each AI has an independent permission profile.
   * Does NOT create duplicate AI data!
   */
  public syncWithExistingCharacters(): void {
    const chars = loadCharacters();
    let hasChanges = false;

    chars.forEach((c) => {
      if (!this.aiConfigs[c.id]) {
        const defaultPerms: Record<string, AiPermissionLevel> = {};
        AI_PERMISSION_ITEMS.forEach((item) => {
          defaultPerms[item.id] = item.defaultLevel;
        });

        this.aiConfigs[c.id] = {
          aiId: c.id,
          aiName: c.name,
          allowAwarePermissionChanges: true, // 默认允许感知
          permissions: defaultPerms,
          updatedAt: Date.now(),
        };
        hasChanges = true;
      } else {
        // Update name in case character name was renamed in WeChat
        if (this.aiConfigs[c.id].aiName !== c.name) {
          this.aiConfigs[c.id].aiName = c.name;
          hasChanges = true;
        }
        // Incrementally supplement newly added permission items without overwriting existing settings
        if (!this.aiConfigs[c.id].permissions) {
          this.aiConfigs[c.id].permissions = {};
          hasChanges = true;
        }
        AI_PERMISSION_ITEMS.forEach((item) => {
          if (this.aiConfigs[c.id].permissions[item.id] === undefined) {
            this.aiConfigs[c.id].permissions[item.id] = item.defaultLevel;
            hasChanges = true;
          }
        });
        if (this.aiConfigs[c.id].allowAwarePermissionChanges === undefined) {
          this.aiConfigs[c.id].allowAwarePermissionChanges = true;
          hasChanges = true;
        }
      }
    });

    if (hasChanges) {
      this.persist();
      this.notify();
    }
  }

  // ==========================================
  // AI Independent Permissions Management
  // ==========================================

  public getAiConfig(aiId: string): AiAgentPermissionConfig | null {
    this.syncWithExistingCharacters();
    return this.aiConfigs[aiId] || null;
  }

  /**
   * Check permission level for a specific AI character and permission item ID.
   * Returns 'ALLOW' | 'ASK' | 'DENY'.
   */
  public checkAiPermission(aiId: string, permissionId: string): AiPermissionLevel {
    if (this.isDoNotDisturbToday()) {
      return 'DENY';
    }
    const config = this.getAiConfig(aiId);
    if (!config || !config.permissions) return 'DENY';
    return config.permissions[permissionId] || 'DENY';
  }

  public getAllAiConfigs(): Record<string, AiAgentPermissionConfig> {
    this.syncWithExistingCharacters();
    return { ...this.aiConfigs };
  }

  /**
   * Update a specific permission for an AI character.
   * Generates PERMISSION_CHANGED event and logs to ActivityLogger.
   */
  public updateAiPermission(
    aiId: string,
    permissionId: string,
    newLevel: AiPermissionLevel,
    source: 'USER' | 'SYSTEM' = 'USER'
  ): void {
    this.syncWithExistingCharacters();
    const config = this.aiConfigs[aiId];
    if (!config) return;

    const oldValue = config.permissions[permissionId] || 'DENY';
    if (oldValue === newLevel) return;

    const itemDef = AI_PERMISSION_ITEMS.find((i) => i.id === permissionId);
    const permName = itemDef?.name || permissionId;

    // Update permission level
    config.permissions[permissionId] = newLevel;
    config.updatedAt = Date.now();

    // Create PERMISSION_CHANGED Event
    const event: PermissionChangedEvent = {
      id: 'event_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      aiId,
      aiName: config.aiName,
      permissionId,
      permissionName: permName,
      oldValue,
      newValue: newLevel,
      timestamp: Date.now(),
      source,
    };

    this.permChangeEvents = [event, ...this.permChangeEvents];

    // Log to system audit ActivityLogger
    activityLogger.log({
      aiId,
      aiName: config.aiName,
      eventType: 'PERMISSION_CHANGED',
      requestedAction: `修改权限【${permName}】: ${oldValue} → ${newLevel}`,
      trigger: source === 'USER' ? '用户在 AI权限 控制中心手动配置' : '系统自动规则调整',
      permissionResult: 'PASSED',
      executionResult: 'SUCCESS',
      metadata: {
        permissionId,
        oldValue,
        newValue: newLevel,
        source,
      },
    });

    this.persist();
    this.notify();
    if (permissionId === 'screen_view') {
      void this.syncScreenViewStateToNative();
    }
    if (permissionId === 'app_time_limit' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_lock_sync_requested'));
    }
  }

  /**
   * Update "允许 AI 感知自己的权限变化" toggle
   */
  public setAllowAwarePermissionChanges(aiId: string, enabled: boolean): void {
    this.syncWithExistingCharacters();
    const config = this.aiConfigs[aiId];
    if (!config) return;

    config.allowAwarePermissionChanges = enabled;
    config.updatedAt = Date.now();
    this.persist();
    this.notify();
  }

  public getPermissionChangeEvents(aiId?: string): PermissionChangedEvent[] {
    if (aiId) {
      return this.permChangeEvents.filter((e) => e.aiId === aiId);
    }
    return [...this.permChangeEvents];
  }

  // ==========================================
  // AI-Restricted Self Query API (Mandatory Requirement)
  // AI can ONLY view its OWN permissions!
  // ==========================================

  /**
   * Returns this AI's own permissions, current scene rules, system capabilities,
   * allowed and denied actions.
   *
   * System Rule: An AI cannot view other AIs' permissions!
   */
  public getMyPermissions(aiId: string): AiSelfPermissionView | null {
    this.syncWithExistingCharacters();
    const config = this.aiConfigs[aiId];
    if (!config) return null;

    const sysCaps = systemCapabilityManager.getAllStatuses();
    const sceneRule = this.getSceneRule(this.currentScene);

    const allowedActions: string[] = [];
    const deniedActions: string[] = [];

    AI_PERMISSION_ITEMS.forEach((item) => {
      const level = config.permissions[item.id] || 'DENY';
      // System Capability check
      let sysOk = true;
      if (item.requiredCapabilityId) {
        const capStatus = sysCaps[item.requiredCapabilityId];
        sysOk = capStatus === 'GRANTED' || capStatus === 'TEMPORARY';
      }

      // Master switch check
      if (aiCapabilityGuard.isPaused()) {
        deniedActions.push(item.id);
        return;
      }

      // 4-tier check
      if (level === 'ALLOW' && sysOk && sceneAllows(sceneRule, item.id)) {
        allowedActions.push(item.id);
      } else {
        deniedActions.push(item.id);
      }
    });

    const recentChanges = config.allowAwarePermissionChanges
      ? this.permChangeEvents.filter((e) => e.aiId === aiId).slice(0, 10)
      : [];

    const paused = aiCapabilityGuard.isPaused();
    return {
      aiId,
      aiName: config.aiName,
      doNotDisturbActive: paused,
      permissions: { ...config.permissions },
      systemCapabilities: sysCaps,
      currentScene: this.currentScene,
      currentSceneRules: sceneRule,
      allowedActions,
      deniedActions,
      recentPermissionChanges: recentChanges,
    };
  }

  /**
   * Quick check for AI's authorized action list
   */
  public getMyAvailableActions(aiId: string): string[] {
    const view = this.getMyPermissions(aiId);
    return view ? view.allowedActions : [];
  }

  /**
   * Build permission-change awareness prompt strictly isolated to this AI character.
   * Returns empty string when `allowAwarePermissionChanges === false`.
   */
  public buildAiPermissionPromptContext(aiId: string): string {
    this.syncWithExistingCharacters();
    const config = this.aiConfigs[aiId];
    if (!config || !config.allowAwarePermissionChanges) {
      return '';
    }

    const view = this.getMyPermissions(aiId);
    if (!view) return '';

    const allowLabels: string[] = [];
    const askLabels: string[] = [];
    const denyLabels: string[] = [];

    AI_PERMISSION_ITEMS.forEach((item) => {
      const level = view.permissions[item.id] || 'DENY';
      const capReady = item.requiredCapabilityId
        ? view.systemCapabilities[item.requiredCapabilityId] === 'GRANTED' ||
          view.systemCapabilities[item.requiredCapabilityId] === 'TEMPORARY'
        : true;
      const capHint = item.requiredCapabilityId && !capReady ? '(系统能力未授权)' : '';
      if (!sceneAllows(view.currentSceneRules,item.id)) {
        denyLabels.push(item.id==='app_time_limit' ? '直接锁定应用（只能由场景计时触发）' : item.name+'（场景限制）');
      } else if (level === 'ALLOW' && capReady) {
        allowLabels.push(`${item.name}`);
      } else if (level === 'ASK') {
        askLabels.push(`${item.name}${capHint}`);
      } else {
        denyLabels.push(`${item.name}${level === 'ALLOW' && !capReady ? '(你被设为允许但系统未就绪)' : ''}`);
      }
    });

    const recentChangesLines = view.recentPermissionChanges.slice(0, 5).map((ev) => {
      const t = new Date(ev.timestamp).toLocaleString();
      return `- [${t}] 「${ev.permissionName}」: ${ev.oldValue} → ${ev.newValue}`;
    });

    return [
      `【🔐 角色自身手机权限认知（仅限 ${config.aiName} 本人，严禁窥探或提及他人权限）】:`,
      `- 全局暂停状态（今天别打扰我）：${view.doNotDisturbActive ? '已开启（所有 AI 系统能力、工具调用、看屏、跳转、通知、监测与后台行为均已统一暂停，仅允许普通聊天纯文字回复，今日 24:00 自动恢复）' : '未开启'}`,
      `- 当前场景模式：${view.currentSceneRules.allowSense ? view.currentSceneRules.sceneName : '未开放感知'}`,
      `- 你当前【已授权可用】的权限：${allowLabels.length > 0 ? allowLabels.join('、') : '无'}`,
      `- 你当前【每次需询问用户】的权限：${askLabels.length > 0 ? askLabels.join('、') : '无'}`,
      `- 你当前【被禁止或系统未就绪】的权限：${denyLabels.length > 0 ? denyLabels.join('、') : '无'}`,
      recentChangesLines.length > 0
        ? `- 用户近期对你进行的权限调整记录：\n${recentChangesLines.join('\n')}`
        : `- 近期权限调整记录：暂无新变更`,
      `【权限遵守铁律】：你只能知道自己的权限。若某项权限被禁止、处于暂停状态或系统未授权，你不得假装自己已经看到或执行了它，只能在话题合适时自然表达理解或礼貌询问，绝不可尝试绕过。`,
    ].join('\n');
  }

  // ==========================================
  // Scene Rules Management
  // ==========================================

  public getAllSceneRules(): Record<SceneId, SceneRuleConfig> {
    return { ...this.sceneRules };
  }

  public getSceneRule(sceneId: SceneId): SceneRuleConfig {
    return effective(this.sceneRules[sceneId] || DEFAULT_SCENE_RULES.general_app);
  }

  public resolveScene(pkg: string): SceneId {
    this.currentScene = assignedScene(pkg, this.sceneRules);
    return this.currentScene;
  }

  public assignPackage(pkg: string, id?: SceneId) {
    for (const rule of Object.values(this.sceneRules)) {
      const packages = (rule.packages || []).filter(p => p !== pkg);
      if (rule.sceneId === id) packages.push(pkg);
      this.sceneRules[rule.sceneId] = { ...rule, packages };
    }
    this.persist();
    this.notify();
  }

  public updateSceneRule(sceneId: SceneId, updates: Partial<SceneRuleConfig>): void {
    const current = this.sceneRules[sceneId] || DEFAULT_SCENE_RULES[sceneId];
    this.sceneRules[sceneId] = {
      ...current,
      ...updates,
    };
    this.persist();
    this.notify();
  }

  public getCurrentScene(): SceneId {
    return this.currentScene;
  }

  public setCurrentScene(sceneId: SceneId): void {
    if (this.sceneRules[sceneId]) {
      this.currentScene = sceneId;
      this.persist();
      this.notify();
    }
  }

  // ==========================================
  // "今天别打扰我" (Unified AI Capability Master Pause Switch)
  // ==========================================

  public isDoNotDisturbToday(): boolean {
    const paused = aiCapabilityGuard.isPaused();
    this.doNotDisturbToday = paused;
    this.dndDate = aiCapabilityGuard.getPausedDateLocal() || getLocalDateStr();
    return paused;
  }

  public setDoNotDisturbToday(enabled: boolean): void {
    const todayStr = getLocalDateStr();
    this.doNotDisturbToday = enabled;
    this.dndDate = todayStr;
    void aiCapabilityGuard.setPaused(enabled);
    this.persist();
    this.notify();

    activityLogger.log({
      aiId: 'system',
      aiName: '系统主控',
      eventType: 'ACTION_REQUEST',
      requestedAction: enabled ? '开启【今天别打扰我】AI 能力总暂停开关' : '关闭【今天别打扰我】，恢复原有 AI 权限配置',
      trigger: '用户在 AI权限 控制中心操作',
      permissionResult: 'PASSED',
      executionResult: 'SUCCESS',
      metadata: { enabled, date: todayStr },
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_lock_sync_requested'));
    }
  }

  // ==========================================
  // Screen View Autonomous Policy, Cooldown & Logs
  // ==========================================

  public getScreenViewPolicy(): ScreenViewPolicy {
    return {
      globalAutonomousEnabled: this.screenViewPolicy.globalAutonomousEnabled,
      cooldownSeconds: this.screenViewPolicy.cooldownSeconds,
      perAiLastCaptureAt: { ...this.screenViewPolicy.perAiLastCaptureAt },
    };
  }

  public updateScreenViewPolicy(updates: {
    globalAutonomousEnabled?: boolean;
    cooldownSeconds?: number;
  }): void {
    if (typeof updates.globalAutonomousEnabled === 'boolean') {
      this.screenViewPolicy.globalAutonomousEnabled = updates.globalAutonomousEnabled;
    }
    if (typeof updates.cooldownSeconds === 'number' && !Number.isNaN(updates.cooldownSeconds)) {
      this.screenViewPolicy.cooldownSeconds = Math.max(5, Math.min(600, Math.round(updates.cooldownSeconds)));
    }
    this.persist();
    this.notify();
    void this.syncScreenViewStateToNative();
  }

  public getScreenViewCooldownRemainingSeconds(aiId: string): number {
    if (!aiId) return 0;
    const lastAt = this.screenViewPolicy.perAiLastCaptureAt?.[aiId] || 0;
    if (!lastAt) return 0;
    const cooldownMs = Math.max(5, this.screenViewPolicy.cooldownSeconds || 30) * 1000;
    const remainingMs = lastAt + cooldownMs - Date.now();
    return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
  }

  public recordScreenViewCaptureTimestamp(aiId: string, timestamp = Date.now()): void {
    if (!aiId) return;
    this.screenViewPolicy.perAiLastCaptureAt = {
      ...(this.screenViewPolicy.perAiLastCaptureAt || {}),
      [aiId]: timestamp,
    };
    this.persist();
    this.notify();
  }

  public getScreenViewAccessLogs(): ScreenViewAccessLog[] {
    return [...this.screenViewLogs];
  }

  public addScreenViewAccessLog(
    entry: Omit<ScreenViewAccessLog, 'id' | 'timestamp' | 'tempDataReleased'> & {
      id?: string;
      timestamp?: number;
    }
  ): ScreenViewAccessLog {
    const ts = entry.timestamp || Date.now();
    const cleanError = entry.errorMessage ? String(entry.errorMessage).slice(0, 200) : undefined;
    const record: ScreenViewAccessLog = {
      id: entry.id || `svlog_${ts}_${Math.random().toString(36).slice(2, 6)}`,
      aiId: entry.aiId,
      aiName: entry.aiName,
      timestamp: ts,
      reason: String(entry.reason || '').slice(0, 120),
      intent: entry.intent ? String(entry.intent).slice(0, 80) : undefined,
      permission: entry.permission,
      noticeShown: Boolean(entry.noticeShown),
      noticeChannel: entry.noticeChannel,
      noticeChannelId: entry.noticeChannelId,
      captureMethod: entry.captureMethod,
      captureSource: entry.captureSource,
      triggerType: entry.triggerType,
      callSite: entry.callSite,
      isAutonomous: entry.isAutonomous,
      buildVersion: entry.buildVersion,
      commitSha: entry.commitSha,
      success: Boolean(entry.success),
      errorCode: entry.errorCode,
      errorMessage: cleanError,
      failureReason: entry.failureReason ? String(entry.failureReason).slice(0, 200) : cleanError,
      latencyMs: entry.latencyMs,
      tempDataReleased: true,
      source: entry.source,
    };
    if (this.screenViewLogs.some((l) => l.id === record.id)) {
      return record;
    }
    this.screenViewLogs = [record, ...this.screenViewLogs].slice(0, 120);
    this.persist();
    this.notify();
    return record;
  }

  public importNativeScreenViewLogs(nativeLogs: NativeScreenViewLogEntry[]): number {
    if (!Array.isArray(nativeLogs) || nativeLogs.length === 0) return 0;
    let added = 0;
    for (const raw of nativeLogs) {
      if (!raw || !raw.id || !raw.aiId) continue;
      if (this.screenViewLogs.some((l) => l.id === raw.id)) continue;
      this.addScreenViewAccessLog({
        id: String(raw.id),
        aiId: String(raw.aiId),
        aiName: String(raw.aiName || raw.aiId),
        timestamp: Number(raw.timestamp || Date.now()),
        reason: String(raw.reason || '后台主动查看屏幕'),
        intent: raw.intent ? String(raw.intent) : undefined,
        permission: String(raw.permission || 'ALLOW'),
        noticeShown: Boolean(raw.noticeShown),
        noticeChannel: raw.noticeChannel,
        noticeChannelId: raw.noticeChannelId,
        captureMethod: raw.captureMethod,
        captureSource: raw.captureSource || raw.source,
        triggerType: raw.triggerType,
        callSite: raw.callSite,
        isAutonomous: typeof raw.isAutonomous === 'boolean' ? raw.isAutonomous : undefined,
        buildVersion: raw.buildVersion,
        commitSha: raw.commitSha,
        success: Boolean(raw.success),
        errorCode: raw.errorCode,
        errorMessage: raw.errorMessage,
        failureReason: raw.failureReason || raw.errorMessage,
        latencyMs: typeof raw.latencyMs === 'number' ? raw.latencyMs : undefined,
        source: raw.source || 'native_background',
      });
      if (raw.success && raw.timestamp) {
        const existingLast = this.screenViewPolicy.perAiLastCaptureAt[raw.aiId] || 0;
        if (raw.timestamp > existingLast) {
          this.screenViewPolicy.perAiLastCaptureAt[raw.aiId] = raw.timestamp;
        }
      }
      added++;
    }
    if (added > 0) {
      this.persist();
      this.notify();
    }
    return added;
  }

  public clearScreenViewAccessLogsByUser(): void {
    this.screenViewLogs = [];
    this.persist();
    this.notify();
  }

  public async syncScreenViewStateToNative(): Promise<void> {
    try {
      this.syncWithExistingCharacters();
      const aiPermissions: Record<string, string> = {};
      Object.values(this.aiConfigs).forEach((cfg) => {
        if (cfg?.aiId) {
          aiPermissions[cfg.aiId] = cfg.permissions?.screen_view || 'DENY';
        }
      });

      const aiAvatars: Record<string, string> = {};
      try {
        const chars = loadCharacters();
        chars.forEach((c) => {
          const thumb = c.notificationAvatar || (c.avatar && c.avatar.length < 32000 ? c.avatar : '');
          if (thumb) {
            aiAvatars[c.id] = thumb;
          }
        });
      } catch {
        // ignore avatar read failure
      }

      const env = (import.meta as any)?.env || {};
      const verName = String(env.VITE_APP_VERSION_NAME || '1.1.1');
      const verCode = String(env.VITE_APP_VERSION_CODE || '3');
      const buildVersion = `${verName} (${verCode})`;
      const commitSha = String(env.VITE_GIT_COMMIT_SHA || 'local-workspace');

      await androidPermissionBridgeClient.syncScreenViewState({
        globalAutonomousEnabled: this.screenViewPolicy.globalAutonomousEnabled,
        cooldownSeconds: this.screenViewPolicy.cooldownSeconds,
        aiPermissions,
        aiAvatars,
        buildVersion,
        commitSha,
      });
    } catch {
      // non-fatal outside Android
    }
  }
}

export const permissionManager = PermissionManager.getInstance();
