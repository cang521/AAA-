import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  Shield,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  Search,
  ExternalLink,
  ChevronRight,
  Smartphone,
  Eye,
  Bell,
  Sliders,
  Sparkles,
  Info,
  X,
  Volume2,
  Camera,
  Mic,
  MapPin,
  Cpu,
  Layers,
  History,
  FileText,
  Lock,
  Battery,
  BatteryCharging,
  Activity,
  BarChart3,
  AlarmClock,
} from 'lucide-react';
import {
  CapabilityStatus,
  SystemCapabilityId,
  SystemCapabilityDef,
  CapabilityDiagnosticResult,
  AiPermissionLevel,
  AiPermissionItemDef,
  SceneId,
  SceneRuleConfig,
  PermissionChangedEvent,
} from '../../lib/agent/types';
import {
  systemCapabilityManager,
  SYSTEM_CAPABILITIES_LIST,
} from '../../lib/agent/SystemCapabilityManager';
import {
  permissionManager,
  AI_PERMISSION_ITEMS,
  ScreenViewPolicy,
  ScreenViewAccessLog,
} from '../../lib/agent/PermissionManager';
import { aiCapabilityGuard } from '../../lib/agent/AiCapabilityGuard';
import { loadCharacters } from '../../lib/storage';
import { loadApiSettings } from '../../lib/apiConfigStore';
import { AiCharacter } from '../../types';
import { PressableButton, ElasticToggle } from '../ui/interaction';
import {
  androidPermissionBridgeClient,
  NotificationDiagnostics,
  NativeScreenViewDiagnostics,
} from '../../lib/agent/AndroidPermissionBridgeClient';
import { nativeNotificationService } from '../../lib/NativeNotificationService';
import {
  deviceContextManager,
  DeviceDiagnosticsSnapshot,
} from '../../lib/agent/DeviceContextManager';
import {
  getBackgroundEvaluationServiceStatus,
  getNativeWorkerStatus,
  startBackgroundEvaluationService,
  stopBackgroundEvaluationService,
  NativeBackgroundServiceStatus,
  NativeWorkerStatus,
} from '../../lib/proactive/proactiveNativeBridge';
import { AppUsageStatsView } from './permissions/AppUsageStatsView';
import { ScheduledWakeupView } from './permissions/ScheduledWakeupView';
import { AppLockSettingsView } from './permissions/AppLockSettingsView';
import { screenViewPipeline, ScreenViewResult } from '../../lib/agent/ScreenViewPipeline';

interface AiPermissionsAppProps {
  onBackToLauncher: () => void;
  onOpenActivityLogs?: () => void;
}

export const AiPermissionsApp: React.FC<AiPermissionsAppProps> = ({
  onBackToLauncher,
  onOpenActivityLogs,
}) => {
  // Sub-view navigation inside AI Permissions
  const [subView, setSubView] = useState<'main' | 'usage_stats' | 'wakeups' | 'app_locks'>('main');

  // Tabs: 1. 系统权限, 2. AI权限, 3. 场景规则
  const [activeTab, setActiveTab] = useState<'system' | 'ai' | 'scene'>('system');

  // Master switch "今天别打扰我"
  const [dndToday, setDndToday] = useState(aiCapabilityGuard.isPaused());

  // System Capability state
  const [sysStatuses, setSysStatuses] = useState(systemCapabilityManager.getAllStatuses());
  const [isCheckingAll, setIsCheckingAll] = useState(false);
  const [activeDiagnostic, setActiveDiagnostic] = useState<CapabilityDiagnosticResult | null>(null);
  const [fallbackModalCap, setFallbackModalCap] = useState<SystemCapabilityDef | null>(null);
  const [apkRequirementCap, setApkRequirementCap] = useState<SystemCapabilityDef | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [notifDiag, setNotifDiag] = useState<NotificationDiagnostics | null>(null);
  const [deviceDiag, setDeviceDiag] = useState<DeviceDiagnosticsSnapshot | null>(null);
  const [isRefreshingDeviceDiag, setIsRefreshingDeviceDiag] = useState(false);
  const [lastNotifTestResult, setLastNotifTestResult] = useState<{
    code: string;
    message: string;
    success: boolean;
  } | null>(null);
  const [isSendingTestNotif, setIsSendingTestNotif] = useState(false);
  const [bgServiceStatus, setBgServiceStatus] = useState<NativeBackgroundServiceStatus | null>(null);
  const [bgWorkerStatus, setBgWorkerStatus] = useState<NativeWorkerStatus | null>(null);
  const [isTogglingBgService, setIsTogglingBgService] = useState(false);
  const [isTestingScreenView, setIsTestingScreenView] = useState(false);
  const [isTestingManualFallback, setIsTestingManualFallback] = useState(false);
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [screenTestResult, setScreenTestResult] = useState<ScreenViewResult | null>(null);
  const [screenViewDiag, setScreenViewDiag] = useState<NativeScreenViewDiagnostics | null>(null);
  const [screenViewPolicy, setScreenViewPolicy] = useState<ScreenViewPolicy>(
    permissionManager.getScreenViewPolicy()
  );
  const [screenViewLogs, setScreenViewLogs] = useState<ScreenViewAccessLog[]>(
    permissionManager.getScreenViewAccessLogs()
  );

  // AI independent permissions state
  const [characters, setCharacters] = useState<AiCharacter[]>([]);
  const [selectedAiId, setSelectedAiId] = useState<string>('');
  const [aiConfigs, setAiConfigs] = useState(permissionManager.getAllAiConfigs());
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  // Scene rules state
  const [sceneRules, setSceneRules] = useState(permissionManager.getAllSceneRules());
  const [selectedSceneId, setSelectedSceneId] = useState<SceneId>('short_video');

  // Subscribe to changes
  useEffect(() => {
    const chars = loadCharacters();
    setCharacters(chars);
    if (chars.length > 0) {
      setSelectedAiId(chars[0].id);
    }

    const unsubSys = systemCapabilityManager.subscribe(() => {
      setSysStatuses(systemCapabilityManager.getAllStatuses());
    });

    const unsubPerm = permissionManager.subscribe(() => {
      setAiConfigs(permissionManager.getAllAiConfigs());
      setSceneRules(permissionManager.getAllSceneRules());
      setDndToday(aiCapabilityGuard.isPaused());
      setScreenViewPolicy(permissionManager.getScreenViewPolicy());
      setScreenViewLogs(permissionManager.getScreenViewAccessLogs());
    });

    const unsubGuard = aiCapabilityGuard.subscribe((snap) => {
      setDndToday(snap.paused);
    });

    const refreshScreenDiagAndLogs = () => {
      androidPermissionBridgeClient.getScreenViewDiagnostics().then(setScreenViewDiag).catch(() => {});
      androidPermissionBridgeClient
        .consumeNativeScreenViewLogs()
        .then((logs) => {
          if (logs.length > 0) permissionManager.importNativeScreenViewLogs(logs);
        })
        .catch(() => {});
    };

    // Auto-check real permissions on mount
    systemCapabilityManager.recheckAll();
    androidPermissionBridgeClient.getNotificationDiagnostics().then(setNotifDiag).catch(() => {});
    deviceContextManager.getDiagnosticsSnapshot(true, { caller: 'user_ui' }).then(setDeviceDiag).catch(() => {});
    getBackgroundEvaluationServiceStatus().then(setBgServiceStatus).catch(() => {});
    getNativeWorkerStatus().then(setBgWorkerStatus).catch(() => {});
    refreshScreenDiagAndLogs();

    // Recheck immediately when user returns to app from Android Settings
    const handleFocusReturn = () => {
      void aiCapabilityGuard.reconcileWithNativeOnResume();
      systemCapabilityManager.recheckAll();
      androidPermissionBridgeClient.getNotificationDiagnostics().then(setNotifDiag).catch(() => {});
      deviceContextManager.getDiagnosticsSnapshot(true, { caller: 'user_ui' }).then(setDeviceDiag).catch(() => {});
      getBackgroundEvaluationServiceStatus().then(setBgServiceStatus).catch(() => {});
      getNativeWorkerStatus().then(setBgWorkerStatus).catch(() => {});
      refreshScreenDiagAndLogs();
    };
    window.addEventListener('focus', handleFocusReturn);

    return () => {
      window.removeEventListener('focus', handleFocusReturn);
      unsubSys();
      unsubPerm();
      unsubGuard();
    };
  }, []);

  const triggerToast = (msg: string) => {
    setStatusMessage(msg);
    setTimeout(() => setStatusMessage(''), 3500);
  };

  const handleToggleDnd = () => {
    const next = !dndToday;
    permissionManager.setDoNotDisturbToday(next);
    setDndToday(next);
    triggerToast(
      next
        ? '已开启【今天别打扰我】：所有 AI 系统与主动能力已暂停，普通聊天仅回复纯文字'
        : '已关闭【今天别打扰我】，已恢复原有权限设置'
    );
  };

  const handleRefreshDeviceDiag = async () => {
    setIsRefreshingDeviceDiag(true);
    try {
      const snap = await deviceContextManager.getDiagnosticsSnapshot(true, { caller: 'user_ui' });
      setDeviceDiag(snap);
    } finally {
      setIsRefreshingDeviceDiag(false);
    }
  };

  const handleRefreshBgStatus = async () => {
    const [svc, wrk] = await Promise.all([
      getBackgroundEvaluationServiceStatus().catch(() => null),
      getNativeWorkerStatus().catch(() => null),
    ]);
    if (svc) setBgServiceStatus(svc);
    if (wrk) setBgWorkerStatus(wrk);
  };

  const handleToggleBgService = async () => {
    setIsTogglingBgService(true);
    try {
      const currentlyRunning = Boolean(bgServiceStatus?.running);
      const res = currentlyRunning
        ? await stopBackgroundEvaluationService()
        : await startBackgroundEvaluationService();
      triggerToast(res.message);
      await handleRefreshBgStatus();
    } finally {
      setIsTogglingBgService(false);
    }
  };

  const handleTestScreenView = async () => {
    setIsTestingScreenView(true);
    try {
      const targetAi = characters.find((c) => c.id === selectedAiId) || characters[0];
      const result = await screenViewPipeline.captureAndAnalyzeScreenOnce({
        aiId: targetAi?.id || 'system_screen_test',
        aiName: targetAi?.name || '小手机测试助手',
        trigger: '权限中心无障碍单次屏幕查看与识别测试',
        triggerType: 'manual_accessibility_diagnostic',
        callSite: 'AiPermissionsApp.handleTestScreenView',
        reason: '用户在 AI权限中心 主动测试无障碍单次截屏识图',
        source: 'AI权限中心-无障碍单次屏幕查看诊断',
        isAutonomous: false,
        isManualDiagnosticTest: true,
      });
      setScreenTestResult(result);
      triggerToast(
        result.success
          ? '无障碍单次屏幕查看与识别成功，临时画面已立即释放'
          : result.error || '未能完成无障碍屏幕查看测试'
      );
      await systemCapabilityManager.recheckAll();
      const diag = await androidPermissionBridgeClient.getScreenViewDiagnostics().catch(() => null);
      if (diag) setScreenViewDiag(diag);
    } finally {
      setIsTestingScreenView(false);
    }
  };

  const handleTestManualMediaProjectionFallback = async () => {
    setIsTestingManualFallback(true);
    try {
      const targetAi = characters.find((c) => c.id === selectedAiId) || characters[0];
      const result = await screenViewPipeline.runManualMediaProjectionDiagnostic({
        aiId: targetAi?.id || 'system_screen_test',
        aiName: targetAi?.name || '系统诊断(手动备用)',
        reason: '手动备用诊断按钮测试',
      });
      setScreenTestResult(result);
      triggerToast(
        result.success
          ? '手动备用单帧捕获与识别完成，临时图像已销毁'
          : result.error || '手动备用捕获未完成'
      );
    } finally {
      setIsTestingManualFallback(false);
    }
  };

  const handleRecheckAll = async () => {
    setIsCheckingAll(true);
    triggerToast('正在读取系统底层真实权限状态...');
    await systemCapabilityManager.recheckAll();
    const [diag, devSnap, svc, wrk, svDiag] = await Promise.all([
      androidPermissionBridgeClient.getNotificationDiagnostics().catch(() => null),
      deviceContextManager.getDiagnosticsSnapshot(true, { caller: 'user_ui' }).catch(() => null),
      getBackgroundEvaluationServiceStatus().catch(() => null),
      getNativeWorkerStatus().catch(() => null),
      androidPermissionBridgeClient.getScreenViewDiagnostics().catch(() => null),
    ]);
    if (diag) setNotifDiag(diag);
    if (devSnap) setDeviceDiag(devSnap);
    if (svc) setBgServiceStatus(svc);
    if (wrk) setBgWorkerStatus(wrk);
    if (svDiag) setScreenViewDiag(svDiag);
    setIsCheckingAll(false);
    triggerToast('系统真实权限检测已完成');
  };

  const handleSendTestNotification = async () => {
    setIsSendingTestNotif(true);
    try {
      const ts = Date.now();
      const res = await nativeNotificationService.notifyAiMessage(
        { id: 'test_ai_notification', name: '小手机通知测试' },
        '如果你看到了这条消息，Android系统通知链已经接通。',
        {
          messageId: `test_${ts}`,
          bubbleIndex: 0,
          timestamp: ts,
          forceForTest: true,
          triggerSource: 'ai_permissions_test',
        }
      );
      const diag = await androidPermissionBridgeClient.getNotificationDiagnostics().catch(() => null);
      if (diag) setNotifDiag(diag);

      if (res.code === 'NOTIFICATION_POSTED') {
        const msg = '已向Android系统提交测试通知，请检查状态栏。';
        setLastNotifTestResult({ code: res.code, message: msg, success: true });
        triggerToast(msg);
      } else {
        const msg = res.message || '未通过 Android 原生通知链发送';
        setLastNotifTestResult({ code: res.code, message: msg, success: false });
        triggerToast(`${msg} (${res.code})`);
      }
    } catch (e: any) {
      const msg = e?.message || '发送测试通知异常';
      setLastNotifTestResult({ code: 'NOTIFICATION_TEST_ERROR', message: msg, success: false });
      triggerToast(msg);
    } finally {
      setIsSendingTestNotif(false);
    }
  };

  const counts = systemCapabilityManager.getCapabilityCounts();

  // Helper: render unified capability status badge
  const renderCapabilityStatusBadge = (status: CapabilityStatus) => {
    switch (status) {
      case 'GRANTED':
        return (
          <span className="px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[#166534] border border-[#86EFAC] dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30 text-[11px] font-semibold flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A] dark:bg-emerald-400 animate-pulse" />
            已授权
          </span>
        );
      case 'TEMPORARY':
        return (
          <span className="px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A] dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30 text-[11px] font-semibold flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#D97706] dark:bg-amber-400" />
            临时授权 / 使用时
          </span>
        );
      case 'DENIED':
        return (
          <span className="px-2 py-0.5 rounded-full bg-[#FEE2E2] text-[#991B1B] border border-[#FCA5A5] dark:bg-rose-500/15 dark:text-rose-400 dark:border-rose-500/30 text-[11px] font-semibold flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626] dark:bg-rose-400" />
            未授权
          </span>
        );
      case 'REQUEST_FAILED':
        return (
          <span className="px-2 py-0.5 rounded-full bg-[#FFEDD5] text-[#9A3412] border border-[#FDBA74] dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30 text-[11px] font-semibold flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#EA580C] dark:bg-orange-400" />
            获取失败
          </span>
        );
      case 'SETTINGS_REQUIRED':
        return (
          <span className="px-2 py-0.5 rounded-full bg-[#E0F2FE] text-[#075985] border border-[#7DD3FC] dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30 text-[11px] font-semibold flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#0284C7] dark:bg-blue-400" />
            需要系统设置
          </span>
        );
      case 'UNSUPPORTED':
        return (
          <span className="px-2 py-0.5 rounded-full bg-[#F1F5F9] text-[#475569] border border-[#CBD5E1] dark:bg-zinc-700/30 dark:text-zinc-400 dark:border-zinc-700/50 text-[11px] font-semibold flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#64748B] dark:bg-zinc-500" />
            当前设备不支持
          </span>
        );
      case 'NEED_APK':
      case 'NOT_IMPLEMENTED':
      default:
        return (
          <span className="px-2 py-0.5 rounded-full bg-[#F3E8FF] text-[#6B21A8] border border-[#D8B4FE] dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30 text-[11px] font-semibold flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#9333EA] dark:bg-purple-400" />
            需要安装 Android 原生 APK
          </span>
        );
    }
  };

  const handleRequestCapability = async (id: SystemCapabilityId) => {
    const res = await systemCapabilityManager.requestCapability(id);
    if (res.success) {
      triggerToast('权限授权成功');
    } else {
      triggerToast(res.error || '未完成授权，可点击【重新获取权限】重试');
    }
  };

  const handleOpenDiagnostics = (id: SystemCapabilityId) => {
    const result = systemCapabilityManager.runDiagnostics(id);
    setActiveDiagnostic(result);
  };

  const handleOpenFallbackDrawer = (cap: SystemCapabilityDef) => {
    setFallbackModalCap(cap);
  };

  // Currently selected AI Character
  const currentAi = characters.find((c) => c.id === selectedAiId) || characters[0];
  const currentAiConfig = currentAi ? aiConfigs[currentAi.id] : null;

  if (subView === 'usage_stats') {
    return (
      <AppUsageStatsView
        onBack={() => {
          setSubView('main');
          void handleRefreshDeviceDiag();
        }}
      />
    );
  }

  if (subView === 'wakeups') {
    return (
      <ScheduledWakeupView
        onBack={() => {
          setSubView('main');
          void systemCapabilityManager.recheckAll();
        }}
      />
    );
  }

  if (subView === 'app_locks') {
    return (
      <AppLockSettingsView
        onBack={() => {
          setSubView('main');
          void systemCapabilityManager.recheckAll();
        }}
        onOpenUsageStats={() => setSubView('usage_stats')}
      />
    );
  }

  return (
    <div className="relative w-full h-full flex flex-col bg-white dark:bg-zinc-950 text-[#243040] dark:text-white font-sans overflow-hidden select-none">
      {/* Status Toast */}
      {statusMessage && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-2xl bg-white dark:bg-zinc-900/95 border border-[#D9EAF7] dark:border-zinc-700 text-[#243040] dark:text-zinc-200 text-xs shadow-2xl backdrop-blur-md flex items-center gap-2 animate-in fade-in duration-200 max-w-[90%] text-center">
          <Info className="w-4 h-4 text-[#59B6E8] dark:text-indigo-400 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Header */}
      <div className="h-13 px-3 bg-white dark:bg-zinc-900/95 border-b border-[#D9EAF7] dark:border-zinc-800/80 flex items-center justify-between shrink-0 z-20 shadow-2xs">
        <PressableButton
          onClick={onBackToLauncher}
          expandHitArea
          className="flex items-center gap-1.5 text-xs text-[#5B6B7C] dark:text-zinc-300 hover:text-[#243040] dark:hover:text-white font-medium px-2.5 py-1.5 rounded-xl bg-[#F3FAFF] dark:bg-zinc-800/80 hover:bg-[#EAF7FF] dark:hover:bg-zinc-800 border border-[#D9EAF7] dark:border-transparent transition cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>桌面</span>
        </PressableButton>

        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-xl bg-[#EAF7FF] dark:bg-indigo-500/20 border border-[#9DD8F5] dark:border-indigo-500/30 flex items-center justify-center text-[#59B6E8] dark:text-indigo-400">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div className="text-left">
            <h2 className="text-sm font-bold text-[#243040] dark:text-zinc-100 leading-tight">AI 权限调度中心</h2>
            <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 leading-tight">四层权限安全调度与硬件连通</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {onOpenActivityLogs && (
            <PressableButton
              onClick={onOpenActivityLogs}
              expandHitArea
              className="p-1.5 rounded-xl text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-indigo-300 hover:bg-[#F3FAFF] dark:hover:bg-zinc-800/80 transition cursor-pointer"
              title="查看 AI 活动审计记录"
            >
              <FileText className="w-4 h-4" />
            </PressableButton>
          )}
          <PressableButton
            onClick={handleRecheckAll}
            disabled={isCheckingAll}
            expandHitArea
            className="p-1.5 rounded-xl text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-indigo-300 hover:bg-[#F3FAFF] dark:hover:bg-zinc-800/80 transition cursor-pointer"
            title="重新检测系统能力"
          >
            <RefreshCw className={`w-4 h-4 ${isCheckingAll ? 'animate-spin text-[#59B6E8] dark:text-indigo-400' : ''}`} />
          </PressableButton>
        </div>
      </div>

      {/* Top Banner: Master Mute & One-Click Summary */}
      <div className="p-3 bg-[#F7FBFF] dark:bg-zinc-900/60 border-b border-[#D9EAF7] dark:border-zinc-800/60 shrink-0 space-y-2.5">
        {/* "今天别打扰我" AI Capability Master Pause Switch */}
        <div className="flex items-center justify-between p-2.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800/80 shadow-2xs">
          <div className="flex items-center gap-2.5">
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${dndToday ? 'bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A] dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/30' : 'bg-[#F3FAFF] dark:bg-zinc-800 text-[#5B6B7C] dark:text-zinc-400'}`}>
              <Bell className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-[#243040] dark:text-zinc-200">今天别打扰我</span>
                {dndToday && (
                  <span className="px-1.5 py-0.2 rounded-md bg-[#FEF3C7] text-[#92400E] text-[10px] font-bold border border-[#FDE68A] dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/30">
                    全部 AI 能力已暂停
                  </span>
                )}
              </div>
              <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 mt-0.5 leading-relaxed">
                开启后暂停所有角色的主动消息、后台任务、定时唤醒、看屏、应用管控、定位感知与通知等全部系统能力（普通聊天仅文字回复）；不改动系统或原有权限，今日 24:00 自动恢复。
              </p>
            </div>
          </div>

          {/* Toggle Switch */}
          <ElasticToggle
            checked={dndToday}
            onChange={() => handleToggleDnd()}
            accent="amber"
            ariaLabel="今天别打扰我总暂停开关"
          />
        </div>

        {/* One-Click Check System Capability Bar */}
        <div className="flex items-center justify-between p-2.5 rounded-2xl bg-white dark:bg-gradient-to-r dark:from-indigo-950/40 dark:via-zinc-900 dark:to-zinc-900 border border-[#D9EAF7] dark:border-indigo-500/20 shadow-2xs">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-[#243040] dark:text-indigo-200 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-[#59B6E8] dark:text-indigo-400" />
                系统能力统计
              </span>
              <span className="px-2 py-0.5 rounded-full bg-[#EAF7FF] text-[#59B6E8] dark:bg-indigo-500/20 dark:text-indigo-300 text-[11px] font-mono font-bold border border-[#9DD8F5] dark:border-transparent">
                {counts.available} / {counts.total} 可用
              </span>
            </div>
            <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
              已授权 {counts.granted} · 临时 {counts.temporary} · 需要APK {counts.needApk} · 未授权 {counts.denied}
            </p>
          </div>

          <PressableButton
            onClick={handleRecheckAll}
            disabled={isCheckingAll}
            loading={isCheckingAll}
            withRipple
            rippleTone="light"
            className="px-3 py-1.5 rounded-xl bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isCheckingAll ? 'animate-spin' : ''}`} />
            <span>一键全面检测</span>
          </PressableButton>
        </div>

        {/* 3 Main Navigation Tabs */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F3FAFF] dark:bg-zinc-900/90 border border-[#D9EAF7] dark:border-zinc-800">
          <PressableButton
            onClick={() => setActiveTab('system')}
            pressScale={0.96}
            className={`py-1.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'system'
                ? 'bg-[#59B6E8] dark:bg-zinc-800 text-white dark:text-indigo-300 shadow-xs'
                : 'text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-zinc-200'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>1. 系统权限</span>
          </PressableButton>
          <PressableButton
            onClick={() => setActiveTab('ai')}
            pressScale={0.96}
            className={`py-1.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'ai'
                ? 'bg-[#59B6E8] dark:bg-zinc-800 text-white dark:text-indigo-300 shadow-xs'
                : 'text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-zinc-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>2. AI权限</span>
          </PressableButton>
          <PressableButton
            onClick={() => setActiveTab('scene')}
            pressScale={0.96}
            className={`py-1.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'scene'
                ? 'bg-[#59B6E8] dark:bg-zinc-800 text-white dark:text-indigo-300 shadow-xs'
                : 'text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-zinc-200'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>3. 场景规则</span>
          </PressableButton>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {/* ========================================== */}
        {/* TAB 1: 系统权限 (System Capabilities)       */}
        {/* ========================================== */}
        {activeTab === 'system' && (
          <div className="space-y-3">
            {/* Live Battery + Foreground App + Usage Stats Diagnostic Panel */}
            <div className="p-3 rounded-2xl bg-[#F7FBFF] dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#243040] dark:text-zinc-100">
                  <Activity className="w-4 h-4 text-[#59B6E8] dark:text-indigo-400" />
                  <span>设备实时感知诊断（电量 / 前台应用）</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={handleRefreshDeviceDiag}
                    disabled={isRefreshingDeviceDiag}
                    className="px-2 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[10px] font-medium text-[#5B6B7C] dark:text-zinc-300 hover:bg-[#EAF7FF] dark:hover:bg-zinc-700 transition cursor-pointer flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${isRefreshingDeviceDiag ? 'animate-spin' : ''}`} />
                    <span>刷新读取</span>
                  </button>
                  <button
                    onClick={() => setSubView('usage_stats')}
                    className="px-2.5 py-1 rounded-lg bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-[10px] font-bold transition cursor-pointer flex items-center gap-1"
                  >
                    <BarChart3 className="w-3 h-3" />
                    <span>使用时长统计</span>
                  </button>
                  <button
                    onClick={() => setSubView('app_locks')}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-[#9DD8F5] dark:border-indigo-500/40 text-[#0369A1] dark:text-indigo-300 hover:bg-[#EAF7FF] dark:hover:bg-zinc-700 text-[10px] font-bold transition cursor-pointer flex items-center gap-1"
                  >
                    <Lock className="w-3 h-3" />
                    <span>限时锁屏</span>
                  </button>
                </div>
              </div>

              {deviceDiag ? (
                <div className="grid grid-cols-1 gap-1.5 text-[10px]">
                  <div className="p-2 rounded-xl bg-white dark:bg-zinc-950/70 border border-[#D9EAF7] dark:border-zinc-800 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-[#243040] dark:text-zinc-200">
                      {deviceDiag.battery.isCharging ? (
                        <BatteryCharging className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Battery className="w-3.5 h-3.5 text-[#59B6E8] dark:text-indigo-400" />
                      )}
                      {deviceDiag.battery.isSupported
                        ? `电量 ${deviceDiag.battery.level}% · ${deviceDiag.battery.isCharging ? `充电中 (${(deviceDiag.battery.pluggedType || 'ac').toUpperCase()})` : '未充电'}${deviceDiag.battery.isPowerSaveMode ? ' · 省电模式' : ''}`
                        : `电量读取受限 (${deviceDiag.battery.unavailableReason || 'UNSUPPORTED'})`}
                    </span>
                    <span className="font-mono text-[#5B6B7C] dark:text-zinc-500 shrink-0">
                      {deviceDiag.battery.source || 'web'}
                    </span>
                  </div>

                  <div className="p-2 rounded-xl bg-white dark:bg-zinc-950/70 border border-[#D9EAF7] dark:border-zinc-800 flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-[#243040] dark:text-zinc-200">
                      {deviceDiag.foregroundApp.available
                        ? `前台: ${deviceDiag.foregroundApp.appName} (${deviceDiag.foregroundApp.packageName}) · 本次连续 ${deviceDiag.foregroundApp.continuousUsageMinutes || 0}m · 今日 ${deviceDiag.foregroundApp.todayTotalMinutes || 0}m`
                        : `前台读取未就绪 (${deviceDiag.foregroundApp.unavailableReason || 'UNAVAILABLE'})`}
                    </span>
                    <span className="font-mono text-[#5B6B7C] dark:text-zinc-500 shrink-0">
                      {deviceDiag.foregroundApp.source || 'none'}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">正在读取真实设备状态...</p>
              )}
            </div>

            <div className="px-1 flex items-center justify-between text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">
              <span>Android 原生能力与宿主硬件环境对接清单</span>
              <span>{SYSTEM_CAPABILITIES_LIST.length} 项核心能力</span>
            </div>

            <div className="space-y-2.5">
              {SYSTEM_CAPABILITIES_LIST.map((cap) => {
                const status = sysStatuses[cap.id] || 'DENIED';
                const isNeedApk = status === 'NEED_APK';
                const isFailed = status === 'REQUEST_FAILED';
                const isDenied = status === 'DENIED';
                const isGranted = status === 'GRANTED' || status === 'TEMPORARY';
                const isSettings = status === 'SETTINGS_REQUIRED';

                return (
                  <div
                    key={cap.id}
                    className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800/90 space-y-2.5 hover:border-[#9DD8F5] dark:hover:border-zinc-700/80 transition shadow-2xs"
                  >
                    {/* Title & Status */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-xs font-bold text-[#243040] dark:text-zinc-100">{cap.name}</h4>
                          {renderCapabilityStatusBadge(status)}
                        </div>
                        <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 font-mono truncate">{cap.androidApiName}</p>
                      </div>

                      <PressableButton
                        onClick={() => handleOpenDiagnostics(cap.id)}
                        className="px-2 py-1 rounded-lg bg-[#F3FAFF] dark:bg-zinc-800 hover:bg-[#EAF7FF] dark:hover:bg-zinc-750 text-[#5B6B7C] dark:text-zinc-300 text-[10px] font-medium border border-[#D9EAF7] dark:border-zinc-700/60 flex items-center gap-1 shrink-0 transition cursor-pointer"
                        title="查看环境兼容性与底层诊断"
                      >
                        <Search className="w-3 h-3 text-[#59B6E8] dark:text-indigo-400" />
                        <span>诊断</span>
                      </PressableButton>
                    </div>

                    {/* Description */}
                    <p className="text-[11px] text-[#243040] dark:text-zinc-300 leading-relaxed">{cap.description}</p>
                    <div className="p-2 rounded-xl bg-[#EAF7FF] dark:bg-zinc-950/60 border border-[#9DD8F5] dark:border-zinc-800/70 text-[10px] text-[#5B6B7C] dark:text-zinc-400 flex items-start gap-1.5">
                      <Info className="w-3 h-3 text-[#59B6E8] dark:text-indigo-400 shrink-0 mt-0.5" />
                      <span>{cap.whyNeeded}</span>
                    </div>

                    {/* Live Notification Diagnostics & Test Button */}
                    {cap.id === 'notification' && (
                      <div className="p-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950/80 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 text-[10px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[#243040] dark:text-zinc-200">
                            通知执行链实时诊断
                          </span>
                          <PressableButton
                            onClick={handleSendTestNotification}
                            disabled={isSendingTestNotif}
                            withRipple
                            rippleTone="light"
                            className="px-2.5 py-1 rounded-lg bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-bold text-[11px] shadow-2xs transition cursor-pointer disabled:opacity-60"
                          >
                            {isSendingTestNotif ? '发送中...' : '发送测试通知'}
                          </PressableButton>
                        </div>

                        {notifDiag && (
                          <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[#5B6B7C] dark:text-zinc-400 font-mono">
                            <span>原生Android: {notifDiag.isNativeAndroid ? `是 (SDK ${notifDiag.sdkVersion})` : '否 (Web预览)'}</span>
                            <span>POST_NOTIFICATIONS: {notifDiag.postNotificationsGranted ? '已授权' : '未授权'}</span>
                            <span>应用通知开关: {notifDiag.notificationsEnabled ? '已开启' : '已关闭'}</span>
                            <span>
                              渠道({notifDiag.channelId}):{' '}
                              {notifDiag.channelExists ? `已创建(重要度 ${notifDiag.channelImportance})` : '未创建/不可用'}
                            </span>
                          </div>
                        )}

                        {lastNotifTestResult && (
                          <div
                            className={`p-2 rounded-lg border text-[10px] font-medium ${
                              lastNotifTestResult.success
                                ? 'bg-[#DCFCE7] text-[#166534] border-[#86EFAC] dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                                : 'bg-[#FEF3C7] text-[#92400E] border-[#FDE68A] dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                            }`}
                          >
                            最近测试结果: {lastNotifTestResult.message} (code: {lastNotifTestResult.code})
                          </div>
                        )}
                      </div>
                    )}

                    {/* Live Background Evaluation Service & WorkManager Diagnostics */}
                    {cap.id === 'background_execution' && (
                      <div className="p-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950/80 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 text-[10px]">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-bold text-[#243040] dark:text-zinc-200">
                            后台评估守护服务状态
                          </span>
                          <div className="flex items-center gap-1.5">
                            <PressableButton
                              onClick={handleRefreshBgStatus}
                              className="px-2 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300 text-[10px] font-medium cursor-pointer"
                            >
                              刷新状态
                            </PressableButton>
                            <PressableButton
                              onClick={handleToggleBgService}
                              disabled={isTogglingBgService}
                              className={`px-2.5 py-1 rounded-lg text-white font-bold text-[10px] cursor-pointer disabled:opacity-60 ${
                                bgServiceStatus?.running
                                  ? 'bg-rose-500 hover:bg-rose-600'
                                  : 'bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500'
                              }`}
                            >
                              {bgServiceStatus?.running ? '停止后台守护' : '启动后台评估服务'}
                            </PressableButton>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-1 text-[#5B6B7C] dark:text-zinc-400 font-mono">
                          <span>
                            前台评估服务:{' '}
                            {bgServiceStatus?.isAndroidNative
                              ? bgServiceStatus.running
                                ? '运行中 (FOREGROUND_SERVICE_DATA_SYNC)'
                                : '未启动'
                              : 'Web 预览（需真机 APK）'}
                          </span>
                          <span>
                            WorkManager 每小时巡检:{' '}
                            {bgWorkerStatus
                              ? `${bgWorkerStatus.registered ? '已注册' : '未注册'} (${bgWorkerStatus.state})`
                              : '检测中'}
                          </span>
                          <span>
                            最近巡检摘要: {bgServiceStatus?.lastInspectionSummary || bgWorkerStatus?.lastInspectionSummary || '暂无'}
                          </span>
                        </div>

                        <div className="pt-1 flex items-center justify-between gap-2 border-t border-[#D9EAF7] dark:border-zinc-800/70">
                          <span className="text-[#5B6B7C] dark:text-zinc-400">
                            系统级定时唤醒 / AlarmManager 闹钟备忘
                          </span>
                          <PressableButton
                            onClick={() => setSubView('wakeups')}
                            className="px-2.5 py-1 rounded-lg bg-[#EAF7FF] dark:bg-indigo-500/20 text-[#0369A1] dark:text-indigo-300 border border-[#9DD8F5] dark:border-indigo-500/30 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <AlarmClock className="w-3 h-3" />
                            <span>管理定时唤醒</span>
                          </PressableButton>
                        </div>
                      </div>
                    )}

                    {/* Accessibility Single-Frame Screen Capture + Vision Diagnostics Panel */}
                    {cap.id === 'screen_capture' && (() => {
                      const recImgCfg = loadApiSettings().recognition?.image;
                      const webVisionReady = Boolean(recImgCfg && recImgCfg.apiKey && recImgCfg.apiKey.trim());
                      const selectedCooldownLeft = selectedAiId
                        ? permissionManager.getScreenViewCooldownRemainingSeconds(selectedAiId)
                        : 0;
                      const lastCapMeta = screenViewDiag?.lastCaptureMeta;

                      return (
                        <div className="p-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950/80 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 text-[10px]">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-bold text-[#243040] dark:text-zinc-200">
                              无障碍单次屏幕查看与识别链路（Android 11+）
                            </span>
                            <div className="flex items-center gap-1.5">
                              <PressableButton
                                onClick={async () => {
                                  const d = await androidPermissionBridgeClient.getScreenViewDiagnostics().catch(() => null);
                                  if (d) setScreenViewDiag(d);
                                  await systemCapabilityManager.recheckAll();
                                  triggerToast('已刷新无障碍看屏诊断');
                                }}
                                className="px-2 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300 font-medium text-[10px] cursor-pointer"
                              >
                                刷新诊断
                              </PressableButton>
                              <PressableButton
                                onClick={handleTestScreenView}
                                disabled={isTestingScreenView}
                                withRipple
                                rippleTone="light"
                                className="px-2.5 py-1 rounded-lg bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-bold text-[10px] cursor-pointer disabled:opacity-60"
                              >
                                {isTestingScreenView ? '提示与识图中...' : '测试无障碍单次查看屏幕与识别'}
                              </PressableButton>
                            </div>
                          </div>

                          <p className="text-[#5B6B7C] dark:text-zinc-400 leading-relaxed">
                            仅允许走 Android 11+ 无障碍服务单帧截图：先通过系统通知渠道 <span className="font-mono">ai_screen_view_notice_v2</span> 发送真实「AI名 正在偷看你 👀」提醒 → 展示约 1.5 秒并撤回横幅、临时避让自身遮罩 → 抓拍内存单帧并调用「图像识别 API」→ 即刻归零释放原图。若系统通知关闭则直接中止，严禁静默看屏或退回录屏弹窗。
                          </p>

                          {/* Global Autonomous Toggle + Cooldown Selector */}
                          <div className="p-2 rounded-xl bg-white dark:bg-zinc-900/90 border border-[#D9EAF7] dark:border-zinc-800 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div>
                                <div className="font-bold text-[#243040] dark:text-zinc-200">
                                  全局允许 AI 自主查看当前屏幕
                                </div>
                                <div className="text-[9px] text-[#5B6B7C] dark:text-zinc-400">
                                  关闭后，所有 AI 的自主/后台看屏工具调用将被直接拦截 (AUTONOMOUS_DISABLED)
                                </div>
                              </div>
                              <ElasticToggle
                                checked={screenViewPolicy.globalAutonomousEnabled}
                                onChange={(next) => {
                                  permissionManager.updateScreenViewPolicy({ globalAutonomousEnabled: next });
                                  triggerToast(next ? '已开启 AI 自主查看屏幕总开关' : '已暂停 AI 自主查看屏幕');
                                }}
                                accent="sky"
                                size="sm"
                                ariaLabel="全局允许AI自主查看当前屏幕"
                              />
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#D9EAF7] dark:border-zinc-800/70 flex-wrap">
                              <span className="text-[#5B6B7C] dark:text-zinc-400 font-medium">
                                单角色看屏冷却时间{selectedCooldownLeft > 0 ? `（当前角色还剩 ${selectedCooldownLeft}s）` : ''}：
                              </span>
                              <div className="flex items-center gap-1">
                                {[15, 30, 60, 120].map((sec) => {
                                  const active = screenViewPolicy.cooldownSeconds === sec;
                                  return (
                                    <button
                                      key={sec}
                                      onClick={() => {
                                        permissionManager.updateScreenViewPolicy({ cooldownSeconds: sec });
                                        triggerToast(`已将单次看屏冷却设为 ${sec} 秒`);
                                      }}
                                      className={`px-2 py-0.5 rounded-md border font-mono text-[10px] cursor-pointer transition ${
                                        active
                                          ? 'bg-[#59B6E8] text-white border-[#59B6E8] dark:bg-indigo-600 dark:border-indigo-500 font-bold'
                                          : 'bg-[#F3FAFF] text-[#5B6B7C] border-[#D9EAF7] dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
                                      }`}
                                    >
                                      {sec}s
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>

                          {/* Real-Time Native & Pipeline Diagnostics */}
                          <div className="p-2 rounded-xl bg-white dark:bg-zinc-900/90 border border-[#D9EAF7] dark:border-zinc-800 space-y-1 font-mono text-[#5B6B7C] dark:text-zinc-400">
                            <div className="font-sans font-bold text-[#243040] dark:text-zinc-200 mb-0.5">
                              实时链路诊断
                            </div>
                            <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                              <span>
                                Android 11+: {screenViewDiag?.isNativeAndroid ? (screenViewDiag.sdkSupported ? `支持 (API ${screenViewDiag.sdkVersion})` : `不支持 (API ${screenViewDiag.sdkVersion})`) : 'Web 预览'}
                              </span>
                              <span>
                                无障碍服务: {screenViewDiag?.isNativeAndroid ? (screenViewDiag.accessibilityServiceRunning ? '🟢 运行中' : screenViewDiag.accessibilityEnabled ? '🟡 已开启待连接' : '🔴 未开启') : '需真机 APK'}
                              </span>
                              <span>
                                系统通知 ({screenViewDiag?.noticeChannelId || 'v2'}): {screenViewDiag?.notificationsAvailable ? (screenViewDiag.noticeChannelEnabled ? '🟢 就绪 (顶部横幅)' : '🔴 渠道已关闭 (禁看屏)') : '🔴 未开启 (禁静默/兜底)'}
                              </span>
                              <span>
                                图像识别API: {webVisionReady ? `🟢 已配(${recImgCfg.model || recImgCfg.provider})` : '🔴 未配置密钥'}
                              </span>
                              <span>
                                亮屏/锁屏: {screenViewDiag?.deviceScreenInteractive === false ? '熄屏' : '亮屏'} · {screenViewDiag?.deviceLocked ? '🔒 锁屏' : '🔓 解锁'}
                              </span>
                              <span>
                                前台 / 监测池: {screenViewDiag?.appInForeground === false ? `${screenViewDiag.foregroundPackage || '外部'}` : '小手机前台'} · {screenViewDiag?.monitoredPackagesCount ?? 0}款
                              </span>
                              <span className="col-span-2 text-[9px] opacity-85">
                                构建指纹: {screenViewDiag?.buildVersion || 'Web/Dev'} · SHA: {screenViewDiag?.commitSha || 'local'}
                              </span>
                            </div>
                            {lastCapMeta?.capturedAt ? (
                              <div className="pt-1 border-t border-[#D9EAF7] dark:border-zinc-800/70 text-[9px]">
                                最近一次看屏：{lastCapMeta.aiName || lastCapMeta.aiId} · {new Date(lastCapMeta.capturedAt).toLocaleTimeString()} ·{' '}
                                {lastCapMeta.success ? `成功 (${lastCapMeta.noticeChannel || 'NOTIFICATION'} · ${lastCapMeta.latencyMs || 0}ms)` : `失败 (${lastCapMeta.errorCode || 'FAILED'})`}
                              </div>
                            ) : null}
                            <div className="font-sans text-[9px] text-emerald-700 dark:text-emerald-400">
                              隐私与合规保证：严禁 AI 自主链路调用录屏/共享；银行/密码/锁屏窗口自动拦截；原图内存处理后即刻归零释放。
                            </div>
                          </div>

                          {/* Test Result Box */}
                          {screenTestResult && (
                            <div
                              className={`p-2 rounded-lg border space-y-1 ${
                                screenTestResult.success
                                  ? 'bg-[#DCFCE7] text-[#166534] border-[#86EFAC] dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                                  : 'bg-[#FEF3C7] text-[#92400E] border-[#FDE68A] dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                              }`}
                            >
                              {screenTestResult.success ? (
                                <>
                                  <div className="font-bold">
                                    识别完成（{screenTestResult.captureSource} · {screenTestResult.width}×{screenTestResult.height} · 耗时 {screenTestResult.latencyMs}ms · 通知：{screenTestResult.noticeShown ? `${screenTestResult.noticeChannel}/${screenTestResult.noticeChannelId || 'v2'}` : '无'} · 原图已清除）
                                  </div>
                                  <div>主画面：{screenTestResult.primaryContent || screenTestResult.description}</div>
                                  {screenTestResult.detectedText && (
                                    <div className="opacity-90">可见文字：{screenTestResult.detectedText}</div>
                                  )}
                                  <div className="text-[9px] opacity-80 font-mono">
                                    app={screenTestResult.appName || 'unknown'} · conf={typeof screenTestResult.confidence === 'number' ? screenTestResult.confidence.toFixed(2) : '0.78'} · obstruction={screenTestResult.obstruction || 'none'}
                                  </div>
                                </>
                              ) : (
                                <div>
                                  未完成：{screenTestResult.error}
                                  {screenTestResult.errorCode ? ` [${screenTestResult.errorCode}]` : ''}
                                  {screenTestResult.blockedByTier ? ` (拦截层: ${screenTestResult.blockedByTier})` : ''}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Collapsible Manual-Only Fallback (MediaProjection) */}
                          <div className="rounded-xl border border-[#D9EAF7] dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/50 overflow-hidden">
                            <button
                              type="button"
                              onClick={() => setShowManualFallback((prev) => !prev)}
                              className="w-full px-2.5 py-1.5 flex items-center justify-between text-left text-[10px] font-medium text-[#5B6B7C] dark:text-zinc-400 hover:bg-[#EAF7FF]/50 dark:hover:bg-zinc-800/50 cursor-pointer"
                            >
                              <span>手动兼容诊断（仅用户主动按钮触发：MediaProjection）</span>
                              <span>{showManualFallback ? '收起 ▲' : '展开 ▼'}</span>
                            </button>
                            {showManualFallback && (
                              <div className="px-2.5 pb-2.5 pt-1 border-t border-[#D9EAF7] dark:border-zinc-800 space-y-1.5">
                                <p className="text-[9px] text-[#5B6B7C] dark:text-zinc-400">
                                  已与 AI 自主/后台链路物理隔离：仅当用户亲自点击下方诊断按钮才会调起系统“录制或共享屏幕”确认窗，AI 自主看屏绝不会调用或降级到此路径。
                                </p>
                                <PressableButton
                                  onClick={handleTestManualMediaProjectionFallback}
                                  disabled={isTestingManualFallback}
                                  className="px-2.5 py-1 rounded-lg bg-zinc-700 hover:bg-zinc-600 text-white font-semibold text-[10px] cursor-pointer disabled:opacity-60"
                                >
                                  {isTestingManualFallback ? '捕获中...' : '手动诊断：MediaProjection / 浏览器单帧测试'}
                                </PressableButton>
                              </div>
                            )}
                          </div>

                          {/* Privacy-Safe Screen View Access Logs */}
                          <div className="rounded-xl border border-[#D9EAF7] dark:border-zinc-800 bg-white dark:bg-zinc-900/90 p-2 space-y-1.5">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-[#243040] dark:text-zinc-200">
                                屏幕查看访问日志（{screenViewLogs.length}）
                              </span>
                              {screenViewLogs.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    permissionManager.clearScreenViewAccessLogsByUser();
                                    triggerToast('已清空屏幕查看访问日志');
                                  }}
                                  className="text-[9px] text-rose-500 hover:underline cursor-pointer"
                                >
                                  清空记录
                                </button>
                              )}
                            </div>
                            {screenViewLogs.length === 0 ? (
                              <div className="text-[9px] text-[#5B6B7C] dark:text-zinc-500 py-1">
                                暂无屏幕查看记录（仅保存审计元信息与摘要，绝不记录原图、Base64 或隐私字段）。
                              </div>
                            ) : (
                              <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
                                {screenViewLogs.slice(0, 20).map((log) => (
                                  <div
                                    key={log.id}
                                    className="p-1.5 rounded-lg bg-[#F7FBFF] dark:bg-zinc-950/70 border border-[#D9EAF7] dark:border-zinc-800/80 text-[9px] space-y-0.5"
                                  >
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="font-bold text-[#243040] dark:text-zinc-200 truncate">
                                        {log.aiName} · {log.reason || '查看屏幕'}
                                      </span>
                                      <span
                                        className={`shrink-0 font-mono font-bold ${
                                          log.success
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : 'text-amber-600 dark:text-amber-400'
                                        }`}
                                      >
                                        {log.success ? '成功' : log.errorCode || '未完成'}
                                      </span>
                                    </div>
                                    <div className="flex items-center justify-between text-[#5B6B7C] dark:text-zinc-400 font-mono">
                                      <span>
                                        {new Date(log.timestamp).toLocaleTimeString()} · 权限:{log.permission} · 通知:{log.noticeShown ? log.noticeChannel || '是' : '否'}
                                      </span>
                                      <span>{log.latencyMs ? `${log.latencyMs}ms · ` : ''}原图已释放</span>
                                    </div>
                                    <div className="text-[8px] font-mono text-[#5B6B7C]/80 dark:text-zinc-500 truncate">
                                      源:{log.captureSource || log.source || '-'} · 入口:{log.callSite || '-'} · {log.isAutonomous ? '自主' : '手动'} · {log.buildVersion || '-'}
                                    </div>
                                    {!log.success && (log.failureReason || log.errorMessage) && (
                                      <div className="text-amber-700 dark:text-amber-300 truncate">
                                        原因：{log.failureReason || log.errorMessage}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Action Buttons */}
                    <div className="pt-1 flex items-center justify-end gap-2 flex-wrap border-t border-[#D9EAF7] dark:border-zinc-800/60">
                      {isNeedApk && (
                        <>
                          <span className="text-[10px] text-purple-700 dark:text-purple-400 mr-auto flex items-center gap-1 font-medium">
                            <Layers className="w-3 h-3 text-purple-600 dark:text-purple-400" />
                            需要安装 Android APK 后使用
                          </span>
                          <button
                            onClick={() => setApkRequirementCap(cap)}
                            className="px-2.5 py-1 rounded-xl bg-[#F3E8FF] dark:bg-purple-900/30 hover:bg-[#E9D5FF] dark:hover:bg-purple-900/50 text-[#6B21A8] dark:text-purple-300 border border-[#D8B4FE] dark:border-purple-500/30 text-[11px] font-semibold transition cursor-pointer"
                          >
                            真机说明
                          </button>
                          <button
                            onClick={() => {
                              if (!systemCapabilityManager.isNativeAndroid()) {
                                setApkRequirementCap(cap);
                              } else {
                                handleRequestCapability(cap.id);
                              }
                            }}
                            className="px-2.5 py-1 rounded-xl bg-[#F3FAFF] dark:bg-zinc-800 hover:bg-[#EAF7FF] dark:hover:bg-zinc-700 text-[#5B6B7C] dark:text-zinc-300 text-[11px] font-medium border border-[#D9EAF7] dark:border-transparent transition cursor-pointer"
                          >
                            尝试授权
                          </button>
                        </>
                      )}

                      {isDenied && (
                        <PressableButton
                          onClick={() => handleRequestCapability(cap.id)}
                          withRipple
                          rippleTone="light"
                          className="px-3 py-1.5 rounded-xl bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-[11px] font-bold transition shadow-xs cursor-pointer"
                        >
                          获取权限
                        </PressableButton>
                      )}

                      {isFailed && (
                        <>
                          {/* CRITICAL USER REQUIREMENT: 重新获取权限 is ALWAYS enabled and visible! */}
                          <PressableButton
                            onClick={() => handleRequestCapability(cap.id)}
                            withRipple
                            rippleTone="light"
                            className="px-3 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-[11px] font-bold transition cursor-pointer"
                          >
                            重新获取权限
                          </PressableButton>
                          <PressableButton
                            onClick={() => handleOpenFallbackDrawer(cap)}
                            className="px-2.5 py-1.5 rounded-xl bg-[#F3FAFF] dark:bg-zinc-800 hover:bg-[#EAF7FF] dark:hover:bg-zinc-700 text-[#5B6B7C] dark:text-zinc-200 text-[11px] font-medium border border-[#D9EAF7] dark:border-transparent transition cursor-pointer"
                          >
                            系统设置入口
                          </PressableButton>
                        </>
                      )}

                      {isGranted && (
                        <>
                          <PressableButton
                            onClick={() => handleRequestCapability(cap.id)}
                            className="px-2.5 py-1 rounded-xl bg-[#F3FAFF] dark:bg-zinc-800 hover:bg-[#EAF7FF] dark:hover:bg-zinc-700 text-[#5B6B7C] dark:text-zinc-300 text-[11px] font-medium border border-[#D9EAF7] dark:border-transparent transition cursor-pointer"
                          >
                            重新检测
                          </PressableButton>
                          <PressableButton
                            onClick={() => handleOpenFallbackDrawer(cap)}
                            className="px-2.5 py-1 rounded-xl bg-[#F3FAFF] dark:bg-zinc-800 hover:bg-[#EAF7FF] dark:hover:bg-zinc-700 text-[#5B6B7C] dark:text-zinc-300 text-[11px] font-medium border border-[#D9EAF7] dark:border-transparent transition flex items-center gap-1 cursor-pointer"
                          >
                            <span>系统设置</span>
                            <ExternalLink className="w-3 h-3 text-[#73869A] dark:text-zinc-400" />
                          </PressableButton>
                        </>
                      )}

                      {cap.id === 'usage_stats' && (
                        <PressableButton
                          onClick={() => setSubView('usage_stats')}
                          className="px-2.5 py-1 rounded-xl bg-[#EAF7FF] dark:bg-indigo-500/15 hover:bg-[#DCF1FE] dark:hover:bg-indigo-500/25 text-[#0369A1] dark:text-indigo-300 border border-[#9DD8F5] dark:border-indigo-500/30 text-[11px] font-bold transition flex items-center gap-1 cursor-pointer"
                        >
                          <BarChart3 className="w-3 h-3" />
                          <span>应用统计</span>
                        </PressableButton>
                      )}

                      {isSettings && (
                        <>
                          <PressableButton
                            onClick={() => handleOpenFallbackDrawer(cap)}
                            withRipple
                            rippleTone="light"
                            className="px-3 py-1.5 rounded-xl bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-blue-600 dark:hover:bg-blue-500 text-white text-[11px] font-bold transition cursor-pointer"
                          >
                            前往设置
                          </PressableButton>
                          <PressableButton
                            onClick={async () => {
                              await systemCapabilityManager.recheckAll();
                              triggerToast('已重新检测系统真实状态');
                            }}
                            className="px-2.5 py-1.5 rounded-xl bg-[#F3FAFF] dark:bg-zinc-800 hover:bg-[#EAF7FF] dark:hover:bg-zinc-700 text-[#5B6B7C] dark:text-zinc-200 text-[11px] font-medium border border-[#D9EAF7] dark:border-transparent transition cursor-pointer"
                          >
                            已在系统开启 · 重新检测
                          </PressableButton>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ========================================== */}
        {/* TAB 2: AI权限 (AI Independent Permissions)  */}
        {/* ========================================== */}
        {activeTab === 'ai' && (
          <div className="space-y-3.5">
            {/* AI Selector */}
            <div className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800/80 space-y-2.5 shadow-2xs">
              <label className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">选择需要配置独立权限的 AI 角色：</label>
              <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
                {characters.map((char) => {
                  const isSelected = char.id === selectedAiId;
                  return (
                    <button
                      key={char.id}
                      onClick={() => setSelectedAiId(char.id)}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border transition shrink-0 cursor-pointer ${
                        isSelected
                          ? 'bg-[#EAF7FF] dark:bg-indigo-600/20 border-[#59B6E8] dark:border-indigo-500 text-[#59B6E8] dark:text-indigo-200 font-bold shadow-2xs'
                          : 'bg-[#F3FAFF] dark:bg-zinc-800/70 border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300 hover:bg-[#EAF7FF] dark:hover:bg-zinc-800'
                      }`}
                    >
                      <img
                        src={char.avatar}
                        alt={char.name}
                        className="w-6 h-6 rounded-full object-cover border border-[#9DD8F5] dark:border-zinc-700"
                        onError={(e) => {
                          (e.target as HTMLElement).style.display = 'none';
                        }}
                      />
                      <span className="text-xs font-semibold">{char.name}</span>
                    </button>
                  );
                })}
              </div>

              {/* Awareness Toggle for this AI */}
              {currentAiConfig && (
                <div className="pt-2 border-t border-[#D9EAF7] dark:border-zinc-800/70 flex items-center justify-between">
                  <div className="space-y-0.5">
                    <span className="text-xs font-bold text-[#243040] dark:text-zinc-200 flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5 text-[#59B6E8] dark:text-indigo-400" />
                      允许 AI 感知自己的权限变化
                    </span>
                    <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
                      开启后，权限被你调整时，AI 可在后续对话中感知到变化（但绝无法绕过新权限）。
                    </p>
                  </div>
                  <ElasticToggle
                    checked={currentAiConfig.allowAwarePermissionChanges}
                    onChange={(next) =>
                      permissionManager.setAllowAwarePermissionChanges(currentAi.id, next)
                    }
                    accent="sky"
                    size="sm"
                    ariaLabel="允许 AI 感知自己的权限变化"
                  />
                </div>
              )}
            </div>

            {/* Quick Link to AI Permission Change History */}
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-bold">
                7 大类 · {AI_PERMISSION_ITEMS.length} 项独立能力细则
              </span>
              <button
                onClick={() => setShowHistoryModal(true)}
                className="text-[11px] text-[#59B6E8] dark:text-indigo-400 hover:underline flex items-center gap-1 font-bold cursor-pointer"
              >
                <History className="w-3.5 h-3.5" />
                <span>权限变更历史</span>
              </button>
            </div>

            {/* 7 Categories Listing */}
            {currentAiConfig && (
              <div className="space-y-3">
                {AI_PERMISSION_ITEMS.map((item) => {
                  const currentLevel = currentAiConfig.permissions[item.id] || 'DENY';
                  const sysCapStatus = item.requiredCapabilityId
                    ? sysStatuses[item.requiredCapabilityId]
                    : null;
                  const isSysGranted =
                    sysCapStatus === 'GRANTED' || sysCapStatus === 'TEMPORARY';

                  return (
                    <div
                      key={item.id}
                      className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2.5 shadow-2xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="text-xs font-bold text-[#243040] dark:text-zinc-100">{item.name}</h4>
                            {item.isSensitive && (
                              <span className="px-1.5 py-0.2 rounded bg-[#FEE2E2] text-[#991B1B] dark:bg-rose-500/10 dark:text-rose-300 text-[9px] border border-[#FCA5A5] dark:border-rose-500/30 font-bold">
                                敏感权限
                              </span>
                            )}
                          </div>
                          <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 mt-0.5">{item.description}</p>
                        </div>

                        {/* System Capability Hint */}
                        {item.requiredCapabilityId && (
                          <div className="text-right shrink-0">
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded-md border font-semibold ${
                                isSysGranted
                                  ? 'bg-[#DCFCE7] text-[#166534] border-[#86EFAC] dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/30'
                                  : 'bg-[#F3FAFF] text-[#5B6B7C] border-[#D9EAF7] dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700'
                              }`}
                            >
                              系统能力: {isSysGranted ? '🟢 可用' : '🔴 未就绪'}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* 3-Level Permission Selector */}
                      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950/80 border border-[#D9EAF7] dark:border-zinc-800">
                        <button
                          onClick={() =>
                            permissionManager.updateAiPermission(currentAi.id, item.id, 'DENY', 'USER')
                          }
                          className={`py-1 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer ${
                            currentLevel === 'DENY'
                              ? 'bg-[#FEE2E2] text-[#991B1B] border border-[#FCA5A5] dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-500/40 shadow-xs'
                              : 'text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-zinc-200'
                          }`}
                        >
                          <XCircle className="w-3.5 h-3.5 text-[#DC2626] dark:text-rose-400" />
                          <span>禁止</span>
                        </button>
                        <button
                          onClick={() =>
                            permissionManager.updateAiPermission(currentAi.id, item.id, 'ASK', 'USER')
                          }
                          className={`py-1 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer ${
                            currentLevel === 'ASK'
                              ? 'bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A] dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/40 shadow-xs'
                              : 'text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-zinc-200'
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400" />
                          <span>每次询问</span>
                        </button>
                        <button
                          onClick={() =>
                            permissionManager.updateAiPermission(currentAi.id, item.id, 'ALLOW', 'USER')
                          }
                          className={`py-1 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer ${
                            currentLevel === 'ALLOW'
                              ? 'bg-[#DCFCE7] text-[#166534] border border-[#86EFAC] dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/40 shadow-xs'
                              : 'text-[#5B6B7C] dark:text-zinc-400 hover:text-[#243040] dark:hover:text-zinc-200'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] dark:text-emerald-400" />
                          <span>始终允许</span>
                        </button>
                      </div>

                      {/* Sub-note: System != AI */}
                      {item.requiredCapabilityId && !isSysGranted && currentLevel === 'ALLOW' && (
                        <div className="p-1.5 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] dark:bg-amber-500/10 dark:border-amber-500/30 text-[10px] text-[#92400E] dark:text-amber-300 flex items-center gap-1.5 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#D97706] dark:text-amber-400" />
                          <span>
                            你虽已设为【始终允许】，但底层系统能力尚未授权，AI 执行时仍会被系统层拦截。
                          </span>
                        </div>
                      )}

                      {item.id === 'scheduled_alarm_wake' && (
                        <div className="flex items-center justify-between pt-1 border-t border-[#D9EAF7] dark:border-zinc-800/70">
                          <span className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
                            创建或管理该角色的定时唤醒与每日闹钟提醒
                          </span>
                          <PressableButton
                            onClick={() => setSubView('wakeups')}
                            className="px-2.5 py-1 rounded-lg bg-[#EAF7FF] dark:bg-indigo-500/20 text-[#0369A1] dark:text-indigo-300 border border-[#9DD8F5] dark:border-indigo-500/30 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <AlarmClock className="w-3 h-3" />
                            <span>定时唤醒设置</span>
                          </PressableButton>
                        </div>
                      )}

                      {item.id === 'app_time_limit' && (
                        <div className="flex items-center justify-between pt-1 border-t border-[#D9EAF7] dark:border-zinc-800/70">
                          <span className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
                            配置指定外部应用的连续使用阈值、宽限与锁屏动画测试
                          </span>
                          <PressableButton
                            onClick={() => setSubView('app_locks')}
                            className="px-2.5 py-1 rounded-lg bg-[#EAF7FF] dark:bg-indigo-500/20 text-[#0369A1] dark:text-indigo-300 border border-[#9DD8F5] dark:border-indigo-500/30 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Lock className="w-3 h-3" />
                            <span>限时锁屏设置</span>
                          </PressableButton>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ========================================== */}
        {/* TAB 3: 场景规则 (Scene Rules)               */}
        {/* ========================================== */}
        {activeTab === 'scene' && (
          <div className="space-y-3.5">
            <div className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800/80 space-y-2 shadow-2xs">
              <label className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">选择需要调整的场景情境：</label>
              <div className="grid grid-cols-2 gap-1.5">
                {Object.values(sceneRules).map((rule) => {
                  const isSelected = rule.sceneId === selectedSceneId;
                  return (
                    <button
                      key={rule.sceneId}
                      onClick={() => setSelectedSceneId(rule.sceneId)}
                      className={`p-2 rounded-xl border text-left transition cursor-pointer ${
                        isSelected
                          ? 'bg-[#EAF7FF] dark:bg-indigo-600/20 border-[#59B6E8] dark:border-indigo-500 text-[#243040] dark:text-indigo-200 shadow-2xs'
                          : 'bg-[#F7FBFF] dark:bg-zinc-800/70 border-[#D9EAF7] dark:border-zinc-700/60 text-[#5B6B7C] dark:text-zinc-300 hover:bg-[#EAF7FF] dark:hover:bg-zinc-800'
                      }`}
                    >
                      <div className="text-xs font-semibold">{rule.sceneName}</div>
                      <div className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 truncate mt-0.5">{rule.description}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Scene Detailed Controls */}
            {sceneRules[selectedSceneId] && (
              <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-3 shadow-2xs">
                <div className="border-b border-[#D9EAF7] dark:border-zinc-800 pb-2">
                  <h4 className="text-xs font-bold text-[#243040] dark:text-zinc-100 flex items-center gap-1.5">
                    <Sliders className="w-4 h-4 text-[#59B6E8] dark:text-indigo-400" />
                    【{sceneRules[selectedSceneId].sceneName}】规则配置
                  </h4>
                  <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 mt-0.5">
                    {sceneRules[selectedSceneId].description}
                  </p>
                </div>

                {/* Special Callouts for Gaming or Short Video */}
                {selectedSceneId === 'gaming' && (
                  <div className="p-2.5 rounded-xl bg-[#E0F2FE] dark:bg-blue-500/10 border border-[#7DD3FC] dark:border-blue-500/30 text-[11px] text-[#075985] dark:text-blue-200 space-y-1">
                    <div className="font-semibold flex items-center gap-1">
                      <Shield className="w-3.5 h-3.5 text-[#0284C7] dark:text-blue-400" />
                      游戏默认保护规则：
                    </div>
                    <p className="text-[10px] text-[#0369A1] dark:text-blue-300/90 leading-relaxed">
                      允许感知正在游戏与使用时长；允许主动消息与通知；悬浮窗可配；严禁主动抢占前台与外部界面控制，防止对战被强退打断。
                    </p>
                  </div>
                )}

                {selectedSceneId === 'short_video' && (
                  <div className="p-2.5 rounded-xl bg-[#F3E8FF] dark:bg-purple-500/10 border border-[#D8B4FE] dark:border-purple-500/30 text-[11px] text-[#6B21A8] dark:text-purple-200 space-y-2">
                    <div className="font-semibold flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-[#9333EA] dark:text-purple-400" />
                      短视频分阶段温和介入阈值规则：
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[10px] text-[#6B21A8] dark:text-purple-300">
                      <div className="p-2 rounded-lg bg-white/80 dark:bg-zinc-950/50 border border-[#D8B4FE] dark:border-purple-500/20">
                        20 分钟: 允许主动发消息
                      </div>
                      <div className="p-2 rounded-lg bg-white/80 dark:bg-zinc-950/50 border border-[#D8B4FE] dark:border-purple-500/20">
                        30 分钟: 允许轻量提醒
                      </div>
                      <div className="p-2 rounded-lg bg-white/80 dark:bg-zinc-950/50 border border-[#D8B4FE] dark:border-purple-500/20">
                        45 分钟: 允许请求打开小手机
                      </div>
                      <div className="p-2 rounded-lg bg-white/80 dark:bg-zinc-950/50 border border-[#D8B4FE] dark:border-purple-500/20">
                        60 分钟: 允许尝试主动提醒介入
                      </div>
                    </div>
                  </div>
                )}

                {/* 8 Configurable Dimensions */}
                <div className="space-y-2 pt-1">
                  {[
                    { key: 'allowSense', label: '是否允许感知当前状态', desc: '感知进入此场景与已停留时长' },
                    { key: 'allowScreen', label: '是否允许查看当前屏幕', desc: '单次截屏画面交由 AI 阅读理解' },
                    { key: 'allowProactiveMessage', label: '是否允许主动发送微信消息', desc: '在微信中主动发起新会话' },
                    { key: 'allowNotification', label: '是否允许推送系统通知', desc: '在通知栏展示提醒' },
                    { key: 'allowFloating', label: '是否允许弹出悬浮提醒', desc: '在其他应用上层限时/轻量展示' },
                    { key: 'allowRequestOpenPhone', label: '是否允许请求打开小手机', desc: '弹出友好弹窗征求用户同意' },
                    { key: 'allowForceOpenPhone', label: '是否允许主动拉起小手机', desc: '直接将小手机切至前台' },
                    { key: 'allowExternalControl', label: '是否允许外部界面辅助控制', desc: '通过无障碍服务执行限流锁定或返回桌面' },
                  ].map((dim) => {
                    const rule = sceneRules[selectedSceneId];
                    const isChecked = Boolean((rule as any)[dim.key]);
                    return (
                      <div
                        key={dim.key}
                        className="flex items-center justify-between p-2 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950/60 border border-[#D9EAF7] dark:border-zinc-800/80"
                      >
                        <div className="space-y-0.5">
                          <div className="text-xs font-medium text-[#243040] dark:text-zinc-200">{dim.label}</div>
                          <div className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">{dim.desc}</div>
                        </div>

                        <ElasticToggle
                          checked={isChecked}
                          onChange={(next) => {
                            permissionManager.updateSceneRule(selectedSceneId, {
                              [dim.key]: next,
                            });
                          }}
                          size="sm"
                          accent="sky"
                          ariaLabel={dim.label}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ========================================== */}
      {/* MODAL 1: 权限诊断 (Capability Diagnostics)  */}
      {/* ========================================== */}
      {activeDiagnostic && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm rounded-3xl bg-zinc-900 border border-zinc-700 p-4 space-y-3.5 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
              <h3 className="font-bold text-sm text-zinc-100 flex items-center gap-1.5">
                <Search className="w-4 h-4 text-indigo-400" />
                权限诊断报告
              </h3>
              <button
                onClick={() => setActiveDiagnostic(null)}
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-zinc-300 text-[11px]">
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">检测目标:</span>
                <span className="font-medium text-zinc-100">{activeDiagnostic.targetCapabilityName}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">设备厂商:</span>
                <span className="font-medium text-indigo-300">{activeDiagnostic.vendor}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">OS 运行环境:</span>
                <span className="font-mono text-zinc-200">{activeDiagnostic.osVersion}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">当前判定状态:</span>
                <div>{renderCapabilityStatusBadge(activeDiagnostic.currentStatus)}</div>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">底层系统接口:</span>
                <span className={activeDiagnostic.nativeInterfaceExists ? 'text-emerald-400' : 'text-zinc-400'}>
                  {activeDiagnostic.nativeInterfaceExists ? '存在且可用' : '当前环境无原生守护'}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">最近检测时间:</span>
                <span className="font-mono text-zinc-300">
                  {systemCapabilityManager.getLastCheckTimestamp()
                    ? new Date(systemCapabilityManager.getLastCheckTimestamp()).toLocaleTimeString()
                    : new Date(activeDiagnostic.timestamp).toLocaleTimeString()}
                </span>
              </div>

              {(() => {
                const dependentItems = AI_PERMISSION_ITEMS.filter(
                  (it) => it.requiredCapabilityId === activeDiagnostic.targetCapabilityId
                );
                if (dependentItems.length === 0) return null;
                return (
                  <div className="p-2 rounded-xl bg-zinc-950/70 border border-zinc-800/80 space-y-1 text-[10px]">
                    <div className="text-zinc-400 font-medium">
                      关联 AI 权限状态（{currentAi ? currentAi.name : '当前角色'}）：
                    </div>
                    {dependentItems.map((it) => {
                      const lvl = currentAiConfig?.permissions?.[it.id] || 'DENY';
                      return (
                        <div key={it.id} className="flex items-center justify-between">
                          <span className="text-zinc-300">{it.name}</span>
                          <span className="font-mono text-indigo-300">{lvl}</span>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {activeDiagnostic.notSupportedReason && (
                <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-[10px]">
                  {activeDiagnostic.notSupportedReason}
                </div>
              )}

              <div className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[10px] space-y-1">
                <span className="text-zinc-400 block">建议下一步操作:</span>
                <p className="text-zinc-200 font-medium">{activeDiagnostic.recommendedAction}</p>
                <span className="text-[9px] text-zinc-500 font-mono">最接近入口: {activeDiagnostic.bestSettingsTarget}</span>
              </div>
            </div>

            <div className="pt-1 flex gap-2">
              <button
                onClick={() => {
                  systemCapabilityManager.openSettings(activeDiagnostic.targetCapabilityId);
                  triggerToast(`已请求唤起系统设置 (${activeDiagnostic.bestSettingsTarget})`);
                  setActiveDiagnostic(null);
                }}
                className="flex-1 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs transition"
              >
                打开最接近的设置入口
              </button>
              <button
                onClick={() => setActiveDiagnostic(null)}
                className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium transition"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* MODAL 2: 自动寻找设置入口 (Fallback Settings) */}
      {/* ========================================== */}
      {fallbackModalCap && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm rounded-3xl bg-zinc-900 border border-zinc-700 p-4 space-y-3 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
              <h3 className="font-bold text-sm text-zinc-100 flex items-center gap-1.5">
                <ExternalLink className="w-4 h-4 text-indigo-400" />
                自动寻找系统设置入口
              </h3>
              <button
                onClick={() => setFallbackModalCap(null)}
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[11px] text-zinc-300">
              针对【{fallbackModalCap.name}】，系统将按以下优先级自动降级匹配最合适的目标路径：
            </p>

            {/* 5 Tier Fallback Steps */}
            <div className="space-y-1.5 text-[10px]">
              <div className="p-2 rounded-xl bg-zinc-950 border border-indigo-500/30 text-indigo-300 flex items-start gap-1.5">
                <span className="font-bold text-indigo-400">1. 精准权限页:</span>
                <span className="font-mono text-zinc-300 truncate">{fallbackModalCap.settingsPathTier1}</span>
              </div>
              <div className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-300 flex items-start gap-1.5">
                <span className="font-bold text-zinc-400">2. 特殊权限页:</span>
                <span className="font-mono text-zinc-400 truncate">{fallbackModalCap.settingsPathTier2}</span>
              </div>
              <div className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-300 flex items-start gap-1.5">
                <span className="font-bold text-zinc-400">3. 应用详情页:</span>
                <span className="font-mono text-zinc-400 truncate">{fallbackModalCap.settingsPathTier3}</span>
              </div>
              <div className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-400 flex items-start gap-1.5">
                <span className="font-bold text-zinc-400">4. 权限管理中心:</span>
                <span className="font-mono text-zinc-400 truncate">android.settings.PRIVACY_SETTINGS</span>
              </div>
              <div className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-400 flex items-start gap-1.5">
                <span className="font-bold text-zinc-400">5. 系统设置主页:</span>
                <span className="font-mono text-zinc-400 truncate">android.settings.SETTINGS</span>
              </div>
            </div>

            <div className="pt-2 flex gap-2">
              <button
                onClick={() => {
                  systemCapabilityManager.openSettings(fallbackModalCap.id);
                  triggerToast(`已发起唤起请求: ${fallbackModalCap.settingsPathTier1}`);
                  setFallbackModalCap(null);
                }}
                className="flex-1 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs transition"
              >
                立即唤起最匹配入口
              </button>
              <button
                onClick={() => setFallbackModalCap(null)}
                className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium transition"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* MODAL 3: 真机运行要求说明 (Real Android APK Requirement) */}
      {/* ========================================== */}
      {apkRequirementCap && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm rounded-3xl bg-zinc-900 border border-zinc-700 p-4 space-y-3 shadow-2xl text-xs">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
              <h3 className="font-bold text-sm text-zinc-100 flex items-center gap-1.5">
                <Info className="w-4 h-4 text-purple-400" />
                需要安装 Android APK 后使用
              </h3>
              <button
                onClick={() => setApkRequirementCap(null)}
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-zinc-300 text-[11px] leading-relaxed">
              <div className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-1">
                <div className="flex justify-between items-center text-[10px] text-zinc-400">
                  <span>Android 原生底层接口:</span>
                  <span className="text-emerald-400 font-mono">代码与服务已就绪</span>
                </div>
                <span className="font-mono text-purple-300 font-semibold block break-all">{apkRequirementCap.androidApiName}</span>
              </div>
              <p>
                【<strong className="text-zinc-100">{apkRequirementCap.name}</strong>】属于 Android 系统底层特权功能。
              </p>
              <p className="text-zinc-400">
                项目中已完整集成 Android 原生插件与后台服务（AndroidPermissionBridge、NotificationCollectorService、AiAccessibilityService）。在 Android 设备安装该 APK 后，点击即可真实弹出系统授权对话框或直接跳转 Android 系统设置页面。
              </p>
              <p className="text-zinc-300">
                当前运行在 <strong className="text-purple-300">Web Preview 浏览器沙箱</strong> 中，浏览器缺少宿主 Android 系统的底层特权体系，因此显示“需要安装 Android APK 后使用”。
              </p>
            </div>

            <button
              onClick={() => setApkRequirementCap(null)}
              className="w-full py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium transition"
            >
              我知道了
            </button>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* MODAL 4: AI 权限变更历史                     */}
      {/* ========================================== */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm rounded-3xl bg-zinc-900 border border-zinc-700 p-4 space-y-3 shadow-2xl text-xs max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2 shrink-0">
              <h3 className="font-bold text-sm text-zinc-100 flex items-center gap-1.5">
                <History className="w-4 h-4 text-indigo-400" />
                {currentAi?.name} · 权限变更审计历史
              </h3>
              <button
                onClick={() => setShowHistoryModal(false)}
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {permissionManager.getPermissionChangeEvents(currentAi?.id).length === 0 ? (
                <div className="py-8 text-center text-zinc-500 text-xs">
                  暂无权限变更记录，当前保持初始配置。
                </div>
              ) : (
                permissionManager.getPermissionChangeEvents(currentAi?.id).map((event) => (
                  <div
                    key={event.id}
                    className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/80 space-y-1 text-[11px]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-zinc-200">{event.permissionName}</span>
                      <span className="text-[10px] text-zinc-500 font-mono">
                        {new Date(event.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[10px]">
                      <span className="text-zinc-400">变更轨迹:</span>
                      <span className="font-mono text-rose-400">{event.oldValue}</span>
                      <span className="text-zinc-500">→</span>
                      <span className="font-mono text-emerald-400">{event.newValue}</span>
                      <span className="ml-auto text-[9px] px-1 rounded bg-zinc-800 text-zinc-400">
                        {event.source === 'USER' ? '用户手动' : '系统规则'}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <button
              onClick={() => setShowHistoryModal(false)}
              className="w-full py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium transition shrink-0"
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
