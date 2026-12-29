/**
 * AndroidPermissionBridgeClient
 *
 * Typesafe TypeScript client communicating with the native Android Capacitor plugin:
 * com.aistudio.aiphone.plugins.AndroidPermissionBridge
 *
 * Provides real-time detection, runtime permission requests, and deep-link
 * navigation into exact Android system setting pages.
 */

import { registerPlugin, Capacitor, WebPlugin, PluginListenerHandle } from '@capacitor/core';
import { CapabilityStatus, SystemCapabilityId } from './types';
import { AppUsageListResult } from '../../types';
import {
  aiCapabilityGuard,
  AiPauseStateSnapshot,
  NativePauseStatePayload,
} from './AiCapabilityGuard';

export type BridgeCallerRole = 'ai' | 'user_ui' | 'user_settings' | 'user_diagnostic';

export interface AndroidNativeInfo {
  isNativeAndroid: boolean;
  sdkVersion: number;
  model: string;
  manufacturer: string;
  packageName: string;
}

export interface ScreenUsageStatsResult {
  hasPermission: boolean;
  totalScreenTimeMinutes: number;
  screenTimeAvailable?: boolean;
  dataStatus?: 'ok' | 'incomplete' | 'unavailable' | 'permission_denied';
  activePackageName?: string;
  activeContinuousMs?: number;
  appUsageTimeMinutes: number;
  continuousUsageMinutes: number;
  minutes: number;
  computedAtMs?: number;
}

export interface ShowAiMessageNotificationOptions {
  aiId: string;
  title: string;
  body: string;
  avatar?: string;
  notificationId: number;
  timestamp?: number;
  groupKey?: string;
}

export interface NativeNotificationResult {
  success: boolean;
  code: string;
  message?: string;
  notificationId?: number;
}

export interface NotificationDiagnostics {
  isNativeAndroid: boolean;
  sdkVersion: number;
  postNotificationsGranted: boolean;
  notificationsEnabled: boolean;
  channelId: string;
  channelExists: boolean;
  channelImportance: number;
}

export interface PendingNotificationAction {
  hasPendingAction: boolean;
  aiId: string;
}

export type LauncherPresetId = 'default' | 'xiaoshouji' | 'cloud_milk' | 'starlight' | 'minimal';

export interface LauncherAppearanceStatus {
  isNativeAndroid: boolean;
  activePresetId: LauncherPresetId | string;
  pendingPresetId?: string;
  switchInProgress?: boolean;
  supportsPinShortcut: boolean;
  availablePresets: string[];
}

export interface SetLauncherPresetResult {
  success: boolean;
  message?: string;
  activePresetId?: string;
  pendingPresetId?: string;
  alreadyActive?: boolean;
  restarting?: boolean;
}

export interface CreateCustomShortcutResult {
  success: boolean;
  supported?: boolean;
  message?: string;
  shortcutId?: string;
}

export interface SystemBarAppearanceOptions {
  statusBarBackground: string;
  statusBarIconStyle: 'light' | 'dark';
  navigationBarBackground: string;
  navigationBarIconStyle: 'light' | 'dark';
}

export interface BatteryStatusResult {
  available: boolean;
  level: number;
  isCharging: boolean;
  pluggedType: 'ac' | 'usb' | 'wireless' | 'none' | 'other' | 'unknown';
  isPowerSaveMode: boolean;
  temperatureC?: number;
  isRealAndroid: boolean;
  source: string;
  timestamp: number;
  unavailableReason?: string;
}

export interface ForegroundAppStatusResult {
  available: boolean;
  isRealAndroid: boolean;
  hasUsagePermission?: boolean;
  accessibilityRunning?: boolean;
  packageName?: string;
  appName?: string;
  iconDataUrl?: string;
  continuousUsageSeconds?: number;
  continuousUsageMinutes?: number;
  continuousMs?: number;
  todayTotalMs?: number;
  todayTotalMinutes?: number;
  todayScreenTimeMinutes?: number;
  screenTimeAvailable?: boolean;
  dataStatus?: 'ok' | 'incomplete' | 'unavailable' | 'permission_denied';
  activePackageName?: string;
  activeContinuousMs?: number;
  sessionState?: 'active' | 'paused' | 'idle' | 'unknown';
  pauseRemainingSeconds?: number;
  computedAtMs?: number;
  lastSwitchAt?: number;
  source?: string;
  timestamp: number;
  unavailableReason?: string;
  message?: string;
}

export interface InstalledAppInfo {
  packageName: string;
  appName: string;
  iconDataUrl?: string;
}

export interface InstalledAppsListResult {
  success: boolean;
  apps: InstalledAppInfo[];
  message?: string;
}

export interface AndroidPermissionBridgePlugin {
  requestSceneUnlock(options: {aiId: string; request: string}): Promise<{success: boolean; message?: string}>;
  setAiPermissionsPaused(options: {
    paused: boolean;
    reason?: string;
  }): Promise<NativePauseStatePayload & { success?: boolean }>;
  getAiPermissionsPausedState(): Promise<NativePauseStatePayload & { success?: boolean }>;
  acknowledgeAiPauseSync(): Promise<{ success: boolean; message?: string }>;
  getEnvironmentInfo(): Promise<AndroidNativeInfo>;
  checkAllPermissions(): Promise<Record<string, CapabilityStatus>>;
  requestPermission(options: { id: string }): Promise<{ success: boolean; message?: string }>;
  openSystemSettings(options: { target: string }): Promise<{ success: boolean; message?: string }>;
  getBatteryStatus(options?: { caller?: BridgeCallerRole }): Promise<BatteryStatusResult>;
  getForegroundAppStatus(options?: { caller?: BridgeCallerRole }): Promise<ForegroundAppStatusResult>;
  getInstalledLaunchableApps(options?: {lockTestOnly?: boolean}): Promise<InstalledAppsListResult>;
  getScreenUsageMinutes(options?: { caller?: BridgeCallerRole }): Promise<ScreenUsageStatsResult>;
  getAppUsageList(options?: { caller?: BridgeCallerRole }): Promise<AppUsageListResult>;
  showAiMessageNotification(options: ShowAiMessageNotificationOptions): Promise<NativeNotificationResult>;
  consumePendingNotificationAction(): Promise<PendingNotificationAction>;
  getNotificationDiagnostics(): Promise<NotificationDiagnostics>;
  getLauncherAppearanceStatus(): Promise<LauncherAppearanceStatus>;
  setLauncherPreset(options: { presetId: LauncherPresetId | string }): Promise<SetLauncherPresetResult>;
  resetLauncherDefault(): Promise<SetLauncherPresetResult>;
  createCustomShortcut(options: {
    label: string;
    iconDataUrl?: string;
    shortcutId?: string;
  }): Promise<CreateCustomShortcutResult>;
  setSystemBarAppearance(options: SystemBarAppearanceOptions): Promise<{ success: boolean }>;
  takeGroupPhotoWithCamera(): Promise<GroupPhotoPickResult>;
  pickGroupPhotoFromGallery(): Promise<GroupPhotoPickResult>;
  captureScreenWithAccessibility(options?: {
    aiId?: string;
    retractNotice?: boolean;
    caller?: BridgeCallerRole;
  }): Promise<AccessibilityCaptureResult>;
  showScreenViewNotice(options: {
    aiId: string;
    aiName: string;
    avatarDataUrl?: string;
    durationMs?: number;
  }): Promise<ScreenViewNoticeResult>;
  cancelScreenViewNotice(options: { aiId: string }): Promise<{ success: boolean; message?: string }>;
  requestBackgroundScreenAsk(options: {
    aiId: string;
    aiName: string;
    reason: string;
  }): Promise<BackgroundScreenAskResult>;
  syncVisionApiConfig(options: {
    provider: string;
    apiProtocol?: string;
    baseUrl?: string;
    apiKey: string;
    model: string;
    customHeadersJson?: string;
    timeoutMs?: number;
  }): Promise<{ success: boolean; configured?: boolean; message?: string }>;
  clearVisionApiConfig(): Promise<{ success: boolean; configured?: boolean; message?: string }>;
  syncScreenViewState(options: {
    globalAutonomousEnabled: boolean;
    cooldownSeconds: number;
    aiPermissionsJson: string;
    aiAvatarsJson?: string;
    buildVersion?: string;
    commitSha?: string;
  }): Promise<{ success: boolean; message?: string }>;
  consumeNativeScreenViewLogs(): Promise<{ logs: NativeScreenViewLogEntry[] }>;
  getScreenViewDiagnostics(): Promise<NativeScreenViewDiagnostics>;
  captureScreenOnce(options: {
    manualUserConfirmation: true;
    triggerSource: 'manual_diagnostic_button';
    caller?: BridgeCallerRole;
  }): Promise<ScreenCaptureOnceResult>;
  openInstalledApp(options: {
    packageNameOrName: string;
    caller?: BridgeCallerRole;
  }): Promise<OpenInstalledAppResult>;
  goToAndroidHomeScreen(options?: { caller?: BridgeCallerRole }): Promise<{ success: boolean; method?: string; message?: string }>;
  scheduleNativeAlarm(options: NativeAlarmSchedulePayload & { caller?: BridgeCallerRole }): Promise<NativeAlarmScheduleResult>;
  cancelNativeAlarm(options: { alarmId: string }): Promise<{ success: boolean; message?: string }>;
  getNativeAlarmDiagnostics(): Promise<NativeAlarmDiagnostics>;
  consumeFiredNativeAlarms(): Promise<{ events: NativeFiredAlarmEvent[] }>;
  syncAppLockState(options: { configJson: string }): Promise<{
    success: boolean;
    activeCount?: number;
    message?: string;
  }>;
  showVisualTestAppLock(options: NativeAppLockPayload): Promise<{
    success: boolean;
    showing?: boolean;
    message?: string;
  }>;
  simulateNativeAppLimitThreshold(options: {
    aiId?: string;
    aiName?: string;
    preferredPackage?: string;
    preferredAppName?: string;
  }): Promise<SimulateAppLimitResult>;
  respondToNativeAppLockAsk(options: {
    askId: string;
    decision: 'ALLOW' | 'DENY';
  }): Promise<{ success: boolean; message?: string }>;
  getNativeAppLockStatus(): Promise<NativeAppLockDiagnostics>;
  getEmergencyPasscodeStatus(): Promise<{
    enabled: boolean;
    length: number;
    updatedAt: number;
    isNativeAndroid: boolean;
    deviceCredentialAvailable: boolean;
  }>;
  setEmergencyPasscode(options: { pin: string }): Promise<{ success: boolean; matched?: boolean; message: string }>;
  verifyEmergencyPasscode(options: { pin: string }): Promise<{ success: boolean; matched: boolean; message: string }>;
  changeEmergencyPasscode(options: { oldPin: string; newPin: string }): Promise<{ success: boolean; matched?: boolean; message: string }>;
  disableEmergencyPasscode(options: { oldPin: string }): Promise<{ success: boolean; matched?: boolean; message: string }>;
  resetEmergencyPasscodeWithDeviceCredential(): Promise<{ success: boolean; cancelled?: boolean; message: string }>;
  vibrateDevice(options: { durationMs: number; caller?: BridgeCallerRole }): Promise<{ success: boolean; message?: string }>;
  addListener(
    eventName: 'appLimitAskRequest',
    listenerFunc: (payload: AppLimitAskEventPayload) => void
  ): Promise<PluginListenerHandle>;
}

export interface NativeAppLockPayload {
  lockId: string;
  targetPackage: string;
  targetAppName: string;
  aiId: string;
  aiName: string;
  aiAvatar?: string;
  reason: string;
  lockStartTime: number;
  lockEndTime: number;
  introPlayed?: boolean;
  earlyUnlockAllowed?: boolean;
  visualTestMode?: 'lock' | 'unlock';
}

export interface NativeAppLimitLogEntry {
  timestamp: number;
  state: string;
  packageName: string;
  appName: string;
  event: string;
  detail: string;
  errorCode?: string;
}

export interface SimulateAppLimitResult {
  success: boolean;
  errorCode?: string;
  targetPackage?: string;
  targetAppName?: string;
  graceSeconds?: number;
  message?: string;
}

export interface AppLimitAskEventPayload {
  askId: string;
  aiId: string;
  aiName: string;
  targetPackage: string;
  targetAppName: string;
  thresholdMinutes: number;
  lockDurationMinutes: number;
  timeoutMs?: number;
}

export interface NativeAppLockDiagnostics {
  isNativeAndroid: boolean;
  accessibilityRunning: boolean;
  currentLockedPackage?: string;
  activeCount: number;
  monitorState?: string;
  foregroundPackage?: string;
  foregroundAppName?: string;
  foregroundInMonitoredPackages?: boolean;
  currentMonitoredPackage?: string;
  currentMonitoredAppName?: string;
  continuousStartAt?: number;
  continuousElapsedSeconds?: number;
  thresholdMinutes?: number;
  graceSeconds?: number;
  lockDurationMinutes?: number;
  monitoredPackagesCount?: number;
  pendingGracePackage?: string;
  pendingGraceEndsAt?: number;
  lastWarningAt?: number;
  lastLockAt?: number;
  lastFailureReason?: string;
  lastEventDetail?: string;
  logs?: NativeAppLimitLogEntry[];
}

export interface NativeAlarmSchedulePayload {
  id: string;
  aiId: string;
  aiName: string;
  title: string;
  message: string;
  triggerAtMs: number;
  repeatDaily: boolean;
  actionType: string;
  payloadJson?: string;
  enabled: boolean;
}

export interface NativeAlarmScheduleResult {
  success: boolean;
  exactAlarmGranted?: boolean;
  degraded?: boolean;
  message?: string;
}

export interface NativeAlarmDiagnostics {
  isNativeAndroid: boolean;
  exactAlarmGranted: boolean;
  sdkVersion: number;
  activeCount: number;
}

export interface NativeFiredAlarmEvent {
  alarmId: string;
  aiId: string;
  aiName: string;
  title: string;
  message: string;
  actionType: string;
  payloadJson?: string;
  firedAt: number;
  blockedByDnd?: boolean;
}

export interface OpenInstalledAppResult {
  success: boolean;
  found?: boolean;
  packageName?: string;
  appName?: string;
  message?: string;
}

export type ScreenViewErrorCode =
  | 'ACCESSIBILITY_DISABLED'
  | 'SCREENSHOT_BUSY'
  | 'SCREEN_OFF'
  | 'DEVICE_LOCKED'
  | 'SECURE_WINDOW'
  | 'SCREENSHOT_TIMEOUT'
  | 'CAPTURE_FAILED'
  | 'RECOGNITION_FAILED'
  | 'NOTICE_PERMISSION_DENIED'
  | 'SCREEN_VIEW_NOTICE_UNAVAILABLE'
  | 'CAPTURE_SOURCE_FORBIDDEN'
  | 'UNMONITORED_APP'
  | 'SERVICE_UNAVAILABLE'
  | 'UNSUPPORTED_ANDROID_VERSION'
  | 'PERMISSION_DENIED'
  | 'PERMISSION_ASK_PENDING'
  | 'DND_ACTIVE'
  | 'PAUSED_BY_USER'
  | 'COOLDOWN_ACTIVE'
  | 'AUTONOMOUS_DISABLED';

export interface AccessibilityCaptureResult {
  success: boolean;
  isWebPreview?: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  source?: string;
  captureMethod?: string;
  foregroundPackage?: string;
  foregroundInMonitoredPackages?: boolean;
  isAppForeground?: boolean;
  buildVersion?: string;
  commitSha?: string;
  errorCode?: ScreenViewErrorCode | string;
  message?: string;
}

export interface ScreenViewNoticeResult {
  shown: boolean;
  noticeChannel: 'NOTIFICATION' | 'NONE';
  noticeChannelId?: string;
  noticeText: string;
  errorCode?: ScreenViewErrorCode | string;
  message?: string;
}

export interface BackgroundScreenAskResult {
  allowed: boolean;
  decision: 'ALLOW' | 'DENY' | 'TIMEOUT';
  errorCode?: ScreenViewErrorCode | string;
  message?: string;
}

export interface NativeScreenViewLogEntry {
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
  tempDataReleased?: boolean;
  source?: string;
}

export interface NativeScreenViewDiagnostics {
  isNativeAndroid: boolean;
  sdkVersion: number;
  sdkSupported: boolean;
  accessibilityEnabled: boolean;
  accessibilityServiceRunning: boolean;
  notificationsAvailable: boolean;
  noticeChannelEnabled: boolean;
  noticeChannelHighOrAbove?: boolean;
  noticeChannelId?: string;
  visionApiConfigured: boolean;
  globalAutonomousEnabled: boolean;
  cooldownSeconds: number;
  appInForeground: boolean;
  deviceScreenInteractive: boolean;
  deviceLocked: boolean;
  foregroundPackage: string;
  monitoredPackagesCount?: number;
  foregroundInMonitoredPackages?: boolean;
  buildVersion?: string;
  versionCode?: number;
  commitSha?: string;
  lastCaptureMeta?: {
    aiId?: string;
    aiName?: string;
    capturedAt?: number;
    success?: boolean;
    errorCode?: string;
    errorMessage?: string;
    scene?: string;
    noticeShown?: boolean;
    noticeChannel?: string;
    latencyMs?: number;
  };
}

export interface ScreenCaptureOnceResult {
  success: boolean;
  cancelled?: boolean;
  isWebPreview?: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  source?: string;
  errorCode?: ScreenViewErrorCode | string;
  message?: string;
}

export interface GroupPhotoPickResult {
  success: boolean;
  cancelled?: boolean;
  permissionDenied?: boolean;
  isWebPreview?: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  source?: string;
  message?: string;
}

export class AndroidPermissionBridgeWeb extends WebPlugin implements AndroidPermissionBridgePlugin {
  async setAiPermissionsPaused(options: {
    paused: boolean;
    reason?: string;
  }): Promise<NativePauseStatePayload & { success?: boolean }> {
    const snap = aiCapabilityGuard.getStateSnapshot();
    return {
      success: true,
      paused: Boolean(options.paused),
      pausedDateLocal: snap.pausedDateLocal,
      pausedAtMs: snap.pausedAtMs,
      autoResumeAtMs: snap.autoResumeAtMs,
      reason: options.reason || snap.reason,
      updatedAt: snap.updatedAt,
      pendingResumeSync: false,
      resumeCause: '',
    };
  }

  async getAiPermissionsPausedState(): Promise<NativePauseStatePayload & { success?: boolean }> {
    const snap = aiCapabilityGuard.getStateSnapshot();
    return {
      success: true,
      paused: snap.paused,
      pausedDateLocal: snap.pausedDateLocal,
      pausedAtMs: snap.pausedAtMs,
      autoResumeAtMs: snap.autoResumeAtMs,
      reason: snap.reason,
      updatedAt: snap.updatedAt,
      pendingResumeSync: false,
      resumeCause: '',
    };
  }

  async acknowledgeAiPauseSync(): Promise<{ success: boolean; message?: string }> {
    return { success: true, message: 'Web 预览环境已确认状态' };
  }

  async getEnvironmentInfo(): Promise<AndroidNativeInfo> {
    return {
      isNativeAndroid: false,
      sdkVersion: 0,
      model: 'Web Preview',
      manufacturer: 'Browser Environment',
      packageName: 'com.aistudio.aiphone',
    };
  }

  async checkAllPermissions(): Promise<Record<string, CapabilityStatus>> {
    return {};
  }

  async requestPermission(_options: { id: string }): Promise<{ success: boolean; message?: string }> {
    return {
      success: false,
      message: '当前运行于 Web Preview 浏览器环境，此能力需要安装 Android APK 后在手机系统设置中授权。',
    };
  }

  async openSystemSettings(_options: { target: string }): Promise<{ success: boolean; message?: string }> {
    return {
      success: false,
      message: '当前运行于 Web Preview 浏览器环境，无法直接唤起宿主设备系统设置。',
    };
  }

  async getBatteryStatus(): Promise<BatteryStatusResult> {
    return {
      available: false,
      level: 0,
      isCharging: false,
      pluggedType: 'unknown',
      isPowerSaveMode: false,
      isRealAndroid: false,
      source: 'web_preview',
      timestamp: Date.now(),
      unavailableReason: 'WEB_PREVIEW_UNAVAILABLE',
    };
  }

  async getForegroundAppStatus(): Promise<ForegroundAppStatusResult> {
    return {
      available: false,
      isRealAndroid: false,
      hasUsagePermission: false,
      accessibilityRunning: false,
      timestamp: Date.now(),
      unavailableReason: 'WEB_PREVIEW_UNAVAILABLE',
      message: '当前运行于 Web Preview 浏览器环境，无法读取 Android 宿主前台应用。',
    };
  }

  async getInstalledLaunchableApps(): Promise<InstalledAppsListResult> {
    return {
      success: false,
      apps: [],
      message: '当前运行于 Web Preview 浏览器环境，无法读取宿主机已安装应用列表。',
    };
  }

  async getScreenUsageMinutes(): Promise<ScreenUsageStatsResult> {
    return {
      hasPermission: false,
      totalScreenTimeMinutes: 0,
      appUsageTimeMinutes: 0,
      continuousUsageMinutes: 0,
      minutes: 0,
    };
  }

  async getAppUsageList(): Promise<AppUsageListResult> {
    return {
      hasPermission: false,
      apps: [],
      isSimulation: false,
    };
  }

  async showAiMessageNotification(
    options: ShowAiMessageNotificationOptions
  ): Promise<NativeNotificationResult> {
    return {
      success: false,
      code: 'NOT_NATIVE_ANDROID',
      message: '当前运行于 Web 预览环境，无法调用 Android 原生状态栏通知。',
      notificationId: options.notificationId,
    };
  }

  async consumePendingNotificationAction(): Promise<PendingNotificationAction> {
    return {
      hasPendingAction: false,
      aiId: '',
    };
  }

  async getNotificationDiagnostics(): Promise<NotificationDiagnostics> {
    const webPermGranted =
      typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
    return {
      isNativeAndroid: false,
      sdkVersion: 0,
      postNotificationsGranted: webPermGranted,
      notificationsEnabled: webPermGranted,
      channelId: 'ai_messages_v1',
      channelExists: false,
      channelImportance: 0,
    };
  }

  async getLauncherAppearanceStatus(): Promise<LauncherAppearanceStatus> {
    return {
      isNativeAndroid: false,
      activePresetId: 'default',
      supportsPinShortcut: false,
      availablePresets: ['default', 'xiaoshouji', 'cloud_milk', 'starlight', 'minimal'],
    };
  }

  async setLauncherPreset(_options: { presetId: LauncherPresetId | string }): Promise<SetLauncherPresetResult> {
    return {
      success: false,
      activePresetId: 'default',
      message: '真实桌面图标与名称切换仅能在 Android APK 中验证。',
    };
  }

  async resetLauncherDefault(): Promise<SetLauncherPresetResult> {
    return {
      success: false,
      activePresetId: 'default',
      message: '真实桌面图标与名称切换仅能在 Android APK 中验证。',
    };
  }

  async createCustomShortcut(_options: {
    label: string;
    iconDataUrl?: string;
    shortcutId?: string;
  }): Promise<CreateCustomShortcutResult> {
    return {
      success: false,
      supported: false,
      message: '创建系统桌面快捷方式仅能在 Android APK 中验证。',
    };
  }

  async setSystemBarAppearance(_options: SystemBarAppearanceOptions): Promise<{ success: boolean }> {
    return { success: false };
  }

  async takeGroupPhotoWithCamera(): Promise<GroupPhotoPickResult> {
    return {
      success: false,
      isWebPreview: true,
      message: '当前为 Web 预览环境，无法调用 Android 原生相机拍摄，请使用本地文件上传或真机 APK。',
    };
  }

  async pickGroupPhotoFromGallery(): Promise<GroupPhotoPickResult> {
    return {
      success: false,
      isWebPreview: true,
      message: '当前为 Web 预览环境，无法调用 Android 系统相册 Photo Picker，将改用浏览器本地文件选择。',
    };
  }

  async captureScreenWithAccessibility(_options?: {
    aiId?: string;
    retractNotice?: boolean;
  }): Promise<AccessibilityCaptureResult> {
    return {
      success: false,
      isWebPreview: true,
      source: 'web_preview',
      captureMethod: 'AccessibilityService.takeScreenshot()',
      errorCode: 'SERVICE_UNAVAILABLE',
      message: '当前运行于 Web 预览环境，无障碍单帧屏幕查看仅在 Android 11+ 真机 APK 中生效。',
    };
  }

  async showScreenViewNotice(_options: {
    aiId: string;
    aiName: string;
    avatarDataUrl?: string;
    durationMs?: number;
  }): Promise<ScreenViewNoticeResult> {
    return {
      shown: false,
      noticeChannel: 'NONE',
      noticeChannelId: 'ai_screen_view_notice_v2',
      noticeText: '',
      errorCode: 'NOTICE_PERMISSION_DENIED',
      message: '非 Android 真机环境无法发送真实系统通知提示（已禁用页内横幅兜底）。',
    };
  }

  async cancelScreenViewNotice(_options: { aiId: string }): Promise<{ success: boolean; message?: string }> {
    return { success: true };
  }

  async requestBackgroundScreenAsk(_options: {
    aiId: string;
    aiName: string;
    reason: string;
  }): Promise<BackgroundScreenAskResult> {
    return {
      allowed: false,
      decision: 'DENY',
      errorCode: 'SERVICE_UNAVAILABLE',
      message: 'Web 预览环境不支持 Android 后台通知询问交互',
    };
  }

  async syncVisionApiConfig(): Promise<{ success: boolean; configured?: boolean; message?: string }> {
    return { success: true, configured: false, message: 'Web 环境无需写入 Android 原生配置' };
  }

  async clearVisionApiConfig(): Promise<{ success: boolean; configured?: boolean; message?: string }> {
    return { success: true, configured: false };
  }

  async syncScreenViewState(): Promise<{ success: boolean; message?: string }> {
    return { success: true };
  }

  async consumeNativeScreenViewLogs(): Promise<{ logs: NativeScreenViewLogEntry[] }> {
    return { logs: [] };
  }

  async getScreenViewDiagnostics(): Promise<NativeScreenViewDiagnostics> {
    const webPermGranted =
      typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
    return {
      isNativeAndroid: false,
      sdkVersion: 0,
      sdkSupported: false,
      accessibilityEnabled: false,
      accessibilityServiceRunning: false,
      notificationsAvailable: webPermGranted,
      noticeChannelEnabled: false,
      noticeChannelHighOrAbove: false,
      noticeChannelId: 'ai_screen_view_notice_v2',
      visionApiConfigured: false,
      globalAutonomousEnabled: true,
      cooldownSeconds: 30,
      appInForeground: true,
      deviceScreenInteractive: true,
      deviceLocked: false,
      foregroundPackage: '',
      monitoredPackagesCount: 0,
      foregroundInMonitoredPackages: false,
    };
  }

  async captureScreenOnce(options?: {
    manualUserConfirmation?: boolean;
    triggerSource?: string;
  }): Promise<ScreenCaptureOnceResult> {
    if (options?.manualUserConfirmation !== true || options?.triggerSource !== 'manual_diagnostic_button') {
      return {
        success: false,
        cancelled: false,
        isWebPreview: true,
        errorCode: 'CAPTURE_SOURCE_FORBIDDEN',
        source: 'media_projection_blocked',
        message: 'AI 自主/后台链路严格禁止调用录屏或共享屏幕。',
      };
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof (navigator.mediaDevices as any).getDisplayMedia !== 'function'
    ) {
      return {
        success: false,
        isWebPreview: true,
        source: 'web_unsupported',
        message: '当前浏览器环境不支持单次屏幕分享捕获，请安装 Android APK 使用 MediaProjection。',
      };
    }

    let stream: MediaStream | null = null;
    try {
      stream = await (navigator.mediaDevices as any).getDisplayMedia({
        video: { frameRate: { ideal: 1, max: 5 } },
        audio: false,
      });
      if (!stream) {
        return {
          success: false,
          cancelled: true,
          isWebPreview: true,
          source: 'web_get_display_media',
          message: '未获取到屏幕流',
        };
      }

      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('屏幕流首帧加载超时')), 6000);
        video.onloadedmetadata = () => {
          video
            .play()
            .then(() => {
              clearTimeout(timer);
              resolve();
            })
            .catch((err) => {
              clearTimeout(timer);
              reject(err);
            });
        };
        video.onerror = () => {
          clearTimeout(timer);
          reject(new Error('无法读取屏幕视频帧'));
        };
      });

      // Wait 1 animation frame so compositor presents real pixels
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      const rawW = Math.max(1, video.videoWidth || 720);
      const rawH = Math.max(1, video.videoHeight || 1280);
      const maxDim = 1080;
      const scale = rawW > maxDim || rawH > maxDim ? Math.min(maxDim / rawW, maxDim / rawH) : 1;
      const outW = Math.max(1, Math.round(rawW * scale));
      const outH = Math.max(1, Math.round(rawH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return {
          success: false,
          isWebPreview: true,
          source: 'web_get_display_media',
          message: 'Canvas 上下文不可用，无法截取画面',
        };
      }
      ctx.drawImage(video, 0, 0, outW, outH);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
      video.srcObject = null;

      return {
        success: true,
        cancelled: false,
        isWebPreview: true,
        dataUrl,
        width: outW,
        height: outH,
        source: 'web_get_display_media',
        message: '已通过浏览器完成单帧捕获并立即关闭屏幕流',
      };
    } catch (e: any) {
      const isCancelled = e?.name === 'NotAllowedError' || e?.name === 'AbortError';
      return {
        success: false,
        cancelled: isCancelled,
        isWebPreview: true,
        source: 'web_get_display_media',
        message: isCancelled
          ? '用户取消或拒绝了浏览器单次屏幕分享授权'
          : e?.message || '浏览器单次屏幕捕获失败',
      };
    } finally {
      if (stream) {
        try {
          stream.getTracks().forEach((t) => t.stop());
        } catch {
          // ignore cleanup errors
        }
      }
    }
  }

  async openInstalledApp(options: { packageNameOrName: string }): Promise<OpenInstalledAppResult> {
    return {
      success: false,
      found: false,
      message: `当前为 Web 预览环境，无法在宿主设备拉起外部应用【${options.packageNameOrName}】，请安装 Android APK。`,
    };
  }

  async goToAndroidHomeScreen(): Promise<{ success: boolean; method?: string; message?: string }> {
    return {
      success: false,
      method: 'web_preview',
      message: '当前为 Web 预览环境，无法执行 Android 系统级返回主屏幕。',
    };
  }

  async scheduleNativeAlarm(_options: NativeAlarmSchedulePayload): Promise<NativeAlarmScheduleResult> {
    return {
      success: false,
      exactAlarmGranted: false,
      degraded: true,
      message: 'Web 预览环境不支持 Android AlarmManager 精确闹钟，已仅在应用运行期间使用网页定时器降级执行。',
    };
  }

  async cancelNativeAlarm(_options: { alarmId: string }): Promise<{ success: boolean; message?: string }> {
    return { success: true, message: 'Web 预览环境无需取消原生闹钟' };
  }

  async getNativeAlarmDiagnostics(): Promise<NativeAlarmDiagnostics> {
    return {
      isNativeAndroid: false,
      exactAlarmGranted: false,
      sdkVersion: 0,
      activeCount: 0,
    };
  }

  async consumeFiredNativeAlarms(): Promise<{ events: NativeFiredAlarmEvent[] }> {
    return { events: [] };
  }

  async syncAppLockState(_options: { configJson: string }) {
    return {
      success: false,
      activeCount: 0,
      message: 'Web 预览环境使用应用内锁定卡片预览，外部 App 覆盖需 Android APK。',
    };
  }

  async showVisualTestAppLock(_options: NativeAppLockPayload) {
    return {
      success: false,
      showing: false,
      message: 'Web 预览环境使用应用内全屏锁层。',
    };
  }

  async requestSceneUnlock() { return {success:false}; }
  async simulateNativeAppLimitThreshold(_options: {
    aiId?: string;
    aiName?: string;
    preferredPackage?: string;
    preferredAppName?: string;
  }): Promise<SimulateAppLimitResult> {
    return {
      success: false,
      errorCode: 'WEB_PREVIEW',
      message: 'Web 预览环境将使用前端模拟通道验证阈后提醒与锁定流程。',
    };
  }

  async respondToNativeAppLockAsk(_options: { askId: string; decision: 'ALLOW' | 'DENY' }) {
    return { success: true, message: 'Web 预览模式已处理' };
  }

  async getNativeAppLockStatus(): Promise<NativeAppLockDiagnostics> {
    return {
      isNativeAndroid: false,
      accessibilityRunning: false,
      activeCount: 0,
      monitorState: 'IDLE',
      logs: [],
    };
  }

  async getEmergencyPasscodeStatus() {
    return {
      enabled: false,
      length: 4,
      updatedAt: 0,
      isNativeAndroid: false,
      deviceCredentialAvailable: false,
    };
  }

  async setEmergencyPasscode() {
    return { success: false, message: 'Web 预览模式使用本地安全存储' };
  }

  async verifyEmergencyPasscode() {
    return { success: false, matched: false, message: 'Web 预览模式使用本地安全存储' };
  }

  async changeEmergencyPasscode() {
    return { success: false, message: 'Web 预览模式使用本地安全存储' };
  }

  async disableEmergencyPasscode() {
    return { success: false, message: 'Web 预览模式使用本地安全存储' };
  }

  async resetEmergencyPasscodeWithDeviceCredential() {
    return { success: false, cancelled: false, message: 'Web 预览环境不支持系统设备身份验证' };
  }

  async vibrateDevice(options: { durationMs: number }): Promise<{ success: boolean; message?: string }> {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      const success = navigator.vibrate(options.durationMs);
      return { success, message: success ? '浏览器振动测试已执行' : '浏览器拒绝振动请求' };
    }
    return { success: false, message: '当前环境不支持振动' };
  }
}

export const AndroidPermissionBridge = registerPlugin<AndroidPermissionBridgePlugin>('AndroidPermissionBridge', {
  web: () => new AndroidPermissionBridgeWeb(),
});

export class AndroidPermissionBridgeClient {
  private static instance: AndroidPermissionBridgeClient;
  private isNativeCache: boolean | null = null;
  private nativeInfo: AndroidNativeInfo | null = null;

  private constructor() {
    aiCapabilityGuard.registerLifecycleHooks({
      syncPauseToNative: async (paused: boolean, reason: string, _state: AiPauseStateSnapshot) => {
        if (!this.isNativeAndroid()) return;
        await AndroidPermissionBridge.setAiPermissionsPaused({ paused, reason });
      },
      fetchNativePauseState: async (): Promise<NativePauseStatePayload | null> => {
        if (!this.isNativeAndroid()) return null;
        return await AndroidPermissionBridge.getAiPermissionsPausedState();
      },
      acknowledgeNativePauseSync: async () => {
        if (!this.isNativeAndroid()) return;
        await AndroidPermissionBridge.acknowledgeAiPauseSync();
      },
    });
  }

  public static getInstance(): AndroidPermissionBridgeClient {
    if (!AndroidPermissionBridgeClient.instance) {
      AndroidPermissionBridgeClient.instance = new AndroidPermissionBridgeClient();
    }
    return AndroidPermissionBridgeClient.instance;
  }

  public async setAiPermissionsPaused(paused: boolean, reason?: string): Promise<NativePauseStatePayload | null> {
    if (!this.isNativeAndroid()) return null;
    try {
      return await AndroidPermissionBridge.setAiPermissionsPaused({ paused, reason });
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] setAiPermissionsPaused error:', e);
      return null;
    }
  }

  public async getAiPermissionsPausedState(): Promise<NativePauseStatePayload | null> {
    if (!this.isNativeAndroid()) return null;
    try {
      return await AndroidPermissionBridge.getAiPermissionsPausedState();
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] getAiPermissionsPausedState error:', e);
      return null;
    }
  }

  public async acknowledgeAiPauseSync(): Promise<void> {
    if (!this.isNativeAndroid()) return;
    try {
      await AndroidPermissionBridge.acknowledgeAiPauseSync();
    } catch {
      // ignore
    }
  }

  public isNativeAndroid(): boolean {
    if (this.isNativeCache !== null) {
      return this.isNativeCache;
    }
    if (typeof window === 'undefined') {
      return false;
    }

    // Must be running inside Capacitor's native container on an Android device
    const isCapacitorNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

    // Check if the native bridge is truly available and callable
    const hasNativeBridge = isCapacitorNative && Capacitor.isPluginAvailable('AndroidPermissionBridge');

    this.isNativeCache = Boolean(hasNativeBridge);
    return this.isNativeCache;
  }

  public async getEnvironmentInfo(): Promise<AndroidNativeInfo | null> {
    if (!this.isNativeAndroid()) return null;
    try {
      this.nativeInfo = await AndroidPermissionBridge.getEnvironmentInfo();
      return this.nativeInfo;
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] getEnvironmentInfo error:', e);
      return null;
    }
  }

  /**
   * Check real Android permissions directly through native OS APIs.
   * Returns null if running in standard Web browser.
   */
  public async checkAllPermissions(): Promise<Record<SystemCapabilityId, CapabilityStatus> | null> {
    if (!this.isNativeAndroid()) {
      return null;
    }

    try {
      const rawStatuses = await AndroidPermissionBridge.checkAllPermissions();
      const mapped: Partial<Record<SystemCapabilityId, CapabilityStatus>> = {};

      for (const [key, val] of Object.entries(rawStatuses)) {
        mapped[key as SystemCapabilityId] = val as CapabilityStatus;
      }

      return mapped as Record<SystemCapabilityId, CapabilityStatus>;
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] checkAllPermissions error:', e);
      return null;
    }
  }

  /**
   * Request a permission or jump directly into the exact Android system settings page.
   */
  public async requestPermission(id: SystemCapabilityId): Promise<{ success: boolean; message?: string }> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        message: '当前运行于 Web Preview 环境，此能力需要安装 Android APK 后在真机系统设置中授权。',
      };
    }

    try {
      return await AndroidPermissionBridge.requestPermission({ id });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] requestPermission error:', e);
      return {
        success: false,
        message: e?.message || '调起 Android 系统设置或授权失败',
      };
    }
  }

  /**
   * Directly open target system settings page
   */
  public async openSystemSettings(target: SystemCapabilityId | string): Promise<{ success: boolean; message?: string }> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        message: '当前运行于 Web Preview 环境，无法直接唤起宿主设备系统设置。',
      };
    }

    try {
      return await AndroidPermissionBridge.openSystemSettings({ target });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] openSystemSettings error:', e);
      return {
        success: false,
        message: e?.message || '打开系统设置失败',
      };
    }
  }

  /**
   * Show real Android system notification via AndroidPermissionBridge
   */
  public async showAiMessageNotification(
    options: ShowAiMessageNotificationOptions
  ): Promise<NativeNotificationResult> {
    const guard = aiCapabilityGuard.canExecute('system_notification');
    if (!guard.allowed) {
      return {
        success: false,
        code: 'PAUSED_BY_USER',
        message: guard.reason || '已开启「今天别打扰我」，AI 系统通知已暂停',
        notificationId: options.notificationId,
      };
    }

    if (!this.isNativeAndroid()) {
      return {
        success: false,
        code: 'NOT_NATIVE_ANDROID',
        message: '当前处于 Web 预览环境，未调用 Android 原生状态栏通知',
        notificationId: options.notificationId,
      };
    }

    try {
      return await AndroidPermissionBridge.showAiMessageNotification(options);
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] showAiMessageNotification error:', e);
      return {
        success: false,
        code: 'NOTIFICATION_BRIDGE_ERROR',
        message: e?.message || '调用 Android 原生通知桥失败',
        notificationId: options.notificationId,
      };
    }
  }

  /**
   * Consume any pending AI chat ID saved when user tapped a notification
   */
  public async consumePendingNotificationAction(): Promise<PendingNotificationAction> {
    if (!this.isNativeAndroid()) {
      return { hasPendingAction: false, aiId: '' };
    }

    try {
      return await AndroidPermissionBridge.consumePendingNotificationAction();
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] consumePendingNotificationAction error:', e);
      return { hasPendingAction: false, aiId: '' };
    }
  }

  /**
   * Read genuine Android notification channel and permission diagnostics
   */
  public async getNotificationDiagnostics(): Promise<NotificationDiagnostics> {
    if (!this.isNativeAndroid()) {
      const webPermGranted =
        typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
      return {
        isNativeAndroid: false,
        sdkVersion: 0,
        postNotificationsGranted: webPermGranted,
        notificationsEnabled: webPermGranted,
        channelId: 'ai_messages_v1',
        channelExists: false,
        channelImportance: 0,
      };
    }

    try {
      return await AndroidPermissionBridge.getNotificationDiagnostics();
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] getNotificationDiagnostics error:', e);
      return {
        isNativeAndroid: true,
        sdkVersion: 0,
        postNotificationsGranted: false,
        notificationsEnabled: false,
        channelId: 'ai_messages_v1',
        channelExists: false,
        channelImportance: 0,
      };
    }
  }

  public async getBatteryStatus(options?: { caller?: BridgeCallerRole }): Promise<BatteryStatusResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui' && caller !== 'user_settings') {
      const guard = aiCapabilityGuard.canExecute('battery_network');
      if (!guard.allowed) {
        return {
          available: false,
          level: 0,
          isCharging: false,
          pluggedType: 'unknown',
          isPowerSaveMode: false,
          isRealAndroid: this.isNativeAndroid(),
          source: 'paused_by_user',
          timestamp: Date.now(),
          unavailableReason: 'PAUSED_BY_USER',
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        available: false,
        level: 0,
        isCharging: false,
        pluggedType: 'unknown',
        isPowerSaveMode: false,
        isRealAndroid: false,
        source: 'web_preview',
        timestamp: Date.now(),
        unavailableReason: 'WEB_PREVIEW_UNAVAILABLE',
      };
    }

    try {
      return await AndroidPermissionBridge.getBatteryStatus({ caller });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] getBatteryStatus error:', e);
      return {
        available: false,
        level: 0,
        isCharging: false,
        pluggedType: 'unknown',
        isPowerSaveMode: false,
        isRealAndroid: true,
        source: 'android_battery_manager',
        timestamp: Date.now(),
        unavailableReason: e?.message || 'BATTERY_BRIDGE_ERROR',
      };
    }
  }

  public async getForegroundAppStatus(options?: { caller?: BridgeCallerRole }): Promise<ForegroundAppStatusResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui' && caller !== 'user_settings') {
      const guard = aiCapabilityGuard.canExecute('app_awareness');
      if (!guard.allowed) {
        return {
          available: false,
          isRealAndroid: this.isNativeAndroid(),
          hasUsagePermission: false,
          accessibilityRunning: false,
          timestamp: Date.now(),
          unavailableReason: 'PAUSED_BY_USER',
          message: guard.reason || '已开启「今天别打扰我」，前台应用感知已暂停',
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        available: false,
        isRealAndroid: false,
        hasUsagePermission: false,
        accessibilityRunning: false,
        timestamp: Date.now(),
        unavailableReason: 'WEB_PREVIEW_UNAVAILABLE',
        message: '当前运行于 Web Preview 环境，真实前台 App 读取仅在 Android APK 中生效。',
      };
    }

    try {
      return await AndroidPermissionBridge.getForegroundAppStatus({ caller });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] getForegroundAppStatus error:', e);
      return {
        available: false,
        isRealAndroid: true,
        timestamp: Date.now(),
        unavailableReason: e?.message || 'FOREGROUND_BRIDGE_ERROR',
        message: e?.message || '读取 Android 前台应用失败',
      };
    }
  }

  public async getInstalledLaunchableApps(lockTestOnly = false): Promise<InstalledAppsListResult> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        apps: [],
        message: '当前运行于 Web Preview 环境，无法读取手机已安装应用列表。',
      };
    }

    try {
      return await AndroidPermissionBridge.getInstalledLaunchableApps({lockTestOnly});
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] getInstalledLaunchableApps error:', e);
      return {
        success: false,
        apps: [],
        message: e?.message || '读取已安装应用列表失败',
      };
    }
  }

  /**
   * Query screen usage statistics from Android OS UsageStatsManager
   */
  public async getScreenUsageMinutes(options?: { caller?: BridgeCallerRole }): Promise<ScreenUsageStatsResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui' && caller !== 'user_settings') {
      const guard = aiCapabilityGuard.canExecute('app_awareness');
      if (!guard.allowed) {
        return {
          hasPermission: false,
          totalScreenTimeMinutes: 0,
          appUsageTimeMinutes: 0,
          continuousUsageMinutes: 0,
          minutes: 0,
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        hasPermission: false,
        totalScreenTimeMinutes: 0,
        appUsageTimeMinutes: 0,
        continuousUsageMinutes: 0,
        minutes: 0,
      };
    }

    try {
      return await AndroidPermissionBridge.getScreenUsageMinutes({ caller });
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] getScreenUsageMinutes error:', e);
      return {
        hasPermission: false,
        totalScreenTimeMinutes: 0,
        appUsageTimeMinutes: 0,
        continuousUsageMinutes: 0,
        minutes: 0,
      };
    }
  }

  public async getAppUsageList(options?: { caller?: BridgeCallerRole }): Promise<AppUsageListResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui' && caller !== 'user_settings') {
      const guard = aiCapabilityGuard.canExecute('app_awareness');
      if (!guard.allowed) {
        return {
          hasPermission: false,
          apps: [],
          isSimulation: false,
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        hasPermission: false,
        apps: [],
        isSimulation: false,
      };
    }

    try {
      return await AndroidPermissionBridge.getAppUsageList({ caller });
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] getAppUsageList error:', e);
      return {
        hasPermission: false,
        apps: [],
        isSimulation: false,
      };
    }
  }

  public async getLauncherAppearanceStatus(): Promise<LauncherAppearanceStatus> {
    if (!this.isNativeAndroid()) {
      return {
        isNativeAndroid: false,
        activePresetId: 'default',
        supportsPinShortcut: false,
        availablePresets: ['default', 'xiaoshouji', 'cloud_milk', 'starlight', 'minimal'],
      };
    }

    try {
      return await AndroidPermissionBridge.getLauncherAppearanceStatus();
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] getLauncherAppearanceStatus error:', e);
      return {
        isNativeAndroid: true,
        activePresetId: 'default',
        supportsPinShortcut: false,
        availablePresets: ['default', 'xiaoshouji', 'cloud_milk', 'starlight', 'minimal'],
      };
    }
  }

  public async setLauncherPreset(presetId: LauncherPresetId | string): Promise<SetLauncherPresetResult> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        activePresetId: 'default',
        message: '真实桌面图标与名称切换仅能在 Android APK 中验证。',
      };
    }

    try {
      return await AndroidPermissionBridge.setLauncherPreset({ presetId });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] setLauncherPreset error:', e);
      return {
        success: false,
        message: e?.message || '切换桌面图标预设失败',
      };
    }
  }

  public async resetLauncherDefault(): Promise<SetLauncherPresetResult> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        activePresetId: 'default',
        message: '真实桌面图标与名称切换仅能在 Android APK 中验证。',
      };
    }

    try {
      return await AndroidPermissionBridge.resetLauncherDefault();
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] resetLauncherDefault error:', e);
      return {
        success: false,
        message: e?.message || '恢复默认桌面图标失败',
      };
    }
  }

  public async createCustomShortcut(options: {
    label: string;
    iconDataUrl?: string;
    shortcutId?: string;
  }): Promise<CreateCustomShortcutResult> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        supported: false,
        message: '创建系统桌面快捷方式仅能在 Android APK 中验证。',
      };
    }

    try {
      return await AndroidPermissionBridge.createCustomShortcut(options);
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] createCustomShortcut error:', e);
      return {
        success: false,
        supported: false,
        message: e?.message || '创建系统桌面快捷方式失败',
      };
    }
  }

  public async setSystemBarAppearance(options: SystemBarAppearanceOptions): Promise<void> {
    if (!this.isNativeAndroid()) {
      return;
    }

    try {
      await AndroidPermissionBridge.setSystemBarAppearance(options);
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] setSystemBarAppearance error:', e);
    }
  }

  public async takeGroupPhotoWithCamera(): Promise<GroupPhotoPickResult> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        isWebPreview: true,
        message: '真实相机拍摄仅能在 Android APK 中调用。',
      };
    }

    try {
      return await AndroidPermissionBridge.takeGroupPhotoWithCamera();
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] takeGroupPhotoWithCamera error:', e);
      return {
        success: false,
        message: e?.message || '调起 Android 相机失败',
      };
    }
  }

  public async pickGroupPhotoFromGallery(): Promise<GroupPhotoPickResult> {
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        isWebPreview: true,
        message: 'Android 系统 Photo Picker 仅能在真机 APK 中调用。',
      };
    }

    try {
      return await AndroidPermissionBridge.pickGroupPhotoFromGallery();
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] pickGroupPhotoFromGallery error:', e);
      return {
        success: false,
        message: e?.message || '调起 Android 系统相册失败',
      };
    }
  }

  public async captureScreenWithAccessibility(options?: {
    aiId?: string;
    retractNotice?: boolean;
    caller?: BridgeCallerRole;
  }): Promise<AccessibilityCaptureResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_diagnostic') {
      const guard = aiCapabilityGuard.canExecute('screen_view');
      if (!guard.allowed) {
        return {
          success: false,
          source: 'android_accessibility',
          captureMethod: 'AccessibilityService.takeScreenshot()',
          errorCode: 'PAUSED_BY_USER',
          message: guard.reason || '已开启「今天别打扰我」，屏幕查看已暂停',
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        success: false,
        isWebPreview: true,
        source: 'web_preview',
        captureMethod: 'AccessibilityService.takeScreenshot()',
        errorCode: 'SERVICE_UNAVAILABLE',
        message: '无障碍单帧屏幕截图仅支持 Android 11+ 真机 APK。',
      };
    }
    try {
      return await AndroidPermissionBridge.captureScreenWithAccessibility({ ...options, caller });
    } catch (e: any) {
      return {
        success: false,
        source: 'android_accessibility',
        captureMethod: 'AccessibilityService.takeScreenshot()',
        errorCode: 'CAPTURE_FAILED',
        message: e?.message || '无障碍单帧截屏调用失败',
      };
    }
  }

  public async showScreenViewNotice(options: {
    aiId: string;
    aiName: string;
    avatarDataUrl?: string;
    durationMs?: number;
  }): Promise<ScreenViewNoticeResult> {
    const guard = aiCapabilityGuard.canExecute('screen_view_notice');
    if (!guard.allowed) {
      return {
        shown: false,
        noticeChannel: 'NONE',
        noticeChannelId: 'ai_screen_view_notice_v2',
        noticeText: '',
        errorCode: 'PAUSED_BY_USER',
        message: guard.reason || '已开启「今天别打扰我」，看屏通知已暂停',
      };
    }

    if (!this.isNativeAndroid()) {
      return {
        shown: false,
        noticeChannel: 'NONE',
        noticeChannelId: 'ai_screen_view_notice_v2',
        noticeText: '',
        errorCode: 'NOTICE_PERMISSION_DENIED',
        message: '非 Android 真机环境无法展示真实系统通知提醒（已禁用页内横幅兜底）。',
      };
    }
    try {
      return await AndroidPermissionBridge.showScreenViewNotice(options);
    } catch (e: any) {
      return {
        shown: false,
        noticeChannel: 'NONE',
        noticeChannelId: 'ai_screen_view_notice_v2',
        noticeText: '',
        errorCode: 'SCREEN_VIEW_NOTICE_UNAVAILABLE',
        message: e?.message || '展示屏幕查看提醒失败',
      };
    }
  }

  public async cancelScreenViewNotice(aiId: string): Promise<void> {
    if (!this.isNativeAndroid()) return;
    try {
      await AndroidPermissionBridge.cancelScreenViewNotice({ aiId });
    } catch {
      // ignore
    }
  }

  public async requestBackgroundScreenAsk(options: {
    aiId: string;
    aiName: string;
    reason: string;
  }): Promise<BackgroundScreenAskResult> {
    const guard = aiCapabilityGuard.canExecute('screen_view');
    if (!guard.allowed) {
      return {
        allowed: false,
        decision: 'DENY',
        errorCode: 'PAUSED_BY_USER',
        message: guard.reason || '已开启「今天别打扰我」，后台看屏询问已暂停',
      };
    }

    if (!this.isNativeAndroid()) {
      return {
        allowed: false,
        decision: 'DENY',
        errorCode: 'SERVICE_UNAVAILABLE',
        message: '后台通知询问仅在 Android APK 可用',
      };
    }
    try {
      return await AndroidPermissionBridge.requestBackgroundScreenAsk(options);
    } catch (e: any) {
      return {
        allowed: false,
        decision: 'DENY',
        errorCode: 'NOTICE_PERMISSION_DENIED',
        message: e?.message || '发起后台查看询问通知失败',
      };
    }
  }

  public async syncVisionApiConfig(options: {
    provider: string;
    apiProtocol?: string;
    baseUrl?: string;
    apiKey: string;
    model: string;
    customHeaders?: Record<string, string>;
    timeoutMs?: number;
  }): Promise<{ success: boolean; configured?: boolean; message?: string }> {
    if (!this.isNativeAndroid()) {
      return { success: true, configured: false };
    }
    try {
      return await AndroidPermissionBridge.syncVisionApiConfig({
        provider: options.provider,
        apiProtocol: options.apiProtocol,
        baseUrl: options.baseUrl,
        apiKey: options.apiKey,
        model: options.model,
        customHeadersJson: JSON.stringify(options.customHeaders || {}),
        timeoutMs: options.timeoutMs,
      });
    } catch (e: any) {
      return { success: false, message: e?.message || '同步图像识别配置失败' };
    }
  }

  public async clearVisionApiConfig(): Promise<{ success: boolean; configured?: boolean; message?: string }> {
    if (!this.isNativeAndroid()) {
      return { success: true, configured: false };
    }
    try {
      return await AndroidPermissionBridge.clearVisionApiConfig();
    } catch (e: any) {
      return { success: false, message: e?.message || '清除原生图像识别配置失败' };
    }
  }

  public async syncScreenViewState(options: {
    globalAutonomousEnabled: boolean;
    cooldownSeconds: number;
    aiPermissions: Record<string, string>;
    aiAvatars?: Record<string, string>;
    buildVersion?: string;
    commitSha?: string;
  }): Promise<{ success: boolean; message?: string }> {
    if (!this.isNativeAndroid()) {
      return { success: true };
    }
    try {
      return await AndroidPermissionBridge.syncScreenViewState({
        globalAutonomousEnabled: options.globalAutonomousEnabled,
        cooldownSeconds: options.cooldownSeconds,
        aiPermissionsJson: JSON.stringify(options.aiPermissions || {}),
        aiAvatarsJson: JSON.stringify(options.aiAvatars || {}),
        buildVersion: options.buildVersion,
        commitSha: options.commitSha,
      });
    } catch (e: any) {
      return { success: false, message: e?.message || '同步屏幕查看策略失败' };
    }
  }

  public async consumeNativeScreenViewLogs(): Promise<NativeScreenViewLogEntry[]> {
    if (!this.isNativeAndroid()) return [];
    try {
      const res = await AndroidPermissionBridge.consumeNativeScreenViewLogs();
      return Array.isArray(res?.logs) ? res.logs : [];
    } catch {
      return [];
    }
  }

  public async getScreenViewDiagnostics(): Promise<NativeScreenViewDiagnostics> {
    if (!this.isNativeAndroid()) {
      const webPermGranted =
        typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
      return {
        isNativeAndroid: false,
        sdkVersion: 0,
        sdkSupported: false,
        accessibilityEnabled: false,
        accessibilityServiceRunning: false,
        notificationsAvailable: webPermGranted,
        noticeChannelEnabled: false,
        noticeChannelHighOrAbove: false,
        noticeChannelId: 'ai_screen_view_notice_v2',
        visionApiConfigured: false,
        globalAutonomousEnabled: true,
        cooldownSeconds: 30,
        appInForeground: true,
        deviceScreenInteractive: true,
        deviceLocked: false,
        foregroundPackage: '',
        monitoredPackagesCount: 0,
        foregroundInMonitoredPackages: false,
      };
    }
    try {
      return await AndroidPermissionBridge.getScreenViewDiagnostics();
    } catch {
      return {
        isNativeAndroid: true,
        sdkVersion: 0,
        sdkSupported: false,
        accessibilityEnabled: false,
        accessibilityServiceRunning: false,
        notificationsAvailable: false,
        noticeChannelEnabled: false,
        noticeChannelHighOrAbove: false,
        noticeChannelId: 'ai_screen_view_notice_v2',
        visionApiConfigured: false,
        globalAutonomousEnabled: true,
        cooldownSeconds: 30,
        appInForeground: true,
        deviceScreenInteractive: true,
        deviceLocked: false,
        foregroundPackage: '',
      };
    }
  }

  public async captureScreenOnce(options: {
    manualUserConfirmation: true;
    triggerSource: 'manual_diagnostic_button';
    caller?: BridgeCallerRole;
  }): Promise<ScreenCaptureOnceResult> {
    const caller: BridgeCallerRole = options?.caller || 'user_diagnostic';
    if (caller !== 'user_diagnostic') {
      const guard = aiCapabilityGuard.canExecute('screen_view');
      if (!guard.allowed) {
        return {
          success: false,
          cancelled: true,
          errorCode: 'PAUSED_BY_USER',
          source: 'paused_by_user',
          message: guard.reason || '已开启「今天别打扰我」，屏幕捕获已暂停',
        };
      }
    }
    if (options?.manualUserConfirmation !== true || options?.triggerSource !== 'manual_diagnostic_button') {
      return {
        success: false,
        cancelled: false,
        errorCode: 'CAPTURE_SOURCE_FORBIDDEN',
        source: 'media_projection_blocked',
        message: 'AI 自主/后台链路严格禁止调用 MediaProjection 录屏或共享屏幕。',
      };
    }
    try {
      return await AndroidPermissionBridge.captureScreenOnce({ ...options, caller });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] captureScreenOnce error:', e);
      return {
        success: false,
        cancelled: false,
        source: this.isNativeAndroid() ? 'android_media_projection_manual_fallback' : 'web_get_display_media',
        message: e?.message || '单次屏幕捕获调用失败',
      };
    }
  }

  public async openInstalledApp(
    packageNameOrName: string,
    options?: { caller?: BridgeCallerRole }
  ): Promise<OpenInstalledAppResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui') {
      const guard = aiCapabilityGuard.canExecute('applet_navigation');
      if (!guard.allowed) {
        return {
          success: false,
          found: false,
          message: guard.reason || '已开启「今天别打扰我」，外部应用跳转已暂停。',
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        success: false,
        found: false,
        message: `当前运行于 Web 预览环境，无法直接拉起手机第三方应用【${packageNameOrName}】。`,
      };
    }
    try {
      return await AndroidPermissionBridge.openInstalledApp({ packageNameOrName, caller });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] openInstalledApp error:', e);
      return {
        success: false,
        found: false,
        message: e?.message || '拉起外部应用失败',
      };
    }
  }

  public async goToAndroidHomeScreen(options?: {
    caller?: BridgeCallerRole;
  }): Promise<{ success: boolean; method?: string; message?: string }> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui') {
      const guard = aiCapabilityGuard.canExecute('applet_navigation');
      if (!guard.allowed) {
        return {
          success: false,
          method: 'paused_by_user',
          message: guard.reason || '已开启「今天别打扰我」，返回桌面已暂停。',
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        success: false,
        method: 'web_preview',
        message: '当前运行于 Web 预览环境，无法执行 Android 系统级返回桌面操作。',
      };
    }
    try {
      return await AndroidPermissionBridge.goToAndroidHomeScreen({ caller });
    } catch (e: any) {
      console.warn('[AndroidPermissionBridgeClient] goToAndroidHomeScreen error:', e);
      return {
        success: false,
        message: e?.message || '返回 Android 系统主屏幕失败',
      };
    }
  }

  public async scheduleNativeAlarm(
    payload: NativeAlarmSchedulePayload,
    options?: { caller?: BridgeCallerRole }
  ): Promise<NativeAlarmScheduleResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui') {
      const guard = aiCapabilityGuard.canExecute('scheduled_alarm_wake');
      if (!guard.allowed) {
        return {
          success: false,
          exactAlarmGranted: false,
          degraded: true,
          message: guard.reason || '已开启「今天别打扰我」，定时唤醒已暂停',
        };
      }
    }

    if (!this.isNativeAndroid()) {
      return {
        success: false,
        exactAlarmGranted: false,
        degraded: true,
        message: 'Web 预览环境仅支持页内定时触发，Android 息屏唤醒需 APK。',
      };
    }
    try {
      return await AndroidPermissionBridge.scheduleNativeAlarm({ ...payload, caller });
    } catch (e: any) {
      return {
        success: false,
        exactAlarmGranted: false,
        degraded: true,
        message: e?.message || '注册 Android AlarmManager 闹钟失败',
      };
    }
  }

  public async cancelNativeAlarm(alarmId: string): Promise<{ success: boolean; message?: string }> {
    if (!this.isNativeAndroid()) {
      return { success: true };
    }
    try {
      return await AndroidPermissionBridge.cancelNativeAlarm({ alarmId });
    } catch (e: any) {
      return { success: false, message: e?.message || '取消 Android 闹钟失败' };
    }
  }

  public async getNativeAlarmDiagnostics(): Promise<NativeAlarmDiagnostics> {
    if (!this.isNativeAndroid()) {
      return { isNativeAndroid: false, exactAlarmGranted: false, sdkVersion: 0, activeCount: 0 };
    }
    try {
      return await AndroidPermissionBridge.getNativeAlarmDiagnostics();
    } catch {
      return { isNativeAndroid: true, exactAlarmGranted: false, sdkVersion: 0, activeCount: 0 };
    }
  }

  public async consumeFiredNativeAlarms(): Promise<NativeFiredAlarmEvent[]> {
    if (!this.isNativeAndroid()) return [];
    try {
      const res = await AndroidPermissionBridge.consumeFiredNativeAlarms();
      return Array.isArray(res?.events) ? res.events : [];
    } catch {
      return [];
    }
  }

  public async syncAppLockState(configJson: string): Promise<{
    success: boolean;
    activeCount?: number;
    message?: string;
  }> {
    if (!this.isNativeAndroid()) {
      return { success: false };
    }
    try {
      return await AndroidPermissionBridge.syncAppLockState({ configJson });
    } catch (e: any) {
      return { success: false, message: e?.message || '同步应用锁状态失败' };
    }
  }

  public async showVisualTestAppLock(payload: NativeAppLockPayload): Promise<{
    success: boolean;
    showing?: boolean;
    message?: string;
  }> {
    if (!this.isNativeAndroid()) {
      return { success: false, message: 'Web 预览模式将直接展示应用内全屏锁层' };
    }
    try {
      return await AndroidPermissionBridge.showVisualTestAppLock(payload);
    } catch (e: any) {
      return { success: false, message: e?.message || '拉起原生全屏锁层失败' };
    }
  }

  public async simulateNativeAppLimitThreshold(options?: {
    aiId?: string;
    aiName?: string;
    preferredPackage?: string;
    preferredAppName?: string;
  }): Promise<SimulateAppLimitResult> {
    const guard = aiCapabilityGuard.canExecute('app_time_limit');
    if (!guard.allowed) {
      return {
        success: false,
        errorCode: 'PAUSED_BY_USER',
        message: guard.reason || '已开启「今天别打扰我」，应用限时监测与模拟已暂停',
      };
    }
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        errorCode: 'WEB_PREVIEW',
        message: 'Web 预览环境改走前端完整阈值流程',
      };
    }
    try {
      return await AndroidPermissionBridge.simulateNativeAppLimitThreshold({
        aiId: options?.aiId, aiName: options?.aiName,
        preferredPackage: options?.preferredPackage || '',
        preferredAppName: options?.preferredAppName || '',
      });
    } catch (e: any) {
      return {
        success: false,
        errorCode: 'SIMULATE_BRIDGE_ERROR',
        message: e?.message || '模拟达到使用阈值调用失败',
      };
    }
  }

  public async respondToNativeAppLockAsk(
    askId: string,
    decision: 'ALLOW' | 'DENY'
  ): Promise<{ success: boolean; message?: string }> {
    if (!this.isNativeAndroid()) {
      return { success: true };
    }
    try {
      return await AndroidPermissionBridge.respondToNativeAppLockAsk({ askId, decision });
    } catch (e: any) {
      return { success: false, message: e?.message || '提交限时锁定询问响应失败' };
    }
  }

  public async addAppLimitAskListener(
    handler: (payload: AppLimitAskEventPayload) => void
  ): Promise<(() => void) | null> {
    if (!this.isNativeAndroid()) {
      return null;
    }
    try {
      const handle = await AndroidPermissionBridge.addListener('appLimitAskRequest', handler);
      return () => {
        void handle.remove();
      };
    } catch (e) {
      console.warn('[AndroidPermissionBridgeClient] addAppLimitAskListener error:', e);
      return null;
    }
  }

  public async getNativeAppLockStatus(): Promise<NativeAppLockDiagnostics> {
    if (!this.isNativeAndroid()) {
      return {
        isNativeAndroid: false,
        accessibilityRunning: false,
        activeCount: 0,
        monitorState: 'IDLE',
        logs: [],
      };
    }
    try {
      return await AndroidPermissionBridge.getNativeAppLockStatus();
    } catch {
      return {
        isNativeAndroid: true,
        accessibilityRunning: false,
        activeCount: 0,
        monitorState: 'UNKNOWN',
        logs: [],
      };
    }
  }

  public async getEmergencyPasscodeStatus(): Promise<{
    enabled: boolean;
    length: number;
    updatedAt: number;
    isNativeAndroid: boolean;
    deviceCredentialAvailable: boolean;
  }> {
    if (!this.isNativeAndroid()) {
      return {
        enabled: false,
        length: 4,
        updatedAt: 0,
        isNativeAndroid: false,
        deviceCredentialAvailable: false,
      };
    }
    try {
      return await AndroidPermissionBridge.getEmergencyPasscodeStatus();
    } catch {
      return {
        enabled: false,
        length: 4,
        updatedAt: 0,
        isNativeAndroid: true,
        deviceCredentialAvailable: false,
      };
    }
  }

  public async setEmergencyPasscode(pin: string): Promise<{ success: boolean; message: string }> {
    if (!this.isNativeAndroid()) return { success: false, message: '非原生环境' };
    try {
      const res = await AndroidPermissionBridge.setEmergencyPasscode({ pin });
      return { success: res.success, message: res.message };
    } catch {
      return { success: false, message: '设置密码失败' };
    }
  }

  public async verifyEmergencyPasscode(
    pin: string
  ): Promise<{ success: boolean; matched: boolean; message: string }> {
    if (!this.isNativeAndroid()) return { success: false, matched: false, message: '非原生环境' };
    try {
      return await AndroidPermissionBridge.verifyEmergencyPasscode({ pin });
    } catch {
      return { success: false, matched: false, message: '密码校验失败' };
    }
  }

  public async changeEmergencyPasscode(
    oldPin: string,
    newPin: string
  ): Promise<{ success: boolean; message: string }> {
    if (!this.isNativeAndroid()) return { success: false, message: '非原生环境' };
    try {
      const res = await AndroidPermissionBridge.changeEmergencyPasscode({ oldPin, newPin });
      return { success: res.success, message: res.message };
    } catch {
      return { success: false, message: '修改密码失败' };
    }
  }

  public async disableEmergencyPasscode(oldPin: string): Promise<{ success: boolean; message: string }> {
    if (!this.isNativeAndroid()) return { success: false, message: '非原生环境' };
    try {
      const res = await AndroidPermissionBridge.disableEmergencyPasscode({ oldPin });
      return { success: res.success, message: res.message };
    } catch {
      return { success: false, message: '关闭密码保护失败' };
    }
  }

  public async resetEmergencyPasscodeWithDeviceCredential(): Promise<{
    success: boolean;
    cancelled?: boolean;
    message: string;
  }> {
    if (!this.isNativeAndroid()) {
      return { success: false, cancelled: false, message: 'Web 预览环境不支持系统设备身份验证' };
    }
    try {
      return await AndroidPermissionBridge.resetEmergencyPasscodeWithDeviceCredential();
    } catch {
      return { success: false, cancelled: false, message: '调起设备身份验证失败' };
    }
  }

  public async requestSceneUnlock(
    aiId: string,
    request: string
  ): Promise<{ success: boolean; message?: string }> {
    const guard = aiCapabilityGuard.canExecute('app_time_limit');
    if (!guard.allowed) {
      return {
        success: false,
        message: guard.reason || '已开启「今天别打扰我」，应用解锁审批已暂停',
      };
    }
    if (!this.isNativeAndroid()) {
      return {
        success: false,
        message: '当前为非 Android 原生环境，无法执行原生场景休息页解锁。',
      };
    }
    try {
      const res = await AndroidPermissionBridge.requestSceneUnlock({ aiId, request });
      return {
        success: Boolean(res?.success),
        message: res?.message || (res?.success ? '已提交解锁审批请求' : '当前无匹配的锁定会话或解锁审批未通过'),
      };
    } catch (e: any) {
      return {
        success: false,
        message: e?.message || '提交解锁审批请求失败',
      };
    }
  }

  public async vibrateDevice(
    durationMs = 120,
    options?: { caller?: BridgeCallerRole }
  ): Promise<{ success: boolean; message?: string }> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui') {
      const guard = aiCapabilityGuard.canExecute('haptic_vibration');
      if (!guard.allowed) {
        return {
          success: false,
          message: guard.reason || '已开启「今天别打扰我」，设备震动已暂停',
        };
      }
    }
    try {
      return await AndroidPermissionBridge.vibrateDevice({ durationMs, caller });
    } catch (e: any) {
      return { success: false, message: e?.message || '振动桥调用失败' };
    }
  }

  public get AndroidPermissionBridge() {
    return AndroidPermissionBridge;
  }
}

export const androidPermissionBridgeClient = AndroidPermissionBridgeClient.getInstance();

