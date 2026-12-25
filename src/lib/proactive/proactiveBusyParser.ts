/**
 * proactiveBusyParser.ts (Module 02 refactored)
 *
 * Strictly parses ONLY unambiguous EXPLICIT user DND commands / time agreements.
 * Bare keywords ("上班", "工作", "睡觉", "睡了", "开会", "学习") MUST NEVER trigger DND!
 *
 * Explicitly rejected false positives:
 * - Negations: "今天不上班", "不用上班", "没在上班", "不想睡觉", "还没睡"
 * - Questions / directed at AI: "你在上班吗", "你怎么还没睡觉", "是不是在忙", "...?"
 * - Past tense / completed: "我睡了八个小时", "刚睡醒", "已经下班了", "昨天加班"
 * - Third-person / hypothetical: "如果明天上班", "他去睡觉了"
 *
 * Contextual state inference (e.g. "我要去睡了，明早见") belongs to the normal chat AI's
 * structured output (`AI_INFERRED`), NOT bare local regex keywords.
 */

export interface UserBusyPauseIntent {
  matched: boolean;
  pauseUntilMs?: number;
  durationMinutes?: number;
  reason?: string;
  isExplicitUserDuration: boolean;
  source?: 'USER_EXPLICIT';
  category?: 'work' | 'sleep' | 'meeting' | 'busy' | 'explicit_time';
}

const CN_NUM_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  俩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseChineseOrArabicNumber(raw: string): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const num = Number(s);
    return Number.isFinite(num) ? num : null;
  }
  if (s === '半') return 0.5;
  if (s.includes('个半') || s.endsWith('半')) {
    const baseStr = s.replace(/个半$/, '').replace(/半$/, '');
    const base = baseStr ? parseChineseOrArabicNumber(baseStr) : 0;
    return base !== null ? base + 0.5 : 0.5;
  }
  if (s.includes('十')) {
    const parts = s.split('十');
    const tens = parts[0] ? CN_NUM_MAP[parts[0]] : 1;
    const ones = parts[1] ? CN_NUM_MAP[parts[1]] : 0;
    if (tens !== undefined && ones !== undefined) {
      return tens * 10 + ones;
    }
  }
  if (s.length === 1 && CN_NUM_MAP[s] !== undefined) {
    return CN_NUM_MAP[s];
  }
  return null;
}

const EXPLICIT_FREE_PATTERN =
  /(不忙了|下班了|睡醒了|醒了|有空了|忙完了|开完会了|没事了|可以聊了|解除免打扰|取消免打扰|关闭免打扰|不用免打扰|恢复主动消息)/;

const EXPLICIT_DND_COMMAND_PATTERN =
  /(别打扰|不要打扰|勿扰|别找我|先别找我|别发消息|先别发|先不要发|别给我发|暂停主动消息|开启免打扰|进入免打扰|先不聊了|一会儿再聊|等会再说|稍后再联系|稍后再聊)/;

const EXPLICIT_CONTACT_LATER_PATTERN =
  /(再联系|再聊|再找我|再发消息|再说话|别打扰|不要打扰|别找我|免打扰|再说|以后再|之后再)/;

const QUESTION_OR_OTHER_SUBJECT_PATTERN =
  /[?？]$|(吗|嘛|呢|呀)\s*$|(你在|你是不是|你怎么|你还没|你刚|你今天|他|她|他们|如果|要是|假如|假设)/;

const NEGATION_OR_PAST_PATTERN =
  /(不上班|不用上班|没上班|没在上班|不工作|不用工作|没开会|不开会|不想睡|没睡|还没睡|没在睡|睡了[零〇一二两俩三四五六七八九十\d\.]+(?:个)?(?:小时|钟头|分钟)|睡醒|刚醒|刚起|已经下班|昨天|前天|刚才|刚刚|昨晚|上个)/;

const EXPLICIT_GLOBAL_FREE_PATTERN =
  /(解除免打扰|取消免打扰|关闭免打扰|不用免打扰|恢复主动消息|全部解除)/;

export function isExplicitUserFreeIntent(text: string): boolean {
  const cleaned = (text || '').trim();
  if (!cleaned) return false;
  if (/[?？]$|(吗|呢)\s*$/.test(cleaned)) return false;
  return EXPLICIT_FREE_PATTERN.test(cleaned) && !/(还要|再忙|去上班|再去睡|别打扰|别找我)/.test(cleaned);
}

/**
 * Strictly matches ONLY explicit global DND cancellation commands.
 * Casual per-character statements like "我忙完了", "不忙了", "睡醒了", "有空了"
 * MUST return false so they never wipe global or other characters' pauses.
 */
export function isExplicitGlobalFreeIntent(text: string): boolean {
  const cleaned = (text || '').trim();
  if (!cleaned) return false;
  if (/[?？]$|(吗|呢)\s*$/.test(cleaned)) return false;
  if (/(别|不要)(解除|取消|关闭|恢复)/.test(cleaned)) return false;
  return EXPLICIT_GLOBAL_FREE_PATTERN.test(cleaned);
}

function detectCategoryAndReason(text: string): {
  category: UserBusyPauseIntent['category'];
  reason: string;
} {
  if (/(睡|午睡|小睡|补觉|晚安)/.test(text)) {
    return { category: 'sleep', reason: '用户明确约定休息期间暂勿打扰' };
  }
  if (/(开会|会议|上课|考试)/.test(text)) {
    return { category: 'meeting', reason: '用户明确约定会议/上课期间暂勿打扰' };
  }
  if (/(上班|工作|加班|值班)/.test(text)) {
    return { category: 'work', reason: '用户明确约定工作期间暂勿打扰' };
  }
  if (/(别打扰|不要打扰|勿扰|别找我|先别发|免打扰|暂停主动)/.test(text)) {
    return { category: 'explicit_time', reason: '用户明确要求暂时免打扰' };
  }
  return { category: 'explicit_time', reason: '用户明确约定稍后再联系' };
}

/**
 * Parse ONLY unambiguous explicit user DND requests / time agreements.
 * Never triggers on bare keywords like "上班" / "工作" / "睡觉" / "睡了".
 */
export function parseUserBusyPauseIntent(
  text: string,
  nowMs: number = Date.now(),
  _knownOffWorkHour?: number
): UserBusyPauseIntent {
  const cleaned = (text || '').trim();
  if (!cleaned) {
    return { matched: false, isExplicitUserDuration: false };
  }

  if (isExplicitUserFreeIntent(cleaned)) {
    return { matched: false, isExplicitUserDuration: false };
  }

  // Reject pure questions, other-subject statements, hypotheticals, negations, and past-tense reports
  // UNLESS the sentence explicitly contains a direct DND directive ("别打扰"/"别找我"/"免打扰").
  const hasDirectDndCommand = EXPLICIT_DND_COMMAND_PATTERN.test(cleaned);
  if (!hasDirectDndCommand) {
    if (QUESTION_OR_OTHER_SUBJECT_PATTERN.test(cleaned)) {
      return { matched: false, isExplicitUserDuration: false };
    }
    if (NEGATION_OR_PAST_PATTERN.test(cleaned)) {
      return { matched: false, isExplicitUserDuration: false };
    }
  } else if (/(别|不要)(开|用)?免打扰|不用别打扰/.test(cleaned)) {
    return { matched: false, isExplicitUserDuration: false };
  }

  const hasContactLaterCue = EXPLICIT_CONTACT_LATER_PATTERN.test(cleaned);
  if (!hasDirectDndCommand && !hasContactLaterCue) {
    // Bare keywords ("我在上班", "我睡觉了", "今天不上班", "我睡了八个小时") MUST NOT trigger local DND.
    return { matched: false, isExplicitUserDuration: false };
  }

  const { category, reason } = detectCategoryAndReason(cleaned);

  // 1. Explicit relative duration combined with explicit DND / "再联系" cue
  // e.g. "3小时后再联系", "我要上班三个小时别打扰", "半小时后再聊", "30小时后找我"
  const relativeHourHalfMatch = cleaned.match(
    /([零〇一二两俩三四五六七八九十\d]+)\s*个?\s*半\s*(?:小时|钟头)\s*(?:后|以后|之后|内)/
  );
  if (relativeHourHalfMatch) {
    const baseNum = parseChineseOrArabicNumber(relativeHourHalfMatch[1]);
    if (baseNum !== null && baseNum >= 0) {
      const durationMinutes = Math.max(15, Math.min(7 * 24 * 60, Math.round((baseNum + 0.5) * 60)));
      return {
        matched: true,
        durationMinutes,
        pauseUntilMs: nowMs + durationMinutes * 60000,
        reason,
        isExplicitUserDuration: true,
        source: 'USER_EXPLICIT',
        category,
      };
    }
  }

  const halfHourMatch = cleaned.match(/半\s*(?:个)?(?:小时|钟头)\s*(?:后|以后|之后|内)/);
  if (halfHourMatch) {
    return {
      matched: true,
      durationMinutes: 30,
      pauseUntilMs: nowMs + 30 * 60000,
      reason,
      isExplicitUserDuration: true,
      source: 'USER_EXPLICIT',
      category,
    };
  }

  const relativeDurationMatch = cleaned.match(
    /([零〇一二两俩三四五六七八九十\d]+(?:\.\d+)?)\s*(?:个)?\s*(小时|钟头|h|hr|hours?|分钟|分|min|mins?|minutes?|天|日)\s*(?:后|以后|之后|内)/i
  );
  if (relativeDurationMatch) {
    const value = parseChineseOrArabicNumber(relativeDurationMatch[1]);
    const unit = relativeDurationMatch[2].toLowerCase();
    if (value !== null && value > 0) {
      let durationMinutes = 0;
      if (unit === '天' || unit === '日') {
        durationMinutes = Math.round(value * 24 * 60);
      } else if (unit.startsWith('h') || unit === '小时' || unit === '钟头') {
        durationMinutes = Math.round(value * 60);
      } else {
        durationMinutes = Math.round(value);
      }
      durationMinutes = Math.max(10, Math.min(7 * 24 * 60, durationMinutes));
      return {
        matched: true,
        durationMinutes,
        pauseUntilMs: nowMs + durationMinutes * 60000,
        reason,
        isExplicitUserDuration: true,
        source: 'USER_EXPLICIT',
        category,
      };
    }
  }

  // 2. Explicit clock time with DND / "再联系" cue
  // e.g. "17:30以后再聊", "明早8点再联系", "晚上十点前别打扰"
  const clockMatch = cleaned.match(
    /(明早|明天早上|明天上午|明天下午|明天晚上|明天|今晚|今天晚上|今天下午|下午|傍晚|晚上|上午|早上|凌晨)?\s*([零〇一二两俩三四五六七八九十\d]{1,3})\s*(?:点|:|：)\s*(半|[零〇一二两俩三四五六七八九十\d]{1,2})?(?:\s*分)?\s*(?:以前|之前|前|以后|之后|后|再说|再聊|再联系|再找|结束|放学|散会|起床|醒)?/
  );
  if (
    clockMatch &&
    (hasDirectDndCommand || /(以后|之后|前|之前|以前)/.test(cleaned)) &&
    hasContactLaterCue
  ) {
    const period = clockMatch[1] || '';
    const hourNum = parseChineseOrArabicNumber(clockMatch[2]);
    let minuteNum = 0;
    if (clockMatch[3] === '半') {
      minuteNum = 30;
    } else if (clockMatch[3]) {
      const parsedMin = parseChineseOrArabicNumber(clockMatch[3]);
      if (parsedMin !== null && parsedMin >= 0 && parsedMin < 60) {
        minuteNum = parsedMin;
      }
    }

    if (hourNum !== null && hourNum >= 0 && hourNum <= 24) {
      let resolvedHour = Math.floor(hourNum);
      if (/(下午|傍晚|晚上|今晚)/.test(period) && resolvedHour >= 1 && resolvedHour <= 11) {
        resolvedHour += 12;
      }
      if (resolvedHour === 24) resolvedHour = 0;

      const target = new Date(nowMs);
      if (period.includes('明')) {
        target.setDate(target.getDate() + 1);
      }
      target.setHours(resolvedHour, minuteNum, 0, 0);

      if (target.getTime() <= nowMs + 60000) {
        if (!period && resolvedHour < 12 && resolvedHour + 12 <= 23) {
          target.setHours(resolvedHour + 12, minuteNum, 0, 0);
        }
        if (target.getTime() <= nowMs + 60000) {
          target.setDate(target.getDate() + 1);
        }
      }

      const diffMin = Math.round((target.getTime() - nowMs) / 60000);
      if (diffMin >= 5 && diffMin <= 7 * 24 * 60) {
        return {
          matched: true,
          durationMinutes: diffMin,
          pauseUntilMs: target.getTime(),
          reason,
          isExplicitUserDuration: true,
          source: 'USER_EXPLICIT',
          category,
        };
      }
    }
  }

  // 3. Direct explicit DND command without duration (e.g. "别打扰我", "先别发消息") -> finite 2h safe pause
  if (hasDirectDndCommand && !QUESTION_OR_OTHER_SUBJECT_PATTERN.test(cleaned)) {
    return {
      matched: true,
      durationMinutes: 120,
      pauseUntilMs: nowMs + 120 * 60000,
      reason,
      isExplicitUserDuration: false,
      source: 'USER_EXPLICIT',
      category: 'explicit_time',
    };
  }

  return { matched: false, isExplicitUserDuration: false };
}
