/**
 * characterTimePerception.ts (Module 06)
 *
 * Independent per-character time perception modes:
 * - 'realtime' (自主感知): device local timezone, exact real timestamps for every user/AI message,
 *   elapsed gap since previous message & cross-day/month/year markers.
 * - 'custom' (自定义时间): independent virtual date/time with optional autoFlow, flowRate, paused,
 *   and manual advance — NEVER overwrites real database timestamps, sorting, or native timers.
 * - 'disabled' (关闭时间感知): omits current real time & message timestamps from model prompts
 *   and disables real-time morning/night greeting bias (real timestamps remain in DB).
 */

import type { AiCharacter, AiTimeMode, CharacterTimeConfig } from '../types';

export function resolveCharacterTimeConfig(
  character?: Partial<Pick<AiCharacter, 'timeConfig'>> | null
): CharacterTimeConfig {
  const cfg = character?.timeConfig;
  const mode: AiTimeMode =
    cfg?.timeMode === 'realtime' || cfg?.timeMode === 'custom' || cfg?.timeMode === 'disabled'
      ? cfg.timeMode
      : 'realtime';
  if (mode !== 'custom') {
    return { timeMode: mode };
  }
  const flowRate =
    typeof cfg?.flowRate === 'number' && Number.isFinite(cfg.flowRate) && cfg.flowRate > 0
      ? Math.min(1440, Math.max(0.01, cfg.flowRate))
      : 1;
  return {
    timeMode: 'custom',
    virtualDateTimeMs:
      typeof cfg?.virtualDateTimeMs === 'number' && Number.isFinite(cfg.virtualDateTimeMs)
        ? cfg.virtualDateTimeMs
        : undefined,
    virtualAnchorRealMs:
      typeof cfg?.virtualAnchorRealMs === 'number' && Number.isFinite(cfg.virtualAnchorRealMs)
        ? cfg.virtualAnchorRealMs
        : undefined,
    autoFlow: cfg?.autoFlow !== false,
    flowRate,
    paused: Boolean(cfg?.paused),
  };
}

/**
 * Compute effective virtual "now" in custom mode without mutating real system time.
 */
export function resolveEffectiveCharacterNow(
  character?: Partial<Pick<AiCharacter, 'timeConfig'>> | null,
  realNowMs: number = Date.now()
): { mode: AiTimeMode; effectiveNowMs: number | null; isVirtual: boolean } {
  const cfg = resolveCharacterTimeConfig(character);
  if (cfg.timeMode === 'disabled') {
    return { mode: 'disabled', effectiveNowMs: null, isVirtual: false };
  }
  if (cfg.timeMode === 'custom') {
    const baseVirtual =
      typeof cfg.virtualDateTimeMs === 'number' && Number.isFinite(cfg.virtualDateTimeMs)
        ? cfg.virtualDateTimeMs
        : realNowMs;
    const anchorReal =
      typeof cfg.virtualAnchorRealMs === 'number' && Number.isFinite(cfg.virtualAnchorRealMs)
        ? cfg.virtualAnchorRealMs
        : realNowMs;
    if (cfg.paused || cfg.autoFlow === false) {
      return { mode: 'custom', effectiveNowMs: baseVirtual, isVirtual: true };
    }
    const elapsedReal = Math.max(0, realNowMs - anchorReal);
    const rate = cfg.flowRate || 1;
    return {
      mode: 'custom',
      effectiveNowMs: Math.round(baseVirtual + elapsedReal * rate),
      isVirtual: true,
    };
  }
  return { mode: 'realtime', effectiveNowMs: realNowMs, isVirtual: false };
}

/**
 * Format timestamp in local device timezone as YYYY-MM-DD HH:mm:ss (never UTC-shifted).
 */
export function formatLocalDateTime(tsMs: number): string {
  const d = new Date(tsMs);
  if (!Number.isFinite(d.getTime())) return '时间未知';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

const WEEKDAYS_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export function formatElapsedDuration(deltaMs: number): string {
  if (!Number.isFinite(deltaMs) || deltaMs < 0) return '时间差未知';
  const secs = Math.floor(deltaMs / 1000);
  if (secs < 60) return `${secs}秒`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}小时${remMins}分钟` : `${hours}小时`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}天${remHours}小时` : `${days}天`;
}

export function describeDayRelation(fromMs: number, toMs: number): string {
  const a = new Date(fromMs);
  const b = new Date(toMs);
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return '';
  if (a.getFullYear() !== b.getFullYear()) return '（跨年）';
  if (a.getMonth() !== b.getMonth()) return '（跨月）';
  if (a.getDate() !== b.getDate()) return '（跨天）';
  return '（同一天）';
}

/**
 * Format a single historical/current message timestamp prefix respecting timeMode.
 * Never fabricates an exact timestamp when missing.
 */
export function formatMessageTimestampForPrompt(
  msg: { sentAt?: number; timestamp?: number; virtualSentAt?: number },
  character?: Partial<Pick<AiCharacter, 'timeConfig'>> | null
): string {
  const cfg = resolveCharacterTimeConfig(character);
  if (cfg.timeMode === 'disabled') {
    return '';
  }
  if (cfg.timeMode === 'custom') {
    const vts =
      typeof msg.virtualSentAt === 'number' && msg.virtualSentAt > 0
        ? msg.virtualSentAt
        : undefined;
    return vts ? `[虚拟时间 ${formatLocalDateTime(vts)}] ` : '[虚拟时间未知] ';
  }
  const realTs =
    typeof msg.sentAt === 'number' && msg.sentAt > 0
      ? msg.sentAt
      : typeof msg.timestamp === 'number' && msg.timestamp > 0
      ? msg.timestamp
      : 0;
  if (realTs <= 0) {
    return '[时间未知] ';
  }
  return `[${formatLocalDateTime(realTs)}] `;
}

/**
 * Build the prompt time-perception block for normal chat or proactive triggers.
 */
export function buildTimePerceptionPromptBlock(options: {
  character?: Partial<Pick<AiCharacter, 'timeConfig'>> | null;
  realNowMs?: number;
  lastUserMsgSentAt?: number;
  lastEffectiveChatAt?: number;
  locationLabel?: string;
  aiPermissionsPaused?: boolean;
}): string {
  const realNow = options.realNowMs ?? Date.now();
  const cfg = resolveCharacterTimeConfig(options.character);

  if (cfg.timeMode === 'disabled') {
    return [
      '【时间感知模式：已关闭】',
      '- 当前角色已关闭现实时间感知。',
      '- 不要主动依据现实早晚时段进行早安/午安/晚安问候，也不要因现实经过时间强行推进剧情或假装知道当前几点。',
    ].join('\n');
  }

  if (cfg.timeMode === 'custom') {
    const eff = resolveEffectiveCharacterNow(options.character, realNow);
    const vNow = eff.effectiveNowMs ?? realNow;
    const d = new Date(vNow);
    const wd = WEEKDAYS_CN[d.getDay()] || '';
    const flowText = cfg.paused || cfg.autoFlow === false
      ? '已暂停流动'
      : `自动流动（倍率 ${cfg.flowRate || 1}x）`;
    return [
      '【时间感知模式：自定义虚拟时间】',
      `- 当前设定时间：${formatLocalDateTime(vNow)} ${wd}`,
      `- 时间流动状态：${flowText}`,
      '- 请以该自定义虚拟时间作为对话/剧情时间参照，不要将其与现实系统时间混淆。',
    ].join('\n');
  }

  const d = new Date(realNow);
  const wd = WEEKDAYS_CN[d.getDay()] || '';
  const lines = [
    '【📱 真实时间与环境感知（自主感知模式）】：',
    `- 当前回复生成时间：${formatLocalDateTime(realNow)} ${wd}（设备本地时区）`,
    `- 手机物理位置/城市：${
      options.aiPermissionsPaused
        ? '已开启「今天别打扰我」，定位与环境感知已暂停'
        : options.locationLabel
        ? options.locationLabel
        : '当前未授权手机定位或未选择城市'
    }`,
  ];
  if (options.lastUserMsgSentAt && options.lastUserMsgSentAt > 0) {
    const delta = realNow - options.lastUserMsgSentAt;
    lines.push(
      `- 用户最新一条消息实际发送时间：${formatLocalDateTime(options.lastUserMsgSentAt)}（距今 ${formatElapsedDuration(delta)}${describeDayRelation(options.lastUserMsgSentAt, realNow)}）`
    );
  }
  if (options.lastEffectiveChatAt && options.lastEffectiveChatAt > 0) {
    const delta = realNow - options.lastEffectiveChatAt;
    lines.push(
      `- 距上次有效交流已过去：${formatElapsedDuration(delta)}${describeDayRelation(options.lastEffectiveChatAt, realNow)}`
    );
  }
  lines.push(
    '- 注意区分每条消息前缀标注的「实际发送时间」与「当前回复生成时间」，绝不可把更早发送的消息当成刚才说的话。'
  );
  return lines.join('\n');
}
