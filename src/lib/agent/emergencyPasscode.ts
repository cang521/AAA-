/**
 * emergencyPasscode.ts
 *
 * Unified local-only emergency unlock passcode service.
 * - On Android native APK: delegates strictly to EmergencyPasscodeStore.java via Capacitor bridge.
 *   No plaintext or hash is stored in WebView localStorage on Android.
 * - On Web preview: stores ONLY random 16-byte salt + PBKDF2-SHA256 derived hash in a dedicated key.
 * - NEVER stores plaintext digits, NEVER logs digits/salts/hashes, NEVER sends to AI or sync config.
 */

import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';

const WEB_STORAGE_KEY = 'mobile_ai_emergency_passcode_v1';
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;

export interface EmergencyPasscodeStatus {
  enabled: boolean;
  length: number;
  updatedAt: number;
  isNativeAndroid: boolean;
  deviceCredentialAvailable: boolean;
}

interface StoredWebPasscodeRecord {
  enabled: boolean;
  length: number;
  saltB64: string;
  hashB64: string;
  algo: 'pbkdf2-sha256-100k' | 'sha256-iter-10k';
  updatedAt: number;
}

type StatusListener = (status: EmergencyPasscodeStatus) => void;
const listeners = new Set<StatusListener>();

export function isValidEmergencyPin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function randomSalt(): Uint8Array {
  const out = new Uint8Array(SALT_BYTES);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(out);
    return out;
  }
  throw new Error('当前环境不支持安全随机数生成');
}

// Compact pure-JS SHA-256 fallback only for insecure non-HTTPS Web previews where crypto.subtle is unavailable.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Bytes(data: Uint8Array): Uint8Array {
  const len = data.length;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((v, i) => ov.setUint32(i * 4, v, false));
  return out;
}

async function deriveWebHash(
  pin: string,
  salt: Uint8Array,
  algo?: StoredWebPasscodeRecord['algo']
): Promise<{ hash: Uint8Array; algo: StoredWebPasscodeRecord['algo'] }> {
  const enc = new TextEncoder().encode(pin);
  const useSubtle =
    typeof crypto !== 'undefined' &&
    Boolean(crypto.subtle) &&
    (algo === undefined || algo === 'pbkdf2-sha256-100k');
  if (useSubtle) {
    const keyMaterial = await crypto.subtle.importKey('raw', enc, 'PBKDF2', false, ['deriveBits']);
    const saltBuf = new ArrayBuffer(salt.byteLength);
    new Uint8Array(saltBuf).set(salt);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: saltBuf, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    return { hash: new Uint8Array(bits), algo: 'pbkdf2-sha256-100k' };
  }
  let merged = new Uint8Array(salt.length + enc.length);
  merged.set(salt, 0);
  merged.set(enc, salt.length);
  let digest = sha256Bytes(merged);
  for (let i = 1; i < 10_000; i++) {
    const round = new Uint8Array(salt.length + digest.length);
    round.set(salt, 0);
    round.set(digest, salt.length);
    digest = sha256Bytes(round);
  }
  return { hash: digest, algo: 'sha256-iter-10k' };
}

function readWebRecord(): StoredWebPasscodeRecord | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(WEB_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredWebPasscodeRecord>;
    if (
      !parsed.enabled ||
      typeof parsed.saltB64 !== 'string' ||
      typeof parsed.hashB64 !== 'string' ||
      typeof parsed.length !== 'number' ||
      parsed.length < 4 ||
      parsed.length > 6
    ) {
      return null;
    }
    return {
      enabled: true,
      length: parsed.length,
      saltB64: parsed.saltB64,
      hashB64: parsed.hashB64,
      algo: parsed.algo === 'sha256-iter-10k' ? 'sha256-iter-10k' : 'pbkdf2-sha256-100k',
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

function writeWebRecord(record: StoredWebPasscodeRecord | null): void {
  if (typeof localStorage === 'undefined') return;
  if (!record) {
    localStorage.removeItem(WEB_STORAGE_KEY);
  } else {
    localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(record));
  }
}

async function notifyListeners(): Promise<void> {
  const status = await getEmergencyPasscodeStatus();
  listeners.forEach((fn) => {
    try {
      fn(status);
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribeEmergencyPasscodeStatus(listener: StatusListener): () => void {
  listeners.add(listener);
  void getEmergencyPasscodeStatus().then((st) => {
    if (listeners.has(listener)) listener(st);
  });
  return () => {
    listeners.delete(listener);
  };
}

export async function getEmergencyPasscodeStatus(): Promise<EmergencyPasscodeStatus> {
  if (androidPermissionBridgeClient.isNativeAndroid()) {
    return androidPermissionBridgeClient.getEmergencyPasscodeStatus();
  }
  const rec = readWebRecord();
  return {
    enabled: Boolean(rec?.enabled),
    length: rec?.length || 4,
    updatedAt: rec?.updatedAt || 0,
    isNativeAndroid: false,
    deviceCredentialAvailable: false,
  };
}

export async function setEmergencyPasscode(
  newPin: string
): Promise<{ success: boolean; message: string }> {
  if (!isValidEmergencyPin(newPin)) {
    return { success: false, message: '请输入4～6位数字密码' };
  }
  if (androidPermissionBridgeClient.isNativeAndroid()) {
    const res = await androidPermissionBridgeClient.setEmergencyPasscode(newPin);
    if (res.success) await notifyListeners();
    return res;
  }
  if (readWebRecord()) {
    return { success: false, message: '已开启密码保护，请先验证原密码' };
  }
  const salt = randomSalt();
  const { hash, algo } = await deriveWebHash(newPin, salt);
  writeWebRecord({
    enabled: true,
    length: newPin.length,
    saltB64: bytesToBase64(salt),
    hashB64: bytesToBase64(hash),
    algo,
    updatedAt: Date.now(),
  });
  await notifyListeners();
  return { success: true, message: '已开启紧急解锁密码保护' };
}

export async function verifyEmergencyPasscode(
  candidatePin: string
): Promise<{ success: boolean; matched: boolean; message: string }> {
  if (!isValidEmergencyPin(candidatePin)) {
    return { success: true, matched: false, message: '密码错误，请重新输入' };
  }
  if (androidPermissionBridgeClient.isNativeAndroid()) {
    return androidPermissionBridgeClient.verifyEmergencyPasscode(candidatePin);
  }
  const rec = readWebRecord();
  if (!rec) {
    return { success: true, matched: true, message: '未开启密码保护' };
  }
  if (candidatePin.length !== rec.length) {
    return { success: true, matched: false, message: '密码错误，请重新输入' };
  }
  const salt = base64ToBytes(rec.saltB64);
  const expected = base64ToBytes(rec.hashB64);
  const { hash } = await deriveWebHash(candidatePin, salt, rec.algo);
  const matched = constantTimeEqual(expected, hash);
  return {
    success: true,
    matched,
    message: matched ? '验证成功' : '密码错误，请重新输入',
  };
}

export async function changeEmergencyPasscode(
  oldPin: string,
  newPin: string
): Promise<{ success: boolean; message: string }> {
  if (!isValidEmergencyPin(newPin)) {
    return { success: false, message: '新密码须为4～6位数字' };
  }
  if (androidPermissionBridgeClient.isNativeAndroid()) {
    const res = await androidPermissionBridgeClient.changeEmergencyPasscode(oldPin, newPin);
    if (res.success) await notifyListeners();
    return res;
  }
  const check = await verifyEmergencyPasscode(oldPin);
  if (!check.matched) {
    return { success: false, message: '原密码错误，无法修改' };
  }
  const salt = randomSalt();
  const { hash, algo } = await deriveWebHash(newPin, salt);
  writeWebRecord({
    enabled: true,
    length: newPin.length,
    saltB64: bytesToBase64(salt),
    hashB64: bytesToBase64(hash),
    algo,
    updatedAt: Date.now(),
  });
  await notifyListeners();
  return { success: true, message: '紧急解锁密码已更新' };
}

export async function disableEmergencyPasscode(
  oldPin: string
): Promise<{ success: boolean; message: string }> {
  if (androidPermissionBridgeClient.isNativeAndroid()) {
    const res = await androidPermissionBridgeClient.disableEmergencyPasscode(oldPin);
    if (res.success) await notifyListeners();
    return res;
  }
  const rec = readWebRecord();
  if (!rec) {
    return { success: true, message: '密码保护已关闭' };
  }
  const check = await verifyEmergencyPasscode(oldPin);
  if (!check.matched) {
    return { success: false, message: '原密码错误，无法关闭' };
  }
  writeWebRecord(null);
  await notifyListeners();
  return { success: true, message: '已关闭紧急解锁密码保护' };
}

export async function recoverEmergencyPasscodeWithDeviceAuth(): Promise<{
  success: boolean;
  cancelled?: boolean;
  message: string;
}> {
  if (androidPermissionBridgeClient.isNativeAndroid()) {
    const res = await androidPermissionBridgeClient.resetEmergencyPasscodeWithDeviceCredential();
    if (res.success) await notifyListeners();
    return res;
  }
  // Web preview fallback only (explicitly disclosed in UI as browser-only reset).
  writeWebRecord(null);
  await notifyListeners();
  return { success: true, message: '已在 Web 预览环境重置紧急解锁密码保护' };
}
