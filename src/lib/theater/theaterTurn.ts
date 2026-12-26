import type { TheaterSession } from '../../types';
import type { TheaterReceipt } from './theaterReply';
import { saveTheaterSessionToDb } from './theaterDb';
import { resolveTheaterTurn } from './theaterEngine';
import { truncateAndRollbackSession } from './theaterHistory';
import { removeTheaterMemoryForSession } from './theaterMemory';

type Retry = NonNullable<TheaterSession['lastError']>;
export type TurnRequest = Omit<Retry, 'message'>;
type Generate = (base: TheaterSession, prompt: string, action?: string) => Promise<TheaterReceipt>;

const inFlight = new Set<string>();

export async function runTheaterTurn(original: TheaterSession, request: TurnRequest, generate?: Generate) {
  if (inFlight.has(original.id)) throw new Error('本轮回复正在处理，请勿重复请求');
  inFlight.add(original.id);
  try {
    return await performTurn(original, request, generate);
  } finally {
    inFlight.delete(original.id);
  }
}

// Omitting generate makes a network request impossible, even if the cache is missing.
async function performTurn(original: TheaterSession, request: TurnRequest, generate?: Generate):
  Promise<{next: TheaterSession; newlyCompletedMission?: boolean; newlyFailedMission?: boolean}> {
  const { targetRegenId, userMessageId, editText } = request;
  const anchorId = original.messages.at(-1)?.id;
  if (request.anchorId && request.anchorId !== anchorId) throw new Error('剧情已变化，不能覆盖后续消息');
  const idx = original.messages.findIndex(m => m.id === (targetRegenId || userMessageId));
  if (idx < 0) throw new Error('找不到对应的剧情消息');
  let receipt = request.receipt;
  const failure = (message: string): Retry => ({
    message, userMessageId, targetRegenId, editText, anchorId, receipt,
  });
  try {
    const keep = targetRegenId ? idx : idx + 1;
    const base = truncateAndRollbackSession(original, keep, true);
    const prepared = { ...base, lastError: undefined };
    if (editText !== undefined) {
      prepared.messages = base.messages.map(m => m.id === userMessageId
        ? { ...m, text: editText, action: undefined } : m);
    }
    const user = [...prepared.messages].reverse().find(m => m.sender === 'user');
    const prompt = user?.text ?? `（请保持场景「${prepared.initialScene}」，重新演绎并开启对话）`;
    if (generate) {
      receipt = await generate(prepared, prompt, user?.action);
      // Same DB record as the original plot. An interrupted parse can be resumed offline.
      await saveTheaterSessionToDb({ ...original, lastError: failure('回复已收到，可在本地恢复') });
    }
    if (!receipt) throw new Error('没有可恢复的本地回复');
    const input = user?.action && !prompt.includes(user.action) ? '（' + user.action + '）\n' + prompt : prompt;
    const result = resolveTheaterTurn(prepared, receipt, input);
    await saveTheaterSessionToDb(result.next);
    if (keep < original.messages.length && original.memoirSyncedText) removeTheaterMemoryForSession(original);
    return result;
  } catch (err: any) {
    const info = failure(err?.message || '生成对话失败，请检查网络或 API 设置');
    try {
      await saveTheaterSessionToDb({ ...original, lastError: info });
    } catch {
      info.message += '。存档写入失败，请勿关闭页面';
    }
    return { next: { ...original, lastError: info } };
  }
}
