/**
 * Automated verification for Android gallery/file picker lock-screen fix,
 * bounded external picker grace, session-isolated draft/route recovery,
 * and cross-file integration guards.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
}

// Install mock browser storage before dynamically importing TS modules via tsx
const ls = createMemoryStorage();
const ss = createMemoryStorage();
globalThis.localStorage = ls;
globalThis.sessionStorage = ss;

async function main() {
  const {
    LockScreenSecurityService,
    EXTERNAL_PICKER_MAX_GRACE_MS,
    EXTERNAL_PICKER_SETTLE_MS,
  } = await import('../src/lib/lockScreenSecurity.ts');
  const {
    saveActiveUiRoute,
    peekActiveUiRoute,
    consumeActiveUiRoute,
    saveChatComposerDraft,
    loadChatComposerDraft,
    clearChatComposerDraft,
    savePendingImageDraft,
    loadPendingImageDraft,
    clearPendingImageDraft,
  } = await import('../src/lib/chatImagePicker.ts');

  const sec = LockScreenSecurityService.getInstance();
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`PASS | ${name}`);
  }

  // Setup: enable lock screen with PIN 2468 and unlock user
  await sec.setPinCode('2468');
  sec.setLockType('pin');
  sec.setLockEnabled(true);
  sec.markUnlocked();

  await test('1. Normal pick & return within grace does NOT lock', async () => {
    const picker = sec.beginExternalPicker({
      source: 'android_photo_picker',
      scope: 'wechat_private',
      targetId: 'char_a',
    });
    assert.equal(picker.wasUnlocked, true);
    assert.equal(sec.isWithinExternalPickerGrace(), true);
    // Simulate app going to background while gallery opens
    sec.recordBackground();
    assert.equal(ls.getItem('phone_last_bg_time_v3'), null, 'picker exit must not stamp normal bg exit');
    // Simulate return within settle window
    sec.endExternalPicker(picker.sessionId);
    assert.equal(sec.checkResumeShouldLock(), false);
    assert.equal(sec.shouldBeLocked(), false);
  });

  await test('2. Cancel pick clears active flag & ends grace cleanly after settle window', async () => {
    const picker = sec.beginExternalPicker({
      source: 'web_file_input',
      scope: 'wechat_private',
      targetId: 'char_a',
    });
    sec.endExternalPicker(picker.sessionId);
    const stored = sec.getExternalPickerSession();
    assert.equal(stored.active, false);
    assert.equal(
      sec.isWithinExternalPickerGrace(Date.now() + EXTERNAL_PICKER_SETTLE_MS + 100),
      false
    );
    assert.equal(sec.getExternalPickerSession(), null, 'expired picker session must be purged');
  });

  await test('3. Consecutive picks work independently without stale bypass', async () => {
    const p1 = sec.beginExternalPicker({ source: 'web_file_input', scope: 'wechat_private', targetId: 'char_a' });
    sec.endExternalPicker(p1.sessionId);
    const p2 = sec.beginExternalPicker({ source: 'android_photo_picker', scope: 'wechat_private', targetId: 'char_a' });
    // Old session end must NOT cancel p2
    sec.endExternalPicker(p1.sessionId);
    assert.equal(sec.getExternalPickerSession().sessionId, p2.sessionId);
    assert.equal(sec.getExternalPickerSession().active, true);
    sec.endExternalPicker(p2.sessionId, { force: true });
    assert.equal(sec.getExternalPickerSession(), null);
  });

  await test('4. Leaving app during pick beyond 3-min hard ceiling locks normally', async () => {
    const now = Date.now();
    sec.beginExternalPicker({
      source: 'android_photo_picker',
      scope: 'wechat_private',
      targetId: 'char_a',
      ttlMs: 10 * 60 * 1000, // Even if caller asks for 10 min, hard ceiling clamps to 3 min!
    });
    const session = sec.getExternalPickerSession();
    assert.ok(session.expiresAt - session.startedAt <= EXTERNAL_PICKER_MAX_GRACE_MS);
    assert.equal(sec.isWithinExternalPickerGrace(now + EXTERNAL_PICKER_MAX_GRACE_MS + 1000), false);
    assert.equal(sec.getExternalPickerSession(), null);
  });

  await test('5. Manual lock immediately clears picker session & blocks auto-unlock', async () => {
    sec.markUnlocked();
    sec.beginExternalPicker({ source: 'android_photo_picker', scope: 'wechat_private', targetId: 'char_a' });
    sec.lockManually();
    assert.equal(sec.getExternalPickerSession(), null);
    assert.equal(sec.shouldBeLocked(), true);
    assert.equal(sec.checkResumeShouldLock(), true);
    assert.equal(sec.shouldAutoUnlockFromPickerOnBoot(), false);
  });

  await test('6. Process kill/reload during active picker recovers unlocked session (within 3-min cap)', async () => {
    sec.markUnlocked();
    sec.beginExternalPicker({ source: 'android_photo_picker', scope: 'wechat_private', targetId: 'char_a' });
    // Simulate Android process kill wiping sessionStorage while localStorage persists
    ss.clear();
    assert.equal(sec.shouldAutoUnlockFromPickerOnBoot(), true);
    // Once picker expires, cold boot MUST stay locked
    const later = Date.now() + EXTERNAL_PICKER_MAX_GRACE_MS + 5000;
    assert.equal(sec.shouldAutoUnlockFromPickerOnBoot(later), false);
  });

  await test('7. Normal app exit >5 min strictly requires password', async () => {
    sec.markUnlocked();
    sec.recordBackground();
    const afterSixMin = Date.now() + 6 * 60 * 1000;
    assert.equal(sec.checkResumeShouldLock(afterSixMin), true);
    assert.equal(sec.shouldBeLocked(), true);
  });

  await test('8. Route, composer text, and image drafts are isolated per chatId', async () => {
    saveActiveUiRoute({ appId: 'wechat', wechatTab: 'chats', chatId: 'char_a', groupChatId: null });
    assert.equal(peekActiveUiRoute().chatId, 'char_a');
    assert.equal(consumeActiveUiRoute().chatId, 'char_a');
    assert.equal(peekActiveUiRoute(), null);

    saveChatComposerDraft('char_a', { text: '你好A', quoteMsgId: 'q_1' });
    saveChatComposerDraft('char_b', { text: '你好B', quoteMsgId: null });
    assert.equal(loadChatComposerDraft('char_a').text, '你好A');
    assert.equal(loadChatComposerDraft('char_b').text, '你好B');

    const imgA = await savePendingImageDraft('wechat_private', 'char_a', {
      dataUrl: 'data:image/jpeg;base64,AAAA_IMAGE_A',
      fileName: 'a.jpg',
    });
    assert.equal(imgA.saved, true);
    const loadedA = await loadPendingImageDraft('wechat_private', 'char_a');
    const loadedB = await loadPendingImageDraft('wechat_private', 'char_b');
    assert.equal(loadedA.draft.dataUrl, 'data:image/jpeg;base64,AAAA_IMAGE_A');
    assert.equal(loadedB.draft, null, 'Chat B must never see Chat A pending image');

    clearChatComposerDraft('char_a');
    await clearPendingImageDraft('wechat_private', 'char_a');
    assert.equal(loadChatComposerDraft('char_a'), null);
    assert.equal((await loadPendingImageDraft('wechat_private', 'char_a')).draft, null);
    assert.equal(loadChatComposerDraft('char_b').text, '你好B', 'clearing A must not clear B');
  });

  await test('9. Corrupt/missing image draft emits explicit warning notice (no silent loss)', async () => {
    ls.setItem(
      'wx_pending_img_meta_v1:wechat_private:char_corrupt',
      JSON.stringify({
        scope: 'wechat_private',
        targetId: 'char_corrupt',
        imageId: 'pending_img_wechat_private_char_corrupt',
        storedIn: 'idb',
        createdAt: Date.now(),
      })
    );
    const res = await loadPendingImageDraft('wechat_private', 'char_corrupt');
    assert.equal(res.draft, null);
    assert.ok(res.recoveryNotice && res.recoveryNotice.length > 0, 'must return explicit warning notice');
  });

  await test('10. Source guards across Android Java & frontend entry points', async () => {
    const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), 'utf8');
    const mainAct = read('android/app/src/main/java/com/aistudio/aiphone/MainActivity.java');
    assert.ok(mainAct.includes('registerPlugin(ChatImagePickerPlugin.class)'));
    assert.ok(mainAct.includes('ChatImagePickerPlugin.reconcileOnResume(this)'));

    const plugin = read('android/app/src/main/java/com/aistudio/aiphone/plugins/ChatImagePickerPlugin.java');
    assert.ok(plugin.includes('@CapacitorPlugin('));
    assert.ok(plugin.includes('ACTION_PICK_IMAGES'));
    assert.ok(plugin.includes('ACTION_OPEN_DOCUMENT'));
    assert.ok(plugin.includes('ExifInterface'));
    assert.ok(plugin.includes('consumePendingPickedImage'));
    assert.ok(plugin.includes('MAX_PICKER_TTL_MS'));

    const bridge = read('android/app/src/main/java/com/aistudio/aiphone/plugins/AndroidPermissionBridge.java');
    assert.ok(bridge.includes('ChatImagePickerPlugin.markNativePickerStarted'));
    assert.ok(bridge.includes('ChatImagePickerPlugin.markNativePickerFinished'));

    const wechat = read('src/components/apps/WeChatApp.tsx');
    assert.ok(wechat.includes('pickImageWithRecovery'));
    assert.ok(wechat.includes('saveChatComposerDraft'));
    assert.ok(wechat.includes('savePendingImageDraft'));
    assert.ok(wechat.includes('clearPendingImageDraft'));

    const appTsx = read('src/App.tsx');
    assert.ok(appTsx.includes('consumeNativePendingPickedImage'));
    assert.ok(appTsx.includes('endExternalPickerSession'));

    for (const file of [
      'src/components/ImagePickerModal.tsx',
      'src/components/IconCropperModal.tsx',
      'src/components/apps/group/CreateGroupModal.tsx',
      'src/components/apps/group/GroupSettingsModal.tsx',
      'src/components/apps/CustomAiCreatorModal.tsx',
    ]) {
      assert.ok(read(file).includes('pickImageWithRecovery'), `${file} must use pickImageWithRecovery`);
    }

    for (const file of [
      'src/components/apps/group/GroupChatView.tsx',
      'src/components/apps/memory/AiMemoryVaultModal.tsx',
      'src/components/apps/ApiSettingsPanel.tsx',
      'src/components/data/DataManagementModal.tsx',
    ]) {
      assert.ok(read(file).includes('triggerGuardedFileInput'), `${file} must use triggerGuardedFileInput`);
    }

    assert.ok(read('src/components/apps/group/tools/GroupPlusMenuSheet.tsx').includes('runWithExternalPickerGuard'));
  });

  console.log(`\nSummary: ${passed} passed, 0 failed`);
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
