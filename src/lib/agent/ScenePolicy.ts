import type { SceneId, SceneRuleConfig } from './types';

export interface SceneLimit {
  remind: boolean;
  lock: boolean;
  aiDecision: boolean;
  chatUnlock: boolean;
  thresholdMinutes: number;
  graceSeconds: number;
  lockDurationMinutes: number;
  cooldownMinutes: number;
  dailyCap: number;
}

export function classify(pkg: string): SceneId {
  pkg=pkg.toLowerCase();
  if (/bank|alipay|unionpay|wallet|payment|paypal|cmb\.|icbc|ccb\./.test(pkg)) return 'finance_payment';
  if (/authenticator|password|keyguard|keychain|otpapp|bitwarden|keepass/.test(pkg)) return 'password_auth';
  if (/tencent\.tmgp|mihoyo|hoyoverse|\.game[s]?\.|netease\.(hyxd|dwrg|onmyoji)|supercell|pubg/.test(pkg)) return 'gaming';
  if (/aweme|kuaishou|smile\.gifmaker|musically|douyin/.test(pkg)) return 'short_video';
  if (/browser|chrome|firefox|\.microsoft\.emmx/.test(pkg)) return 'browser';
  if (/tencent\.(mm|mobileqq)|weibo|xiaohongshu|whatsapp|telegram/.test(pkg)) return 'social';
  if (/bili|qiyi|youku|youtube|music|spotify|video/.test(pkg)) return 'media_video';
  if (/office|dingtalk|lark|study|education|wework|notion/.test(pkg)) return 'study';
  return 'general_app';
}

export function protectedScene(id: SceneId) {
  return id === 'finance_payment' || id === 'password_auth';
}

export function restricted(id: SceneId, key: string) {
  return protectedScene(id) || (id === 'gaming' &&
    ['allowForceOpenPhone','allowRequestOpenPhone','allowExternalControl','allowFloating'].includes(key));
}

export function assignedScene(pkg: string, rules: Record<SceneId, SceneRuleConfig>) {
  const auto = classify(pkg);
  if (protectedScene(auto) || auto === 'gaming') return auto;
  return Object.values(rules).find(r => r.packages?.includes(pkg))?.sceneId ?? auto;
}

export function effective(rule: SceneRuleConfig): SceneRuleConfig {
  const copy = { ...rule };
  for (const key of Object.keys(copy)) {
    if (key.startsWith('allow') && restricted(rule.sceneId, key)) Object.assign(copy, { [key]: false });
  }
  return copy;
}

export function limits(rule: SceneRuleConfig, global: Pick<SceneLimit,'thresholdMinutes'|'graceSeconds'|'lockDurationMinutes'>): SceneLimit {
  const v = rule.limit ?? {};
  const bounded = (n: number|undefined, fallback: number, max: number) =>
    Number.isInteger(n) && n! > 0 && n! <= max ? n! : fallback;
  const remind = rule.allowSense && !protectedScene(rule.sceneId) && v.remind !== false;
  return {
    remind, lock: remind && rule.sceneId !== 'gaming' && v.lock === true,
    aiDecision: v.aiDecision === true, chatUnlock: v.chatUnlock !== false,
    thresholdMinutes: bounded(v.thresholdMinutes, global.thresholdMinutes, 720),
    graceSeconds: bounded(v.graceSeconds, global.graceSeconds, 3600),
    lockDurationMinutes: bounded(v.lockDurationMinutes, global.lockDurationMinutes, 720),
    cooldownMinutes: bounded(v.cooldownMinutes, 30, 1440),
    dailyCap: bounded(v.dailyCap, 3, 100)
  };
}

export function sceneAllows(rule: SceneRuleConfig, action: string) {
  const keys: Record<string, keyof SceneRuleConfig> = {
    app_awareness:'allowSense', screen_view:'allowScreen', proactive_chat:'allowProactiveMessage',
    system_notification:'allowNotification', floating_bubble:'allowFloating',
    applet_navigation:'allowRequestOpenPhone', external_app_interaction:'allowExternalControl',
    force_open_phone:'allowForceOpenPhone'
  };
  return action !== 'app_time_limit' && (!Object.hasOwn(keys, action) || effective(rule)[keys[action]] === true);
}
