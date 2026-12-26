import JSON5 from 'json5';

export interface TheaterReceipt {
  raw: string;
  finishReason?: string;
  receivedAt: number;
}

const string = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const invalid = /^(?:bad gateway|internal server error|service unavailable|too many requests|unauthorized|insufficient (?:quota|balance)|rate limit|model (?:error|not found)|content blocked|i (?:can’t|can not|won't)|抱歉[，, ]*我不能|余额不足|额度不足|服务器错误|访问被拒绝|内容违规|生成失败|\s*<|\[?(?:error|blocked|safety|refusal|content_filter|DONE)\b|(?:HTTP\s*)?[45]\d\d\b|抱歉[，, ]*(?:我无法|我不能|无法|不能)|对不起，我无法|无法生成|请求失败|系统错误|As an AI|I (?:cannot|can't|am sorry)|I'm sorry|thoughts?\s*[:：]|分析[:：])/i;

function readObject(raw: string) {
  const from = raw.indexOf('{');
  const to = raw.lastIndexOf('}');
  if (from < 0 || to <= from) return;
  const candidate = raw.slice(from, to + 1);
  for (const parse of [JSON.parse, JSON5.parse]) {
    try {
      const value = parse(candidate);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch { /* Only recover the narrative below. Never guess missing fields. */ }
  }
}

// A damaged object may still have an intact story string. Stop before any metadata.
function recoverStory(raw: string) {
  const key = /(?:^|[,{])\s*["'“]?(?:content|reply|text)["'”]?\s*[:：]\s*(["'“])/i.exec(raw);
  if (!key) return '';
  const quote = key[1] === '“' ? '”' : key[1];
  const body = raw.slice(key.index + key[0].length);
  let value = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === quote && /^\s*(?:,|}|$|["']\w+["']\s*:)/.test(body.slice(i+1))) break;
    if (c === ',' && /^\s*["']?(?:thoughts|strategy|statDelta|updated\w+|intimacyDelta|missionCompleted)["']?\s*:/.test(body.slice(i+1))) break;
    if (c === '\\') {
      if (++i >= body.length) break;
      const token = body[i] === 'u' ? body.slice(i,i+5) : body[i];
      try { value += JSON.parse('"\\' + token + '"'); i += token.length - 1; }
      catch { if (body[i] === 'u') break; value += body[i]; }
    } else value += c;
  }
  return value.trim();
}

export function parseTheaterReply(receipt: TheaterReceipt) {
  const reason = receipt.finishReason || '';
  if (/safety|blocked|filter|prohibited|refusal|recitation|spii/i.test(reason))
    throw new Error('接口限制了本轮内容，未写入剧情');
  const truncated = /length|max[_ ]?(output[_ ]?)?tokens|limit/i.test(reason);
  const raw = receipt.raw.trim().replace(/^```(?:json5?|text)?\s*/i,'').replace(/\s*```$/,'').trim();
  if (!raw) throw new Error(truncated ? '输出被截断，未收到正文' : '模型返回内容为空');
  if (/<(?:think|analysis|thinking)>/i.test(raw) || /<(!doctype|html)/i.test(raw))
    throw new Error('返回了提示或异常信息，无法确认剧情正文');
  const data = readObject(raw);
  if (data?.error || data?.refusal || (!data && /["'](?:error|refusal)["']\s*:/.test(raw))) throw new Error('接口返回错误或拒绝信息，未写入剧情');
  const structured = /[{}]|^\[|^["']?\w+["']?\s*:|(?:thoughts|statDelta|intimacyDelta|updatedTime|strategy)["']?\s*:/i.test(raw);
  const plain = !structured && /[（「“。！？.!?]/.test(raw) && /[\p{L}]/u.test(raw);
  const content = data ? string(data.content) || string(data.reply) || string(data.text)
    : plain ? raw : recoverStory(raw);
  const action = string(data?.action);
  if ((!content && !action) || (!data && invalid.test(content)) || invalid.test(action))
    throw new Error(truncated ? '输出被截断，无法恢复正文' : '回复格式异常，无法识别剧情正文');
  const damaged = !data || truncated ||
    (data.intimacyDelta != null && !Number.isFinite(data.intimacyDelta)) ||
    (data.statDelta != null &&
    (typeof data.statDelta !== 'object' || Array.isArray(data.statDelta) ||
      Object.values(data.statDelta).some(v => typeof v !== 'number' || !Number.isFinite(v))));
  const fields = damaged ? {} : data;
  return {
    content: string(data?.content) || string(data?.reply) || (!data ? content : ''),
    text: string(data?.text), action,
    thoughts: string(fields.thoughts), strategy: string(fields.strategy),
    statChangeReason: string(fields.statChangeReason) || string(fields.reason),
    updatedTime: string(fields.updatedTime), updatedLocation: string(fields.updatedLocation),
    updatedChapter: string(fields.updatedChapter),
    intimacyDelta: Number.isFinite(fields.intimacyDelta) ? fields.intimacyDelta : 0,
    statDelta: fields.statDelta, isMajorPlotNode: fields.isMajorPlotNode === true,
    missionCompleted: fields.missionCompleted === true,
    notice: truncated ? '输出被截断，仅保留收到的正文，数值未更新'
      : damaged ? (plain ? '已接收纯文本，数值未更新' : '格式不完整，已恢复可读正文，数值未更新') : undefined,
  };
}
