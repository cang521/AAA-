import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Lock,
  Unlock,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Play,
  ExternalLink,
  Clock,
  Activity,
  Sliders,
  ListChecks,
  Terminal,
  Sparkles,
} from 'lucide-react';
import {
  appTimeLimitStore,
  AppTimeLimitConfig,
  ActiveAppLock,
  subscribeAppUsageMonitoringConfig,
  getAppUsageMonitoringConfig,
} from '../../../lib/agent/AppTimeLimitStore';
import { appLockManager } from '../../../lib/agent/AppLockManager';
import {
  androidPermissionBridgeClient,
  NativeAppLockDiagnostics,
} from '../../../lib/agent/AndroidPermissionBridgeClient';
import { permissionManager } from '../../../lib/agent/PermissionManager';
import { loadCharacters } from '../../../lib/storage';
import { AiCharacter, AppUsageMonitoringConfig } from '../../../types';
import { PressableButton, ElasticToggle } from '../../ui/interaction';
import { StableTextInput } from '../../common/StableTextInput';

interface AppLockSettingsViewProps {
  onBack: () => void;
  onOpenUsageStats?: () => void;
}

function formatTimeShort(ts?: number): string {
  if (!ts || ts <= 0) return '--';
  try {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
      d.getSeconds()
    ).padStart(2, '0')}`;
  } catch {
    return '--';
  }
}

export const AppLockSettingsView: React.FC<AppLockSettingsViewProps> = ({
  onBack,
  onOpenUsageStats,
}) => {
  const [config, setConfig] = useState<AppTimeLimitConfig>(() => appTimeLimitStore.getConfig());
  const [usageConfig, setUsageConfig] = useState<AppUsageMonitoringConfig>(() =>
    getAppUsageMonitoringConfig()
  );
  const [activeLocks, setActiveLocks] = useState<ActiveAppLock[]>(() =>
    appTimeLimitStore.getActiveLocks()
  );
  const [nativeDiag, setNativeDiag] = useState<NativeAppLockDiagnostics | null>(null);
  const [characters, setCharacters] = useState<AiCharacter[]>(() => loadCharacters());
  const [toastMsg, setToastMsg] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTestingLockAnim, setIsTestingLockAnim] = useState(false);
  const [isTestingUnlockAnim, setIsTestingUnlockAnim] = useState(false);
  const [isSimulatingThreshold, setIsSimulatingThreshold] = useState(false);

  // Global rule form state
  const [thresholdMinutes, setThresholdMinutes] = useState(() =>
    String(appTimeLimitStore.getGlobalRule().thresholdMinutes)
  );
  const [graceSeconds, setGraceSeconds] = useState(() =>
    String(appTimeLimitStore.getGlobalRule().graceSeconds)
  );
  const [lockDurationMinutes, setLockDurationMinutes] = useState(() =>
    String(appTimeLimitStore.getGlobalRule().lockDurationMinutes)
  );
  const [earlyUnlockAllowed, setEarlyUnlockAllowed] = useState(
    () => appTimeLimitStore.getGlobalRule().earlyUnlockAllowed
  );
  const [emergencyExitEnabled, setEmergencyExitEnabled] = useState(
    () => appTimeLimitStore.getGlobalRule().emergencyExitEnabled
  );
  const [emergencyPin, setEmergencyPin] = useState(
    () => appTimeLimitStore.getGlobalRule().emergencyPin || ''
  );

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3600);
  };

  const refreshDiagnostics = async () => {
    setIsRefreshing(true);
    try {
      const diag = await androidPermissionBridgeClient.getNativeAppLockStatus();
      setNativeDiag(diag);
    } finally {
      setIsRefreshing(false);
    }
  };

  const lastGlobalRuleJsonRef = React.useRef<string>('');

  useEffect(() => {
    setCharacters(loadCharacters());
    const unsubStore = appTimeLimitStore.subscribe((snap) => {
      setConfig(snap.config);
      setActiveLocks(snap.activeLocks);
      const serialized = JSON.stringify(snap.config.globalRule);
      if (serialized !== lastGlobalRuleJsonRef.current) {
        lastGlobalRuleJsonRef.current = serialized;
        setThresholdMinutes(String(snap.config.globalRule.thresholdMinutes));
        setGraceSeconds(String(snap.config.globalRule.graceSeconds));
        setLockDurationMinutes(String(snap.config.globalRule.lockDurationMinutes));
        setEarlyUnlockAllowed(snap.config.globalRule.earlyUnlockAllowed);
        setEmergencyExitEnabled(snap.config.globalRule.emergencyExitEnabled);
        setEmergencyPin(snap.config.globalRule.emergencyPin || '');
      }
    });
    const unsubUsage = subscribeAppUsageMonitoringConfig((cfg) => {
      setUsageConfig(cfg);
    });
    void refreshDiagnostics();

    const timer = setInterval(() => {
      setActiveLocks(appTimeLimitStore.getActiveLocks());
      if (androidPermissionBridgeClient.isNativeAndroid()) {
        void androidPermissionBridgeClient.getNativeAppLockStatus().then(setNativeDiag);
      }
    }, 2500);

    return () => {
      unsubStore();
      unsubUsage();
      clearInterval(timer);
    };
  }, []);

  const handleSaveGlobalRule = async () => {
    const saved = await appTimeLimitStore.updateGlobalRule({
      thresholdMinutes: Math.max(1, parseInt(thresholdMinutes, 10) || 30),
      graceSeconds: Math.max(10, parseInt(graceSeconds, 10) || 45),
      lockDurationMinutes: Math.max(1, parseInt(lockDurationMinutes, 10) || 15),
      earlyUnlockAllowed,
      emergencyExitEnabled,
      emergencyPin: emergencyPin.trim(),
    });
    showToast(
      `已保存全局规则：阈值 ${saved.thresholdMinutes} 分钟 / 宽限 ${saved.graceSeconds} 秒 / 锁定 ${saved.lockDurationMinutes} 分钟`
    );
    void refreshDiagnostics();
  };

  const handleTestLockAnimation = async () => {
    setIsTestingLockAnim(true);
    try {
      const res = await appLockManager.triggerLockAnimationTest();
      showToast(res.message);
      void refreshDiagnostics();
    } finally {
      setIsTestingLockAnim(false);
    }
  };

  const handleTestUnlockAnimation = async () => {
    setIsTestingUnlockAnim(true);
    try {
      const res = await appLockManager.triggerUnlockAnimationTest();
      showToast(res.message);
      void refreshDiagnostics();
    } finally {
      setIsTestingUnlockAnim(false);
    }
  };

  const handleSimulateThreshold = async () => {
    setIsSimulatingThreshold(true);
    try {
      const res = await appLockManager.simulateThresholdFlow();
      showToast(res.message || (res.success ? '已触发模拟达到使用阈值流程' : '模拟触发未通过前置检查'));
      void refreshDiagnostics();
    } finally {
      setIsSimulatingThreshold(false);
    }
  };

  const formatRemaining = (endMs: number) => {
    const sec = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const formatElapsed = (secs?: number) => {
    const total = Math.max(0, Math.floor(secs || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}分${String(s).padStart(2, '0')}秒`;
  };

  const getPermLabel = (aiId: string) => {
    const lv = permissionManager.getAiConfig(aiId)?.permissions?.app_time_limit || 'ASK';
    if (lv === 'ALLOW') return '允许';
    if (lv === 'DENY') return '禁止';
    return '询问';
  };

  const logsNewestFirst = Array.isArray(nativeDiag?.logs)
    ? [...nativeDiag.logs].reverse().slice(0, 40)
    : [];

  return (
    <div className="relative w-full h-full flex flex-col bg-white dark:bg-zinc-950 text-[#243040] dark:text-white font-sans overflow-hidden select-none">
      {toastMsg && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-xs shadow-xl max-w-[90%] text-center">
          {toastMsg}
        </div>
      )}

      {/* Header */}
      <div className="h-13 px-3 bg-white dark:bg-zinc-900/95 border-b border-[#D9EAF7] dark:border-zinc-800 flex items-center justify-between shrink-0 z-20">
        <PressableButton
          onClick={onBack}
          expandHitArea
          className="flex items-center gap-1.5 text-xs text-[#5B6B7C] dark:text-zinc-300 font-medium px-2.5 py-1.5 rounded-xl bg-[#F3FAFF] dark:bg-zinc-800 border border-[#D9EAF7] dark:border-transparent cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>返回权限</span>
        </PressableButton>

        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-xl bg-[#EAF7FF] dark:bg-indigo-500/20 border border-[#9DD8F5] dark:border-indigo-500/30 flex items-center justify-center text-[#59B6E8] dark:text-indigo-400">
            <Lock className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold leading-tight">AI 限时锁屏与防沉迷</h2>
            <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 leading-tight">
              Android 原生后台监测 · 全屏锁层与矢量锁扣
            </p>
          </div>
        </div>

        <PressableButton
          onClick={() => void refreshDiagnostics()}
          expandHitArea
          className="p-1.5 rounded-xl text-[#5B6B7C] dark:text-zinc-400 hover:bg-[#F3FAFF] dark:hover:bg-zinc-800 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
        </PressableButton>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {/* Master Switch & Native Overlay Readiness */}
        <div className="p-3 rounded-2xl bg-[#F7FBFF] dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-bold">启用 AI 指定应用限时锁定</h3>
              <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
                完全由 Android 原生后台监测并触发提醒、宽限倒数与全屏锁定，不依赖小手机常驻前台。
              </p>
            </div>
            <ElasticToggle
              checked={config.enabled}
              onChange={(v) => void appTimeLimitStore.setMasterEnabled(v)}
              accent="sky"
              ariaLabel="启用应用限时锁定"
            />
          </div>

          <div className="pt-2 border-t border-[#D9EAF7] dark:border-zinc-800 flex items-center justify-between gap-2 flex-wrap text-[10px]">
            <span className="flex items-center gap-1 font-medium">
              {nativeDiag?.canDisplayOverlay ? (
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
              )}
              {nativeDiag?.isNativeAndroid
                ? nativeDiag.canDisplayOverlay
                  ? `原生全屏锁层已就绪 (${nativeDiag.accessibilityRunning ? '无障碍全屏覆盖' : '悬浮窗全屏覆盖'})`
                  : '原生全屏锁层未就绪：请先开启无障碍服务或悬浮窗权限'
                : 'Web 预览环境：已启用全屏矢量锁层预览与流程仿真'}
            </span>
            {nativeDiag?.isNativeAndroid && !nativeDiag.canDisplayOverlay && (
              <div className="flex gap-1.5">
                <button
                  onClick={() => void androidPermissionBridgeClient.openSystemSettings('accessibility')}
                  className="px-2 py-1 rounded-lg bg-amber-500 text-white font-bold flex items-center gap-1 cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>开启无障碍</span>
                </button>
                <button
                  onClick={() => void androidPermissionBridgeClient.openSystemSettings('floating_window')}
                  className="px-2 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 font-medium cursor-pointer"
                >
                  开启悬浮窗
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Single Unified Monitored App List Card (No duplicate picker!) */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListChecks className="w-4 h-4 text-[#59B6E8] dark:text-sky-400 shrink-0" />
              <div>
                <div className="font-bold">
                  当前受管控APP：{usageConfig.monitoredPackages.length}个
                </div>
                <div className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
                  名单来源：应用使用监测
                </div>
              </div>
            </div>
            {onOpenUsageStats && (
              <PressableButton
                onClick={onOpenUsageStats}
                className="px-3 py-1.5 rounded-xl bg-[#EAF7FF] hover:bg-[#D8F0FF] dark:bg-sky-500/20 dark:hover:bg-sky-500/30 text-[#0369A1] dark:text-sky-300 border border-[#9DD8F5] dark:border-sky-500/35 text-[11px] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <span>前往管理监测名单</span>
                <ExternalLink className="w-3 h-3" />
              </PressableButton>
            )}
          </div>

          {!usageConfig.enabled && (
            <div className="px-2.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>「应用使用监测」总开关已关闭，请前往监测页面开启后再使用后台限时锁定。</span>
            </div>
          )}

          {usageConfig.monitoredPackages.length === 0 ? (
            <div className="px-3 py-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-[11px] text-[#5B6B7C] dark:text-zinc-400">
              尚未勾选任何受管控 APP，所有规则复用「应用使用监测」中勾选的监测名单。
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {usageConfig.monitoredPackages.map((pkg) => (
                <span
                  key={pkg}
                  className="px-2 py-1 rounded-lg bg-[#F3FAFF] dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[10px] font-mono text-[#334155] dark:text-zinc-300"
                >
                  {pkg}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Global Threshold & Lock Parameters */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-bold flex items-center gap-1.5">
              <Sliders className="w-4 h-4 text-[#59B6E8] dark:text-sky-400" />
              <span>全局限时触发与锁定参数</span>
            </h3>
            <span className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
              适用于所有受管控 APP
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">连续阈值(分钟)</label>
              <StableTextInput
                value={thresholdMinutes}
                onValueChange={setThresholdMinutes}
                placeholder="30"
                className="w-full px-2.5 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">提醒宽限(秒)</label>
              <StableTextInput
                value={graceSeconds}
                onValueChange={setGraceSeconds}
                placeholder="45"
                className="w-full px-2.5 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">锁定时长(分钟)</label>
              <StableTextInput
                value={lockDurationMinutes}
                onValueChange={setLockDurationMinutes}
                placeholder="15"
                className="w-full px-2.5 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
            <label className="flex items-center gap-1.5">
              <ElasticToggle
                checked={earlyUnlockAllowed}
                onChange={setEarlyUnlockAllowed}
                accent="sky"
                size="sm"
                ariaLabel="允许提前解锁"
              />
              <span>允许提前解锁</span>
            </label>
            <label className="flex items-center gap-1.5">
              <ElasticToggle
                checked={emergencyExitEnabled}
                onChange={setEmergencyExitEnabled}
                accent="amber"
                size="sm"
                ariaLabel="允许紧急退出"
              />
              <span>允许紧急退出</span>
            </label>
          </div>

          {emergencyExitEnabled && (
            <div className="space-y-1">
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
                紧急退出 PIN（留空则仅二次确认）
              </label>
              <StableTextInput
                value={emergencyPin}
                onValueChange={setEmergencyPin}
                placeholder="可选 4~6 位数字 PIN"
                className="w-full px-2.5 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs font-mono"
              />
            </div>
          )}

          <PressableButton
            onClick={() => void handleSaveGlobalRule()}
            withRipple
            rippleTone="light"
            className="w-full py-2 rounded-xl bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-xs cursor-pointer"
          >
            保存并同步全局限时规则
          </PressableButton>
        </div>

        {/* Allowed AI Managers */}
        <div className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold">允许执行限时锁定的 AI 管理员</span>
            <span className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
              {config.allowedAiIds.length === 0
                ? '未限定（按角色独立权限匹配）'
                : `已选 ${config.allowedAiIds.length} 位`}
            </span>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {characters.map((c) => {
              const selected = config.allowedAiIds.includes(c.id);
              const permLabel = getPermLabel(c.id);
              return (
                <button
                  key={c.id}
                  onClick={() => void appTimeLimitStore.toggleAllowedAi(c.id, !selected)}
                  className={`px-2.5 py-1 rounded-xl border text-[11px] cursor-pointer transition flex items-center gap-1 ${
                    selected
                      ? 'bg-[#EAF7FF] dark:bg-sky-600/25 border-[#59B6E8] dark:border-sky-500 text-[#0369A1] dark:text-sky-200 font-bold'
                      : 'bg-[#F3FAFF] dark:bg-zinc-800 border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300'
                  }`}
                >
                  <span>{c.name}</span>
                  <span className="text-[9px] opacity-75">({permLabel})</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Split Manual Testing Section (Lock Animation / Unlock Animation / Threshold Simulation) */}
        <div className="p-3.5 rounded-2xl bg-[#F7FBFF] dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 text-xs">
          <h3 className="font-bold flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-[#59B6E8] dark:text-sky-400" />
            <span>分项手动测试工具</span>
          </h3>
          <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 leading-relaxed">
            「测试上锁动画」与「测试解锁动画」直接调用真实全屏锁定层与同一矢量锁具播放约 4 秒动画，结束后自动退出；「模拟达到使用阈值」完整走真实监测名单、AI权限与ASK、提醒文案、宽限期倒数与锁屏链路。
          </p>
          <div className="grid grid-cols-2 gap-2">
            <PressableButton
              onClick={() => void handleTestLockAnimation()}
              disabled={isTestingLockAnim || isTestingUnlockAnim}
              className="py-2.5 px-2.5 rounded-xl bg-[#FFF5F5] hover:bg-[#FFE8E8] dark:bg-[#241216] dark:hover:bg-[#33181D] border border-[#F5C2C2] dark:border-[#5C262A] text-[#D94F4F] dark:text-[#EF6464] font-bold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>{isTestingLockAnim ? '播放中...' : '测试上锁动画'}</span>
            </PressableButton>

            <PressableButton
              onClick={() => void handleTestUnlockAnimation()}
              disabled={isTestingLockAnim || isTestingUnlockAnim}
              className="py-2.5 px-2.5 rounded-xl bg-[#F0F9FF] hover:bg-[#E0F2FE] dark:bg-[#0F2438] dark:hover:bg-[#16324E] border border-[#BAE6FD] dark:border-[#234E73] text-[#399BD6] dark:text-[#4DAFE8] font-bold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5 shrink-0" />
              <span>{isTestingUnlockAnim ? '播放中...' : '测试解锁动画'}</span>
            </PressableButton>
          </div>

          <PressableButton
            onClick={() => void handleSimulateThreshold()}
            disabled={isSimulatingThreshold}
            withRipple
            rippleTone="light"
            className="w-full py-2.5 px-2.5 rounded-xl bg-[#0EA5E9] hover:bg-[#0284C7] dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 shrink-0" />
            <span>{isSimulatingThreshold ? '触发中...' : '模拟达到使用阈值'}</span>
          </PressableButton>
        </div>

        {/* Active Locks Section */}
        {activeLocks.length > 0 && (
          <div className="space-y-2">
            <h3 className="px-1 text-[11px] font-bold text-[#5B6B7C] dark:text-zinc-400">
              正在生效中的限时锁定 ({activeLocks.length})
            </h3>
            {activeLocks.map((lock) => (
              <div
                key={lock.lockId}
                className="p-3 rounded-2xl bg-[#FEF3C7]/40 dark:bg-amber-500/10 border border-[#FDE68A] dark:border-amber-500/30 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold">
                      {lock.targetAppName} · 管理员 {lock.aiName}
                    </div>
                    <div className="text-[10px] font-mono text-[#B45309] dark:text-amber-300 flex items-center gap-1 mt-0.5">
                      <Clock className="w-3 h-3" />
                      剩余 {formatRemaining(lock.lockEndTime)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <PressableButton
                      onClick={() => appLockManager.showInAppLockPreview(lock)}
                      className="px-2.5 py-1 rounded-xl bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[11px] font-bold cursor-pointer"
                    >
                      查看锁层
                    </PressableButton>
                    <PressableButton
                      onClick={() =>
                        void appLockManager.handleLockExpiredOrEarlyUnlock(
                          lock.lockId,
                          '管理员已手动提前解除锁定...'
                        )
                      }
                      className="px-2.5 py-1 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Unlock className="w-3 h-3" />
                      <span>提前解锁</span>
                    </PressableButton>
                  </div>
                </div>
                <p className="text-[11px] text-[#5B6B7C] dark:text-zinc-300">{lock.reason}</p>
              </div>
            ))}
          </div>
        )}

        {/* Real-Time Native Diagnostics Panel */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-bold flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-[#59B6E8] dark:text-sky-400" />
              <span>原生监测状态与诊断面板</span>
            </h3>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-lg bg-[#EAF7FF] dark:bg-zinc-800 text-[#0369A1] dark:text-sky-300">
              {nativeDiag?.monitorState || 'IDLE'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] bg-[#F7FBFF] dark:bg-zinc-950 p-2.5 rounded-xl border border-[#D9EAF7] dark:border-zinc-800">
            <div>
              <span className="text-[#5B6B7C] dark:text-zinc-400">当前前台：</span>
              <span className="font-mono font-semibold">
                {nativeDiag?.foregroundAppName || nativeDiag?.foregroundPackage || '--'}
              </span>
            </div>
            <div>
              <span className="text-[#5B6B7C] dark:text-zinc-400">在监测名单内：</span>
              <span className="font-semibold">
                {nativeDiag?.foregroundInMonitoredPackages ? '是' : '否'}
              </span>
            </div>
            <div>
              <span className="text-[#5B6B7C] dark:text-zinc-400">连续已用：</span>
              <span className="font-mono font-semibold">
                {formatElapsed(nativeDiag?.continuousElapsedSeconds)} / {config.globalRule.thresholdMinutes}m
              </span>
            </div>
            <div>
              <span className="text-[#5B6B7C] dark:text-zinc-400">锁层状态：</span>
              <span className="font-mono font-semibold">
                {nativeDiag?.overlayLifecycleState || 'IDLE'} ({nativeDiag?.activeWindowType || 'NONE'})
              </span>
            </div>
            <div>
              <span className="text-[#5B6B7C] dark:text-zinc-400">待锁定宽限：</span>
              <span className="font-mono">
                {nativeDiag?.pendingGracePackage
                  ? `${nativeDiag.pendingGracePackage} (止于 ${formatTimeShort(nativeDiag.pendingGraceEndsAt)})`
                  : '无'}
              </span>
            </div>
            <div>
              <span className="text-[#5B6B7C] dark:text-zinc-400">上次提醒/锁定：</span>
              <span className="font-mono">
                {formatTimeShort(nativeDiag?.lastWarningAt)} / {formatTimeShort(nativeDiag?.lastLockAt)}
              </span>
            </div>
          </div>

          {nativeDiag?.lastEventDetail && (
            <div className="text-[11px] text-[#334155] dark:text-zinc-300 px-1">
              最新状态说明：{nativeDiag.lastEventDetail}
            </div>
          )}

          {nativeDiag?.lastFailureReason && (
            <div className="px-2.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 text-[11px] text-rose-700 dark:text-rose-300">
              最近拦截/失败原因：{nativeDiag.lastFailureReason}
            </div>
          )}
        </div>

        {/* Native Monitor Logs */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-bold flex items-center gap-1.5">
              <Terminal className="w-4 h-4 text-[#59B6E8] dark:text-sky-400" />
              <span>原生监测流水日志</span>
            </h3>
            <span className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
              最近 {logsNewestFirst.length} 条
            </span>
          </div>

          {logsNewestFirst.length === 0 ? (
            <div className="p-3 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-[11px] text-[#5B6B7C] dark:text-zinc-400 text-center">
              {nativeDiag?.isNativeAndroid
                ? '暂无原生监测触发日志'
                : '原生监测流水日志将在 Android APK 真机运行时自动记录'}
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
              {logsNewestFirst.map((entry, idx) => (
                <div
                  key={`${entry.timestamp}_${idx}`}
                  className="p-2 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-[10px] space-y-0.5"
                >
                  <div className="flex items-center justify-between font-mono text-[#5B6B7C] dark:text-zinc-400">
                    <span>
                      {formatTimeShort(entry.timestamp)} · {entry.state} · {entry.event}
                    </span>
                    {entry.errorCode && (
                      <span className="text-rose-600 dark:text-rose-400 font-bold">
                        {entry.errorCode}
                      </span>
                    )}
                  </div>
                  <div className="text-[#243040] dark:text-zinc-200">
                    {entry.appName || entry.packageName ? `[${entry.appName || entry.packageName}] ` : ''}
                    {entry.detail}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
