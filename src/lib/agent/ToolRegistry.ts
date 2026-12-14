// Only read tools. Native actions remain exclusively in their existing permission pipelines.
export const TOOL_REGISTRY = {
  history_search: '历史聊天检索',
  memory_recall: '长期记忆检索',
  weather_query: '天气查询',
  get_current_time: '本地时间',
} as const;
export type ReadName = keyof typeof TOOL_REGISTRY;
export interface ReadCall {
  name: ReadName;
  query: string;
  from?: number;
  to?: number;
  sender?: 'user' | 'ai';
}
export function validateReadCall(raw: unknown): ReadCall | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || !Object.hasOwn(TOOL_REGISTRY, r.name)) return null;
  if (Object.keys(r).some((k) => !['name', 'query', 'from', 'to', 'sender'].includes(k))) return null;
  if (r.query !== undefined && (typeof r.query !== 'string' || r.query.length > 120)) return null;
  const query = String(r.query ?? '').trim();
  const sender = r.sender;
  if (sender !== undefined && sender !== 'user' && sender !== 'ai') return null;
  // Model emits ISO strings. Backend normalizes them to epoch milliseconds for the WebView.
  const date = (v: unknown) => {
    if (typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) <= 8640000000000000) return v;
    return typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : NaN;
  };
  const from = r.from === undefined ? undefined : date(r.from),
    to = r.to === undefined ? undefined : date(r.to);
  if (Number.isNaN(from) || Number.isNaN(to) || (from !== undefined && to !== undefined && from > to))
    return null;
  if (
    !query &&
    (r.name === 'memory_recall' || (r.name === 'history_search' && from === undefined && to === undefined))
  )
    return null;
  if (r.name !== 'history_search' && (from !== undefined || to !== undefined || sender !== undefined))
    return null;
  if ((r.name === 'get_current_time' || r.name === 'weather_query') && query) return null;
  return { name: r.name as ReadName, query, from, to, sender: sender as ReadCall['sender'] };
}
