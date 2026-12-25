import { getAppUsageMonitoringConfig } from './AppTimeLimitStore';
/**
 * DeviceContextManager - Phone State & Environment Context Provider
 *
 * Collects and provides read-only device context to the agent architecture:
 * - Current foreground App (via Android UsageStatsManager / AiAccessibilityService on APK)
 * - Continuous session duration & today's total screen time
 * - Real battery level, charging state, plugged type & power-save mode
 * - Network status & current scene
 * - Per-AI permission-gated context (`getContextForAi(aiId)`)
 * - Honest live diagnostics (`getDiagnosticsSnapshot()`)
 */

import { SceneId } from './types';
import { systemNativeService, BatteryInfo } from '../systemNativeService';
import { permissionManager } from './PermissionManager';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import {
  androidPermissionBridgeClient,
  BridgeCallerRole,
  ForegroundAppStatusResult,
} from './AndroidPermissionBridgeClient';

export interface DeviceContextState {
  currentApp: string;
  currentPackageName?: string;
  appCategory: string;
  foregroundDurationMinutes: number; // 连续使用时间
  continuousUsageSeconds?: number;
  totalScreenTimeMinutes?: number; // 累计屏幕使用时间 (今日总亮屏，仅来自屏幕交互事件)
  screenTimeAvailable?: boolean;
  dataStatus?: 'ok' | 'incomplete' | 'unavailable' | 'permission_denied';
  sessionState?: 'active' | 'paused' | 'idle' | 'unknown';
  pauseRemainingSeconds?: number;
  appUsageTimeMinutes?: number; // 应用自身或当前前台应用今日使用时间
  currentScene: SceneId;
  batteryLevel: number;
  batterySupported?: boolean;
  isCharging: boolean;
  isPowerSaveMode?: boolean;
  pluggedType?: string;
  networkType: string;
  isScreenOn: boolean;
  timestamp: number;
  usageStatsPermissionGranted?: boolean;
  foregroundSource?: string;
  foregroundAvailable?: boolean;
  foregroundUnavailableReason?: string;
  batterySource?: string;
  batteryUnavailableReason?: string;
}

export interface DeviceDiagnosticsSnapshot {
  isNativeAndroid: boolean;
  checkedAt: number;
  battery: BatteryInfo;
  foregroundApp: ForegroundAppStatusResult;
}

export interface AiGatedDeviceContext {
  aiId: string;
  battery?: {
    level: number;
    isCharging: boolean;
    isPowerSaveMode: boolean;
    pluggedType?: string;
    temperatureC?: number;
    source: string;
    timestamp: number;
  };
  foregroundApp?: {
    appName: string;
    packageName: string;
    continuousUsageSeconds: number;
    continuousUsageMinutes: number;
    todayTotalMinutes: number;
    todayScreenTimeMinutes: number;
    screenTimeAvailable?: boolean;
    sessionState?: 'active' | 'paused' | 'idle' | 'unknown';
    pauseRemainingSeconds?: number;
    source: string;
    lastSwitchAt?: number;
    timestamp: number;
  };
}

class DeviceContextManager {
  private static instance: DeviceContextManager;
  private simulatedForegroundApp: string = '小手机内部页面';
  private foregroundStartTime: number = Date.now();

  private lastBatteryCache: BatteryInfo | null = null;
  private lastBatteryQueryAt: number = 0;

  private lastForegroundCache: ForegroundAppStatusResult | null = null;
  private lastForegroundQueryAt: number = 0;

  private nativeTotalScreenTimeCache: number = 0;
  private nativeAppUsageTimeCache: number = 0;
  private nativeUsageMinutesCache: number = 0;
  private lastUsageQueryAt: number = 0;

  private constructor() {}

  public static getInstance(): DeviceContextManager {
    if (!DeviceContextManager.instance) {
      DeviceContextManager.instance = new DeviceContextManager();
    }
    return DeviceContextManager.instance;
  }

  public setForegroundApp(appName: string) {
    this.simulatedForegroundApp = appName || '小手机内部页面';
    this.foregroundStartTime = Date.now();
  }

  /**
   * Check Android UsageStatsManager permission status and prompt if needed
   */
  public async checkAndRequestUsageStatsPermission(): Promise<boolean> {
    if (!androidPermissionBridgeClient.isNativeAndroid()) {
      return false;
    }
    try {
      const perms = await androidPermissionBridgeClient.checkAllPermissions();
      if (perms && perms['usage_stats'] === 'GRANTED') {
        return true;
      }
      const res = await androidPermissionBridgeClient.requestPermission('usage_stats');
      return res.success;
    } catch (e) {
      console.warn('[DeviceContextManager] UsageStats permission check error:', e);
      return false;
    }
  }

  public async getRealBatteryCached(
    forceRefresh = false,
    options?: { caller?: BridgeCallerRole }
  ): Promise<BatteryInfo> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui' && caller !== 'user_settings' && aiCapabilityGuard.isPaused()) {
      return {
        level: 0,
        isCharging: false,
        isSupported: false,
        isPowerSaveMode: false,
        pluggedType: 'unknown',
        isRealAndroid: androidPermissionBridgeClient.isNativeAndroid(),
        source: 'paused_by_user',
        timestamp: Date.now(),
        unavailableReason: 'PAUSED_BY_USER',
      };
    }

    const now = Date.now();
    if (!forceRefresh && this.lastBatteryCache && now - this.lastBatteryQueryAt < 10000) {
      return this.lastBatteryCache;
    }
    const battery = await systemNativeService.getBattery({ caller });
    this.lastBatteryCache = battery;
    this.lastBatteryQueryAt = Date.now();
    return battery;
  }

  public async getRealForegroundAppCached(
    forceRefresh = false,
    options?: { caller?: BridgeCallerRole }
  ): Promise<ForegroundAppStatusResult> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    if (caller !== 'user_ui' && caller !== 'user_settings' && aiCapabilityGuard.isPaused()) {
      return {
        available: false,
        isRealAndroid: androidPermissionBridgeClient.isNativeAndroid(),
        hasUsagePermission: false,
        accessibilityRunning: false,
        timestamp: Date.now(),
        unavailableReason: 'PAUSED_BY_USER',
        message: '已开启「今天别打扰我」，前台应用感知已暂停。',
      };
    }

    const now = Date.now();
    if (!forceRefresh && this.lastForegroundCache && now - this.lastForegroundQueryAt < 8000) {
      return this.lastForegroundCache;
    }
    const fg = await androidPermissionBridgeClient.getForegroundAppStatus({ caller });
    permissionManager.resolveScene(fg.available ? fg.packageName || '' : '');
    this.lastForegroundCache = fg;
    this.lastForegroundQueryAt = Date.now();
    if (fg.available && permissionManager.getSceneRule(permissionManager.resolveScene(fg.packageName || '')).allowSense) {
      if (typeof fg.todayScreenTimeMinutes === 'number') {
        this.nativeTotalScreenTimeCache = fg.todayScreenTimeMinutes;
      }
      if (typeof fg.todayTotalMinutes === 'number') {
        this.nativeAppUsageTimeCache = fg.todayTotalMinutes;
      }
      if (typeof fg.continuousUsageMinutes === 'number') {
        this.nativeUsageMinutesCache = fg.continuousUsageMinutes;
      }
    }
    return fg;
  }

  public async getDiagnosticsSnapshot(
    forceRefresh = true,
    options?: { caller?: BridgeCallerRole }
  ): Promise<DeviceDiagnosticsSnapshot> {
    const caller: BridgeCallerRole = options?.caller || 'user_ui';
    const [battery, foregroundApp] = await Promise.all([
      this.getRealBatteryCached(forceRefresh, { caller }),
      this.getRealForegroundAppCached(forceRefresh, { caller }),
    ]);

    return {
      isNativeAndroid: androidPermissionBridgeClient.isNativeAndroid(),
      checkedAt: Date.now(),
      battery,
      foregroundApp,
    };
  }

  /**
   * Build strictly permission-gated device context for a single AI character.
   * - `battery_network` === 'ALLOW' -> real battery info (never faked when unavailable)
   * - `app_awareness` === 'ALLOW' -> real foreground app & durations (never faked when denied/unavailable)
   * - Respects DND Today and current scene's `allowSense`
   */
  public async getContextForAi(aiId: string): Promise<AiGatedDeviceContext> {
    const result: AiGatedDeviceContext = { aiId };
    if (!aiId || aiCapabilityGuard.isPaused()) {
      return result;
    }

    const batteryPerm = permissionManager.checkAiPermission(aiId, 'battery_network');
    if (batteryPerm === 'ALLOW') {
      const battery = await this.getRealBatteryCached(false);
      if (battery.isSupported) {
        result.battery = {
          level: battery.level,
          isCharging: battery.isCharging,
          isPowerSaveMode: Boolean(battery.isPowerSaveMode),
          pluggedType: battery.pluggedType,
          temperatureC: battery.temperatureC,
          source: battery.source || 'android_battery_manager',
          timestamp: battery.timestamp || Date.now(),
        };
      }
    }

    const appPerm = permissionManager.checkAiPermission(aiId, 'app_awareness');
    const usage = getAppUsageMonitoringConfig();
    if (appPerm === 'ALLOW' && usage.enabled) {
      const fg = await this.getRealForegroundAppCached(false);
      if (fg.available && fg.appName && fg.packageName && usage.monitoredPackages.includes(fg.packageName)
          && permissionManager.getSceneRule(permissionManager.resolveScene(fg.packageName)).allowSense) {
        result.foregroundApp = {
          appName: fg.appName,
          packageName: fg.packageName,
          continuousUsageSeconds: fg.continuousUsageSeconds || 0,
          continuousUsageMinutes: fg.continuousUsageMinutes || 0,
          todayTotalMinutes: fg.todayTotalMinutes || 0,
          todayScreenTimeMinutes: fg.screenTimeAvailable === false ? 0 : fg.todayScreenTimeMinutes || 0,
          screenTimeAvailable: fg.screenTimeAvailable,
          sessionState: fg.sessionState,
          pauseRemainingSeconds: fg.pauseRemainingSeconds,
          source: fg.source || 'usage_events',
          lastSwitchAt: fg.lastSwitchAt,
          timestamp: fg.timestamp || Date.now(),
        };
      }
    }

    return result;
  }

  public async getContext(options?: { caller?: BridgeCallerRole }): Promise<DeviceContextState> {
    const caller: BridgeCallerRole = options?.caller || 'ai';
    let currentScene = permissionManager.getCurrentScene();
    const isNative = androidPermissionBridgeClient.isNativeAndroid();

    if (caller !== 'user_ui' && caller !== 'user_settings' && aiCapabilityGuard.isPaused()) {
      return {
        currentApp: '已暂停读取',
        appCategory: currentScene,
        foregroundDurationMinutes: 0,
        continuousUsageSeconds: 0,
        totalScreenTimeMinutes: 0,
        appUsageTimeMinutes: 0,
        currentScene,
        batteryLevel: 0,
        batterySupported: false,
        isCharging: false,
        isPowerSaveMode: false,
        pluggedType: 'unknown',
        networkType: 'unknown',
        isScreenOn: true,
        timestamp: Date.now(),
        usageStatsPermissionGranted: false,
        foregroundSource: 'paused_by_user',
        foregroundAvailable: false,
        foregroundUnavailableReason: 'PAUSED_BY_USER',
        batterySource: 'paused_by_user',
        batteryUnavailableReason: 'PAUSED_BY_USER',
      };
    }

    const battery = await this.getRealBatteryCached(false, { caller });
    const network = systemNativeService.getNetworkState();

    if (isNative) {
      const fg = await this.getRealForegroundAppCached(false, { caller });
      currentScene = permissionManager.resolveScene(fg.packageName || '');
      const usage=getAppUsageMonitoringConfig();
      const visible=caller==='user_ui' || caller==='user_settings' ||
        (fg.available && usage.enabled && usage.monitoredPackages.includes(fg.packageName || '') &&
          permissionManager.getSceneRule(currentScene).allowSense);
      const now = Date.now();
      let permissionGranted = Boolean(fg.hasUsagePermission);

      if (visible && now - this.lastUsageQueryAt > 30000) {
        try {
          const perms = await androidPermissionBridgeClient.checkAllPermissions();
          permissionGranted = perms?.['usage_stats'] === 'GRANTED';
          if (permissionGranted) {
            const res = await androidPermissionBridgeClient.getScreenUsageMinutes({ caller });
            if (res && res.hasPermission) {
              this.nativeTotalScreenTimeCache = res.totalScreenTimeMinutes || this.nativeTotalScreenTimeCache;
              this.nativeAppUsageTimeCache = res.appUsageTimeMinutes || this.nativeAppUsageTimeCache;
              this.nativeUsageMinutesCache = res.continuousUsageMinutes || 0;
            }
          }
          this.lastUsageQueryAt = now;
        } catch (e) {
          console.warn('[DeviceContextManager] Failed to query Android UsageStatsManager:', e);
        }
      }

      const continuousMins = fg.available
        ? fg.continuousUsageMinutes || 0
        : permissionGranted
        ? this.nativeUsageMinutesCache
        : 0;

      return {
        currentApp: visible && fg.available && fg.appName ? fg.appName : '未读取到前台应用',
        currentPackageName: visible && fg.available ? fg.packageName : undefined,
        appCategory: currentScene,
        foregroundDurationMinutes: visible ? continuousMins : 0,
        continuousUsageSeconds: visible && fg.available ? fg.continuousUsageSeconds || 0 : 0,
        totalScreenTimeMinutes: !visible || fg.screenTimeAvailable === false ? 0 : fg.todayScreenTimeMinutes ?? this.nativeTotalScreenTimeCache,
        screenTimeAvailable: visible ? fg.screenTimeAvailable : false,
        dataStatus: fg.dataStatus,
        sessionState: visible ? fg.sessionState : 'idle',
        pauseRemainingSeconds: visible ? fg.pauseRemainingSeconds : 0,
        appUsageTimeMinutes: !visible ? 0 : fg.todayTotalMinutes ?? this.nativeAppUsageTimeCache,
        currentScene,
        batteryLevel: battery.isSupported ? battery.level : 0,
        batterySupported: battery.isSupported,
        isCharging: battery.isCharging,
        isPowerSaveMode: Boolean(battery.isPowerSaveMode),
        pluggedType: battery.pluggedType,
        networkType: network.type,
        isScreenOn: true,
        timestamp: Date.now(),
        usageStatsPermissionGranted: permissionGranted,
        foregroundSource: fg.source,
        foregroundAvailable: visible && Boolean(fg.available),
        foregroundUnavailableReason: fg.unavailableReason,
        batterySource: battery.source,
        batteryUnavailableReason: battery.unavailableReason,
      };
    }

    const webContinuousMinutes = Math.max(
      0,
      Math.floor((Date.now() - this.foregroundStartTime) / (1000 * 60))
    );

    return {
      currentApp: this.simulatedForegroundApp,
      appCategory: currentScene,
      foregroundDurationMinutes: webContinuousMinutes,
      continuousUsageSeconds: webContinuousMinutes * 60,
      totalScreenTimeMinutes: 0,
      appUsageTimeMinutes: 0,
      currentScene,
      batteryLevel: battery.isSupported ? battery.level : 0,
      batterySupported: battery.isSupported,
      isCharging: battery.isCharging,
      isPowerSaveMode: Boolean(battery.isPowerSaveMode),
      pluggedType: battery.pluggedType,
      networkType: network.type,
      isScreenOn: true,
      timestamp: Date.now(),
      usageStatsPermissionGranted: false,
      foregroundSource: 'web_preview',
      foregroundAvailable: false,
      foregroundUnavailableReason: 'WEB_PREVIEW_UNAVAILABLE',
      batterySource: battery.source,
      batteryUnavailableReason: battery.unavailableReason,
    };
  }
}

export const deviceContextManager = DeviceContextManager.getInstance();
