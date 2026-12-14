import { App } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { compressImage, globalImageTaskQueue } from './imageCompressor';

type Result = { id: string; uri?: string; error?: boolean };
type Draft = { chat: string; id: string; text: string; image?: string; error?: string; busy?: boolean };
const picker = registerPlugin<{ pick(input: { id: string }): Promise<Result> }>('ChatImagePicker');
const key = 'wechat.pendingImage.v1';
const lifetime = 30 * 60_000;
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();
let pending: Draft | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
let webInput: HTMLInputElement | undefined;
function publish(d: Draft) {
  drafts.set(d.chat, d);
  listeners.forEach(fn => fn());
}
export const subscribeImageDraft = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
export const getImageDraft = (chat: string | null) => chat ? drafts.get(chat) : undefined;
function forgetPending() {
  pending = undefined;
  clearTimeout(expiry);
  webInput?.remove();
  webInput = undefined;
  try { localStorage.removeItem(key); } catch {}
}
export function cancelImagePick(chat: string) {
  if (pending?.chat === chat) finish(pending.id, {});
}
function expire() {
  if (pending) finish(pending.id, {error: '选图已超时，请重新选择'});
}
function finish(id: string, change: Partial<Draft>) {
  if (!pending || pending.id !== id) return;
  const current = pending;
  forgetPending();
  publish({...current, ...change, busy: false});
}
export function discardImageDraft(chat: string) {
  if (pending?.chat === chat) forgetPending();
  drafts.delete(chat);
  listeners.forEach(fn => fn());
}
export function editImageText(chat: string, text: string) {
  const d = drafts.get(chat);
  if (d) d.text = text;
}
export function removeImage(chat: string) {
  const d = drafts.get(chat);
  if (!d) return;
  if (pending?.chat === chat) forgetPending();
  publish({...d, busy:false, image:undefined, error:undefined});
}
async function receive(r: Result, file?: File) {
  if (!pending || r?.id !== pending.id) return;
  try {
    if (r.error) throw Error();
    if (!file && !r.uri) return finish(r.id, {});
    let source: Blob;
    if (file) source = file;
    else {
      if (!r.uri?.startsWith('content://')) throw Error();
      const response = await fetch(Capacitor.convertFileSrc(r.uri));
      if (!response.ok) throw Error();
      source = await response.blob();
    }
    // Android content providers may omit MIME information. Validate the actual image header.
    const header = new Uint8Array(await source.slice(0,12).arrayBuffer());
    const tag = String.fromCharCode(...header);
    if (!(tag.startsWith('\xff\xd8\xff') || tag.startsWith('\x89PNG\r\n\x1a\n') ||
          (tag.startsWith('RIFF') && tag.slice(8) === 'WEBP'))) throw Error();
    const result = await globalImageTaskQueue.enqueue(() =>
      compressImage(source, { maxWidth:1280, maxHeight:1280, quality:0.8, maxFileSizeBytes:300*1024 }));
    finish(r.id, {image:result.dataUrl});
  } catch {
    finish(r.id, {error:'图片读取失败，请重新选择'});
  }
}

// Persist only the picker transaction and pre-pick text, never a URI, image or unlock flag.
try {
  const saved = JSON.parse(localStorage.getItem(key) || 'null');
  const remaining = saved?.until - Date.now();
  if (remaining > 0 && remaining <= lifetime && typeof saved.chat === 'string' &&
      typeof saved.text === 'string' && typeof saved.id === 'string') {
    const {chat, text, id} = saved;
    pending = { chat, text, id, error:'若图片未恢复，请重新选择' };
    publish(pending);
    expiry = setTimeout(expire, remaining);
  } else localStorage.removeItem(key);
} catch {}
if (Capacitor.isPluginAvailable('App')) {
  void App.addListener('appRestoredResult', event => {
    if (event.pluginId !== 'ChatImagePicker' || event.methodName !== 'pick') return;
    if (event.success && event.data) void receive(event.data);
    else if (pending) finish(pending.id, {error:'选图被中断，请重新选择'});
  }).catch(() => {});
}
export function pickChatImage(chat: string, text: string) {
  if (pending) finish(pending.id, {});
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2,'0')).join('');
  pending = {chat, id, text, image:drafts.get(chat)?.image, busy:true};
  publish(pending);
  try { localStorage.setItem(key, JSON.stringify({chat,id,text,until:Date.now()+lifetime})); } catch {}
  expiry = setTimeout(expire, lifetime);
  if (Capacitor.isPluginAvailable('ChatImagePicker')) {
    void picker.pick({id}).then(r => receive(r)).catch(() => finish(id, {error:'无法打开相册，请重试'}));
    return;
  }
  // Owned by the document, not the chat subtree replaced by the lock screen.
  const input = webInput = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/jpg,image/webp';
  input.hidden = true;
  input.onchange = () => void receive({id}, input.files?.[0]);
  input.oncancel = () => finish(id, {});
  document.body.appendChild(input);
  input.click();
}
export const restoredImageChat = pending?.chat;
