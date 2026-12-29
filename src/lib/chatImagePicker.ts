/**
 * chatImagePicker.ts
 * Unified external image/file picker session manager, Android native picker bridge,
 * web fallback with compression, and per-session draft/route recovery.
 *
 * All image/file pickers in the app (WeChat private & group chats, Moments, avatars,
 * chat backgrounds, desktop/lock wallpapers, app icons, memory/backup imports)
 * share this module to avoid duplicate lifecycle workarounds and prevent false relocks.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { compressImage, globalImageTaskQueue } from './imageCompressor';
import { deleteImageBlob, getImageBlob, saveImageBlob } from './imageVaultDb';
import {
  EXTERNAL_PICKER_DEFAULT_TTL_MS,
  lockSecurityService,
} from './lockScreenSecurity';

export interface ChatImagePickerNativePlugin {
  beginExternalPickerSession(options?: {
    sessionId?: string;
    source?: string;
    scope?: string;
    targetId?: string;
    ttlMs?: number;
  }): Promise<{ success: boolean; sessionId: string; withinGrace: boolean }>;

  endExternalPickerSession(options?: {
    sessionId?: string;
    force?: boolean;
  }): Promise<{ success: boolean }>;

  getExternalPickerSession(): Promise<{
    active: boolean;
    withinGrace: boolean;
    sessionId: string;
    source: string;
    scope: string;
    targetId: string;
    startedAt: number;
    expiresAt: number;
    finishedAt: number;
  }>;

  pickImage(options?: {
    sessionId?: string;
    scope?: string;
    targetId?: string;
    maxDim?: number;
    maxBytes?: number;
    quality?: number;
    ttlMs?: number;
  }): Promise<PickerNativeResult>;

  captureImage(options?: {
    sessionId?: string;
    scope?: string;
    targetId?: string;
    maxDim?: number;
    maxBytes?: number;
    quality?: number;
    ttlMs?: number;
  }): Promise<PickerNativeResult>;

  consumePendingPickedImage(): Promise<
    PickerNativeResult & { hasPending: boolean }
  >;
}

interface PickerNativeResult {
  success: boolean;
  cancelled?: boolean;
  permissionDenied?: boolean;
  error?: string;
  dataUrl?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  mimeType?: string;
  fileName?: string;
  source?: string;
  sessionId?: string;
  scope?: string;
  targetId?: string;
}

export interface PickedImageResult {
  success: boolean;
  cancelled: boolean;
  permissionDenied: boolean;
  error?: string;
  dataUrl?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  mimeType?: string;
  fileName?: string;
  source: string;
  sessionId: string;
  scope: string;
  targetId?: string;
}

export interface ActiveUiRouteSnapshot {
  appId: string | null;
  wechatTab?: 'chats' | 'contacts' | 'moments' | 'me';
  chatId?: string | null;
  groupChatId?: string | null;
  scope?: string;
  pickerSessionId?: string;
  savedAt: number;
}

export interface ChatComposerDraft {
  chatId: string;
  text: string;
  quoteMsgId: string | null;
  updatedAt: number;
}

export interface PendingImageDraft {
  scope: string;
  targetId: string;
  imageId: string;
  dataUrl: string;
  fileName?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  createdAt: number;
}

const STORAGE_KEY_ACTIVE_ROUTE = 'wx_active_picker_route_v1';
const STORAGE_KEY_CHAT_DRAFT_PREFIX = 'wx_chat_draft_v1:';
const STORAGE_KEY_PENDING_IMG_META_PREFIX = 'wx_pending_img_meta_v1:';
const STORAGE_KEY_PENDING_IMG_FALLBACK_PREFIX = 'wx_pending_img_fallback_v1:';

const ROUTE_TTL_MS = 15 * 60 * 1000;      // 15 minutes
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SMALL_FALLBACK_MAX_CHARS = 380 * 1024; // ~280KB binary cap for localStorage fallback

const ChatImagePickerNative =
  registerPlugin<ChatImagePickerNativePlugin>('ChatImagePicker');

export function isNativeAndroidPickerAvailable(): boolean {
  try {
    return (
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === 'android' &&
      Capacitor.isPluginAvailable('ChatImagePicker')
    );
  } catch {
    return false;
  }
}

export async function beginExternalPickerSession(meta: {
  source: string;
  scope: string;
  targetId?: string;
  ttlMs?: number;
}): Promise<string> {
  const session = lockSecurityService.beginExternalPicker({
    source: meta.source,
    scope: meta.scope,
    targetId: meta.targetId,
    ttlMs: meta.ttlMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS,
  });
  if (isNativeAndroidPickerAvailable()) {
    try {
      await ChatImagePickerNative.beginExternalPickerSession({
        sessionId: session.sessionId,
        source: meta.source,
        scope: meta.scope,
        targetId: meta.targetId || '',
        ttlMs: meta.ttlMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS,
      });
    } catch {
      // JS session guard remains active
    }
  }
  return session.sessionId;
}

export async function endExternalPickerSession(
  sessionId?: string,
  opts?: { force?: boolean }
): Promise<void> {
  lockSecurityService.endExternalPicker(sessionId, opts);
  if (isNativeAndroidPickerAvailable()) {
    try {
      await ChatImagePickerNative.endExternalPickerSession({
        sessionId,
        force: Boolean(opts?.force),
      });
    } catch {
      // Ignore bridge cleanup error; TTL ceiling guarantees expiration
    }
  }
}

/**
 * Wrap any external picker / file dialog operation with bounded lock grace
 * and guaranteed cleanup on success, cancel, error, or timeout.
 */
export async function runWithExternalPickerGuard<T>(
  meta: {
    source: string;
    scope: string;
    targetId?: string;
    ttlMs?: number;
    timeoutMs?: number;
  },
  task: (sessionId: string) => Promise<T>
): Promise<T> {
  const sessionId = await beginExternalPickerSession(meta);
  const timeoutMs = meta.timeoutMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('选择操作超时，请重试'));
      }, timeoutMs);
      task(sessionId).then(resolve, reject);
    });
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    await endExternalPickerSession(sessionId);
  }
}

/**
 * Track lifecycle cleanup for a hidden `<input type="file">` trigger (for non-image files
 * like backups, memory vault archives, or custom web file inputs).
 * Ensures cancel / dismiss / error / timeout always ends the external picker session.
 */
const activeFileInputCleanups = new WeakMap<HTMLInputElement, () => void>();

export function triggerGuardedFileInput(
  inputEl: HTMLInputElement | null | undefined,
  meta: {
    source: string;
    scope: string;
    targetId?: string;
    ttlMs?: number;
  }
): string {
  if (!inputEl) return '';
  // Clean up any previous listener on this input
  const prevCleanup = activeFileInputCleanups.get(inputEl);
  if (prevCleanup) prevCleanup();

  const session = lockSecurityService.beginExternalPicker({
    source: meta.source,
    scope: meta.scope,
    targetId: meta.targetId,
    ttlMs: meta.ttlMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS,
  });
  const sid = session.sessionId;
  if (isNativeAndroidPickerAvailable()) {
    void ChatImagePickerNative.beginExternalPickerSession({
      sessionId: sid,
      source: meta.source,
      scope: meta.scope,
      targetId: meta.targetId || '',
      ttlMs: meta.ttlMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS,
    }).catch(() => {});
  }

  let finished = false;
  let focusTimer: ReturnType<typeof setTimeout> | null = null;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (focusTimer) clearTimeout(focusTimer);
    if (safetyTimer) clearTimeout(safetyTimer);
    inputEl.removeEventListener('change', onChange);
    inputEl.removeEventListener('cancel', onCancel as EventListener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onWindowFocus);
    }
    activeFileInputCleanups.delete(inputEl);
    void endExternalPickerSession(sid);
  };

  const onChange = () => {
    // Allow React onChange handler to read e.target.files synchronously before ending grace
    setTimeout(cleanup, 300);
  };
  const onCancel = () => {
    cleanup();
  };
  const onWindowFocus = () => {
    // Wait briefly because some Android WebViews fire window focus before input change
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      cleanup();
    }, 1200);
  };

  inputEl.addEventListener('change', onChange, { once: true });
  inputEl.addEventListener('cancel', onCancel as EventListener, { once: true });
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onWindowFocus);
  }
  safetyTimer = setTimeout(cleanup, meta.ttlMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS);
  activeFileInputCleanups.set(inputEl, cleanup);

  inputEl.click();
  return sid;
}

// --- Web Image Compression Helper ---

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length !== 2) return null;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const binary = atob(parts[1]);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片缓存失败'));
    reader.readAsDataURL(blob);
  });
}

async function pickViaWebFileInput(options: {
  sessionId: string;
  scope: string;
  targetId?: string;
  accept?: string;
  capture?: boolean;
  maxWidth: number;
  maxHeight: number;
  quality: number;
  maxFileSizeBytes: number;
  timeoutMs: number;
}): Promise<PickedImageResult> {
  return new Promise<PickedImageResult>((resolve) => {
    if (typeof document === 'undefined') {
      resolve({
        success: false,
        cancelled: false,
        permissionDenied: false,
        error: '当前环境不支持文件选择器',
        source: 'web_file_input',
        sessionId: options.sessionId,
        scope: options.scope,
        targetId: options.targetId,
      });
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = options.accept || 'image/png,image/jpeg,image/jpg,image/webp,image/*';
    if (options.capture) {
      input.setAttribute('capture', 'environment');
    }
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '-9999px';
    input.style.opacity = '0';
    input.style.pointerEvents = 'none';
    document.body.appendChild(input);

    let settled = false;
    let focusCancelTimer: ReturnType<typeof setTimeout> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: PickedImageResult) => {
      if (settled) return;
      settled = true;
      if (focusCancelTimer) clearTimeout(focusCancelTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel as EventListener);
      window.removeEventListener('focus', onWindowFocus);
      if (input.parentNode) {
        input.parentNode.removeChild(input);
      }
      resolve(result);
    };

    const onChange = async () => {
      if (focusCancelTimer) {
        clearTimeout(focusCancelTimer);
        focusCancelTimer = null;
      }
      const file = input.files?.[0];
      if (!file) {
        finish({
          success: false,
          cancelled: true,
          permissionDenied: false,
          error: '已取消选择图片',
          source: 'web_file_input',
          sessionId: options.sessionId,
          scope: options.scope,
          targetId: options.targetId,
        });
        return;
      }
      try {
        const compressed = await globalImageTaskQueue.enqueue(() =>
          compressImage(file, {
            maxWidth: options.maxWidth,
            maxHeight: options.maxHeight,
            quality: options.quality,
            maxFileSizeBytes: options.maxFileSizeBytes,
          })
        );
        finish({
          success: true,
          cancelled: false,
          permissionDenied: false,
          dataUrl: compressed.dataUrl,
          width: compressed.width,
          height: compressed.height,
          sizeBytes: compressed.compressedSize,
          mimeType: 'image/jpeg',
          fileName: file.name,
          source: options.capture ? 'web_camera' : 'web_file_input',
          sessionId: options.sessionId,
          scope: options.scope,
          targetId: options.targetId,
        });
      } catch (err: any) {
        finish({
          success: false,
          cancelled: false,
          permissionDenied: false,
          error: err?.message ? `图片压缩处理失败：${err.message}` : '图片处理失败，请选择其他图片重试',
          source: options.capture ? 'web_camera' : 'web_file_input',
          sessionId: options.sessionId,
          scope: options.scope,
          targetId: options.targetId,
        });
      }
    };

    const onCancel = () => {
      finish({
        success: false,
        cancelled: true,
        permissionDenied: false,
        error: '已取消选择图片',
        source: options.capture ? 'web_camera' : 'web_file_input',
        sessionId: options.sessionId,
        scope: options.scope,
        targetId: options.targetId,
      });
    };

    const onWindowFocus = () => {
      // Fallback for older WebViews that do not emit the HTMLInputElement `cancel` event
      if (focusCancelTimer) clearTimeout(focusCancelTimer);
      focusCancelTimer = setTimeout(() => {
        if (!input.files || input.files.length === 0) {
          onCancel();
        }
      }, 1500);
    };

    input.addEventListener('change', onChange, { once: true });
    input.addEventListener('cancel', onCancel as EventListener, { once: true });
    window.addEventListener('focus', onWindowFocus);
    timeoutTimer = setTimeout(() => {
      finish({
        success: false,
        cancelled: false,
        permissionDenied: false,
        error: '图片选择超时，已恢复当前状态',
        source: options.capture ? 'web_camera' : 'web_file_input',
        sessionId: options.sessionId,
        scope: options.scope,
        targetId: options.targetId,
      });
    }, options.timeoutMs);

    try {
      input.click();
    } catch (err: any) {
      finish({
        success: false,
        cancelled: false,
        permissionDenied: false,
        error: err?.message ? `无法打开图片选择器：${err.message}` : '无法打开图片选择器',
        source: options.capture ? 'web_camera' : 'web_file_input',
        sessionId: options.sessionId,
        scope: options.scope,
        targetId: options.targetId,
      });
    }
  });
}

export interface PickImageOptions {
  scope: string;
  targetId?: string;
  accept?: string;
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  maxFileSizeBytes?: number;
  timeoutMs?: number;
  route?: Omit<ActiveUiRouteSnapshot, 'savedAt' | 'pickerSessionId'>;
}

/**
 * Primary entry point for picking an image anywhere in the app.
 * Uses Android native Photo Picker first (with bounded picker grace & process-kill caching),
 * and cleanly falls back to guarded web `<input type="file">` with compression in browsers.
 */
export async function pickImageWithRecovery(
  options: PickImageOptions
): Promise<PickedImageResult> {
  const maxDim = Math.max(options.maxWidth ?? 1280, options.maxHeight ?? 1280);
  const quality = options.quality ?? 0.82;
  const maxBytes = options.maxFileSizeBytes ?? 320 * 1024;
  const timeoutMs = options.timeoutMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS;

  try {
    return await runWithExternalPickerGuard(
      {
        source: isNativeAndroidPickerAvailable() ? 'android_photo_picker' : 'web_file_input',
        scope: options.scope,
        targetId: options.targetId,
        ttlMs: timeoutMs,
        timeoutMs: timeoutMs + 5000,
      },
      async (sessionId) => {
        if (options.route) {
          saveActiveUiRoute({
            ...options.route,
            scope: options.scope,
            pickerSessionId: sessionId,
          });
        }

        if (isNativeAndroidPickerAvailable()) {
          const nativeRes = await ChatImagePickerNative.pickImage({
            sessionId,
            scope: options.scope,
            targetId: options.targetId || '',
            maxDim,
            maxBytes,
            quality: Math.round(quality * 100),
            ttlMs: timeoutMs,
          });
          return {
            success: Boolean(nativeRes?.success && nativeRes.dataUrl),
            cancelled: Boolean(nativeRes?.cancelled),
            permissionDenied: Boolean(nativeRes?.permissionDenied),
            error: nativeRes?.error,
            dataUrl: nativeRes?.dataUrl,
            width: nativeRes?.width,
            height: nativeRes?.height,
            sizeBytes: nativeRes?.sizeBytes,
            mimeType: nativeRes?.mimeType || 'image/jpeg',
            fileName: nativeRes?.fileName,
            source: nativeRes?.source || 'android_photo_picker',
            sessionId: nativeRes?.sessionId || sessionId,
            scope: nativeRes?.scope || options.scope,
            targetId: nativeRes?.targetId || options.targetId,
          };
        }

        return pickViaWebFileInput({
          sessionId,
          scope: options.scope,
          targetId: options.targetId,
          accept: options.accept,
          capture: false,
          maxWidth: options.maxWidth ?? 1280,
          maxHeight: options.maxHeight ?? 1280,
          quality,
          maxFileSizeBytes: maxBytes,
          timeoutMs,
        });
      }
    );
  } catch (err: any) {
    return {
      success: false,
      cancelled: false,
      permissionDenied: false,
      error: err?.message || '打开相册失败，请重试',
      source: isNativeAndroidPickerAvailable() ? 'android_photo_picker' : 'web_file_input',
      sessionId: '',
      scope: options.scope,
      targetId: options.targetId,
    };
  }
}

export async function captureImageWithRecovery(
  options: PickImageOptions
): Promise<PickedImageResult> {
  const maxDim = Math.max(options.maxWidth ?? 1280, options.maxHeight ?? 1280);
  const quality = options.quality ?? 0.82;
  const maxBytes = options.maxFileSizeBytes ?? 320 * 1024;
  const timeoutMs = options.timeoutMs ?? EXTERNAL_PICKER_DEFAULT_TTL_MS;

  try {
    return await runWithExternalPickerGuard(
      {
        source: isNativeAndroidPickerAvailable() ? 'android_camera' : 'web_camera',
        scope: options.scope,
        targetId: options.targetId,
        ttlMs: timeoutMs,
        timeoutMs: timeoutMs + 5000,
      },
      async (sessionId) => {
        if (options.route) {
          saveActiveUiRoute({
            ...options.route,
            scope: options.scope,
            pickerSessionId: sessionId,
          });
        }

        if (isNativeAndroidPickerAvailable()) {
          const nativeRes = await ChatImagePickerNative.captureImage({
            sessionId,
            scope: options.scope,
            targetId: options.targetId || '',
            maxDim,
            maxBytes,
            quality: Math.round(quality * 100),
            ttlMs: timeoutMs,
          });
          return {
            success: Boolean(nativeRes?.success && nativeRes.dataUrl),
            cancelled: Boolean(nativeRes?.cancelled),
            permissionDenied: Boolean(nativeRes?.permissionDenied),
            error: nativeRes?.error,
            dataUrl: nativeRes?.dataUrl,
            width: nativeRes?.width,
            height: nativeRes?.height,
            sizeBytes: nativeRes?.sizeBytes,
            mimeType: nativeRes?.mimeType || 'image/jpeg',
            fileName: nativeRes?.fileName,
            source: nativeRes?.source || 'android_camera',
            sessionId: nativeRes?.sessionId || sessionId,
            scope: nativeRes?.scope || options.scope,
            targetId: nativeRes?.targetId || options.targetId,
          };
        }

        return pickViaWebFileInput({
          sessionId,
          scope: options.scope,
          targetId: options.targetId,
          accept: 'image/*',
          capture: true,
          maxWidth: options.maxWidth ?? 1280,
          maxHeight: options.maxHeight ?? 1280,
          quality,
          maxFileSizeBytes: maxBytes,
          timeoutMs,
        });
      }
    );
  } catch (err: any) {
    return {
      success: false,
      cancelled: false,
      permissionDenied: false,
      error: err?.message || '调起相机失败，请重试',
      source: isNativeAndroidPickerAvailable() ? 'android_camera' : 'web_camera',
      sessionId: '',
      scope: options.scope,
      targetId: options.targetId,
    };
  }
}

// --- Active UI Route Persistence (safe across reload/process kill/relock) ---

export function saveActiveUiRoute(
  route: Omit<ActiveUiRouteSnapshot, 'savedAt'>
): void {
  try {
    const payload: ActiveUiRouteSnapshot = {
      ...route,
      savedAt: Date.now(),
    };
    localStorage.setItem(STORAGE_KEY_ACTIVE_ROUTE, JSON.stringify(payload));
  } catch {}
}

export function peekActiveUiRoute(nowMs: number = Date.now()): ActiveUiRouteSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ACTIVE_ROUTE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveUiRouteSnapshot;
    if (!parsed || typeof parsed.savedAt !== 'number') {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_ROUTE);
      return null;
    }
    if (nowMs - parsed.savedAt > ROUTE_TTL_MS) {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_ROUTE);
      return null;
    }
    return parsed;
  } catch {
    try {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_ROUTE);
    } catch {}
    return null;
  }
}

export function clearActiveUiRoute(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_ACTIVE_ROUTE);
  } catch {}
}

export function consumeActiveUiRoute(nowMs: number = Date.now()): ActiveUiRouteSnapshot | null {
  const route = peekActiveUiRoute(nowMs);
  clearActiveUiRoute();
  return route;
}

// --- Per-Chat Text & Quote Draft Persistence ---

export function saveChatComposerDraft(
  chatId: string,
  draft: { text: string; quoteMsgId?: string | null }
): void {
  const cid = (chatId || '').trim();
  if (!cid) return;
  try {
    const key = `${STORAGE_KEY_CHAT_DRAFT_PREFIX}${cid}`;
    if (!draft.text && !draft.quoteMsgId) {
      localStorage.removeItem(key);
      return;
    }
    const payload: ChatComposerDraft = {
      chatId: cid,
      text: draft.text,
      quoteMsgId: draft.quoteMsgId ?? null,
      updatedAt: Date.now(),
    };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {}
}

export function loadChatComposerDraft(
  chatId: string,
  nowMs: number = Date.now()
): ChatComposerDraft | null {
  const cid = (chatId || '').trim();
  if (!cid) return null;
  try {
    const key = `${STORAGE_KEY_CHAT_DRAFT_PREFIX}${cid}`;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ChatComposerDraft;
    if (!parsed || parsed.chatId !== cid || typeof parsed.updatedAt !== 'number') {
      localStorage.removeItem(key);
      return null;
    }
    if (nowMs - parsed.updatedAt > DRAFT_TTL_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearChatComposerDraft(chatId: string): void {
  const cid = (chatId || '').trim();
  if (!cid) return;
  try {
    localStorage.removeItem(`${STORAGE_KEY_CHAT_DRAFT_PREFIX}${cid}`);
  } catch {}
}

// --- Per-Session Isolated Pending Image Draft Persistence ---

function pendingMetaKey(scope: string, targetId: string): string {
  return `${STORAGE_KEY_PENDING_IMG_META_PREFIX}${scope}:${targetId}`;
}

function pendingFallbackKey(scope: string, targetId: string): string {
  return `${STORAGE_KEY_PENDING_IMG_FALLBACK_PREFIX}${scope}:${targetId}`;
}

function pendingBlobId(scope: string, targetId: string): string {
  return `pending_img_${scope}_${targetId}`;
}

export async function savePendingImageDraft(
  scope: string,
  targetId: string,
  image: {
    dataUrl: string;
    fileName?: string;
    width?: number;
    height?: number;
    sizeBytes?: number;
  }
): Promise<{ saved: boolean; notice?: string }> {
  const tid = (targetId || '').trim();
  if (!tid || !image.dataUrl) {
    return { saved: false, notice: '图片草稿参数无效，无法暂存。' };
  }
  const imageId = pendingBlobId(scope, tid);
  const createdAt = Date.now();
  let storedIn: 'idb' | 'localStorage' = 'localStorage';

  const blob = dataUrlToBlob(image.dataUrl);
  if (blob && typeof window !== 'undefined' && window.indexedDB) {
    try {
      await saveImageBlob(imageId, blob, {
        width: image.width,
        height: image.height,
      });
      storedIn = 'idb';
      try {
        localStorage.removeItem(pendingFallbackKey(scope, tid));
      } catch {}
    } catch {
      storedIn = 'localStorage';
    }
  }

  if (storedIn === 'localStorage') {
    if (image.dataUrl.length > SMALL_FALLBACK_MAX_CHARS) {
      return {
        saved: false,
        notice: '当前设备暂存空间不足，图片已显示在预览区但无法跨页面重启保留，请尽快发送。',
      };
    }
    try {
      localStorage.setItem(pendingFallbackKey(scope, tid), image.dataUrl);
    } catch {
      return {
        saved: false,
        notice: '本地暂存空间已满，图片草稿仅保留在当前页面，请尽快发送。',
      };
    }
  }

  try {
    localStorage.setItem(
      pendingMetaKey(scope, tid),
      JSON.stringify({
        scope,
        targetId: tid,
        imageId,
        storedIn,
        fileName: image.fileName || '',
        width: image.width || 0,
        height: image.height || 0,
        sizeBytes: image.sizeBytes || image.dataUrl.length,
        createdAt,
      })
    );
    return { saved: true };
  } catch {
    return {
      saved: false,
      notice: '图片草稿索引写入失败，返回当前页面前请避免关闭应用。',
    };
  }
}

export async function loadPendingImageDraft(
  scope: string,
  targetId: string,
  nowMs: number = Date.now()
): Promise<{ draft: PendingImageDraft | null; recoveryNotice?: string }> {
  const tid = (targetId || '').trim();
  if (!tid) return { draft: null };
  const mKey = pendingMetaKey(scope, tid);
  let rawMeta: string | null = null;
  try {
    rawMeta = localStorage.getItem(mKey);
  } catch {
    return { draft: null };
  }
  if (!rawMeta) return { draft: null };

  try {
    const meta = JSON.parse(rawMeta) as {
      scope: string;
      targetId: string;
      imageId: string;
      storedIn: 'idb' | 'localStorage';
      fileName?: string;
      width?: number;
      height?: number;
      sizeBytes?: number;
      createdAt: number;
    };
    if (!meta || meta.targetId !== tid || meta.scope !== scope) {
      await clearPendingImageDraft(scope, tid);
      return { draft: null, recoveryNotice: '检测到异常的图片草稿索引，已安全清理，请重新选择图片。' };
    }
    if (typeof meta.createdAt !== 'number' || nowMs - meta.createdAt > DRAFT_TTL_MS) {
      await clearPendingImageDraft(scope, tid);
      return { draft: null, recoveryNotice: '上次未发送的图片草稿已过期，请重新选择图片。' };
    }

    let dataUrl = '';
    if (meta.storedIn === 'idb' && typeof window !== 'undefined' && window.indexedDB) {
      try {
        const blob = await getImageBlob(meta.imageId);
        if (blob) {
          dataUrl = await blobToDataUrl(blob);
        }
      } catch {
        dataUrl = '';
      }
    }
    if (!dataUrl) {
      try {
        dataUrl = localStorage.getItem(pendingFallbackKey(scope, tid)) || '';
      } catch {
        dataUrl = '';
      }
    }
    if (!dataUrl) {
      await clearPendingImageDraft(scope, tid);
      return { draft: null, recoveryNotice: '上次选择的图片未能成功恢复，请重新点击“+”选择。' };
    }

    return {
      draft: {
        scope,
        targetId: tid,
        imageId: meta.imageId,
        dataUrl,
        fileName: meta.fileName,
        width: meta.width,
        height: meta.height,
        sizeBytes: meta.sizeBytes,
        createdAt: meta.createdAt,
      },
    };
  } catch {
    await clearPendingImageDraft(scope, tid);
    return { draft: null, recoveryNotice: '图片草稿数据已损坏，无法恢复，请重新选择图片。' };
  }
}

export async function clearPendingImageDraft(
  scope: string,
  targetId: string
): Promise<void> {
  const tid = (targetId || '').trim();
  if (!tid) return;
  try {
    localStorage.removeItem(pendingMetaKey(scope, tid));
    localStorage.removeItem(pendingFallbackKey(scope, tid));
  } catch {}
  if (typeof window !== 'undefined' && window.indexedDB) {
    try {
      await deleteImageBlob(pendingBlobId(scope, tid));
    } catch {}
  }
}

/**
 * Called on app boot (especially after Android WebView/process recreation while gallery was open)
 * to recover any image cached natively by ChatImagePickerPlugin into the exact conversation draft.
 */
export async function consumeNativePendingPickedImage(): Promise<{
  hasPending: boolean;
  recoveredRoute?: ActiveUiRouteSnapshot | null;
  recoveryNotice?: string;
  targetChatId?: string;
  dataUrl?: string;
}> {
  if (!isNativeAndroidPickerAvailable()) {
    return { hasPending: false };
  }
  try {
    const res = await ChatImagePickerNative.consumePendingPickedImage();
    if (!res?.hasPending) return { hasPending: false };
    const savedRoute = peekActiveUiRoute();
    const targetId = res.targetId || savedRoute?.chatId || '';
    const scope = res.scope || savedRoute?.scope || 'wechat_private';

    if (res.cancelled) {
      return { hasPending: true, recoveredRoute: savedRoute };
    }
    if (!res.success || !res.dataUrl) {
      return {
        hasPending: true,
        recoveredRoute: savedRoute,
        recoveryNotice: res.error || '返回应用时未能恢复所选图片，请重新选择。',
      };
    }

    if (scope === 'wechat_private' && targetId) {
      const saved = await savePendingImageDraft('wechat_private', targetId, {
        dataUrl: res.dataUrl,
        fileName: res.fileName,
        width: res.width,
        height: res.height,
        sizeBytes: res.sizeBytes,
      });
      return {
        hasPending: true,
        recoveredRoute: savedRoute || {
          appId: 'wechat',
          wechatTab: 'chats',
          chatId: targetId,
          scope,
          savedAt: Date.now(),
        },
        targetChatId: targetId,
        dataUrl: res.dataUrl,
        recoveryNotice: saved.notice,
      };
    }

    return {
      hasPending: true,
      recoveredRoute: savedRoute,
      dataUrl: res.dataUrl,
    };
  } catch (err: any) {
    return {
      hasPending: true,
      recoveryNotice: err?.message ? `恢复所选图片时出错：${err.message}` : '恢复所选图片失败，请重新选择。',
    };
  }
}
