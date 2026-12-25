import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  ArrowLeft,
  ShieldCheck,
  ShieldAlert,
  BarChart3,
  RefreshCw,
  Search,
  ExternalLink,
  Smartphone,
  Eye,
  EyeOff,
  AlertTriangle,
  BatteryCharging,
  Battery,
  Activity,
  Settings2,
  ChevronDown,
  ChevronUp,
  Info,
} from 'lucide-react';
import { AppUsageDetail, AppUsageMonitoringConfig } from '../../../types';
import { androidPermissionBridgeClient } from '../../../lib/agent/AndroidPermissionBridgeClient';
import { deviceContextManager, DeviceDiagnosticsSnapshot } from '../../../lib/agent/DeviceContextManager';
import { loadFromStorage } from '../../../lib/storage';
import {
  APP_USAGE_MONITORING_STORAGE_KEY,
  getAppUsageMonitoringConfig,
  updateAppUsageMonitoringConfig,
} from '../../../lib/agent/AppTimeLimitStore';
import {
  formatUsageDuration,
  formatRecentUsedLabel,
  getUsageSessionStateLabel,
} from '../../../lib/agent/appUsageCalculator';
import { PressableButton, ElasticToggle } from '../../ui/interaction';
import { StableTextInput } from '../../common/StableTextInput';

const CONFIG_STORAGE_KEY = APP_USAGE_MONITORING_STORAGE_KEY;

interface AppUsageStatsViewProps {
  onBack: () => void;
}

function getDataStatusChineseLabel(status?: string): string {
  switch (status) {
    case 'ok':
      return '正常';
    case 'incomplete':
      return '数据不完整';
    case 'permission_denied':
      return '未授权';
    case 'unavailable':
      return '无法获取';
    default:
      return '无法获取';
  }
}

export const AppUsageStatsView: React.FC<AppUsageStatsViewProps> = ({ onBack }) => {
  const [hasUsagePermission, setHasUsagePermission] = useState<boolean | null>(null);
  const [isNative, setIsNative] = useState<boolean>(false);
  const [appList, setAppList] = useState<AppUsageDetail[]>([]);
  const [diagSnapshot, setDiagSnapshot] = useState<DeviceDiagnosticsSnapshot | null>(null);
  const [totalScreenTimeMinutes, setTotalScreenTimeMinutes] = useState<number>(0);
  const [screenTimeAvailable, setScreenTimeAvailable] = useState<boolean>(false);
  const [dataStatus, setDataStatus] = useState<string>('unavailable');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [showTechDetails, setShowTechDetails] = useState<boolean>(false);

  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const [config, setConfig] = useState<AppUsageMonitoringConfig>(() => {
    const loaded = loadFromStorage<AppUsageMonitoringConfig>(CONFIG_STORAGE_KEY, getAppUsageMonitoringConfig());
    return {
      enabled: loaded?.enabled !== false,
      monitoredPackages: Array.isArray(loaded?.monitoredPackages) ? loaded.monitoredPackages : [],
      autoRefreshIntervalSeconds: loaded?.autoRefreshIntervalSeconds || 30,
    };
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'monitored' | 'usedToday'>('all');
  const [sortBy, setSortBy] = useState<'total' | 'continuous' | 'recent'>('total');

  const checkPermissionAndFetchData = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoading(true);
      const native = androidPermissionBridgeClient.isNativeAndroid();
      if (!isMountedRef.current) return;
      setIsNative(native);

      try {
        const snapshot = await deviceContextManager.getDiagnosticsSnapshot(true, { caller: 'user_settings' });
        if (!isMountedRef.current) return;
        setDiagSnapshot(snapshot);
      } catch {
        // ignore transient diagnostics error
      }

      if (native) {
        try {
          const perms = await androidPermissionBridgeClient.checkAllPermissions();
          const granted = perms?.['usage_stats'] === 'GRANTED';
          if (!isMountedRef.current) return;
          setHasUsagePermission(granted);

          if (granted) {
            const res = await androidPermissionBridgeClient.getAppUsageList({ caller: 'user_settings' });
            if (!isMountedRef.current) return;
            if (res && res.apps) {
              setAppList(
                res.apps.map((app) => ({
                  ...app,
                  isMonitored: config.monitoredPackages.includes(app.packageName),
                }))
              );
              setTotalScreenTimeMinutes(res.totalScreenTimeMinutes || 0);
              setScreenTimeAvailable(Boolean(res.screenTimeAvailable));
              setDataStatus(res.dataStatus || 'incomplete');
            }
          } else {
            setAppList([]);
            setScreenTimeAvailable(false);
            setDataStatus('permission_denied');
          }
        } catch {
          if (!isMountedRef.current) return;
          setDataStatus('incomplete');
        }
      } else {
        if (!isMountedRef.current) return;
        setHasUsagePermission(false);
        setAppList([]);
        setScreenTimeAvailable(false);
        setDataStatus('unavailable');
      }

      if (isMountedRef.current) {
        setLastRefreshedAt(Date.now());
        if (!silent) setIsLoading(false);
      }
    },
    [config.monitoredPackages]
  );

  // Initial load
  useEffect(() => {
    checkPermissionAndFetchData(false);
  }, [checkPermissionAndFetchData]);

  // Auto-refresh ONLY while this view is mounted, monitoring is enabled, and native permission is granted.
  useEffect(() => {
    if (!config.enabled || !isNative || !hasUsagePermission) {
      return;
    }
    const intervalSec = Math.max(15, config.autoRefreshIntervalSeconds || 30);
    const timer = window.setInterval(() => {
      if (isMountedRef.current) {
        checkPermissionAndFetchData(true);
      }
    }, intervalSec * 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [config.enabled, config.autoRefreshIntervalSeconds, isNative, hasUsagePermission, checkPermissionAndFetchData]);

  const handleToggleGlobalMonitoring = (enabled: boolean) => {
    const updated = updateAppUsageMonitoringConfig({ enabled });
    setConfig(updated);
  };

  const handleToggleAppMonitored = (packageName: string) => {
    const isCurrentlyMonitored = config.monitoredPackages.includes(packageName);
    const nextPackages = isCurrentlyMonitored
      ? config.monitoredPackages.filter((p) => p !== packageName)
      : [...config.monitoredPackages, packageName];

    const updated = updateAppUsageMonitoringConfig({ monitoredPackages: nextPackages });
    setConfig(updated);

    setAppList((prev) =>
      prev.map((app) =>
        app.packageName === packageName ? { ...app, isMonitored: !isCurrentlyMonitored } : app
      )
    );
  };

  const handleOpenSystemSettings = async () => {
    await androidPermissionBridgeClient.requestPermission('usage_stats');
  };

  const nowMs = lastRefreshedAt || Date.now();

  const filteredApps = appList
    .filter((app) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = app.appName.toLowerCase().includes(q);
        const matchesPkg = app.packageName.toLowerCase().includes(q);
        if (!matchesName && !matchesPkg) return false;
      }
      if (filterMode === 'monitored') return app.isMonitored;
      if (filterMode === 'usedToday') return (app.todayTotalMs || 0) > 0 || app.totalUsageMinutesToday > 0;
      return true;
    })
    .sort((a, b) => {
      if (sortBy === 'total') {
        const diff = (b.todayTotalMs ?? b.totalUsageMinutesToday * 60000) - (a.todayTotalMs ?? a.totalUsageMinutesToday * 60000);
        if (diff !== 0) return diff;
        return (b.lastTimeUsed || 0) - (a.lastTimeUsed || 0);
      }
      if (sortBy === 'continuous') {
        const diff = (b.continuousMs ?? b.continuousUsageMinutes * 60000) - (a.continuousMs ?? a.continuousUsageMinutes * 60000);
        if (diff !== 0) return diff;
        return (b.lastTimeUsed || 0) - (a.lastTimeUsed || 0);
      }
      return (b.lastTimeUsed || 0) - (a.lastTimeUsed || 0);
    });

  const renderAppBadge = (app: AppUsageDetail) => {
    if (!config.enabled) {
      return (
        <span className="px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400 text-[10px] font-medium shrink-0">
          监测已关闭
        </span>
      );
    }
    const label = getUsageSessionStateLabel(app.sessionState || (app.continuousUsageMinutes > 0 ? 'active' : 'idle'));
    if (app.sessionState === 'active') {
      return (
        <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium shrink-0">
          {label}
        </span>
      );
    }
    if (app.sessionState === 'paused') {
      return (
        <span className="px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 text-[10px] font-medium shrink-0">
          {label}
        </span>
      );
    }
    return null;
  };

  return (
    <div className="w-full h-full flex flex-col bg-slate-50 dark:bg-zinc-950 text-slate-800 dark:text-zinc-100 transition-colors duration-200 select-none overflow-hidden">
      {/* Top Header Bar */}
      <div className="px-4 py-3 bg-white/90 dark:bg-zinc-900/90 backdrop-blur-md border-b border-sky-100 dark:border-zinc-800 flex items-center justify-between shrink-0 shadow-xs z-10">
        <div className="flex items-center gap-2.5">
          <PressableButton
            onClick={onBack}
            expandHitArea
            className="p-2 rounded-xl bg-sky-50 dark:bg-zinc-800 text-sky-700 dark:text-zinc-300 hover:bg-sky-100 dark:hover:bg-zinc-700 transition cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </PressableButton>
          <div>
            <h1 className="text-base font-bold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5">
              <BarChart3 className="w-5 h-5 text-sky-600 dark:text-sky-400" />
              <span>应用使用情况监测</span>
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">
              按本地零点结算 · 支持 5 分钟暂停接续计时
            </p>
          </div>
        </div>

        <PressableButton
          onClick={() => checkPermissionAndFetchData(false)}
          disabled={isLoading}
          loading={isLoading}
          expandHitArea
          className="p-2 rounded-xl bg-sky-50 dark:bg-zinc-800 text-sky-600 dark:text-sky-400 hover:bg-sky-100 dark:hover:bg-zinc-700 transition cursor-pointer disabled:opacity-50"
          title="刷新统计"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
        </PressableButton>
      </div>

      {/* Main Content Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {/* Global Monitoring Switch */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-sky-100 dark:border-zinc-800 shadow-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-50 dark:bg-zinc-800 text-sky-600 dark:text-sky-400 border border-sky-100 dark:border-zinc-700 flex items-center justify-center shrink-0">
              <Settings2 className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs font-bold block text-slate-900 dark:text-zinc-100">
                开启应用使用情况监测
              </span>
              <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                {config.enabled ? '正在按授权范围汇总本机使用时长' : '监测已关闭，暂停刷新与 AI 感知'}
              </span>
            </div>
          </div>

          <ElasticToggle
            checked={config.enabled}
            onChange={handleToggleGlobalMonitoring}
            accent="sky"
            ariaLabel="开启应用使用情况监测"
          />
        </div>

        {/* Permission Status Banner */}
        <div
          className={`p-3.5 rounded-2xl border transition shadow-xs space-y-2.5 ${
            hasUsagePermission
              ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/40'
              : 'bg-rose-50/80 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800/40'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {hasUsagePermission ? (
              <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            )}
            <div className="flex-1 min-w-0">
              <h2 className="text-xs font-bold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5 flex-wrap">
                <span>使用情况访问权限</span>
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${
                    hasUsagePermission
                      ? 'bg-emerald-200/80 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200'
                      : 'bg-rose-200/80 text-rose-800 dark:bg-rose-900 dark:text-rose-200'
                  }`}
                >
                  {isNative ? (hasUsagePermission ? '已授权' : '未授权') : '网页预览'}
                </span>
              </h2>
              <p className="text-[11px] text-slate-600 dark:text-zinc-400 leading-relaxed mt-0.5">
                {!isNative
                  ? '当前为网页预览环境，无法读取手机系统使用数据，请安装 Android 应用后查看。'
                  : hasUsagePermission
                  ? '已允许读取本机前台切换事件，可随时前往系统设置撤销。'
                  : '需要在系统设置中开启【使用情况访问权限】，才能统计真实使用时长。'}
              </p>
            </div>
          </div>

          {!hasUsagePermission && isNative && (
            <PressableButton
              onClick={handleOpenSystemSettings}
              withRipple
              rippleTone="light"
              className="w-full py-2 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition cursor-pointer"
            >
              <ExternalLink className="w-4 h-4" />
              <span>前往系统设置开启授权</span>
            </PressableButton>
          )}
        </div>

        {/* Today Overview Card (Screen-on time kept strictly separate from app sums) */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-sky-100 dark:border-zinc-800 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              <span>今日概览</span>
            </span>
            <span className="text-[10px] text-slate-400 dark:text-zinc-500">
              {!config.enabled
                ? '监测已关闭'
                : getDataStatusChineseLabel(dataStatus)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-2.5 rounded-xl bg-sky-50/70 dark:bg-zinc-800/70">
              <span className="text-[10px] text-slate-500 dark:text-zinc-400 block">今日总亮屏时间</span>
              <span className="text-sm font-bold text-slate-900 dark:text-zinc-100 mt-0.5 block">
                {!config.enabled
                  ? '监测已关闭'
                  : screenTimeAvailable
                  ? formatUsageDuration(totalScreenTimeMinutes, 'minutes')
                  : '无法获取'}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800/70">
              <span className="text-[10px] text-slate-500 dark:text-zinc-400 block">当前电池电量</span>
              <span className="text-sm font-bold text-slate-900 dark:text-zinc-100 mt-0.5 flex items-center gap-1">
                {diagSnapshot?.battery.isSupported ? (
                  <>
                    {diagSnapshot.battery.isCharging ? (
                      <BatteryCharging className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Battery className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    )}
                    <span>
                      {diagSnapshot.battery.level}%
                      {diagSnapshot.battery.isCharging ? ' 充电中' : ''}
                    </span>
                  </>
                ) : (
                  <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">无法获取</span>
                )}
              </span>
            </div>
          </div>

          {diagSnapshot?.foregroundApp.available && config.enabled && (
            <div className="pt-2 border-t border-slate-100 dark:border-zinc-800 flex items-center justify-between text-[11px] gap-2">
              <span className="text-slate-500 dark:text-zinc-400 truncate">
                当前前台：
                <strong className="text-slate-800 dark:text-zinc-100 ml-1">
                  {diagSnapshot.foregroundApp.appName || '未知应用'}
                </strong>
              </span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold shrink-0">
                {getUsageSessionStateLabel(diagSnapshot.foregroundApp.sessionState || 'active')}
              </span>
            </div>
          )}
        </div>

        {/* Filter & Search Bar */}
        <div className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-sky-100 dark:border-zinc-800 shadow-xs space-y-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 dark:text-zinc-500 absolute left-3 top-2.5" />
            <StableTextInput
              type="text"
              placeholder="搜索应用名称..."
              value={searchQuery}
              onValueChange={setSearchQuery}
              className="w-full pl-9 pr-3 py-1.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs text-slate-900 dark:text-zinc-100 placeholder-slate-400 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1 overflow-x-auto py-0.5 no-scrollbar">
              <button
                onClick={() => setFilterMode('all')}
                className={`px-2.5 py-1 rounded-lg font-medium text-[11px] transition cursor-pointer shrink-0 ${
                  filterMode === 'all'
                    ? 'bg-sky-600 text-white font-bold'
                    : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-slate-900'
                }`}
              >
                全部 ({appList.length})
              </button>
              <button
                onClick={() => setFilterMode('monitored')}
                className={`px-2.5 py-1 rounded-lg font-medium text-[11px] transition cursor-pointer shrink-0 ${
                  filterMode === 'monitored'
                    ? 'bg-sky-600 text-white font-bold'
                    : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-slate-900'
                }`}
              >
                已允许监测 ({config.monitoredPackages.length})
              </button>
              <button
                onClick={() => setFilterMode('usedToday')}
                className={`px-2.5 py-1 rounded-lg font-medium text-[11px] transition cursor-pointer shrink-0 ${
                  filterMode === 'usedToday'
                    ? 'bg-sky-600 text-white font-bold'
                    : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-slate-900'
                }`}
              >
                今日有使用
              </button>
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'total' | 'continuous' | 'recent')}
              className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-[11px] text-slate-700 dark:text-zinc-300 focus:outline-none cursor-pointer shrink-0"
            >
              <option value="total">今日累计最高</option>
              <option value="continuous">当前连续最高</option>
              <option value="recent">最近使用</option>
            </select>
          </div>
        </div>

        {/* App Usage List Cards — strictly 3 core stats per card */}
        <div className="space-y-2.5">
          {isLoading ? (
            <div className="p-8 text-center text-xs text-slate-400 dark:text-zinc-500 space-y-2">
              <RefreshCw className="w-6 h-6 animate-spin mx-auto text-sky-500" />
              <p>正在读取应用使用情况...</p>
            </div>
          ) : !hasUsagePermission && isNative ? (
            <div className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-sky-100 dark:border-zinc-800 text-center space-y-2">
              <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
              <p className="font-bold text-xs text-slate-800 dark:text-zinc-200">
                请先开启【使用情况访问权限】
              </p>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 max-w-xs mx-auto">
                开启后将显示各应用的今日累计使用、当前连续使用和最近使用时间。
              </p>
            </div>
          ) : !isNative ? (
            <div className="p-6 rounded-2xl bg-white dark:bg-zinc-900 border border-sky-100 dark:border-zinc-800 text-center space-y-2">
              <Smartphone className="w-8 h-8 text-sky-500 mx-auto" />
              <p className="font-bold text-xs text-slate-800 dark:text-zinc-200">
                当前为网页预览模式
              </p>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 max-w-xs mx-auto">
                网页端无法读取手机系统数据，且不会展示模拟数据。请在 Android 真机应用中查看。
              </p>
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400 dark:text-zinc-500">
              暂无符合条件的应用记录
            </div>
          ) : (
            filteredApps.map((app) => {
              const todayMs = app.todayTotalMs ?? (app.totalUsageMinutesToday || 0) * 60000;
              const contMs = app.continuousMs ?? (app.continuousUsageMinutes || 0) * 60000;
              const showContSeconds = contMs > 0 && contMs < 120000;
              const recentLabel = formatRecentUsedLabel(app.lastTimeUsed, app.sessionState, nowMs);

              return (
                <div
                  key={app.packageName}
                  className={`p-3 rounded-2xl border transition shadow-xs ${
                    app.isMonitored
                      ? 'bg-white dark:bg-zinc-900 border-sky-200 dark:border-sky-900/50'
                      : 'bg-white/70 dark:bg-zinc-900/70 border-slate-200/80 dark:border-zinc-800/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {app.iconDataUrl ? (
                        <img
                          src={app.iconDataUrl}
                          alt={app.appName}
                          className="w-10 h-10 rounded-2xl object-cover border border-sky-100 dark:border-zinc-700 shrink-0 shadow-xs"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-sky-400 to-blue-600 text-white font-bold text-sm flex items-center justify-center shrink-0 shadow-xs">
                          {app.appName ? app.appName.slice(0, 1) : '应'}
                        </div>
                      )}

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-xs text-slate-900 dark:text-zinc-100 truncate">
                            {app.appName}
                          </span>
                          {renderAppBadge(app)}
                        </div>
                        <span className="text-[10px] text-slate-400 dark:text-zinc-500 block mt-0.5">
                          {app.isMonitored ? '已允许 AI 感知此应用' : '未授权 AI 感知'}
                        </span>
                      </div>
                    </div>

                    <PressableButton
                      onClick={() => handleToggleAppMonitored(app.packageName)}
                      pressScale={0.94}
                      className={`px-2.5 py-1 rounded-xl text-[11px] font-bold flex items-center gap-1 transition cursor-pointer shrink-0 ${
                        app.isMonitored
                          ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400 border border-sky-200 dark:border-sky-800/50'
                          : 'bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400 hover:text-slate-800'
                      }`}
                    >
                      {app.isMonitored ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      <span>{app.isMonitored ? '已允许' : '允许'}</span>
                    </PressableButton>
                  </div>

                  {/* Strictly 3 core stats: 今日累计使用 / 当前连续使用 / 最近使用 */}
                  <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-zinc-800/80 grid grid-cols-3 gap-2 text-[11px]">
                    <div className="p-2 rounded-xl bg-slate-50 dark:bg-zinc-800/50">
                      <span className="text-[10px] text-slate-400 dark:text-zinc-500 block">今日累计使用</span>
                      <span className="font-bold text-slate-800 dark:text-zinc-200 mt-0.5 block">
                        {formatUsageDuration(todayMs, 'ms')}
                      </span>
                    </div>

                    <div
                      className={`p-2 rounded-xl ${
                        app.sessionState === 'active'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                          : app.sessionState === 'paused'
                          ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                          : 'bg-slate-50 dark:bg-zinc-800/50'
                      }`}
                    >
                      <span className="text-[10px] text-slate-400 dark:text-zinc-500 block">当前连续使用</span>
                      <span className="font-bold mt-0.5 block">
                        {formatUsageDuration(contMs, 'ms', showContSeconds)}
                      </span>
                    </div>

                    <div className="p-2 rounded-xl bg-slate-50 dark:bg-zinc-800/50">
                      <span className="text-[10px] text-slate-400 dark:text-zinc-500 block">最近使用</span>
                      <span className="font-medium text-slate-700 dark:text-zinc-300 mt-0.5 block">
                        {recentLabel}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Concise Rule Explanation */}
        <div className="p-3 rounded-2xl bg-sky-50/50 dark:bg-zinc-900/50 border border-sky-100 dark:border-zinc-800/80 text-[10px] text-slate-600 dark:text-zinc-400 leading-relaxed space-y-1">
          <div className="flex items-center gap-1.5 font-bold text-sky-900 dark:text-zinc-300 text-[11px]">
            <Info className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
            <span>统计规则说明</span>
          </div>
          <p>• 今日累计使用按手机本地 00:00 自动拆分跨天时长。</p>
          <p>• 离开当前应用或锁屏后暂停连续计时，5 分钟内返回会接续，超过 5 分钟归零重新计算。</p>
          <p>• 今日总亮屏时间独立来自亮屏/息屏事件，不与单个应用时长相加。</p>
          <p>• 此处的 5 分钟暂停接续规则与应用限时锁定的提醒宽限期相互独立。</p>
        </div>

        {/* Collapsible Technical Diagnostics (hidden by default) */}
        <div className="rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 overflow-hidden">
          <button
            onClick={() => setShowTechDetails((v) => !v)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-zinc-400 hover:bg-slate-50 dark:hover:bg-zinc-800/60 cursor-pointer"
          >
            <span>查看诊断与技术详情</span>
            {showTechDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {showTechDetails && (
            <div className="px-3.5 pb-3 pt-1 border-t border-slate-100 dark:border-zinc-800 text-[10px] text-slate-500 dark:text-zinc-400 space-y-1 font-mono break-all">
              <div>运行环境：{isNative ? 'Android 原生容器' : 'Web 预览'}</div>
              <div>数据状态：{getDataStatusChineseLabel(dataStatus)} ({dataStatus})</div>
              <div>亮屏事件可用：{screenTimeAvailable ? '是' : '否'}</div>
              <div>上次刷新：{lastRefreshedAt ? new Date(lastRefreshedAt).toLocaleString() : '暂无'}</div>
              <div>当前前台包名：{diagSnapshot?.foregroundApp.packageName || '无'}</div>
              <div>识别来源：{diagSnapshot?.foregroundApp.source || '无'}</div>
              {diagSnapshot?.foregroundApp.unavailableReason && (
                <div>未获取原因：{diagSnapshot.foregroundApp.unavailableReason}</div>
              )}
              <div>已允许应用包名：{config.monitoredPackages.join(', ') || '无'}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
