import type { AiTurnMeta, ChatMessage, ReasoningSource } from '../../types';

export interface UnifiedChatParseResult {
  parsedObj: Record<string, any> | null;
  messages: string[];
  innerThought: string;
  reasoningSummary: string;
  pauseProactiveMinutes?: number;
  pauseReason?: string;
  clearProactivePause?: boolean;
  pauseDecision?: {
    pauseDecision: 'PAUSE' | 'NONE' | 'CLEAR';
    durationMinutes: number;
    reason: string;
    allowDynamicReevaluation: boolean;
  };
  usedPlainTextFallback: boolean;
}

export interface RecentInnerThoughtEntry {
  turnId: string;
  characterId: string;
  timestamp: number;
  innerThought: string;
  replySnippet: string;
}

export interface ResolvedTurnMeta extends AiTurnMeta {
  status: 'available' | 'empty' | 'failed';
  innerThought: string;
  reasoningSummary: string;
  isLegacyThinking: boolean;
  source?: ReasoningSource;
}

export function sanitizeUnifiedTextField(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (/^(?:null|undefined|none|n\/a)$/i.test(trimmed)) return '';
  return trimmed;
}

function decodeJsonStringLiteral(rawEscaped: string): string {
  try {
    const decoded = JSON.parse(`"${rawEscaped}"`);
    return typeof decoded === 'string' ? decoded.trim() : '';
  } catch {
    return rawEscaped.replace(/\\n/g, '\n').replace(/\\"/g, '"').trim();
  }
}

export function parseUnifiedChatResponse(rawText: string): UnifiedChatParseResult {
  const source = String(rawText || '').trim();
  if (!source) {
    return {
      parsedObj: null,
      messages: [],
      innerThought: '',
      reasoningSummary: '',
      usedPlainTextFallback: true,
    };
  }

  const tryJson = (candidate: string): Record<string, any> | null => {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return obj as Record<string, any>;
      }
    } catch {
      // ignore
    }
    return null;
  };

  // 1. Direct JSON or outer fenced JSON
  const strippedFence = source
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  let parsedObj = tryJson(strippedFence);

  // 2. Embedded ```json ... ``` fence anywhere in response
  if (!parsedObj) {
    const fenceMatch = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      parsedObj = tryJson(fenceMatch[1].trim());
    }
  }

  // 3. Substring between first { and last }
  if (!parsedObj) {
    const firstBrace = source.indexOf('{');
    const lastBrace = source.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      parsedObj = tryJson(source.slice(firstBrace, lastBrace + 1));
    }
  }

  // 4. Extract fields from parsed JSON object
  if (parsedObj) {
    let msgs: string[] = [];
    if (Array.isArray(parsedObj.reply?.messages)) {
      msgs = parsedObj.reply.messages.filter(
        (m: unknown): m is string => typeof m === 'string' && m.trim().length > 0
      );
    } else if (Array.isArray(parsedObj.messages)) {
      msgs = parsedObj.messages.filter(
        (m: unknown): m is string => typeof m === 'string' && m.trim().length > 0
      );
    } else if (typeof parsedObj.messages === 'string' && parsedObj.messages.trim()) {
      msgs = [parsedObj.messages.trim()];
    } else if (typeof parsedObj.reply === 'string' && parsedObj.reply.trim()) {
      msgs = [parsedObj.reply.trim()];
    } else if (typeof parsedObj.reply?.text === 'string' && parsedObj.reply.text.trim()) {
      msgs = [parsedObj.reply.text.trim()];
    } else if (typeof parsedObj.text === 'string' && parsedObj.text.trim()) {
      msgs = [parsedObj.text.trim()];
    }

    const innerThought = sanitizeUnifiedTextField(
      parsedObj.innerThought ?? parsedObj.reply?.innerThought
    );
    const reasoningSummary = sanitizeUnifiedTextField(
      parsedObj.reasoningSummary ?? parsedObj.reply?.reasoningSummary
    );
    const structuredPause =
      parsedObj.pauseDecision && typeof parsedObj.pauseDecision === 'object'
        ? parsedObj.pauseDecision
        : null;
    const rawAction = String(
      structuredPause?.pauseDecision || structuredPause?.action || ''
    ).toUpperCase();
    const rawPauseMinutes =
      structuredPause?.durationMinutes !== undefined
        ? structuredPause.durationMinutes
        : parsedObj.pauseProactiveMinutes;
    // AI-emitted pause duration is always safely capped to <= 1440m (24h)
    const pauseProactiveMinutes =
      rawAction !== 'NONE' &&
      rawAction !== 'CLEAR' &&
      typeof rawPauseMinutes === 'number' &&
      Number.isFinite(rawPauseMinutes) &&
      rawPauseMinutes > 0
        ? Math.min(1440, Math.max(15, Math.round(rawPauseMinutes)))
        : undefined;
    const pauseReason =
      sanitizeUnifiedTextField(structuredPause?.reason ?? parsedObj.pauseReason) || undefined;
    const clearProactivePause =
      (rawAction === 'CLEAR' || parsedObj.clearProactivePause === true) && !pauseProactiveMinutes;

    const pauseDecision =
      rawAction === 'PAUSE' || rawAction === 'NONE' || rawAction === 'CLEAR'
        ? {
            pauseDecision: rawAction as 'PAUSE' | 'NONE' | 'CLEAR',
            durationMinutes: pauseProactiveMinutes || 0,
            reason: pauseReason || '',
            allowDynamicReevaluation:
              typeof structuredPause?.allowDynamicReevaluation === 'boolean'
                ? structuredPause.allowDynamicReevaluation
                : true,
          }
        : undefined;

    return {
      parsedObj,
      messages: msgs,
      innerThought,
      reasoningSummary,
      ...(pauseProactiveMinutes ? { pauseProactiveMinutes } : {}),
      ...(pauseReason ? { pauseReason } : {}),
      ...(clearProactivePause ? { clearProactivePause } : {}),
      ...(pauseDecision ? { pauseDecision } : {}),
      usedPlainTextFallback: false,
    };
  }

  // 5. Salvage partial JSON-like reply if model truncated mid-JSON (never leak raw JSON into bubbles)
  const jsonCandidate = strippedFence.includes('{')
    ? strippedFence.slice(strippedFence.indexOf('{'))
    : strippedFence;

  if (
    jsonCandidate.startsWith('{') &&
    (jsonCandidate.includes('"messages"') ||
      jsonCandidate.includes('"reply"') ||
      jsonCandidate.includes('"innerThought"') ||
      jsonCandidate.includes('"reasoningSummary"'))
  ) {
    const salvagedMsgs: string[] = [];
    const arrMatch = jsonCandidate.match(/"messages"\s*:\s*\[([\s\S]*?)(?:\]|$)/);
    if (arrMatch) {
      const strRe = /"((?:\\.|[^"\\])*)"/g;
      let m: RegExpExecArray | null;
      while ((m = strRe.exec(arrMatch[1])) !== null) {
        const decoded = decodeJsonStringLiteral(m[1]);
        if (decoded) salvagedMsgs.push(decoded);
      }
    }

    if (salvagedMsgs.length === 0) {
      const strReplyMatch = jsonCandidate.match(/"(?:reply|text)"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (strReplyMatch && strReplyMatch[1]) {
        const decoded = decodeJsonStringLiteral(strReplyMatch[1]);
        if (decoded) salvagedMsgs.push(decoded);
      }
    }

    const innerMatch = jsonCandidate.match(/"innerThought"\s*:\s*"((?:\\.|[^"\\])*)"/);
    const reasoningMatch = jsonCandidate.match(/"reasoningSummary"\s*:\s*"((?:\\.|[^"\\])*)"/);
    const salvagedInner = innerMatch?.[1]
      ? sanitizeUnifiedTextField(decodeJsonStringLiteral(innerMatch[1]))
      : '';
    const salvagedReasoning = reasoningMatch?.[1]
      ? sanitizeUnifiedTextField(decodeJsonStringLiteral(reasoningMatch[1]))
      : '';

    if (salvagedMsgs.length > 0) {
      return {
        parsedObj: null,
        messages: salvagedMsgs,
        innerThought: salvagedInner,
        reasoningSummary: salvagedReasoning,
        usedPlainTextFallback: false,
      };
    }

    // Looks like malformed JSON with no recoverable messages: do NOT emit raw JSON braces into chat bubbles
    return {
      parsedObj: null,
      messages: [],
      innerThought: salvagedInner,
      reasoningSummary: salvagedReasoning,
      usedPlainTextFallback: false,
    };
  }

  // 6. Graceful plain-text fallback (no second API call)
  return {
    parsedObj: null,
    messages: [source],
    innerThought: '',
    reasoningSummary: '',
    usedPlainTextFallback: true,
  };
}

export function buildRecentInnerThoughts(
  messages: Array<Partial<ChatMessage> & { id?: string; createdAt?: number }>,
  characterId: string,
  maxCount = 10
): RecentInnerThoughtEntry[] {
  if (!characterId || !Array.isArray(messages) || messages.length === 0) {
    return [];
  }

  const turnMap = new Map<
    string,
    {
      turnId: string;
      characterId: string;
      timestamp: number;
      innerThought: string;
      replyParts: string[];
    }
  >();

  for (const msg of messages) {
    if (!msg || msg.sender !== 'ai') continue;
    // Strict per-character isolation: never mix another character's innerThought
    if (msg.characterId && msg.characterId !== characterId) continue;

    const turnKey = (typeof msg.turnId === 'string' && msg.turnId.trim()) || msg.id || '';
    if (!turnKey) continue;

    const ts =
      typeof msg.timestamp === 'number' && msg.timestamp > 0
        ? msg.timestamp
        : typeof msg.createdAt === 'number' && msg.createdAt > 0
        ? msg.createdAt
        : 0;

    let group = turnMap.get(turnKey);
    if (!group) {
      group = {
        turnId: turnKey,
        characterId,
        timestamp: ts,
        innerThought: '',
        replyParts: [],
      };
      turnMap.set(turnKey, group);
    } else if (ts > 0 && (group.timestamp === 0 || ts < group.timestamp)) {
      group.timestamp = ts;
    }

    const thought = sanitizeUnifiedTextField(msg.innerThought);
    if (thought && !group.innerThought) {
      group.innerThought = thought;
    }

    const snippetPart =
      (typeof msg.text === 'string' && msg.text.trim()) ||
      (msg.imageDescription && msg.imageDescription.trim() ? `[图片:${msg.imageDescription.trim()}]` : '');
    if (snippetPart) {
      group.replyParts.push(snippetPart);
    }
  }

  const validTurns: RecentInnerThoughtEntry[] = [];
  for (const group of turnMap.values()) {
    if (!group.innerThought) continue;
    const joinedReply = group.replyParts.join(' / ').replace(/\s+/g, ' ').trim();
    validTurns.push({
      turnId: group.turnId,
      characterId: group.characterId,
      timestamp: group.timestamp,
      innerThought: group.innerThought,
      replySnippet: joinedReply.length > 72 ? `${joinedReply.slice(0, 72)}...` : joinedReply,
    });
  }

  validTurns.sort((a, b) => a.timestamp - b.timestamp);
  return validTurns.slice(-Math.max(1, maxCount));
}

export function resolveTurnMetaForMessage(
  pool: ChatMessage[],
  msgId: string
): ResolvedTurnMeta {
  if (msgId === '__failed__') {
    return {
      turnId: '',
      status: 'failed',
      innerThought: '',
      reasoningSummary: '',
      isLegacyThinking: false,
    };
  }

  const targetMsg = pool.find((m) => m.id === msgId);
  if (!targetMsg) {
    return {
      turnId: '',
      status: 'empty',
      innerThought: '',
      reasoningSummary: '',
      isLegacyThinking: false,
    };
  }

  const turnId = targetMsg.turnId || targetMsg.id;
  const turnMessages = targetMsg.turnId
    ? pool.filter(
        (m) =>
          m.turnId === targetMsg.turnId &&
          (!targetMsg.characterId || !m.characterId || m.characterId === targetMsg.characterId)
      )
    : [targetMsg];

  const orderedCandidates = [targetMsg, ...turnMessages.filter((m) => m.id !== targetMsg.id)];

  let innerThought = '';
  let explicitReasoningSummary = '';
  let legacyThinkingProcess = '';
  let resolvedSource: ReasoningSource | undefined = targetMsg.reasoningSource;

  for (const candidate of orderedCandidates) {
    if (!innerThought) {
      innerThought = sanitizeUnifiedTextField(candidate.innerThought);
    }
    if (!explicitReasoningSummary) {
      explicitReasoningSummary = sanitizeUnifiedTextField(candidate.reasoningSummary);
    }
    if (!legacyThinkingProcess) {
      legacyThinkingProcess = sanitizeUnifiedTextField(candidate.thinkingProcess);
    }
    if ((!resolvedSource || resolvedSource === 'none') && candidate.reasoningSource && candidate.reasoningSource !== 'none') {
      resolvedSource = candidate.reasoningSource;
    }
  }

  // Legacy compatibility: existing.reasoningSummary || existing.thinkingProcess || ""
  const reasoningSummary = explicitReasoningSummary || legacyThinkingProcess || '';
  const isLegacyThinking = !explicitReasoningSummary && Boolean(legacyThinkingProcess);

  if (innerThought || reasoningSummary) {
    return {
      turnId,
      status: 'available',
      innerThought,
      reasoningSummary,
      isLegacyThinking,
      source: resolvedSource,
    };
  }

  if (targetMsg.reasoningStatus === 'failed') {
    return {
      turnId,
      status: 'failed',
      innerThought: '',
      reasoningSummary: '',
      isLegacyThinking: false,
      source: resolvedSource,
    };
  }

  return {
    turnId,
    status: 'empty',
    innerThought: '',
    reasoningSummary: '',
    isLegacyThinking: false,
    source: resolvedSource,
  };
}
