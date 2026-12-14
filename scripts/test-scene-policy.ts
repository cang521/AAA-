import assert from 'node:assert/strict';
import { assignedScene, classify, effective, limits, sceneAllows } from '../src/lib/agent/ScenePolicy';
import type { SceneId, SceneRuleConfig } from '../src/lib/agent/types';

const globalRule={thresholdMinutes:30,graceSeconds:300,lockDurationMinutes:15};
const actions=['app_awareness','screen_view','proactive_chat','system_notification','floating_bubble',
  'applet_navigation','force_open_phone','external_app_interaction'];
const rule:SceneRuleConfig={
  sceneId:'short_video',sceneName:'短视频',description:'',allowSense:true,allowScreen:true,
  allowProactiveMessage:true,allowNotification:true,allowFloating:true,allowRequestOpenPhone:true,
  allowForceOpenPhone:true,allowExternalControl:true
};
const keys = Object.keys(rule).filter(k=>k.startsWith('allow'));
for(const [index,action] of actions.entries()){
  assert.equal(sceneAllows(rule,action),true);
  assert.equal(sceneAllows({...rule,[keys[index]]:false},action),false);
  assert.equal(sceneAllows({...rule,sceneId:'finance_payment'},action),false);
  assert.equal(sceneAllows({...rule,sceneId:'password_auth'},action),false);
}
assert.equal(sceneAllows(rule,'app_time_limit'),false);
assert.equal(limits(rule,globalRule).lock,false);
assert.equal(limits(rule,globalRule).graceSeconds,300);
const enabled={...rule,limit:{lock:true,thresholdMinutes:8,dailyCap:2}};
assert.equal(limits(enabled,globalRule).lock,true);
assert.equal(limits(enabled,globalRule).thresholdMinutes,8);
assert.equal(limits(enabled,globalRule).dailyCap,2);
assert.equal(limits({...enabled,allowSense:false},globalRule).lock,false);
assert.equal(limits({...enabled,limit:{lock:true,remind:false}},globalRule).lock,false);
for (const sceneId of ['gaming','finance_payment','password_auth'] as const) {
  const protectedRule=effective({...enabled,sceneId});
  assert.equal(limits(protectedRule,globalRule).lock,false);
  assert.equal(protectedRule.allowExternalControl,false);
  assert.equal(protectedRule.allowForceOpenPhone,false);
  assert.equal(protectedRule.allowFloating,false);
}
const sample:Record<string,SceneId>={
  'com.ss.android.ugc.aweme':'short_video','com.tencent.tmgp.sgame':'gaming','com.tencent.mm':'social',
  'com.android.chrome':'browser','tv.danmaku.bili':'media_video','cn.wps.moffice_eng':'study',
  'com.example.other':'general_app','com.icbc':'finance_payment','org.bitwarden':'password_auth',
};
const custom={custom:{...rule,sceneId:'custom',packages:Object.keys(sample)}} as Record<SceneId,SceneRuleConfig>;
for(const [pkg,id] of Object.entries(sample)){
  assert.equal(classify(pkg),id);
  assert.equal(assignedScene(pkg,custom),['finance_payment','password_auth','gaming'].includes(id)?id:'custom');
}
console.log('10 scenes, 8 permission gates, override protection and timer defaults passed');
