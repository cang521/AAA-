import { activityLogger } from '../agent/ActivityLogger';
import { aiCapabilityGuard } from '../agent/AiCapabilityGuard';
import { AiActivityLog } from '../agent/types';
import { getActiveProactivePauseState } from './proactiveStore';

const TRIGGER_TYPE_LABELS: Record<string, string> = {
  inactivity: '长时间未联系关怀',
  weather: '天气变化关怀',
  menstrual: '生理期贴心关怀',
  morning_greeting: '早安问候',
  noon_greeting: '午间问候',
  night_greeting: '晚安问候',
  important_event: '重要日程提醒',
  followup_topic: '待跟进事项',
  low_battery: '低电量关心',
  late_night: '深夜用眼/休息提醒',
  life_state_followup: '生活状态跟进',
  followup_step: '未回复二次轻量跟进',
  proactive: '主动关怀',
};

const TRIGGER_SOURCE_LABELS: Record<string, string> = {
  ANDROID_BACKGROUND: 'Android后台巡检',
  WEB_FOREGROUND: '前台主动巡检',
  SCHEDULED_FOLLOWUP: '定时轻量追问',
};

function formatTimeShort(ts: number): string {
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '时间未知';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '时间未知';
  }
}

function formatRemainingMinutes(ms: number): string {
  const mins = Math.max(1, Math.ceil(ms / 60000));
  if (mins < 60) return `${mins}分钟`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}小时${rem}分钟` : `${hrs}小时`;
}

function describeLogStatus(log: AiActivityLog): string {
  switch (log.status) {
    case 'SENT':
      return '已生成并送达用户';
    case 'BLOCKED':
      return log.apiCallMade
        ? '被系统Gate拦截未发送'
        : '调用API前被拦截（未调用API、Token消耗0，未向用户发送消息）';
    case 'GENERATED_BUT_BLOCKED':
      return '已生成内容但发送前因用户状态变化被拦截（未向用户发送消息）';
    case 'API_FAILED':
      return '尝试生成时API调用失败（未向用户发送消息）';
    case 'SEND_FAILED':
      return '消息生成成功但本地投递失败';
    case 'DEFERRED':
      return '暂缓发送（跳过本轮）';
    case 'PENDING':
      return '待处理中';
    default:
      if (log.permissionResult === 'BLOCKED' || log.permissionResult === 'DENY') {
        return '被拦截未发送';
      }
      if (log.executionResult === 'SUCCESS') {
        return '已送达';
      }
      return '已记录';
  }
}

/**
 * Builds a strict per-AI proactive activity & safe global DND context block
 * for normal private chat (/api/gemini/chat).
 *
 * Isolation guarantee:
 * - Includes ONLY logs belonging to `aiId` (never other AIs' messages, reasons, or events).
 * - Global DND summary exposes ONLY active status, remaining duration/resume time, and sanitized reason
 *   (NEVER exposes sourceAiId, sourceMessageId, or other characters' names).
 */
export function buildAiSelfProactiveContext(aiId: string, nowMs: number = Date.now()): string {
  if (!aiId || aiId === 'system') return '';

  const recentLogs = activityLogger.getRecentProactiveLogsForAi(aiId, 10);
  const dndToday = aiCapabilityGuard.isPaused();
  const activePause = getActiveProactivePauseState(nowMs, aiId);

  if (recentLogs.length === 0 && !dndToday && !activePause) {
    return '';
  }

  const lines: string[] = [
    '【📋 本角色近期主动消息系统记录与免打扰感知（仅限你自己的主动行为记录，绝不包含其他角色信息）】:',
  ];

  // Safe global/self DND status line (strictly strips sourceAiId / sourceMessageId)
  if (dndToday) {
    lines.push('- 全局免打扰状态：【今天别打扰我】已开启（AI 能力总暂停中）：今日内禁止调用任何系统能力、工具、感知上下文或主动消息，你只能用纯文字正常陪用户聊天；预计今日 24:00 自动恢复或由用户手动关闭。');
  } else if (activePause && activePause.pausedUntil > nowMs) {
    const remainingText = formatRemainingMinutes(activePause.pausedUntil - nowMs);
    const resumeTimeStr = new Date(activePause.pausedUntil).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    const safeReason = (activePause.reason || '用户当前不方便被打扰').slice(0, 60);
    const srcText =
      activePause.source === 'USER_MANUAL'
        ? '用户手动免打扰'
        : activePause.source === 'USER_EXPLICIT'
        ? '用户约定免打扰'
        : 'AI 推测暂缓（仅影响本角色，可随生活信号重新评估）';
    lines.push(
      `- 临时免打扰状态：生效中 [${srcText}]（原因：${safeReason}；约 ${remainingText} 后恢复，预计 ${resumeTimeStr} 解除）。`
    );
  } else {
    lines.push('- 免打扰状态：当前未开启全局/临时免打扰。');
  }

  if (recentLogs.length > 0) {
    lines.push(`- 你自己最近 ${recentLogs.length} 条主动发起/被拦截记录（按时间从新到旧）：`);
    recentLogs.forEach((log, index) => {
      const ts = log.updatedAt || log.timestamp || nowMs;
      const timeText = formatTimeShort(ts);
      const triggerLabel =
        (log.triggerType && TRIGGER_TYPE_LABELS[log.triggerType]) || log.triggerType || '主动触发';
      const sourceLabel =
        (log.triggerSource && TRIGGER_SOURCE_LABELS[log.triggerSource]) || '';
      const sourcePart = sourceLabel ? ` · ${sourceLabel}` : '';
      const statusText = describeLogStatus(log);
      const reasonText =
        log.status === 'BLOCKED' || log.status === 'GENERATED_BUT_BLOCKED'
          ? log.blockReason || log.failureReason
          : log.failureReason;
      const detailReason = reasonText ? `｜原因：${String(reasonText).slice(0, 120)}` : '';
      const triggerContext = log.triggerReason || log.trigger || '';
      const triggerPart = triggerContext ? `｜场景：${String(triggerContext).slice(0, 80)}` : '';
      const msgPart =
        Array.isArray(log.messageIds) && log.messageIds.length > 0
          ? `｜消息ID：${log.messageIds.join(',')}`
          : '';
      lines.push(
        `  ${index + 1}. [${timeText}${sourcePart}] ${triggerLabel} -> ${statusText}${detailReason}${triggerPart}${msgPart}`
      );
    });
    lines.push(
      '- 注意：状态为“被拦截 / API失败 / 暂缓”的记录代表消息从未发到用户手机上，切勿假装自己已经发过这条主动消息；状态为“已送达”的才是真实发出的主动消息。'
    );
  } else {
    lines.push('- 你自己近期没有主动消息发起或被拦截记录。');
  }

  return lines.join('\n');
}
