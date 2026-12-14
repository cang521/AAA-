package com.aistudio.aiphone.applock;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.*;
import android.view.*;
import android.widget.*;
import com.aistudio.aiphone.MainActivity;
import com.aistudio.aiphone.guard.AiCapabilityGuard;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import java.util.Locale;

/** Ordinary dismissible activity. Never attaches an overlay or intercepts system navigation. */
public final class SceneBreakActivity extends Activity {
    private final Handler clock = new Handler(Looper.getMainLooper());
    private LockAnimationView vector;
    private TextView status, timer;
    private LinearLayout page;
    private String mode, pkg;
    private long end;
    private boolean leaving, unlocking;

    public static void preview(Activity host, String mode, String name, String aiId, String admin) {
        if (host == null || host.isFinishing()) throw new IllegalStateException("请返回小手机后重试");
        host.startActivity(new Intent(host, SceneBreakActivity.class)
            .putExtra("mode", mode).putExtra("name",name).putExtra("admin",admin).putExtra("aiId",aiId));
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private TextView line(String text, int size, int color) {
        TextView view = new TextView(this);
        view.setGravity(Gravity.CENTER);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setPadding(dp(10),dp(7),dp(10),dp(7));
        page.addView(view, -1, -2);
        return view;
    }

    private void action(String title, int color, Runnable callback) {
        Button button = new Button(this);
        button.setText(title);
        button.setTextSize(16);
        button.setTextColor(Color.WHITE);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(25));
        button.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(50));
        lp.topMargin = dp(12);
        page.addView(button, lp);
        button.setOnClickListener(v -> callback.run());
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
        String name = data.getStringExtra("name");
        String admin = data.getStringExtra("admin");
        String aiId = data.getStringExtra("aiId");
        end = real ? session.end : SystemClock.elapsedRealtime()+60_000L;
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(0xfff4faff);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setGravity(Gravity.CENTER);
        page.setPadding(dp(26),dp(46),dp(26),dp(36));
        scroll.addView(page,-1,-2);
        setContentView(scroll);
        vector = new LockAnimationView(this);
        page.addView(vector,dp(172),dp(172));
        status = line("",17,0xffbc323c);
        if ("lock".equals(mode) || "unlock".equals(mode)) {
            animateLock("unlock".equals(mode), true);
            return;
        }
        if (!real) line("一分钟测试",14,0xff426989);
        line(name+" 被 "+admin+" 锁定",22,0xff18334b);
        timer = line("",16,0xff48657b);
        line("管理员："+admin,15,0xff48657b);
        line("“"+(real ? session.reason : "休息一分钟吧，我在这儿等你。")+"”",17,0xff263f55);
        action("前往聊天",0xff197cb1,()->{
            Intent chat = new Intent(this, MainActivity.class).setAction(AndroidPermissionBridge.ACTION_OPEN_AI_CHAT)
                .putExtra("action",AndroidPermissionBridge.ACTION_OPEN_AI_CHAT).putExtra("aiId",aiId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
            if (real) SceneSession.chatOpened();
            leave(chat);
        });
        action("返回主屏幕",0xff47637b,()->leave(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)));
        action("紧急解锁",0xffac424d,()->{
            if (real) SceneSession.clear(session);
            finish();
        });
        if (real && session.shown) {
            vector.setSettledLockedImmediate();
            status.setText("已上锁");
        } else animateLock(false,false);
        if (real) session.shown = true;
        tick();
    }

    private void leave(Intent intent) {
        leaving = true;
        try { startActivity(intent); } catch (RuntimeException ignored) {}
        finish();
    }

    private void tick() {
        if (leaving || isFinishing()) return;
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
        timer.setText(String.format(Locale.ROOT,"🔒 剩余时间 %02d:%02d",seconds/60,seconds%60));
        if (seconds == 0) {
            unlocking = true;
            for (int i=2; i<page.getChildCount(); i++) page.getChildAt(i).setVisibility(View.GONE);
            animateLock(true,true);
        } else clock.postDelayed(this::tick,Math.min(remaining,500));
    }

    private void animateLock(boolean open, boolean exit) {
        LockAnimationView.LockTimelineListener listener = new LockAnimationView.LockTimelineListener() {
            @Override public void onStatusDisplayChanged(String text,float alpha,boolean blue) {
                status.setText(text);
                status.setAlpha(alpha);
                status.setTextColor(blue ? 0xff147ebc : 0xffbc323c);
            }
            @Override public void onTimelineCompleted(boolean cancelled) {
                if (cancelled) return;
                if (exit) finish();
                else { status.setText("已上锁"); status.setAlpha(1); vector.setSettledLockedImmediate(); }
            }
        };
        if (open) vector.playUnlockSequence(listener); else vector.playLockIntro(listener);
        if (exit) clock.postDelayed(this::finish,4500);
    }

    @Override protected void onResume() {
        super.onResume();
        if (Build.VERSION.SDK_INT>=24 && isInMultiWindowMode()) finish();
    }
    @Override protected void onPause() {
        super.onPause();
        if (!leaving && !unlocking && "real".equals(mode) && isFinishing()) {
            SceneSession.releaseForPackage(pkg);
        }
        finish();
    }
    @Override protected void onDestroy() {
        clock.removeCallbacksAndMessages(null);
        if (vector!=null) vector.cancelAnimation();
        super.onDestroy();
    }
}
