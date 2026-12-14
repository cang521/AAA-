import { build } from 'esbuild';
import assert from 'node:assert/strict';
const {chromium} = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const output = await build({stdin:{contents:`
export * from './src/lib/chatImagePicker';
export * from './src/lib/lockScreenSecurity';
`,resolveDir:process.cwd()},globalName:'test',bundle:true,write:false,platform:'browser',format:'iife'});
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/chromium'});
try {
 const page = await browser.newPage();
 await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<body><main>chat</main></body>'}));
 await page.goto('https://localhost/');
 const init = () => page.addScriptTag({content:output.outputFiles[0].text});
 await init();
 const locks = await page.evaluate(()=>{
   const svc=test.lockSecurityService;
   svc.setLockEnabled(true); svc.markUnlocked();
   const now=Date.now; let elapsed=0;
   Date.now=()=>now()+elapsed;
   svc.recordBackground(); elapsed+=2500;
   const a=svc.checkResumeShouldLock();
   elapsed+=310000;
   const b=svc.checkResumeShouldLock();
   svc.recordBackground(); elapsed+=300000;
   const c=svc.checkResumeShouldLock();
   svc.markUnlocked(); svc.lockManually();
   const d=svc.checkResumeShouldLock();
   svc.markUnlocked(); Date.now=now;
   return [a,b,c,d];
 });
 assert.deepEqual(locks,[false,false,true,true]);
 const choose=async (id,text)=>{
   const open=page.waitForEvent('filechooser');
   await page.evaluate(([id,text])=>test.pickChatImage(id,text),[id,text]);
   return open;
 };
 const file=await choose('a','生日快乐');
 await page.evaluate(()=>{test.lockSecurityService.lockManually();document.querySelector('main').remove()});
 const png=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]);
 await file.setFiles({name:'birthday.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
 await page.waitForFunction(()=>!test.getImageDraft('a')?.busy,null,{timeout:5000});
 assert.deepEqual(await page.evaluate(()=>{
   const a=test.getImageDraft('a');
   return [test.lockSecurityService.shouldBeLocked(),a.text,!!a.image?.startsWith('data:image/'),!test.getImageDraft('b')];
 }),[true,'生日快乐',true,true]);
 await page.evaluate(()=>test.lockSecurityService.markUnlocked());
 await choose('a','再次选择');
 await page.evaluate(()=>document.querySelector('input').dispatchEvent(new Event('cancel')));
 assert.equal(await page.evaluate(()=>!!test.getImageDraft('a').image),true);
 await page.evaluate(()=>test.discardImageDraft('a'));
 await choose('b','未发送');
 await page.reload(); await init();
 assert.deepEqual(await page.evaluate(()=>[test.restoredImageChat,test.getImageDraft('b').text,!test.getImageDraft('a')]),['b','未发送',true]);
 await page.evaluate(()=>test.discardImageDraft('b'));
 assert.equal(await page.evaluate(()=>localStorage.getItem('wechat.pendingImage.v1')),null);
 console.log('PASS short return, duplicate resume, timeout, manual lock, unmount + PNG compression, isolation, cancel, reload text, cleanup');
 // Exercise callback routing with a simulated Capacitor activity result.
 const fake = await build({stdin:{contents:"export * from './src/lib/chatImagePicker';",resolveDir:process.cwd()},
   plugins:[{name:'bridge-test',setup(b){
     b.onResolve({filter:/^@capacitor\/(app|core)$/},args=>({path:args.path,namespace:'fake'}));
     b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:`
       export const App = {addListener:async (_,cb)=>{window.restore=cb}};
       export const Capacitor={isPluginAvailable:()=>true,convertFileSrc:()=>window.sample};
       export const registerPlugin=()=>({pick:()=>new Promise(()=>{})});
     `}));
   }}],globalName:'bridgeTest',bundle:true,write:false,platform:'browser',format:'iife'});
 const mock = () => page.addScriptTag({content:fake.outputFiles[0].text});
 await page.reload(); await mock();
 await page.evaluate(()=>bridgeTest.pickChatImage('a','原话'));
 await page.reload(); await mock();
 await page.evaluate(()=>{
   window.sample=document.createElement('canvas').toDataURL();
   window.sendResult=id=>window.restore({pluginId:'ChatImagePicker',methodName:'pick',success:true,data:{id,uri:'content://test/image'}});
   window.sendResult('wrong-id');
 });
 assert.equal(await page.evaluate(()=>!!bridgeTest.getImageDraft('a').image),false);
 await page.evaluate(()=>window.sendResult(bridgeTest.getImageDraft('a').id));
 await page.waitForFunction(()=>!!bridgeTest.getImageDraft('a').image,null,{timeout:5000});
 assert.equal(await page.evaluate(()=>bridgeTest.getImageDraft('a').text),'原话');
 console.log('PASS simulated restored callback and stale ID rejection (not an Android device test)');
} finally { await browser.close(); }
