import React, { useState, useEffect } from 'react';
import { StableTextInput } from '../common/StableTextInput';
import {
  ArrowLeft,
  FileText,
  Shield,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  Trash2,
  Search,
  ChevronRight,
  X,
  Sparkles,
  PauseCircle,
  Ban,
  Cpu,
  Hash,
} from 'lucide-react';
import {
  AiActivityLog,
  ActivityEventType,
} from '../../lib/agent/types';
import { activityLogger, ACTIVITY_LOGS_STORAGE_KEY } from '../../lib/agent/ActivityLogger';
import {
  backgroundEvaluationStore,
  BackgroundEvaluationRecord,
  BackgroundEvaluationDecision,
  BG_EVAL_STORAGE_KEY,
} from '../../lib/agent/BackgroundEvaluationStore';
import { loadCharacters } from '../../lib/storage';
import { AiCharacter } from '../../types';

interface AiActivityLogsAppProps {
  onBackToLauncher: () => void;
  onOpenPermissions?: () => void;
}

type StatusFilterKey = 'all' | 'success' | 'blocked' | 'failed' | 'deferred';

const TRIGGER_TYPE_LABELS: Record<string, string> = {
  inactivity: '长时间未联系',
  weather: '天气关怀',
  menstrual: '经期关怀',
  morning_greeting: '时段问候',
  noon_greeting: '时段问候',
  night_greeting: '时段问候',
  important_event: '重要日程',
  followup_topic: '待跟进事项',
  low_battery: '设备低电量',
  late_night: '用眼休息关怀',
  life_state_followup: '生活状态跟进',
  followup_step: '二次轻量追问',
  proactive: '主动消息',
};

const TRIGGER_SOURCE_LABELS: Record<string, string> = {
  ANDROID_BACKGROUND: 'Android 后台巡检',
  WEB_FOREGROUND: '前台巡检',
  SCHEDULED_FOLLOWUP: '定时追问',
};

function isLogSuccess(log: AiActivityLog): boolean {
  if (log.status) return log.status === 'SENT';
  return (
    (log.permissionResult === 'ALLOW' || log.permissionResult === 'PASSED') &&
    log.executionResult === 'SUCCESS'
  );
}

function isLogBlocked(log: AiActivityLog): boolean {
  if (log.status) return log.status === 'BLOCKED' || log.status === 'GENERATED_BUT_BLOCKED';
  return log.permissionResult === 'DENY' || log.permissionResult === 'BLOCKED';
}

function isLogFailed(log: AiActivityLog): boolean {
  if (log.status) return log.status === 'API_FAILED' || log.status === 'SEND_FAILED';
  return (
    (log.permissionResult === 'ALLOW' || log.permissionResult === 'PASSED') &&
    log.executionResult === 'FAILED'
  );
}

function isLogDeferred(log: AiActivityLog): boolean {
  return log.status === 'DEFERRED' || log.status === 'PENDING';
}

export const AiActivityLogsApp: React.FC<AiActivityLogsAppProps> = ({
  onBackToLauncher,
  onOpenPermissions,
}) => {
  const [activeSection, setActiveSection] = useState<'audit' | 'evaluations'>('audit');
  const [logs, setLogs] = useState<AiActivityLog[]>([]);
  const [bgEvaluations, setBgEvaluations] = useState<BackgroundEvaluationRecord[]>([]);
  const [characters, setCharacters] = useState<AiCharacter[]>([]);
  const [selectedLog, setSelectedLog] = useState<AiActivityLog | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  // Filters
  const [dateFilter, setDateFilter] = useState<'today' | '3days' | 'all'>('today');
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('all');
  const [evalDecisionFilter, setEvalDecisionFilter] = useState<BackgroundEvaluationDecision | 'ALL'>('ALL');
  const [aiFilter, setAiFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  useEffect(() => {
    setCharacters(loadCharacters());
    activityLogger.reloadFromStorage();
    setLogs(activityLogger.getAllLogs());
    backgroundEvaluationStore.reloadFromStorage();
    setBgEvaluations(backgroundEvaluationStore.getRecords());

    const unsub = activityLogger.subscribe(() => {
      setLogs(activityLogger.getAllLogs());
    });
    const unsubEval = backgroundEvaluationStore.subscribe(() => {
      setBgEvaluations(backgroundEvaluationStore.getRecords());
    });

    const onStorage = (e: StorageEvent) => {
      if (e.key === ACTIVITY_LOGS_STORAGE_KEY) {
        activityLogger.reloadFromStorage();
      }
      if (e.key === BG_EVAL_STORAGE_KEY) {
        backgroundEvaluationStore.reloadFromStorage();
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      unsub();
      unsubEval();
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // Filter logs based on selection
  const filteredLogs = logs.filter((log) => {
    const ts = log.updatedAt || log.timestamp;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (dateFilter === 'today') {
      if (ts < today.getTime()) return false;
    } else if (dateFilter === '3days') {
      const threeDaysAgo = today.getTime() - 2 * 24 * 60 * 60 * 1000;
      if (ts < threeDaysAgo) return false;
    }

    if (statusFilter === 'success' && !isLogSuccess(log)) return false;
    if (statusFilter === 'blocked' && !isLogBlocked(log)) return false;
    if (statusFilter === 'failed' && !isLogFailed(log)) return false;
    if (statusFilter === 'deferred' && !isLogDeferred(log)) return false;

    if (aiFilter !== 'all' && log.aiId !== aiFilter) {
      return false;
    }

    if (typeFilter !== 'all' && log.eventType !== typeFilter) {
      return false;
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchAction = (log.requestedAction || '').toLowerCase().includes(q);
      const matchTrigger = (log.triggerReason || log.trigger || '').toLowerCase().includes(q);
      const matchAi = (log.aiName || '').toLowerCase().includes(q);
      const matchReason = (log.blockReason || log.failureReason || '').toLowerCase().includes(q);
      const matchIds = [
        log.eventId,
        log.requestId,
        log.episodeId,
        ...(log.messageIds || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);

      if (!matchAction && !matchTrigger && !matchAi && !matchReason && !matchIds) {
        return false;
      }
    }

    return true;
  });

  // Today Statistics (100% real data, zero fake seeds)
  const todayLogs = activityLogger.getTodayLogs();
  const successCount = todayLogs.filter(isLogSuccess).length;
  const blockedCount = todayLogs.filter(isLogBlocked).length;
  const failedOrDeferredCount = todayLogs.filter((l) => isLogFailed(l) || isLogDeferred(l)).length;

  const renderStatusBadge = (log: AiActivityLog) => {
    if (log.status === 'SENT' || (!log.status && isLogSuccess(log))) {
      return (
        <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-medium flex items-center gap-1 shrink-0">
          <CheckCircle2 className="w-3 h-3 text-emerald-400" />
          <span>已发送</span>
        </span>
      );
    }

    if (log.status === 'GENERATED_BUT_BLOCKED') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-medium flex items-center gap-1 shrink-0">
          <Ban className="w-3 h-3 text-amber-400" />
          <span>已生成但被拦截</span>
        </span>
      );
    }

    if (log.status === 'BLOCKED' || isLogBlocked(log)) {
      return (
        <span className="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[10px] font-medium flex items-center gap-1 shrink-0">
          <XCircle className="w-3 h-3 text-rose-400" />
          <span>未发送·被拦截</span>
        </span>
      );
    }

    if (log.status === 'API_FAILED') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-orange-500/15 text-orange-300 border border-orange-500/30 text-[10px] font-medium flex items-center gap-1 shrink-0">
          <AlertTriangle className="w-3 h-3 text-orange-400" />
          <span>API失败</span>
        </span>
      );
    }

    if (log.status === 'SEND_FAILED' || isLogFailed(log)) {
      return (
        <span className="px-2 py-0.5 rounded-md bg-orange-500/15 text-orange-300 border border-orange-500/30 text-[10px] font-medium flex items-center gap-1 shrink-0">
          <AlertTriangle className="w-3 h-3 text-orange-400" />
          <span>发送失败</span>
        </span>
      );
    }

    if (log.status === 'DEFERRED') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-medium flex items-center gap-1 shrink-0">
          <PauseCircle className="w-3 h-3 text-amber-400" />
          <span>暂缓发送</span>
        </span>
      );
    }

    if (log.status === 'PENDING') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-zinc-700/40 text-zinc-300 border border-zinc-600/40 text-[10px] font-medium flex items-center gap-1 shrink-0">
          <Clock className="w-3 h-3 text-zinc-400" />
          <span>处理中</span>
        </span>
      );
    }

    return (
      <span className="px-2 py-0.5 rounded-md bg-zinc-700/30 text-zinc-400 text-[10px] font-medium">
        已记录
      </span>
    );
  };

  const renderEventTypeTag = (type: ActivityEventType) => {
    switch (type) {
      case 'PROACTIVE_MESSAGE':
        return <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[9px] border border-sky-500/30">主动消息</span>;
      case 'PERMISSION_CHECK':
        return <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 text-[9px] border border-indigo-500/30">权限检查</span>;
      case 'PERMISSION_CHANGED':
        return <span className="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 text-[9px] border border-purple-500/30">权限变更</span>;
      case 'ACTION_REQUEST':
        return <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 text-[9px] border border-blue-500/30">动作请求</span>;
      case 'CAPABILITY_CHECK':
        return <span className="px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-300 text-[9px] border border-teal-500/30">能力检测</span>;
      case 'DIAGNOSTIC':
        return <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[9px] border border-amber-500/30">环境诊断</span>;
      default:
        return <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 text-[9px]">事件记录</span>;
    }
  };

  const getTriggerTypeLabel = (triggerType?: string) => {
    if (!triggerType) return '';
    return TRIGGER_TYPE_LABELS[triggerType] || triggerType;
  };

  const getTriggerSourceLabel = (triggerSource?: string) => {
    if (!triggerSource) return '';
    return TRIGGER_SOURCE_LABELS[triggerSource] || triggerSource;
  };

  const handleClearByUser = () => {
    if (activeSection === 'evaluations') {
      backgroundEvaluationStore.clearByUser();
    } else {
      activityLogger.clearAllLogsByUser();
    }
    setShowClearConfirm(false);
  };

  const filteredEvaluations = bgEvaluations.filter((rec) => {
    if (aiFilter !== 'all' && rec.aiId !== aiFilter) return false;
    if (evalDecisionFilter !== 'ALL' && rec.decision !== evalDecisionFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const hit =
        rec.aiName.toLowerCase().includes(q) ||
        rec.decision.toLowerCase().includes(q) ||
        (rec.skipOrRejectReason || '').toLowerCase().includes(q) ||
        rec.contextTypesUsed.join(' ').toLowerCase().includes(q);
      if (!hit) return false;
    }
    return true;
  });

  return (
    <div className="relative w-full h-full flex flex-col bg-zinc-950 text-white font-sans overflow-hidden select-none">
      {/* Header */}
      <div className="h-13 px-3 bg-zinc-900/95 border-b border-zinc-800/80 flex items-center justify-between shrink-0 z-20">
        <button
          onClick={onBackToLauncher}
          className="flex items-center gap-1.5 text-xs text-zinc-300 hover:text-white font-medium px-2.5 py-1.5 rounded-xl bg-zinc-800/80 hover:bg-zinc-800 transition active:scale-95"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>桌面</span>
        </button>

        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-xl bg-purple-500/20 border border-purple-500/30 flex items-center justify-center">
            <FileText className="w-4 h-4 text-purple-400" />
          </div>
          <div className="text-left">
            <h2 className="text-sm font-semibold text-zinc-100 leading-tight">AI 活动记录</h2>
            <p className="text-[10px] text-zinc-400 leading-tight">系统审计中心 · 主动触达全链路</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {onOpenPermissions && (
            <button
              onClick={onOpenPermissions}
              className="p-1.5 rounded-xl text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800/80 transition"
              title="切换至 AI 权限配置"
            >
              <Shield className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={() => setShowClearConfirm(true)}
            className="p-1.5 rounded-xl text-zinc-400 hover:text-rose-400 hover:bg-zinc-800/80 transition"
            title="清空记录 (仅用户可操作)"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Section Switcher + Audit Banner & Today Statistics */}
      <div className="p-3 bg-zinc-900/60 border-b border-zinc-800/60 shrink-0 space-y-2.5">
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-zinc-950 border border-zinc-800 text-xs">
          <button
            onClick={() => setActiveSection('audit')}
            className={`py-1.5 rounded-lg font-medium transition ${
              activeSection === 'audit'
                ? 'bg-indigo-600/30 text-indigo-200 border border-indigo-500/40'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            行为审计日志 ({logs.length})
          </button>
          <button
            onClick={() => setActiveSection('evaluations')}
            className={`py-1.5 rounded-lg font-medium transition ${
              activeSection === 'evaluations'
                ? 'bg-indigo-600/30 text-indigo-200 border border-indigo-500/40'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            后台评估记录 ({bgEvaluations.length})
          </button>
        </div>

        <div className="p-2.5 rounded-2xl bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300 leading-relaxed space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-indigo-300">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>
              {activeSection === 'evaluations'
                ? '后台关怀评估审计（含跳过/拦截/触发全记录）'
                : '真实主动行为审计（无虚构示例数据）'}
            </span>
          </div>
          <p className="text-[10px] text-zinc-400">
            {activeSection === 'evaluations'
              ? '记录每次后台服务、WorkManager 或前台评估周期中各 AI 角色的决策依据、使用的上下文权限范围及真实执行结果。'
              : '仅记录 AI 主动发起、定时追问、前台/后台巡检拦截及权限变更；普通聊天不混入，被前置拦截的尝试均标注「未调用API｜Token消耗0」。'}
          </p>
        </div>

        {/* Today Audit Statistics Row */}
        {activeSection === 'audit' && (
          <div className="grid grid-cols-4 gap-1.5 text-center">
            <div className="p-2 rounded-xl bg-zinc-900 border border-zinc-800">
              <div className="text-xs font-mono font-bold text-zinc-100">{todayLogs.length}</div>
              <div className="text-[9px] text-zinc-400 mt-0.5">今日记录</div>
            </div>
            <div className="p-2 rounded-xl bg-zinc-900 border border-emerald-500/20">
              <div className="text-xs font-mono font-bold text-emerald-400">{successCount}</div>
              <div className="text-[9px] text-emerald-300 mt-0.5">已发送</div>
            </div>
            <div className="p-2 rounded-xl bg-zinc-900 border border-rose-500/20">
              <div className="text-xs font-mono font-bold text-rose-400">{blockedCount}</div>
              <div className="text-[9px] text-rose-300 mt-0.5">被拦截</div>
            </div>
            <div className="p-2 rounded-xl bg-zinc-900 border border-amber-500/20">
              <div className="text-xs font-mono font-bold text-amber-300">{failedOrDeferredCount}</div>
              <div className="text-[9px] text-amber-300 mt-0.5">失败/暂缓</div>
            </div>
          </div>
        )}

        {/* Filter Controls */}
        <div className="space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
            <StableTextInput
              type="text"
              placeholder={
                activeSection === 'evaluations'
                  ? '搜索角色、决策结果、上下文类型或跳过原因...'
                  : '搜索角色、原因、eventId / requestId / messageId...'
              }
              value={searchQuery}
              onValueChange={setSearchQuery}
              className="w-full h-8 pl-8 pr-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          {activeSection === 'audit' ? (
            <>
              {/* Status Filter Row */}
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar text-[10px]">
                {(
                  [
                    { key: 'all', label: '全部状态' },
                    { key: 'success', label: '成功' },
                    { key: 'blocked', label: '被拦截' },
                    { key: 'failed', label: '失败' },
                    { key: 'deferred', label: '暂缓' },
                  ] as Array<{ key: StatusFilterKey; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => setStatusFilter(opt.key)}
                    className={`px-2.5 py-1 rounded-lg border transition shrink-0 ${
                      statusFilter === opt.key
                        ? 'bg-indigo-600/30 border-indigo-500/60 text-indigo-200 font-medium'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Date, AI, Type Filters */}
              <div className="flex items-center justify-between gap-1 text-[10px]">
                <div className="flex rounded-lg bg-zinc-950 p-0.5 border border-zinc-800">
                  <button
                    onClick={() => setDateFilter('today')}
                    className={`px-2 py-1 rounded-md transition ${dateFilter === 'today' ? 'bg-zinc-800 text-indigo-300 font-medium' : 'text-zinc-400'}`}
                  >
                    今天
                  </button>
                  <button
                    onClick={() => setDateFilter('3days')}
                    className={`px-2 py-1 rounded-md transition ${dateFilter === '3days' ? 'bg-zinc-800 text-indigo-300 font-medium' : 'text-zinc-400'}`}
                  >
                    近3天
                  </button>
                  <button
                    onClick={() => setDateFilter('all')}
                    className={`px-2 py-1 rounded-md transition ${dateFilter === 'all' ? 'bg-zinc-800 text-indigo-300 font-medium' : 'text-zinc-400'}`}
                  >
                    全部
                  </button>
                </div>

                <select
                  value={aiFilter}
                  onChange={(e) => setAiFilter(e.target.value)}
                  className="h-7 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[10px] text-zinc-300 focus:outline-none"
                >
                  <option value="all">全部 AI</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>

                <select
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="h-7 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[10px] text-zinc-300 focus:outline-none"
                >
                  <option value="all">全部类型</option>
                  <option value="PROACTIVE_MESSAGE">主动消息</option>
                  <option value="PERMISSION_CHANGED">权限变更</option>
                  <option value="ACTION_REQUEST">动作请求</option>
                  <option value="PERMISSION_CHECK">权限检查</option>
                  <option value="CAPABILITY_CHECK">能力检测</option>
                  <option value="DIAGNOSTIC">环境诊断</option>
                </select>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <select
                value={aiFilter}
                onChange={(e) => setAiFilter(e.target.value)}
                className="h-7 flex-1 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[10px] text-zinc-300 focus:outline-none"
              >
                <option value="all">全部 AI</option>
                {characters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                value={evalDecisionFilter}
                onChange={(e) => setEvalDecisionFilter(e.target.value as any)}
                className="h-7 flex-1 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[10px] text-zinc-300 focus:outline-none"
              >
                <option value="ALL">全部决策结果</option>
                <option value="TRIGGER_CARE">触发关怀 (TRIGGER_CARE)</option>
                <option value="TRIGGER_MESSAGE">触发消息 (TRIGGER_MESSAGE)</option>
                <option value="BLOCKED">权限/Gate拦截 (BLOCKED)</option>
                <option value="WAIT">暂缓等待 (WAIT)</option>
                <option value="SKIP">无事件跳过 (SKIP)</option>
                <option value="FAILED">执行失败 (FAILED)</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Main Activity Log List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {activeSection === 'evaluations' ? (
          filteredEvaluations.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <FileText className="w-8 h-8 text-zinc-600 mx-auto" />
              <p className="text-xs text-zinc-400">暂无后台评估记录</p>
              <p className="text-[10px] text-zinc-500">触发真实后台巡检或主动关怀评估后，此处将显示真实记录</p>
            </div>
          ) : (
            filteredEvaluations.map((rec) => {
              const sourceLabel =
                rec.source === 'android_service'
                  ? 'Android 守护服务'
                  : rec.source === 'workmanager'
                  ? 'Android WorkManager'
                  : '前台巡检周期';
              const decisionTone =
                rec.decision === 'TRIGGER_CARE' || rec.decision === 'TRIGGER_MESSAGE'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : rec.decision === 'BLOCKED'
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                  : rec.decision === 'FAILED'
                  ? 'bg-orange-500/15 text-orange-300 border-orange-500/30'
                  : rec.decision === 'WAIT'
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  : 'bg-zinc-800 text-zinc-300 border-zinc-700';
              return (
                <div
                  key={rec.id}
                  className="p-3 rounded-2xl bg-zinc-900 border border-zinc-800/80 space-y-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-semibold text-zinc-100">{rec.aiName}</span>
                      <span className={`px-2 py-0.5 rounded-md border text-[10px] font-mono ${decisionTone}`}>
                        {rec.decision}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 text-[9px]">
                        {sourceLabel}
                      </span>
                    </div>
                    <span className="text-[10px] text-zinc-500 font-mono shrink-0">
                      {new Date(rec.evaluatedAt).toLocaleString()}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                    <span className="text-zinc-500">上下文范围:</span>
                    {rec.contextTypesUsed.length > 0 ? (
                      rec.contextTypesUsed.map((ctx) => (
                        <span
                          key={ctx}
                          className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-indigo-300 font-mono"
                        >
                          {ctx}
                        </span>
                      ))
                    ) : (
                      <span className="text-zinc-500">无（已阻止读取）</span>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-zinc-400">
                    <span>是否触发: {rec.triggered ? '是' : '否'}</span>
                    <span>执行结果: {rec.executionResult}</span>
                  </div>

                  {rec.skipOrRejectReason && (
                    <div className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[10px] text-zinc-300 leading-relaxed">
                      原因: {rec.skipOrRejectReason}
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : filteredLogs.length === 0 ? (
          <div className="py-16 text-center space-y-2">
            <FileText className="w-8 h-8 text-zinc-600 mx-auto" />
            <p className="text-xs text-zinc-400">暂无符合筛选条件的真实活动记录</p>
            <p className="text-[10px] text-zinc-500">清空或尚未触发主动行为时，列表保持真实空白</p>
          </div>
        ) : (
          filteredLogs.map((log) => {
            const displayTs = log.updatedAt || log.timestamp;
            const timeStr = new Date(displayTs).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            const dateStr = new Date(displayTs).toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
            });
            const triggerTypeLabel = getTriggerTypeLabel(log.triggerType);
            const triggerSourceLabel = getTriggerSourceLabel(log.triggerSource);
            const reasonDetail = log.blockReason || log.failureReason;
            const noApiCalled = log.apiCallMade === false;

            return (
              <div
                key={log.id}
                onClick={() => setSelectedLog(log)}
                className="p-3 rounded-2xl bg-zinc-900 border border-zinc-800/80 space-y-2 hover:border-zinc-700/80 transition cursor-pointer active:scale-[0.99]"
              >
                {/* Header: AI Name + Tags + Status */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    <span className="text-xs font-semibold text-zinc-100 flex items-center gap-1 shrink-0">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                      {log.aiName || '系统'}
                    </span>
                    {renderEventTypeTag(log.eventType)}
                    {triggerTypeLabel && (
                      <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[9px] border border-zinc-700">
                        {triggerTypeLabel}
                      </span>
                    )}
                    {triggerSourceLabel && (
                      <span className="px-1.5 py-0.5 rounded bg-zinc-800/60 text-zinc-400 text-[9px]">
                        {triggerSourceLabel}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {renderStatusBadge(log)}
                    <span className="text-[10px] text-zinc-500 font-mono">
                      {timeStr}
                    </span>
                  </div>
                </div>

                {/* Requested Action & Trigger */}
                <div className="space-y-1">
                  <div className="text-xs text-zinc-200 font-medium leading-snug whitespace-pre-wrap break-words">
                    {log.requestedAction}
                  </div>
                  <div className="text-[10px] text-zinc-400 leading-relaxed whitespace-pre-wrap break-words">
                    <span className="text-zinc-500 mr-1">触发情景:</span>
                    {log.triggerReason || log.trigger}
                  </div>
                </div>

                {/* API & Token Consumption Transparency Badge */}
                <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                  {noApiCalled ? (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 font-mono">
                      未调用API｜Token消耗0
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-md bg-sky-500/10 text-sky-300 border border-sky-500/25 font-mono flex items-center gap-1">
                      <Cpu className="w-3 h-3" />
                      已调用API · Token: {typeof log.tokenUsed === 'number' ? log.tokenUsed : 0}
                    </span>
                  )}

                  {log.requestId && (
                    <span className="px-1.5 py-0.5 rounded bg-zinc-950 text-zinc-400 border border-zinc-800 font-mono text-[9px]">
                      req: {log.requestId.slice(-10)}
                    </span>
                  )}
                  {log.messageIds && log.messageIds.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-zinc-950 text-indigo-300 border border-zinc-800 font-mono text-[9px]">
                      msg: {log.messageIds.length}条
                    </span>
                  )}
                </div>

                {/* Block / Failure Reason */}
                {reasonDetail && (
                  <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-[10px] text-rose-300 flex items-start gap-1.5">
                    <AlertTriangle className="w-3 h-3 text-rose-400 shrink-0 mt-0.5" />
                    <span className="whitespace-pre-wrap break-words leading-relaxed">{reasonDetail}</span>
                  </div>
                )}

                {/* Footer */}
                <div className="flex items-center justify-between text-[9px] text-zinc-500 pt-1 border-t border-zinc-800/60">
                  <span className="font-mono truncate">
                    {dateStr} · {log.eventId ? `evt:${log.eventId.slice(-12)}` : `id:${log.id.slice(-8)}`}
                  </span>
                  <span className="flex items-center gap-0.5 text-indigo-400 shrink-0">
                    <span>查看详情</span>
                    <ChevronRight className="w-3 h-3" />
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* ========================================== */}
      {/* MODAL: 审计详情弹窗 (Audit Detail Modal)   */}
      {/* ========================================== */}
      {selectedLog && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm rounded-3xl bg-zinc-900 border border-zinc-700 p-4 space-y-3 shadow-2xl text-xs max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5 shrink-0">
              <h3 className="font-bold text-sm text-zinc-100 flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-purple-400" />
                活动记录审计详情
              </h3>
              <button
                onClick={() => setSelectedLog(null)}
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 text-zinc-300 text-[11px]">
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">关联 AI 角色:</span>
                <span className="font-medium text-indigo-300">{selectedLog.aiName} ({selectedLog.aiId})</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">发生时间:</span>
                <span className="font-mono text-zinc-200">
                  {new Date(selectedLog.updatedAt || selectedLog.timestamp).toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between items-center py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">执行状态:</span>
                {renderStatusBadge(selectedLog)}
              </div>
              <div className="flex justify-between items-center py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400">API / Token 消耗:</span>
                {selectedLog.apiCallMade === false ? (
                  <span className="font-mono text-emerald-300">未调用API｜Token消耗0</span>
                ) : (
                  <span className="font-mono text-sky-300">
                    已调用API · Token {typeof selectedLog.tokenUsed === 'number' ? selectedLog.tokenUsed : 0}
                  </span>
                )}
              </div>

              {(selectedLog.triggerType || selectedLog.triggerSource) && (
                <div className="flex justify-between py-1 border-b border-zinc-800/60">
                  <span className="text-zinc-400">触发类型 / 来源:</span>
                  <span className="text-zinc-200">
                    {[getTriggerTypeLabel(selectedLog.triggerType), getTriggerSourceLabel(selectedLog.triggerSource)]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
              )}

              <div className="space-y-1 py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400 block">请求执行动作:</span>
                <p className="text-zinc-100 font-medium leading-relaxed whitespace-pre-wrap break-words">
                  {selectedLog.requestedAction}
                </p>
              </div>

              <div className="space-y-1 py-1 border-b border-zinc-800/60">
                <span className="text-zinc-400 block">触发情景 / 上下文:</span>
                <p className="text-zinc-300 leading-relaxed whitespace-pre-wrap break-words">
                  {selectedLog.triggerReason || selectedLog.trigger}
                </p>
              </div>

              {(selectedLog.blockReason || selectedLog.failureReason) && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-[10px] space-y-1">
                  <span className="font-semibold text-rose-400 block">拦截或失败详细原因：</span>
                  <p className="leading-relaxed whitespace-pre-wrap break-words">
                    {selectedLog.blockReason || selectedLog.failureReason}
                  </p>
                </div>
              )}

              {/* Correlation IDs */}
              <div className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-1.5 text-[10px]">
                <div className="font-semibold text-zinc-200 flex items-center gap-1">
                  <Hash className="w-3.5 h-3.5 text-indigo-400" />
                  全链路关联追踪 ID：
                </div>
                {selectedLog.eventId && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">eventId:</span>
                    <span className="font-mono text-zinc-200 break-all text-right">{selectedLog.eventId}</span>
                  </div>
                )}
                {selectedLog.requestId && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">requestId:</span>
                    <span className="font-mono text-sky-300 break-all text-right">{selectedLog.requestId}</span>
                  </div>
                )}
                {selectedLog.episodeId && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">episodeId:</span>
                    <span className="font-mono text-purple-300 break-all text-right">{selectedLog.episodeId}</span>
                  </div>
                )}
                {(selectedLog.messageIds?.length || selectedLog.relatedMessageId) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">messageIds:</span>
                    <span className="font-mono text-indigo-300 break-all text-right">
                      {selectedLog.messageIds?.join(', ') || selectedLog.relatedMessageId}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-zinc-400">权限 / 执行结果:</span>
                  <span className="font-mono text-zinc-300">
                    {selectedLog.permissionResult} / {selectedLog.executionResult}
                  </span>
                </div>
                {(selectedLog.callSite || selectedLog.metadata?.callSite) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">callSite:</span>
                    <span className="font-mono text-zinc-200 break-all text-right">
                      {selectedLog.callSite || selectedLog.metadata?.callSite}
                    </span>
                  </div>
                )}
                {(selectedLog.captureSource || selectedLog.metadata?.captureSource) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">captureSource:</span>
                    <span className="font-mono text-emerald-300 break-all text-right">
                      {selectedLog.captureSource || selectedLog.metadata?.captureSource}
                    </span>
                  </div>
                )}
                {(selectedLog.captureMethod || selectedLog.metadata?.captureMethod) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">captureMethod:</span>
                    <span className="font-mono text-zinc-300 break-all text-right">
                      {selectedLog.captureMethod || selectedLog.metadata?.captureMethod}
                    </span>
                  </div>
                )}
                {(typeof selectedLog.isAutonomous === 'boolean' || typeof selectedLog.metadata?.isAutonomous === 'boolean') && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">isAutonomous:</span>
                    <span className="font-mono text-zinc-200">
                      {String(selectedLog.isAutonomous ?? selectedLog.metadata?.isAutonomous)}
                    </span>
                  </div>
                )}
                {(selectedLog.buildVersion || selectedLog.metadata?.buildVersion) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">buildVersion / SHA:</span>
                    <span className="font-mono text-zinc-400 break-all text-right">
                      {selectedLog.buildVersion || selectedLog.metadata?.buildVersion} · {selectedLog.commitSha || selectedLog.metadata?.commitSha || '-'}
                    </span>
                  </div>
                )}
              </div>

              {selectedLog.metadata && Object.keys(selectedLog.metadata).length > 0 && (
                <div className="space-y-1 pt-1">
                  <span className="text-zinc-400 block text-[10px]">事件元数据 (JSON):</span>
                  <pre className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-[9px] font-mono text-zinc-400 overflow-x-auto">
                    {JSON.stringify(selectedLog.metadata, null, 2)}
                  </pre>
                </div>
              )}
            </div>

            <button
              onClick={() => setSelectedLog(null)}
              className="w-full py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium transition shrink-0"
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* MODAL: 清空确认 (User Only Clear Confirmation) */}
      {/* ========================================== */}
      {showClearConfirm && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-xs rounded-3xl bg-zinc-900 border border-rose-500/30 p-4 space-y-3 shadow-2xl text-xs text-center">
            <div className="w-10 h-10 rounded-full bg-rose-500/20 border border-rose-500/30 flex items-center justify-center mx-auto text-rose-400">
              <Trash2 className="w-5 h-5" />
            </div>
            <h3 className="font-bold text-sm text-zinc-100">确认清空所有活动记录？</h3>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              此操作为<strong>用户独占特权</strong>，AI 无法发起此操作。清空后所有历史审计记录将被永久抹除。
            </p>

            <div className="flex gap-2 pt-2">
              <button
                onClick={handleClearByUser}
                className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-medium text-xs transition"
              >
                确认清空
              </button>
              <button
                onClick={() => setShowClearConfirm(false)}
                className="flex-1 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-medium text-xs transition"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
