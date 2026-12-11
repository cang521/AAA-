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
import {
  androidPermissionBridgeClient,
  ForegroundAppStatusResult,
} from './AndroidPermissionBridgeClient';

export interface DeviceContextState {
  currentApp: string;
  currentPackageName?: string;
  appCategory: string;
  foregroundDurationMinutes: number; // 连续使用时间
  continuousUsageSeconds?: number;
  totalScreenTimeMinutes?: number; // 累计屏幕使用时间 (今日总亮屏)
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

  public async getRealBatteryCached(forceRefresh = false): Promise<BatteryInfo> {
    const now = Date.now();
    if (!forceRefresh && this.lastBatteryCache && now - this.lastBatteryQueryAt < 10000) {
      return this.lastBatteryCache;
    }
    const battery = await systemNativeService.getBattery();
    this.lastBatteryCache = battery;
    this.lastBatteryQueryAt = Date.now();
    return battery;
  }

  public async getRealForegroundAppCached(forceRefresh = false): Promise<ForegroundAppStatusResult> {
    const now = Date.now();
    if (!forceRefresh && this.lastForegroundCache && now - this.lastForegroundQueryAt < 8000) {
      return this.lastForegroundCache;
    }
    const fg = await androidPermissionBridgeClient.getForegroundAppStatus();
    this.lastForegroundCache = fg;
    this.lastForegroundQueryAt = Date.now();
    if (fg.available) {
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

  public async getDiagnosticsSnapshot(forceRefresh = true): Promise<DeviceDiagnosticsSnapshot> {
    const [battery, foregroundApp] = await Promise.all([
      this.getRealBatteryCached(forceRefresh),
      this.getRealForegroundAppCached(forceRefresh),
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
    if (!aiId || permissionManager.isDoNotDisturbToday()) {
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
    const sceneRule = permissionManager.getSceneRule(permissionManager.getCurrentScene());
    if (appPerm === 'ALLOW' && sceneRule.allowSense) {
      const fg = await this.getRealForegroundAppCached(false);
      if (fg.available && fg.appName && fg.packageName) {
        result.foregroundApp = {
          appName: fg.appName,
          packageName: fg.packageName,
          continuousUsageSeconds: fg.continuousUsageSeconds || 0,
          continuousUsageMinutes: fg.continuousUsageMinutes || 0,
          todayTotalMinutes: fg.todayTotalMinutes || 0,
          todayScreenTimeMinutes: fg.todayScreenTimeMinutes || 0,
          source: fg.source || 'usage_stats',
          lastSwitchAt: fg.lastSwitchAt,
          timestamp: fg.timestamp || Date.now(),
        };
      }
    }

    return result;
  }

  public async getContext(): Promise<DeviceContextState> {
    const battery = await this.getRealBatteryCached(false);
    const network = systemNativeService.getNetworkState();
    const currentScene = permissionManager.getCurrentScene();
    const isNative = androidPermissionBridgeClient.isNativeAndroid();

    if (isNative) {
      const fg = await this.getRealForegroundAppCached(false);
      const now = Date.now();
      let permissionGranted = Boolean(fg.hasUsagePermission);

      if (now - this.lastUsageQueryAt > 30000) {
        try {
          const perms = await androidPermissionBridgeClient.checkAllPermissions();
          permissionGranted = perms?.['usage_stats'] === 'GRANTED';
          if (permissionGranted) {
            const res = await androidPermissionBridgeClient.getScreenUsageMinutes();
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
        currentApp: fg.available && fg.appName ? fg.appName : '未读取到前台应用',
        currentPackageName: fg.available ? fg.packageName : undefined,
        appCategory: currentScene,
        foregroundDurationMinutes: continuousMins,
        continuousUsageSeconds: fg.available ? fg.continuousUsageSeconds || 0 : 0,
        totalScreenTimeMinutes: fg.todayScreenTimeMinutes ?? this.nativeTotalScreenTimeCache,
        appUsageTimeMinutes: fg.todayTotalMinutes ?? this.nativeAppUsageTimeCache,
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
        foregroundAvailable: Boolean(fg.available),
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
