import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  Lock,
  Unlock,
  Plus,
  Trash2,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Play,
  ExternalLink,
  Smartphone,
  Clock,
} from 'lucide-react';
import {
  appTimeLimitStore,
  AppTimeLimitConfig,
  ActiveAppLock,
} from '../../../lib/agent/AppTimeLimitStore';
import { appLockManager } from '../../../lib/agent/AppLockManager';
import {
  androidPermissionBridgeClient,
  InstalledAppInfo,
  NativeAppLockDiagnostics,
} from '../../../lib/agent/AndroidPermissionBridgeClient';
import { loadCharacters } from '../../../lib/storage';
import { AiCharacter } from '../../../types';
import { PressableButton, ElasticToggle } from '../../ui/interaction';
import { StableTextInput } from '../../common/StableTextInput';

interface AppLockSettingsViewProps {
  onBack: () => void;
}

export const AppLockSettingsView: React.FC<AppLockSettingsViewProps> = ({ onBack }) => {
  const [config, setConfig] = useState<AppTimeLimitConfig>(() => appTimeLimitStore.getConfig());
  const [activeLocks, setActiveLocks] = useState<ActiveAppLock[]>(() => appTimeLimitStore.getActiveLocks());
  const [nativeDiag, setNativeDiag] = useState<NativeAppLockDiagnostics | null>(null);
  const [installedApps, setInstalledApps] = useState<InstalledAppInfo[]>([]);
  const [characters, setCharacters] = useState<AiCharacter[]>(() => loadCharacters());
  const [toastMsg, setToastMsg] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTestingLock, setIsTestingLock] = useState(false);

  // Rule form state
  const [packageName, setPackageName] = useState('');
  const [appName, setAppName] = useState('');
  const [thresholdMinutes, setThresholdMinutes] = useState('30');
  const [graceSeconds, setGraceSeconds] = useState('45');
  const [lockDurationMinutes, setLockDurationMinutes] = useState('15');
  const [earlyUnlockAllowed, setEarlyUnlockAllowed] = useState(true);
  const [emergencyExitEnabled, setEmergencyExitEnabled] = useState(true);
  const [emergencyPin, setEmergencyPin] = useState('');

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3200);
  };

  const refreshAll = async () => {
    setIsRefreshing(true);
    try {
      const [diag, appsRes] = await Promise.all([
        androidPermissionBridgeClient.getNativeAppLockStatus(),
        androidPermissionBridgeClient.getInstalledLaunchableApps(),
      ]);
      setNativeDiag(diag);
      if (appsRes.success && Array.isArray(appsRes.apps)) {
        setInstalledApps(appsRes.apps);
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    setCharacters(loadCharacters());
    const unsub = appTimeLimitStore.subscribe((snap) => {
      setConfig(snap.config);
      setActiveLocks(snap.activeLocks);
    });
    void refreshAll();
    const timer = setInterval(() => {
      setActiveLocks(appTimeLimitStore.getActiveLocks());
    }, 1000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, []);

  const handleSaveRule = async () => {
    const pkg = packageName.trim();
    const name = appName.trim() || pkg;
    if (!pkg || !name) {
      showToast('请选择或填写目标应用包名与应用名称');
      return;
    }
    const matchedIcon = installedApps.find((a) => a.packageName === pkg)?.iconDataUrl;
    await appTimeLimitStore.createOrUpdateRule({
      packageName: pkg,
      appName: name,
      iconDataUrl: matchedIcon,
      thresholdMinutes: Math.max(1, parseInt(thresholdMinutes, 10) || 30),
      graceSeconds: Math.max(10, parseInt(graceSeconds, 10) || 45),
      lockDurationMinutes: Math.max(1, parseInt(lockDurationMinutes, 10) || 15),
      earlyUnlockAllowed,
      emergencyExitEnabled,
      emergencyPin,
      enabled: true,
    });
    setPackageName('');
    setAppName('');
    showToast(`已保存并同步【${name}】限时锁定规则`);
  };

  const handleTriggerPreviewLock = async (ruleId?: string) => {
    setIsTestingLock(true);
    try {
      const rule = ruleId
        ? config.rules.find((r) => r.id === ruleId)
        : config.rules[0] || {
            id: 'preview_rule',
            packageName: packageName.trim() || 'com.ss.android.ugc.aweme',
            appName: appName.trim() || '测试短视频应用',
            thresholdMinutes: Math.max(1, parseInt(thresholdMinutes, 10) || 30),
            graceSeconds: 45,
            lockDurationMinutes: Math.max(1, parseInt(lockDurationMinutes, 10) || 10),
            earlyUnlockAllowed: true,
            emergencyExitEnabled: true,
            emergencyPin: emergencyPin.trim(),
            enabled: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };

      if (!rule) return;
      const ai =
        characters.find((c) => config.allowedAiIds.includes(c.id)) ||
        characters[0] || {
          id: 'default_ai',
          name: 'AI 管理员',
          avatar: '',
          wxid: 'ai_admin',
          persona: '细心关心用户休息的好友',
        };

      await appLockManager.activateLockNow(rule, ai as AiCharacter, rule.thresholdMinutes, true);
      showToast(`已触发【${rule.appName}】锁定卡片与约 4 秒入场动画`);
    } finally {
      setIsTestingLock(false);
    }
  };

  const formatRemaining = (endMs: number) => {
    const sec = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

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
              独立于悬浮气泡 · 超时提醒后锁屏
            </p>
          </div>
        </div>

        <PressableButton
          onClick={refreshAll}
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
                达到阈值后先发聊天警告并倒数宽限期，继续使用则锁定指定时长。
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
                  ? `原生锁屏遮罩已就绪 (${nativeDiag.accessibilityRunning ? '无障碍覆盖' : '悬浮窗覆盖'})`
                  : '原生锁屏遮罩未就绪：需开启无障碍服务或悬浮窗权限'
                : 'Web 预览环境：支持在应用内完整体验锁屏卡片与约 4 秒动画'}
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

        {/* Allowed AI Managers */}
        <div className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold">允许执行限时锁定的 AI 管理员</span>
            <span className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
              {config.allowedAiIds.length === 0 ? '未限定（按角色独立权限匹配）' : `已选 ${config.allowedAiIds.length} 位`}
            </span>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {characters.map((c) => {
              const selected = config.allowedAiIds.includes(c.id);
              return (
                <button
                  key={c.id}
                  onClick={() => void appTimeLimitStore.toggleAllowedAi(c.id, !selected)}
                  className={`px-2.5 py-1 rounded-xl border text-[11px] cursor-pointer transition ${
                    selected
                      ? 'bg-[#EAF7FF] dark:bg-indigo-600/25 border-[#59B6E8] dark:border-indigo-500 text-[#0369A1] dark:text-indigo-200 font-bold'
                      : 'bg-[#F3FAFF] dark:bg-zinc-800 border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300'
                  }`}
                >
                  {c.name}
                </button>
              );
            })}
          </div>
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
                      查看卡片
                    </PressableButton>
                    <PressableButton
                      onClick={() => void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '管理员已手动提前解除锁定...')}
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

        {/* Add New App Time Limit Rule */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-bold flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-[#59B6E8] dark:text-indigo-400" />
              <span>添加 / 更新应用限时规则</span>
            </h3>
            <PressableButton
              onClick={() => void handleTriggerPreviewLock()}
              disabled={isTestingLock}
              className="px-2.5 py-1 rounded-xl bg-[#EAF7FF] dark:bg-indigo-500/20 text-[#0369A1] dark:text-indigo-300 border border-[#9DD8F5] dark:border-indigo-500/30 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>{isTestingLock ? '生成理由中...' : '测试锁屏与4秒动画'}</span>
            </PressableButton>
          </div>

          {installedApps.length > 0 && (
            <div className="space-y-1">
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">快速选择手机已安装应用：</label>
              <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                {installedApps.slice(0, 20).map((app) => (
                  <button
                    key={app.packageName}
                    onClick={() => {
                      setPackageName(app.packageName);
                      setAppName(app.appName);
                    }}
                    className={`px-2 py-1 rounded-xl border text-[10px] shrink-0 flex items-center gap-1 cursor-pointer ${
                      packageName === app.packageName
                        ? 'bg-[#EAF7FF] dark:bg-indigo-600/30 border-[#59B6E8] font-bold'
                        : 'bg-[#F7FBFF] dark:bg-zinc-800 border-[#D9EAF7] dark:border-zinc-700'
                    }`}
                  >
                    <Smartphone className="w-3 h-3" />
                    <span>{app.appName}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">应用名称</label>
              <StableTextInput
                value={appName}
                onValueChange={setAppName}
                placeholder="例如：抖音 / 哔哩哔哩"
                className="w-full px-2.5 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">Android 包名</label>
              <StableTextInput
                value={packageName}
                onValueChange={setPackageName}
                placeholder="com.ss.android.ugc.aweme"
                className="w-full px-2.5 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs font-mono"
              />
            </div>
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
                ariaLabel="允许AI或管理员提前解锁"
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
              <label className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">紧急退出 PIN（留空则仅二次确认）</label>
              <StableTextInput
                value={emergencyPin}
                onValueChange={setEmergencyPin}
                placeholder="可选 4~6 位数字 PIN"
                className="w-full px-2.5 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs font-mono"
              />
            </div>
          )}

          <PressableButton
            onClick={() => void handleSaveRule()}
            withRipple
            rippleTone="light"
            className="w-full py-2 rounded-xl bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-bold text-xs cursor-pointer"
          >
            保存并同步应用限时规则
          </PressableButton>
        </div>

        {/* Saved Rules List */}
        <div className="space-y-2">
          <div className="px-1 text-[11px] font-bold text-[#5B6B7C] dark:text-zinc-400">
            已配置的指定应用限时规则 ({config.rules.length})
          </div>
          {config.rules.length === 0 ? (
            <div className="p-5 rounded-2xl bg-[#F7FBFF] dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 text-center text-xs text-[#5B6B7C] dark:text-zinc-400">
              尚未添加限制应用，请在上方选择已安装应用或输入包名添加。
            </div>
          ) : (
            config.rules.map((rule) => (
              <div
                key={rule.id}
                className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold">{rule.appName}</div>
                    <div className="text-[10px] font-mono text-[#5B6B7C] dark:text-zinc-400 truncate">
                      {rule.packageName}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => void handleTriggerPreviewLock(rule.id)}
                      className="px-2 py-1 rounded-lg bg-[#EAF7FF] dark:bg-indigo-500/20 text-[#0369A1] dark:text-indigo-300 text-[10px] font-bold cursor-pointer"
                    >
                      立即测试锁定
                    </button>
                    <ElasticToggle
                      checked={rule.enabled}
                      onChange={(v) => void appTimeLimitStore.toggleRule(rule.id, v)}
                      accent="sky"
                      size="sm"
                      ariaLabel="启用该应用限时规则"
                    />
                    <button
                      onClick={() => void appTimeLimitStore.deleteRule(rule.id)}
                      className="p-1 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 flex items-center gap-3 font-mono">
                  <span>阈值 {rule.thresholdMinutes}m</span>
                  <span>宽限 {rule.graceSeconds}s</span>
                  <span>锁定 {rule.lockDurationMinutes}m</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
