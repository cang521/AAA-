package com.aistudio.aiphone.applock;

import android.app.Activity;
import android.content.Intent;
import android.graphics.*;
import android.graphics.drawable.*;
import android.graphics.drawable.shapes.PathShape;
import android.content.res.ColorStateList;
import android.text.SpannableString;
import android.text.style.UnderlineSpan;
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

    private static final int INK = 0xff075e97, SKY = 0xff129adb;
    private TextView title, caption;
    private LinearLayout controls;
    private int width;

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
        int buttonWidth=Math.min(dp(260),Math.max(dp(205),width*61/100));
        int inset=Math.max(dp(8),(buttonWidth-dp(32)-(int)b.getPaint().measureText(text))/2);
        b.setPadding(inset,dp(5),inset,dp(5));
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
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(buttonWidth,-2);
        lp.topMargin=dp(9);
        controls.addView(b,lp);
        b.setOnClickListener(v->{ if (!leaving && !isFinishing()) click.run(); });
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
        width=getResources().getDisplayMetrics().widthPixels;
        int height=getResources().getDisplayMetrics().heightPixels;
        boolean demo="lock".equals(mode) || "unlock".equals(mode);
        getWindow().setStatusBarColor(Color.WHITE);
        WindowCompat.getInsetsController(getWindow(),getWindow().getDecorView()).setAppearanceLightStatusBars(true);
        LinearLayout root=new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);
        // Keep the extra bottom gap inside the safe area even with Android edge-to-edge.
        LinearLayout safe=new LinearLayout(this);
        safe.setFitsSystemWindows(true);
        safe.setBackgroundColor(Color.WHITE);
        safe.addView(root,-1,-1);
        if (Build.VERSION.SDK_INT>=29) root.setForceDarkAllowed(false);
        root.setPadding(dp(8),0,dp(8),height>dp(480)?dp(48):dp(12));
        ScrollView scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        page=new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setGravity(Gravity.CENTER);
        page.setPadding(dp(8),dp(10),dp(8),dp(10));
        scroll.addView(page,-1,-2);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        controls=new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setGravity(Gravity.CENTER_HORIZONTAL);
        root.addView(controls,-1,-2);
        setContentView(safe);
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
        caption=line(real && !session.test?"剩余时间":"一分钟测试 · 剩余时间",15,INK);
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
            if (real) SceneSession.clear(session);
            finish();
        });
        if (real && session.shown) {
            status.setText("已上锁");
        } else animateLock(false,false);
        if (real) session.shown = true;
        tick();
    }

    private void leave(Intent intent) {
        leaving = true;
        SceneSession active=SceneSession.current;
        if ("real".equals(mode) && active!=null && active.test && active.end==end) SceneSession.chatOpened();
        try { startActivity(intent); } catch (RuntimeException failure) { Toast.makeText(this,"无法打开目标页面",Toast.LENGTH_SHORT).show(); }
        finish();
    }

    private void tick() {
        if (leaving || isFinishing()) return;
        long remaining = Math.max(0, end-SystemClock.elapsedRealtime());
        if ("real".equals(mode)) {
            SceneSession active = SceneSession.current;
            if ((active == null && remaining>0) || (active!=null && (!active.pkg.equals(pkg) || active.end != end ||
                    AiCapabilityGuard.isPaused(this) || !active.allowed(this)))) {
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
            title.setVisibility(View.GONE);
            controls.setVisibility(View.GONE);
            caption.setVisibility(View.GONE);
            timer.setVisibility(View.GONE);
            animateLock(true,true);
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


    @Override protected void onResume() {
        super.onResume();
        if (Build.VERSION.SDK_INT>=24 && isInMultiWindowMode()) finish();
    }
    @Override protected void onPause() {
        super.onPause();
        SceneSession active=SceneSession.current;
        if (!unlocking && !isFinishing() && "real".equals(mode) && active!=null && active.test
                && active.end==end) SceneSession.chatOpened();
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
