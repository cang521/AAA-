import React from 'react';
import { permissionManager } from '../../../lib/agent/PermissionManager';
import { appTimeLimitStore, getAppUsageMonitoringConfig } from '../../../lib/agent/AppTimeLimitStore';
import { assignedScene, classify, limits, protectedScene } from '../../../lib/agent/ScenePolicy';
import type { SceneId, SceneRuleConfig } from '../../../lib/agent/types';

export function SceneLimits({rule}: {rule: SceneRuleConfig}) {
  const rules = permissionManager.getAllSceneRules();
  const global = appTimeLimitStore.getGlobalRule();
  const id = rule.sceneId;
  const values = limits(rule, global);
  const patch = (change: Partial<typeof values>) =>
    permissionManager.updateSceneRule(id,{limit:{...rule.limit,...change}});
  const packages = getAppUsageMonitoringConfig().monitoredPackages;
  const checks = [
    ['remind','超时提醒'],['lock','提醒后限时锁定'],
    ['aiDecision','由管理员 AI 判断是否上锁'],['chatUnlock','允许向管理员申请提前解锁']
  ] as const;
  const fields = [
    ['thresholdMinutes','连续使用（分钟）',720],['graceSeconds','宽限（秒）',3600],
    ['lockDurationMinutes','锁定（分钟）',720],['cooldownMinutes','冷却（分钟）',1440],
    ['dailyCap','每天最多提醒（次）',100]
  ] as const;
  return <section className="space-y-3 rounded-2xl bg-sky-50 p-3 text-xs text-slate-800" key={id}>
    <details>
      <summary>应用归类 · 本场景 {packages.filter(pkg=>assignedScene(pkg,rules)===id).length} 个</summary>
      <p className="my-2">沿用使用时长统计中的可监测名单。可调整分类，已识别的游戏及敏感应用始终受保护。</p>
      {packages.map(pkg=>{
        const auto = classify(pkg);
        const fixed = protectedScene(auto) || auto === 'gaming';
        const manual = Object.values(rules).find(r=>r.packages?.includes(pkg));
        return <label key={pkg} className="block break-all py-1">{pkg}
          <select className="block w-full rounded-lg bg-white p-2" disabled={fixed}
            value={fixed?'':manual?.sceneId||''} onChange={e=>permissionManager.assignPackage(pkg,(e.target.value||undefined) as SceneId|undefined)}>
            <option value="">自动 · {rules[auto].sceneName}</option>
            {Object.values(rules).map(r=><option key={r.sceneId} value={r.sceneId}>{r.sceneName}</option>)}
          </select>
        </label>;
      })}
    </details>
    {protectedScene(id) ? <p>敏感场景禁止感知、查看屏幕和主动干预。</p> : <>
      <p>每个应用独立计时。正式锁定前先提醒，默认宽限 5 分钟。关闭感知后暂停计时。</p>
      {checks.map(([key,label])=><label key={key} className="flex justify-between gap-2">
        {label}<input type="checkbox" checked={values[key]}
          disabled={!rule.allowSense || (key!=='remind' && (!values.remind || id==='gaming')) ||
            (key!=='remind' && key!=='lock' && !values.lock)}
          onChange={e=>patch({[key]:e.target.checked})}/>
      </label>)}
      {values.lock && (!rule.allowProactiveMessage || !rule.allowNotification) &&
        <p className="text-amber-900">消息和系统通知均可用且提醒成功后才允许上锁。</p>}
      <div className="grid grid-cols-2 gap-2">
        {fields.map(([key,label,max])=><label key={key}>{label}
          <input className="mt-1 w-full rounded-lg bg-white p-2" type="number" min={key==='graceSeconds'?10:1}
            max={max} key={id+key+values[key]} defaultValue={values[key]} onBlur={e=>{
              const value=e.target.valueAsNumber;
              if(e.target.validity.valid && Number.isInteger(value)) patch({[key]:value});
              else e.target.value=String(values[key]);
            }}/>
        </label>)}
      </div>
      <button type="button" className="text-sky-800" onClick={()=>permissionManager.updateSceneRule(id,{limit:{}})}>恢复全局时长及场景默认值</button>
    </>}
  </section>;
}
