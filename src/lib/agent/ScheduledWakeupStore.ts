/**
 * ScheduledWakeupStore
 *
 * Manages AI scheduled wakeups, reminders, and alarms:
 * - Persistent storage in localStorage (`mobile_ai_scheduled_wakeups_v1`)
 * - Two-way sync with Android native `AlarmManager` (`ScheduledAlarmManager.java`)
 * - Honest `degraded` tracking if OS denies SCHEDULE_EXACT_ALARM
 * - In-app timer scheduler fallback (for Web Preview & foreground continuity)
 * - Native fired-event inbox draining on app startup / focus resume
 * - Strict DND + `scheduled_alarm_wake` permission enforcement + ActivityLogger auditing
 */

import { androidPermissionBridgeClient, NativeAlarmDiagnostics } from './AndroidPermissionBridgeClient';
import { permissionManager } from './PermissionManager';
import { activityLogger } from './ActivityLogger';
import { nativeNotificationService } from '../NativeNotificationService';
import { navigationExecutor } from './NavigationExecutor';
import { proactiveGate } from '../proactive/ProactiveGate';
import { loadCharacters } from '../storage';

const STORAGE_KEY = 'mobile_ai_scheduled_wakeups_v1';

export type ScheduledWakeupActionType =
  | 'send_chat_message'
  | 'send_notification'
  | 'run_background_care'
  | 'unlock_app_lock'
  | 'open_applet_page';

export interface ScheduledWakeupTask {
  id: string;
  aiId: string;
  aiName: string;
  title: string;
  message: string;
  /** Time of day in HH:mm (used for display & daily recurrence) */
  timeOfDay: string;
  /** Next epoch ms when alarm will fire */
  triggerAtMs: number;
  repeatDaily: boolean;
  actionType: ScheduledWakeupActionType;
  targetAppId?: string;
  lockId?: string;
  enabled: boolean;
  degraded?: boolean;
  exactAlarmGranted?: boolean;
  createdAt: number;
  lastFiredAt?: number;
  lastResult?: string;
}

type Listener = (tasks: ScheduledWakeupTask[]) => void;

class ScheduledWakeupStore {
  private static instance: ScheduledWakeupStore;
  private tasks: ScheduledWakeupTask[] = [];
  private listeners: Set<Listener> = new Set();
  private loopTimer: ReturnType<typeof setInterval> | null = null;
  private isDraining = false;

  private constructor() {
    this.tasks = this.readFromStorage();
  }

  public static getInstance(): ScheduledWakeupStore {
    if (!ScheduledWakeupStore.instance) {
      ScheduledWakeupStore.instance = new ScheduledWakeupStore();
    }
    return ScheduledWakeupStore.instance;
  }

  private readFromStorage(): ScheduledWakeupTask[] {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private persist(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.tasks));
      }
    } catch {
      // ignore storage quota errors
    }
  }

  private notify(): void {
    const snap = this.listTasks();
    this.listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // ignore listener errors
      }
    });
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.listTasks());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public listTasks(): ScheduledWakeupTask[] {
    return [...this.tasks].sort((a, b) => a.triggerAtMs - b.triggerAtMs);
  }

  public computeNextTriggerMs(timeOfDay: string, delayMinutes?: number): { triggerAtMs: number; normalizedTime: string } {
    const now = Date.now();
    if (typeof delayMinutes === 'number' && Number.isFinite(delayMinutes) && delayMinutes > 0) {
      const target = new Date(now + delayMinutes * 60_000);
      const hh = String(target.getHours()).padStart(2, '0');
      const mm = String(target.getMinutes()).padStart(2, '0');
      return { triggerAtMs: target.getTime(), normalizedTime: `${hh}:${mm}` };
    }

    const parts = (timeOfDay || '08:00').split(':');
    const hour = Math.max(0, Math.min(23, Number(parts[0]) || 0));
    const minute = Math.max(0, Math.min(59, Number(parts[1]) || 0));
    const candidate = new Date(now);
    candidate.setHours(hour, minute, 0, 0);
    if (candidate.getTime() <= now + 5000) {
      candidate.setDate(candidate.getDate() + 1);
    }
    const hh = String(hour).padStart(2, '0');
    const mm = String(minute).padStart(2, '0');
    return { triggerAtMs: candidate.getTime(), normalizedTime: `${hh}:${mm}` };
  }

  public async createTask(input: {
    aiId: string;
    aiName: string;
    title: string;
    message: string;
    timeOfDay?: string;
    delayMinutes?: number;
    repeatDaily?: boolean;
    actionType: ScheduledWakeupActionType;
    targetAppId?: string;
    lockId?: string;
  }): Promise<{ task: ScheduledWakeupTask; nativeMessage?: string }> {
    const { triggerAtMs, normalizedTime } = this.computeNextTriggerMs(input.timeOfDay || '08:00', input.delayMinutes);
    const task: ScheduledWakeupTask = {
      id: `wakeup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      aiId: input.aiId,
      aiName: input.aiName,
      title: input.title.trim() || `${input.aiName} 定时提醒`,
      message: input.message.trim() || '定时唤醒时间到了',
      timeOfDay: normalizedTime,
      triggerAtMs,
      repeatDaily: Boolean(input.repeatDaily),
      actionType: input.actionType,
      targetAppId: input.targetAppId,
      lockId: input.lockId,
      enabled: true,
      createdAt: Date.now(),
    };

    const nativeRes = await androidPermissionBridgeClient.scheduleNativeAlarm({
      id: task.id,
      aiId: task.aiId,
      aiName: task.aiName,
      title: task.title,
      message: task.message,
      triggerAtMs: task.triggerAtMs,
      repeatDaily: task.repeatDaily,
      actionType: task.actionType,
      payloadJson: JSON.stringify({
        targetAppId: task.targetAppId,
        lockId: task.lockId,
      }),
      enabled: true,
    });

    task.exactAlarmGranted = Boolean(nativeRes.exactAlarmGranted);
    task.degraded = Boolean(nativeRes.degraded);

    this.tasks.push(task);
    this.persist();
    this.notify();

    activityLogger.log({
      aiId: task.aiId,
      aiName: task.aiName,
      eventType: 'ACTION_REQUEST',
      requestedAction: `创建定时唤醒【${task.title}】`,
      trigger: `定时闹钟 (${task.timeOfDay}${task.repeatDaily ? ' 每日重复' : ''})`,
      permissionResult: 'ALLOW',
      executionResult: 'SUCCESS',
      metadata: {
        actionId: 'scheduled_alarm_wake',
        taskId: task.id,
        actionType: task.actionType,
        exactAlarmGranted: task.exactAlarmGranted,
        degraded: task.degraded,
      },
    });

    return { task, nativeMessage: nativeRes.message };
  }

  public async toggleTask(taskId: string, enabled: boolean): Promise<void> {
    const idx = this.tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) return;
    const current = { ...this.tasks[idx], enabled };
    if (enabled && current.triggerAtMs <= Date.now()) {
      const next = this.computeNextTriggerMs(current.timeOfDay);
      current.triggerAtMs = next.triggerAtMs;
    }

    if (enabled) {
      const res = await androidPermissionBridgeClient.scheduleNativeAlarm({
        id: current.id,
        aiId: current.aiId,
        aiName: current.aiName,
        title: current.title,
        message: current.message,
        triggerAtMs: current.triggerAtMs,
        repeatDaily: current.repeatDaily,
        actionType: current.actionType,
        payloadJson: JSON.stringify({ targetAppId: current.targetAppId, lockId: current.lockId }),
        enabled: true,
      });
      current.exactAlarmGranted = Boolean(res.exactAlarmGranted);
      current.degraded = Boolean(res.degraded);
    } else {
      await androidPermissionBridgeClient.cancelNativeAlarm(current.id);
    }

    this.tasks[idx] = current;
    this.persist();
    this.notify();
  }

  public async deleteTask(taskId: string): Promise<void> {
    this.tasks = this.tasks.filter((t) => t.id !== taskId);
    this.persist();
    this.notify();
    await androidPermissionBridgeClient.cancelNativeAlarm(taskId);
  }

  public async getDiagnostics(): Promise<NativeAlarmDiagnostics> {
    return await androidPermissionBridgeClient.getNativeAlarmDiagnostics();
  }

  public startSchedulerLoop(): () => void {
    if (typeof window === 'undefined') {
      return () => {};
    }
    const handleFocus = () => {
      void this.syncAndProcessDueTasks();
    };
    if (!this.loopTimer) {
      void this.syncAndProcessDueTasks();
      this.loopTimer = setInterval(() => {
        void this.syncAndProcessDueTasks();
      }, 5000);
      window.addEventListener('focus', handleFocus);
    }
    return () => {
      if (this.loopTimer) {
        clearInterval(this.loopTimer);
        this.loopTimer = null;
      }
      window.removeEventListener('focus', handleFocus);
    };
  }

  public async syncAndProcessDueTasks(): Promise<void> {
    if (this.isDraining) return;
    this.isDraining = true;
    try {
      // 1. Drain any alarms that fired in Android AlarmManager while WebView was closed
      const nativeFired = await androidPermissionBridgeClient.consumeFiredNativeAlarms();
      for (const ev of nativeFired) {
        await this.handleNativeFiredEvent(ev);
      }

      // 2. Process due tasks for Web Preview or foreground execution
      const now = Date.now();
      let changed = false;
      for (let i = 0; i < this.tasks.length; i++) {
        const task = this.tasks[i];
        if (!task.enabled || task.triggerAtMs > now) continue;
        // Skip if native alarm handled it within last 60s
        if (task.lastFiredAt && Math.abs(task.lastFiredAt - now) < 60_000) continue;

        const outcome = await this.executeWakeupTask(task);
        const updated = { ...task, lastFiredAt: now, lastResult: outcome };
        if (task.repeatDaily) {
          let nextTrigger = task.triggerAtMs;
          const dayMs = 24 * 60 * 60 * 1000;
          while (nextTrigger <= now + 1000) {
            nextTrigger += dayMs;
          }
          updated.triggerAtMs = nextTrigger;
          await androidPermissionBridgeClient.scheduleNativeAlarm({
            id: updated.id,
            aiId: updated.aiId,
            aiName: updated.aiName,
            title: updated.title,
            message: updated.message,
            triggerAtMs: updated.triggerAtMs,
            repeatDaily: true,
            actionType: updated.actionType,
            payloadJson: JSON.stringify({ targetAppId: updated.targetAppId, lockId: updated.lockId }),
            enabled: true,
          });
        } else {
          updated.enabled = false;
        }
        this.tasks[i] = updated;
        changed = true;
      }

      if (changed) {
        this.persist();
        this.notify();
      }
    } finally {
      this.isDraining = false;
    }
  }

  private async handleNativeFiredEvent(ev: {
    alarmId: string;
    aiId: string;
    aiName: string;
    title: string;
    message: string;
    actionType: string;
    payloadJson?: string;
    firedAt: number;
    blockedByDnd?: boolean;
  }): Promise<void> {
    const idx = this.tasks.findIndex((t) => t.id === ev.alarmId);
    if (idx >= 0) {
      const existing = { ...this.tasks[idx] };
      existing.lastFiredAt = ev.firedAt || Date.now();
      existing.lastResult = ev.blockedByDnd ? '被免打扰拦截' : '原生闹钟已触发';
      if (existing.repeatDaily) {
        const dayMs = 24 * 60 * 60 * 1000;
        let nextT = existing.triggerAtMs;
        while (nextT <= (ev.firedAt || Date.now()) + 1000) {
          nextT += dayMs;
        }
        existing.triggerAtMs = nextT;
      } else {
        existing.enabled = false;
      }
      this.tasks[idx] = existing;
      this.persist();
      this.notify();
    }

    if (ev.blockedByDnd) {
      activityLogger.log({
        aiId: ev.aiId,
        aiName: ev.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: `定时唤醒【${ev.title}】`,
        trigger: 'Android AlarmManager 后台唤醒',
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: '设备处于免打扰 / 今天别管我静默状态',
        metadata: { actionId: 'scheduled_alarm_wake', alarmId: ev.alarmId },
      });
      return;
    }

    if (ev.actionType === 'send_chat_message') {
      await proactiveGate.dispatchProactiveMessage({
        aiId: ev.aiId,
        triggerType: 'scheduled_alarm_wake',
        priority: 'medium',
        eventId: `alarm_${ev.alarmId}_${ev.firedAt}`,
        sourceSystem: 'agent',
        proposedText: ev.message,
        contextSummary: `定时唤醒【${ev.title}】`,
        notifySystem: false,
      });
    } else if (ev.actionType === 'unlock_app_lock' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_lock_expired_alarm', { detail: { alarmId: ev.alarmId } }));
    }

    activityLogger.log({
      aiId: ev.aiId,
      aiName: ev.aiName,
      eventType: 'ACTION_REQUEST',
      requestedAction: `定时唤醒【${ev.title}】`,
      trigger: 'Android AlarmManager 后台触发',
      permissionResult: 'ALLOW',
      executionResult: 'SUCCESS',
      metadata: { actionId: 'scheduled_alarm_wake', alarmId: ev.alarmId, actionType: ev.actionType },
    });
  }

  public async executeWakeupTask(task: ScheduledWakeupTask): Promise<string> {
    // 1. Expired lock cleanup must ALWAYS run regardless of DND
    if (task.actionType === 'unlock_app_lock') {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('app_lock_expired_alarm', {
            detail: { alarmId: task.id, lockId: task.lockId },
          })
        );
      }
      activityLogger.log({
        aiId: task.aiId,
        aiName: task.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: `解锁超时应用锁【${task.title}】`,
        trigger: '定时唤醒到期解锁',
        permissionResult: 'ALLOW',
        executionResult: 'SUCCESS',
        metadata: { actionId: 'scheduled_alarm_wake', taskId: task.id },
      });
      return '已执行到期自动解锁';
    }

    // 2. DND Today Check
    if (permissionManager.isDoNotDisturbToday()) {
      const reason = '今天别管我静默模式开启，跳过定时唤醒';
      activityLogger.log({
        aiId: task.aiId,
        aiName: task.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: `定时唤醒【${task.title}】`,
        trigger: `定时 (${task.timeOfDay})`,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: reason,
        metadata: { actionId: 'scheduled_alarm_wake', taskId: task.id },
      });
      return reason;
    }

    // 3. Tier 2 permission check (`scheduled_alarm_wake`)
    const aiCfg = permissionManager.getAiConfig(task.aiId);
    const permLevel = aiCfg?.permissions?.scheduled_alarm_wake || 'ALLOW';
    if (permLevel === 'DENY') {
      const reason = 'AI 独立权限【定时唤醒与闹钟备忘服务】为禁止 (DENY)';
      activityLogger.log({
        aiId: task.aiId,
        aiName: task.aiName,
        eventType: 'ACTION_REQUEST',
        requestedAction: `定时唤醒【${task.title}】`,
        trigger: `定时 (${task.timeOfDay})`,
        permissionResult: 'DENY',
        executionResult: 'REJECTED',
        failureReason: reason,
        metadata: { actionId: 'scheduled_alarm_wake', taskId: task.id },
      });
      return reason;
    }

    const chars = loadCharacters();
    const char = chars.find((c) => c.id === task.aiId);
    let resultText = '已执行';

    if (task.actionType === 'send_chat_message') {
      const res = await proactiveGate.dispatchProactiveMessage({
        aiId: task.aiId,
        triggerType: 'scheduled_alarm_wake',
        priority: 'medium',
        eventId: `alarm_${task.id}_${Date.now()}`,
        sourceSystem: 'agent',
        proposedText: task.message,
        contextSummary: `定时唤醒【${task.title}】`,
      });
      resultText = res.sent ? '已发送定时微信消息' : res.reason || '发送被网关拦截';
    } else if (task.actionType === 'send_notification') {
      const res = await nativeNotificationService.notifyAiMessage(
        { id: task.aiId, name: char?.name || task.aiName, avatar: char?.avatar },
        task.message,
        {
          messageId: `alarm_notif_${task.id}_${Date.now()}`,
          bubbleIndex: 0,
          timestamp: Date.now(),
          triggerSource: 'scheduled_wakeup',
        }
      );
      resultText = res.success ? '已提交系统状态栏通知' : res.message || res.code;
    } else if (task.actionType === 'open_applet_page' && task.targetAppId) {
      const navRes = await navigationExecutor.executeNavigation({
        aiId: task.aiId,
        aiName: task.aiName,
        target: { type: 'internal_app', appId: task.targetAppId },
        trigger: `定时唤醒【${task.title}】`,
        userRequested: true,
      });
      resultText = navRes.message;
    } else if (task.actionType === 'run_background_care' && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('scheduled_wakeup_background_care', {
          detail: { aiId: task.aiId, taskId: task.id, reason: task.title },
        })
      );
      resultText = '已触发定时后台状态评估';
    }

    activityLogger.log({
      aiId: task.aiId,
      aiName: task.aiName,
      eventType: 'ACTION_REQUEST',
      requestedAction: `定时唤醒【${task.title}】`,
      trigger: `定时 (${task.timeOfDay})`,
      permissionResult: 'ALLOW',
      executionResult: 'SUCCESS',
      metadata: { actionId: 'scheduled_alarm_wake', taskId: task.id, actionType: task.actionType, resultText },
    });
    return resultText;
  }
}

export const scheduledWakeupStore = ScheduledWakeupStore.getInstance();
