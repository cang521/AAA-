package com.aistudio.aiphone.applock;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.graphics.*;
import android.graphics.drawable.*;
import android.graphics.drawable.shapes.PathShape;
import android.content.res.ColorStateList;
import android.text.SpannableString;
import android.text.style.UnderlineSpan;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import androidx.core.graphics.PathParser;
import androidx.core.view.WindowCompat;
import android.os.*;
import android.view.*;
import android.widget.*;
import com.aistudio.aiphone.MainActivity;
import com.aistudio.aiphone.guard.AiCapabilityGuard;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import java.util.Locale;

/** Ordinary dismissible activity. Never attaches an overlay or intercepts system navigation. */
public final class SceneBreakActivity extends Activity {
    private static final int REQ_DEVICE_CREDENTIAL = 4109;
    private static final int KEYPAD_TRANSITION_MS = 440;
    private static final float LOCK_SHRUNK_SCALE = 0.72f;

    private final Handler clock = new Handler(Looper.getMainLooper());
    private LockAnimationView vector;
    private TextView status, timer;
    private LinearLayout page;
    private FrameLayout rootFrame;
    private EmergencyPasscodeKeypadView keypadView;
    private String mode, pkg;
    private long end;
    private boolean leaving, unlocking, keypadOpen, verifyingDeviceCredential, transitioning;
    private SceneSession activeSessionRef;

    public static void preview(Activity host, String mode, String name, String aiId, String admin) {
        if (host == null || host.isFinishing()) throw new IllegalStateException("请返回小手机后重试");
        host.startActivity(new Intent(host, SceneBreakActivity.class)
            .putExtra("mode", mode).putExtra("name",name).putExtra("admin",admin).putExtra("aiId",aiId));
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private boolean motionEnabled() {
        return Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled();
    }

    private static final int INK = 0xff075e97, SKY = 0xff129adb;
    private TextView title, caption;
    private LinearLayout controls;
    private int width, height;

    private TextView line(String text,int size,int color) {
        TextView v=new TextView(this);
        v.setGravity(Gravity.CENTER);
        v.setText(text);
        v.setTextSize(size);
        v.setTextColor(color);
        v.setPadding(dp(10),dp(3),dp(10),dp(3));
        page.addView(v,-2,-2);
        return v;
    }

    private void heading(String name,String admin) {
        String prefix=name+"已被 ";
        SpannableString label=new SpannableString(prefix+admin+" 锁定");
        label.setSpan(new UnderlineSpan(),0,name.length(),0);
        label.setSpan(new UnderlineSpan(),prefix.length(),prefix.length()+admin.length(),0);
        title=line("",21,INK);
        title.setText(label);
        title.setPadding(dp(16),dp(6),dp(16),dp(6));
        GradientDrawable bg=new GradientDrawable();
        bg.setColor(0x22a4deff);
        bg.setCornerRadius(dp(24));
        title.setBackground(bg);
    }

    private GradientDrawable pill(int fill,int edge,int inset) {
        GradientDrawable d=new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(40));
        if (inset==0) d.setStroke(dp(1),edge);
        else d.setStroke(dp(1),edge,dp(4),dp(3));
        return d;
    }

    private void action(String text,int fill,int edge,String glyph,Runnable click) {
        int color=fill==SKY ? Color.WHITE : INK;
        Button b=new Button(this);
        b.setAllCaps(false);
        b.setText(text);
        b.setTextSize(17);
        b.setTextColor(color);
        b.setPadding(dp(22),dp(5),dp(22),dp(5));
        b.setMinHeight(dp(48));
        b.setMinimumHeight(dp(48));
        b.setStateListAnimator(null);
        GradientDrawable seam=pill(Color.TRANSPARENT,fill==SKY?Color.WHITE:0xff51c0f7,1);
        LayerDrawable layers=new LayerDrawable(new Drawable[]{pill(fill,edge,0),seam});
        layers.setLayerInset(1,dp(4),dp(4),dp(4),dp(4));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x320062a0),layers,null));
        PathShape icon=new PathShape(PathParser.createPathFromPathData(glyph),24,24);
        ShapeDrawable drawable=new ShapeDrawable(icon);
        Paint paint=drawable.getPaint();
        paint.setColor(color);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(2);
        paint.setStrokeJoin(Paint.Join.ROUND);
        paint.setStrokeCap(Paint.Cap.ROUND);
        drawable.setBounds(0,0,dp(22),dp(22));
        b.setCompoundDrawables(drawable,null,null,null);
        b.setCompoundDrawablePadding(dp(4));
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(Math.min(dp(260),Math.max(dp(205),width*61/100)),-2);
        lp.topMargin=dp(9);
        controls.addView(b,lp);
        b.setOnClickListener(v->{ if (!leaving && !unlocking && !isFinishing()) click.run(); });
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Intent data = getIntent();
        mode = data.getStringExtra("mode");
        pkg = data.getStringExtra("pkg");
        boolean real = "real".equals(mode);
        SceneSession session = SceneSession.current;
        if (mode == null || (real && (session == null || !session.accept(this,data)))) {
            finish();
            return;
        }
        activeSessionRef = session;
        String name = data.getStringExtra("name");
        String admin = data.getStringExtra("admin");
        String aiId = data.getStringExtra("aiId");
        end = real ? session.end : SystemClock.elapsedRealtime()+60_000L;
        width=getResources().getDisplayMetrics().widthPixels;
        height=getResources().getDisplayMetrics().heightPixels;
        boolean demo="lock".equals(mode) || "unlock".equals(mode);
        getWindow().setStatusBarColor(Color.WHITE);
        WindowCompat.getInsetsController(getWindow(),getWindow().getDecorView()).setAppearanceLightStatusBars(true);

        rootFrame = new FrameLayout(this);
        rootFrame.setBackgroundColor(Color.WHITE);
        rootFrame.setFitsSystemWindows(true);
        if (Build.VERSION.SDK_INT>=29) rootFrame.setForceDarkAllowed(false);

        LinearLayout root=new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(8),dp(8),dp(8),dp(12));
        ScrollView scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        page=new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setGravity(Gravity.CENTER);
        page.setPadding(dp(8),dp(10),dp(8),dp(10));
        page.setClipChildren(false);
        page.setClipToPadding(false);
        scroll.addView(page,-1,-2);
        scroll.setClipChildren(false);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        controls=new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setGravity(Gravity.CENTER_HORIZONTAL);
        root.addView(controls,-1,-2);
        rootFrame.addView(root, new FrameLayout.LayoutParams(-1, -1));
        setContentView(rootFrame);

        if (!demo) heading(name,admin);
        vector=new LockAnimationView(this);
        int size=Math.min(width-dp(32),Math.min(dp(390),height*(demo?65:41)/100));
        page.addView(vector,size,-2);
        status=line("",31,INK);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        if (demo) {
            animateLock("unlock".equals(mode),true);
            return;
        }
        caption=line(real?"剩余时间":"一分钟测试 · 剩余时间",15,INK);
        caption.setPadding(0,dp(12),0,0);
        timer=line("",39,0xff148ac6);
        timer.setTypeface(Typeface.create("sans-serif-medium",Typeface.ITALIC));
        action("前往聊天",SKY,SKY,"M4 16C-2 8 6 2 13 4C24 6 23 19 12 19L8 18L3 21Z M8 11h.1 M12 11h.1 M16 11h.1",()->{
            Intent chat = new Intent(this, MainActivity.class).setAction(AndroidPermissionBridge.ACTION_OPEN_AI_CHAT)
                .putExtra("action",AndroidPermissionBridge.ACTION_OPEN_AI_CHAT).putExtra("aiId",aiId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
            if (real) SceneSession.chatOpened();
            leave(chat);
        });
        action("回到主屏幕",Color.WHITE,SKY,"M2 11L12 3L22 11M5 9V21H19V9M10 21V15H14V21",()->leave(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)));
        action("紧急解锁",0xffd9f3ff,0xff68c6ef,"M3 10H18V21H3Z M10 10V7A5 5 0 0 1 20 7 M10 15v2",()->{
            if (EmergencyPasscodeStore.isEnabled(this)) {
                openPasscodeKeypad();
            } else {
                if (real) SceneSession.clear(activeSessionRef);
                finish();
            }
        });
        if (real && session.shown) {
            status.setText("已上锁");
        } else animateLock(false,false);
        if (real) session.shown = true;
        tick();
    }

    private float computeLockShiftUpPx() {
        int[] titleLoc = new int[2];
        int[] vectorLoc = new int[2];
        int vectorH = vector.getHeight() > 0 ? vector.getHeight() : dp(240);
        if (title != null && title.getHeight() > 0) {
            title.getLocationInWindow(titleLoc);
            vector.getLocationInWindow(vectorLoc);
            float scaledH = vectorH * LOCK_SHRUNK_SCALE;
            float currentCenter = vectorLoc[1] + vectorH / 2f;
            float targetTop = titleLoc[1] + title.getHeight() + dp(10);
            float targetCenter = targetTop + scaledH / 2f;
            return targetCenter - currentCenter;
        }
        return -vectorH * 0.24f;
    }

    private void openPasscodeKeypad() {
        if (keypadOpen || unlocking || leaving || transitioning) return;
        transitioning = true;
        keypadOpen = true;

        int pinLen = EmergencyPasscodeStore.getPinLength(this);
        if (keypadView != null) {
            rootFrame.removeView(keypadView);
        }
        keypadView = new EmergencyPasscodeKeypadView(this, pinLen, new EmergencyPasscodeKeypadView.Listener() {
            @Override public void onSubmit(String pin) {
                handlePasscodeSubmit(pin);
            }
            @Override public void onCancel() {
                closePasscodeKeypad(false);
            }
            @Override public void onForgotPassword() {
                launchDeviceCredentialRecovery();
            }
        });
        FrameLayout.LayoutParams klp = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL
        );
        klp.bottomMargin = dp(8);
        keypadView.setVisibility(View.INVISIBLE);
        rootFrame.addView(keypadView, klp);

        float shiftY = computeLockShiftUpPx();
        boolean motion = motionEnabled();

        if (title != null && title.getHeight() > 0 && vector.getHeight() > 0) {
            title.bringToFront();
        }

        if (motion) {
            controls.animate().cancel();
            controls.animate().alpha(0f).translationY(dp(22)).setDuration(240)
                .setInterpolator(new DecelerateInterpolator())
                .withEndAction(() -> controls.setVisibility(View.INVISIBLE)).start();
            status.animate().cancel();
            status.animate().alpha(0f).translationY(dp(12)).setDuration(220).start();
            caption.animate().cancel();
            caption.animate().alpha(0f).translationY(dp(14)).setDuration(220).start();
            timer.animate().cancel();
            timer.animate().alpha(0f).translationY(dp(14)).setDuration(220).start();

            vector.animate().cancel();
            vector.animate()
                .translationY(shiftY)
                .scaleX(LOCK_SHRUNK_SCALE)
                .scaleY(LOCK_SHRUNK_SCALE)
                .setDuration(KEYPAD_TRANSITION_MS)
                .setInterpolator(new OvershootInterpolator(0.55f))
                .withEndAction(() -> transitioning = false)
                .start();
        } else {
            controls.setAlpha(0f);
            controls.setVisibility(View.INVISIBLE);
            status.setAlpha(0f);
            caption.setAlpha(0f);
            timer.setAlpha(0f);
            vector.setTranslationY(shiftY);
            vector.setScaleX(LOCK_SHRUNK_SCALE);
            vector.setScaleY(LOCK_SHRUNK_SCALE);
            transitioning = false;
        }

        keypadView.playEnterAnimation();
    }

    private void closePasscodeKeypad(boolean forUnlock) {
        if (!keypadOpen || keypadView == null) return;
        keypadOpen = false;
        transitioning = true;
        boolean motion = motionEnabled();

        keypadView.playExitAnimation(() -> {
            if (keypadView != null) {
                rootFrame.removeView(keypadView);
                keypadView = null;
            }
        });

        if (forUnlock) {
            // Smoothly restore lock scene back to original size/position, then play the exact 1.28s unlock animation.
            if (motion) {
                vector.animate().cancel();
                vector.animate()
                    .translationY(0f)
                    .scaleX(1f)
                    .scaleY(1f)
                    .setDuration(360)
                    .setInterpolator(new DecelerateInterpolator())
                    .withEndAction(() -> {
                        transitioning = false;
                        beginRealUnlockAnimation();
                    })
                    .start();
            } else {
                vector.setTranslationY(0f);
                vector.setScaleX(1f);
                vector.setScaleY(1f);
                transitioning = false;
                beginRealUnlockAnimation();
            }
            return;
        }

        controls.setVisibility(View.VISIBLE);
        if (motion) {
            vector.animate().cancel();
            vector.animate()
                .translationY(0f)
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(KEYPAD_TRANSITION_MS - 20)
                .setInterpolator(new OvershootInterpolator(0.5f))
                .withEndAction(() -> transitioning = false)
                .start();
            controls.animate().cancel();
            controls.animate().alpha(1f).translationY(0f).setDuration(300)
                .setStartDelay(90).setInterpolator(new DecelerateInterpolator()).start();
            status.animate().cancel();
            status.animate().alpha(1f).translationY(0f).setDuration(260).setStartDelay(80).start();
            caption.animate().cancel();
            caption.animate().alpha(1f).translationY(0f).setDuration(260).setStartDelay(90).start();
            timer.animate().cancel();
            timer.animate().alpha(1f).translationY(0f).setDuration(260).setStartDelay(90).start();
        } else {
            vector.setTranslationY(0f);
            vector.setScaleX(1f);
            vector.setScaleY(1f);
            controls.setAlpha(1f);
            controls.setTranslationY(0f);
            status.setAlpha(1f);
            status.setTranslationY(0f);
            caption.setAlpha(1f);
            caption.setTranslationY(0f);
            timer.setAlpha(1f);
            timer.setTranslationY(0f);
            transitioning = false;
        }
    }

    private void handlePasscodeSubmit(String pin) {
        if (unlocking || leaving || isFinishing()) return;
        EmergencyPasscodeStore.ActionResult res = EmergencyPasscodeStore.verifyPasscode(this, pin);
        if (!res.matched) {
            if (keypadView != null) {
                keypadView.playErrorFeedback("密码错误，请重新输入");
            }
            return;
        }
        // Release the actual lock state IMMEDIATELY before any visual unlock animation.
        unlocking = true;
        clock.removeCallbacksAndMessages(null);
        if ("real".equals(mode)) {
            SceneSession.clear(activeSessionRef);
        }
        if (keypadView != null) {
            keypadView.playSuccessFeedback(() -> closePasscodeKeypad(true));
        } else {
            beginRealUnlockAnimation();
        }
    }

    private void beginRealUnlockAnimation() {
        if (leaving || isFinishing()) return;
        unlocking = true;
        clock.removeCallbacksAndMessages(null);
        if (title != null) title.setVisibility(View.GONE);
        if (controls != null) controls.setVisibility(View.GONE);
        if (caption != null) caption.setVisibility(View.GONE);
        if (timer != null) timer.setVisibility(View.GONE);
        status.setAlpha(1f);
        status.setTranslationY(0f);
        status.setVisibility(View.VISIBLE);
        try {
            animateLock(true, true);
        } catch (Throwable ignored) {
            finish();
        }
    }

    private void launchDeviceCredentialRecovery() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
            if (km == null || !EmergencyPasscodeStore.isDeviceCredentialAvailable(this)) {
                Toast.makeText(this, "设备未设置锁屏密码，请先在系统设置中开启后再恢复", Toast.LENGTH_LONG).show();
                return;
            }
            @SuppressWarnings("deprecation")
            Intent intent = km.createConfirmDeviceCredentialIntent(
                "验证设备身份",
                "验证通过后将重置紧急解锁密码并解除本次锁定"
            );
            if (intent == null) {
                Toast.makeText(this, "无法调起设备身份验证", Toast.LENGTH_SHORT).show();
                return;
            }
            verifyingDeviceCredential = true;
            startActivityForResult(intent, REQ_DEVICE_CREDENTIAL);
        } catch (Throwable ignored) {
            verifyingDeviceCredential = false;
            Toast.makeText(this, "调起设备身份验证失败", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_DEVICE_CREDENTIAL) {
            verifyingDeviceCredential = false;
            if (resultCode == RESULT_OK) {
                EmergencyPasscodeStore.clearAfterDeviceVerification(this);
                unlocking = true;
                clock.removeCallbacksAndMessages(null);
                if ("real".equals(mode)) {
                    SceneSession.clear(activeSessionRef);
                }
                Toast.makeText(this, "已验证身份并重置紧急解锁密码", Toast.LENGTH_SHORT).show();
                if (keypadOpen) {
                    closePasscodeKeypad(true);
                } else {
                    beginRealUnlockAnimation();
                }
            }
        }
    }

    private void leave(Intent intent) {
        leaving = true;
        try { startActivity(intent); } catch (RuntimeException failure) { Toast.makeText(this,"无法打开目标页面",Toast.LENGTH_SHORT).show(); }
        finish();
    }

    private void tick() {
        if (leaving || unlocking || isFinishing()) return;
        long remaining = Math.max(0, end-SystemClock.elapsedRealtime());
        if ("real".equals(mode)) {
            SceneSession active = SceneSession.current;
            if (active == null || !active.pkg.equals(pkg) || active.end != end ||
                    AiCapabilityGuard.isPaused(this) || !active.allowed(this)) {
                finish();
                return;
            }
            if (remaining == 0) SceneSession.clear(active);
        }
        long seconds = (remaining+999)/1000;
        timer.setText(String.format(Locale.ROOT,"%02d:%02d",seconds/60,seconds%60));
        if (seconds == 0) {
            unlocking = true;
            clock.removeCallbacksAndMessages(null);
            if (keypadOpen) {
                closePasscodeKeypad(true);
            } else {
                beginRealUnlockAnimation();
            }
        } else clock.postDelayed(this::tick,Math.min(remaining,500));
    }

    private void animateLock(boolean open, boolean exit) {
        vector.play(open);
        status.setText("");
        clock.postDelayed(()->{
            status.setText(open?"已解锁":"已上锁");
            status.setAlpha(0);
            status.animate().alpha(1).setDuration(180).start();
        },open?400:480);
        if (exit) clock.postDelayed(this::finish,LockAnimationView.DURATION+360);
    }

    @Override public void onBackPressed() {
        if (keypadOpen && !unlocking) {
            closePasscodeKeypad(false);
            return;
        }
        super.onBackPressed();
    }

    @Override protected void onResume() {
        super.onResume();
        if (Build.VERSION.SDK_INT>=24 && isInMultiWindowMode()) finish();
    }
    @Override protected void onPause() {
        super.onPause();
        if (verifyingDeviceCredential) return;
        if (!leaving && !unlocking && "real".equals(mode) && isFinishing()) {
            SceneSession.releaseForPackage(pkg);
        }
        finish();
    }
    @Override protected void onDestroy() {
        clock.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
