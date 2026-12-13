import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  AlarmClock,
  Plus,
  Trash2,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Clock,
  Bell,
  MessageSquare,
  Sparkles,
  ExternalLink as OpenIcon,
} from 'lucide-react';
import {
  scheduledWakeupStore,
  ScheduledWakeupTask,
  ScheduledWakeupActionType,
} from '../../../lib/agent/ScheduledWakeupStore';
import {
  androidPermissionBridgeClient,
  NativeAlarmDiagnostics,
} from '../../../lib/agent/AndroidPermissionBridgeClient';
import { aiCapabilityGuard } from '../../../lib/agent/AiCapabilityGuard';
import { WHITELISTED_INTERNAL_APPS } from '../../../lib/agent/NavigationExecutor';
import { loadCharacters } from '../../../lib/storage';
import { AiCharacter } from '../../../types';
import { PressableButton, ElasticToggle } from '../../ui/interaction';
import { StableTextInput } from '../../common/StableTextInput';

interface ScheduledWakeupViewProps {
  onBack: () => void;
}

const ACTION_LABELS: Record<ScheduledWakeupActionType, string> = {
  send_chat_message: '发送微信提醒消息',
  send_notification: '发送系统状态栏通知',
  run_background_care: '触发后台状态评估',
  open_applet_page: '打开小手机指定页面',
  unlock_app_lock: '到期解锁应用锁',
};

export const ScheduledWakeupView: React.FC<ScheduledWakeupViewProps> = ({ onBack }) => {
  const [tasks, setTasks] = useState<ScheduledWakeupTask[]>(() => scheduledWakeupStore.listTasks());
  const [diag, setDiag] = useState<NativeAlarmDiagnostics | null>(null);
  const [characters, setCharacters] = useState<AiCharacter[]>(() => loadCharacters());
  const [isCreating, setIsCreating] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [isAiPaused, setIsAiPaused] = useState<boolean>(() => aiCapabilityGuard.isPaused());

  // Form states
  const [selectedAiId, setSelectedAiId] = useState<string>(() => loadCharacters()[0]?.id || 'default_ai');
  const [title, setTitle] = useState('晚安/早安定时关怀');
  const [message, setMessage] = useState('时间到啦，记得休息一下或看看我哦。');
  const [timeMode, setTimeMode] = useState<'delay' | 'clock'>('delay');
  const [delayMinutes, setDelayMinutes] = useState<number>(5);
  const [timeOfDay, setTimeOfDay] = useState('08:30');
  const [repeatDaily, setRepeatDaily] = useState(false);
  const [actionType, setActionType] = useState<ScheduledWakeupActionType>('send_notification');
  const [targetAppId, setTargetAppId] = useState('wechat');

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3200);
  };

  const refreshDiagnostics = async () => {
    setIsRefreshing(true);
    try {
      const d = await scheduledWakeupStore.getDiagnostics();
      setDiag(d);
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    setCharacters(loadCharacters());
    const unsub = scheduledWakeupStore.subscribe(setTasks);
    const unsubGuard = aiCapabilityGuard.subscribe((snap) => setIsAiPaused(snap.paused));
    void refreshDiagnostics();

    const handleFocus = () => {
      void refreshDiagnostics();
    };
    window.addEventListener('focus', handleFocus);
    return () => {
      unsub();
      unsubGuard();
      window.removeEventListener('focus', handleFocus);
    };
  }, []);

  const handleCreateTask = async () => {
    const ai = characters.find((c) => c.id === selectedAiId) || characters[0];
    if (!title.trim()) {
      showToast('请填写定时任务标题');
      return;
    }
    setIsCreating(true);
    try {
      const created = await scheduledWakeupStore.createTask({
        aiId: ai?.id || selectedAiId || 'default_ai',
        aiName: ai?.name || 'AI 助手',
        title: title.trim(),
        message: message.trim() || title.trim(),
        timeOfDay,
        delayMinutes: timeMode === 'delay' ? delayMinutes : undefined,
        repeatDaily: timeMode === 'clock' ? repeatDaily : false,
        actionType,
        targetAppId: actionType === 'open_applet_page' ? targetAppId : undefined,
      });
      showToast(
        created.task.degraded
          ? created.nativeMessage || '已保存定时任务（未获取精确闹钟权限或为Web预览，已标记降级模式）'
          : '已注册 Android 精确闹钟唤醒任务'
      );
      await refreshDiagnostics();
    } finally {
      setIsCreating(false);
    }
  };

  const handleOpenAlarmSettings = async () => {
    const res = await androidPermissionBridgeClient.openSystemSettings('alarm_settings');
    showToast(res.message || '已尝试打开系统精确闹钟设置页');
  };

  const formatTriggerTime = (ms: number) => {
    if (!ms) return '--';
    const d = new Date(ms);
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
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
            <AlarmClock className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold leading-tight">定时唤醒与闹钟备忘</h2>
            <p className="text-[10px] text-[#5B6B7C] dark:text-zinc-400 leading-tight">
              AlarmManager 原生调度 · 重启自动恢复
            </p>
          </div>
        </div>

        <PressableButton
          onClick={refreshDiagnostics}
          expandHitArea
          className="p-1.5 rounded-xl text-[#5B6B7C] dark:text-zinc-400 hover:bg-[#F3FAFF] dark:hover:bg-zinc-800 cursor-pointer"
          title="刷新精确闹钟状态"
        >
          <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
        </PressableButton>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {isAiPaused && (
          <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              已开启「今天别打扰我」：所有定时唤醒与原生闹钟触发已暂停，现有任务配置已保留；今日 24:00 或关闭开关后仅计算未来触发时刻（不补发过期提醒）。
            </span>
          </div>
        )}
        {/* Exact Alarm Permission Banner */}
        <div className="p-3 rounded-2xl bg-[#F7FBFF] dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold">
              {diag?.exactAlarmGranted ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-500" />
              )}
              <span>
                {diag?.isNativeAndroid
                  ? diag.exactAlarmGranted
                    ? '精确闹钟权限已授予 (SCHEDULE_EXACT_ALARM)'
                    : '未授予精确闹钟权限（当前已降级）'
                  : 'Web 预览环境（页内定时回退模式）'}
              </span>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300">
              原生已注册 {diag?.activeCount ?? 0} 条
            </span>
          </div>

          <p className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 leading-relaxed">
            {diag?.isNativeAndroid
              ? diag.exactAlarmGranted
                ? '息屏或划掉后台后，Android AlarmManager 与 BootCompletedReceiver 仍可按时唤醒并推送通知/解锁应用。'
                : 'Android 12+ 未授予精确闹钟权限时，将自动降级为非精确 setAndAllowWhileIdle 并标记“降级”状态，建议前往系统设置授权。'
              : '当前处于浏览器沙箱，新建任务会在应用保持打开期间由调度器按时执行；打包 Android APK 后将自动接管息屏唤醒。'}
          </p>

          {diag?.isNativeAndroid && !diag.exactAlarmGranted && (
            <PressableButton
              onClick={handleOpenAlarmSettings}
              className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>前往开启精确闹钟权限</span>
            </PressableButton>
          )}
        </div>

        {/* Create New Scheduled Wakeup Card */}
        <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-3 shadow-2xs">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-[#59B6E8] dark:text-indigo-400" />
              <span>新建定时唤醒 / AI 提醒</span>
            </h3>
          </div>

          <div className="grid grid-cols-1 gap-2.5 text-xs">
            {/* Character Select */}
            <div className="space-y-1">
              <label className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">触发角色</label>
              <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                {characters.map((c) => {
                  const selected = c.id === selectedAiId;
                  return (
                    <button
                      key={c.id}
                      onClick={() => setSelectedAiId(c.id)}
                      className={`px-2.5 py-1 rounded-xl border text-[11px] shrink-0 transition cursor-pointer ${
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

            {/* Title & Message */}
            <div className="space-y-1">
              <label className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">提醒标题</label>
              <StableTextInput
                value={title}
                onValueChange={setTitle}
                placeholder="例如：喝水提醒 / 睡前晚安"
                className="w-full px-3 py-2 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs outline-none focus:border-[#59B6E8]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">提醒正文</label>
              <StableTextInput
                value={message}
                onValueChange={setMessage}
                placeholder="到点时显示的通知或发送的话"
                className="w-full px-3 py-2 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs outline-none focus:border-[#59B6E8]"
              />
            </div>

            {/* Timing Mode */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">触发时间设定</label>
                <div className="flex gap-1 text-[10px]">
                  <button
                    onClick={() => setTimeMode('delay')}
                    className={`px-2 py-0.5 rounded-lg border cursor-pointer ${
                      timeMode === 'delay'
                        ? 'bg-[#59B6E8] text-white border-[#59B6E8]'
                        : 'bg-[#F3FAFF] dark:bg-zinc-800 text-[#5B6B7C] dark:text-zinc-400 border-[#D9EAF7] dark:border-zinc-700'
                    }`}
                  >
                    倒计时
                  </button>
                  <button
                    onClick={() => setTimeMode('clock')}
                    className={`px-2 py-0.5 rounded-lg border cursor-pointer ${
                      timeMode === 'clock'
                        ? 'bg-[#59B6E8] text-white border-[#59B6E8]'
                        : 'bg-[#F3FAFF] dark:bg-zinc-800 text-[#5B6B7C] dark:text-zinc-400 border-[#D9EAF7] dark:border-zinc-700'
                    }`}
                  >
                    指定时刻
                  </button>
                </div>
              </div>

              {timeMode === 'delay' ? (
                <div className="flex gap-1.5 flex-wrap">
                  {[1, 5, 15, 30, 60].map((m) => (
                    <button
                      key={m}
                      onClick={() => setDelayMinutes(m)}
                      className={`px-2.5 py-1 rounded-xl border text-[11px] font-mono cursor-pointer ${
                        delayMinutes === m
                          ? 'bg-[#EAF7FF] dark:bg-indigo-600/30 border-[#59B6E8] dark:border-indigo-500 text-[#0369A1] dark:text-indigo-200 font-bold'
                          : 'bg-[#F3FAFF] dark:bg-zinc-800 border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300'
                      }`}
                    >
                      {m} 分钟后
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="time"
                    value={timeOfDay}
                    onChange={(e) => setTimeOfDay(e.target.value)}
                    className="px-3 py-1.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#D9EAF7] dark:border-zinc-800 text-xs font-mono"
                  />
                  <label className="flex items-center gap-2 text-[11px] text-[#5B6B7C] dark:text-zinc-300">
                    <span>每日重复</span>
                    <ElasticToggle
                      checked={repeatDaily}
                      onChange={setRepeatDaily}
                      accent="sky"
                      size="sm"
                      ariaLabel="每日重复"
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Action Type */}
            <div className="space-y-1.5">
              <label className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-medium">到达时刻后的真实动作</label>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: 'send_notification', label: '发状态栏通知', icon: Bell },
                    { id: 'send_chat_message', label: '发微信消息', icon: MessageSquare },
                    { id: 'run_background_care', label: '后台状态评估', icon: Sparkles },
                    { id: 'open_applet_page', label: '打开内部页面', icon: OpenIcon },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = actionType === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setActionType(item.id)}
                      className={`p-2 rounded-xl border text-[11px] flex items-center gap-1.5 transition cursor-pointer ${
                        active
                          ? 'bg-[#EAF7FF] dark:bg-indigo-600/25 border-[#59B6E8] dark:border-indigo-500 text-[#0369A1] dark:text-indigo-200 font-bold'
                          : 'bg-[#F7FBFF] dark:bg-zinc-950 border-[#D9EAF7] dark:border-zinc-800 text-[#5B6B7C] dark:text-zinc-400'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {actionType === 'open_applet_page' && (
                <div className="flex gap-1.5 flex-wrap pt-1">
                  {Object.entries(WHITELISTED_INTERNAL_APPS).map(([appId, label]) => (
                    <button
                      key={appId}
                      onClick={() => setTargetAppId(appId)}
                      className={`px-2 py-1 rounded-lg border text-[10px] cursor-pointer ${
                        targetAppId === appId
                          ? 'bg-[#59B6E8] text-white border-[#59B6E8]'
                          : 'bg-[#F3FAFF] dark:bg-zinc-800 text-[#5B6B7C] dark:text-zinc-300 border-[#D9EAF7] dark:border-zinc-700'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <PressableButton
              onClick={handleCreateTask}
              disabled={isCreating}
              withRipple
              rippleTone="light"
              className="w-full py-2 rounded-xl bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-bold text-xs cursor-pointer disabled:opacity-60"
            >
              {isCreating ? '正在注册系统闹钟...' : '创建并注册定时唤醒任务'}
            </PressableButton>
          </div>
        </div>

        {/* Task List */}
        <div className="space-y-2">
          <div className="px-1 flex items-center justify-between text-[11px] text-[#5B6B7C] dark:text-zinc-400 font-bold">
            <span>已安排的定时唤醒任务 ({tasks.length})</span>
            <span>受「今天别打扰我」与 AI 独立权限约束</span>
          </div>

          {tasks.length === 0 ? (
            <div className="p-6 rounded-2xl bg-[#F7FBFF] dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 text-center text-xs text-[#5B6B7C] dark:text-zinc-400">
              暂无定时唤醒任务，可在上方创建一个倒计时或每日闹钟提醒。
            </div>
          ) : (
            tasks.map((task) => (
              <div
                key={task.id}
                className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-800 space-y-2 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-0.5 min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-bold">{task.title}</span>
                      <span className="px-1.5 py-0.5 rounded-md bg-[#EAF7FF] dark:bg-indigo-500/20 text-[#0369A1] dark:text-indigo-300 text-[10px] font-medium">
                        {task.aiName}
                      </span>
                      {task.repeatDaily && (
                        <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px]">
                          每日 {task.timeOfDay}
                        </span>
                      )}
                      {task.degraded && (
                        <span className="px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] border border-amber-200 dark:border-amber-500/30">
                          降级触发
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#5B6B7C] dark:text-zinc-400 truncate">
                      {ACTION_LABELS[task.actionType]} · {task.message}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <ElasticToggle
                      checked={task.enabled}
                      onChange={(next) => {
                        void scheduledWakeupStore.toggleTask(task.id, next);
                      }}
                      accent="sky"
                      size="sm"
                      ariaLabel="启用定时唤醒"
                    />
                    <button
                      onClick={() => {
                        void scheduledWakeupStore.deleteTask(task.id);
                      }}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                      title="删除任务"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="pt-1.5 border-t border-[#D9EAF7] dark:border-zinc-800/70 flex items-center justify-between text-[10px] text-[#5B6B7C] dark:text-zinc-400 font-mono">
                  <span className="flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    下次触发: {task.enabled ? formatTriggerTime(task.triggerAtMs) : '已暂停'}
                  </span>
                  {task.lastResult && (
                    <span className="truncate max-w-[48%] text-right">
                      上次: {task.lastResult}
                    </span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
