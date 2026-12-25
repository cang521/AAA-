package com.aistudio.aiphone.applock;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.*;
import android.os.SystemClock;
import android.view.HapticFeedbackConstants;
import android.view.View;
import androidx.core.graphics.PathParser;

/** Live vector scene, in the same 854 x 739 coordinates as the browser preview. */
public final class LockAnimationView extends View {
    static final int DURATION = 1280;
    private static final int BLUE = 0xff086fad, SKY = 0xff129adb;
    private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path cloud = path("M0 55 Q1 39 22 38 Q26 21 46 26 C48 -20 112 -21 121 19 Q156 10 162 35 C209 27 210 88 136 72 Q123 84 107 76 Q77 89 58 73 Q14 88 0 55Z");
    private final Path star = path("M0 -29L10 -10 31 -6 16 9 19 30 0 20 -20 30 -16 9 -31 -6 -10 -10Z");
    private final Path beam = path("M299 440V234A128 128 0 0 1 555 234V314H505V234A78 78 0 0 0 349 234V440Z");
    private final Path key = path("M412 455a27 27 0 1 1 30 0L449 495Q450 505 440 505H414Q404 505 405 495Z");
    private final Path jewel = path("M0 -22L6 -6 22 0 6 6 0 22 -6 6 -22 0 -6 -6Z");
    private final Path petal = path("M0 -5Q-17 -40 0 -40Q17 -40 0 -5Z");
    private final DashPathEffect seam = new DashPathEffect(new float[]{11,11},0);
    private final long epoch = SystemClock.uptimeMillis();
    private boolean opening, clicked;
    private long started;
    private long elapsed = DURATION;

    private static Path path(String data) { return PathParser.createPathFromPathData(data); }

    public LockAnimationView(Context context) {
        super(context);
        pen.setStrokeJoin(Paint.Join.ROUND);
        pen.setStrokeCap(Paint.Cap.ROUND);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
    }

    void play(boolean open) {
        opening = open;
        clicked = false;
        started = SystemClock.uptimeMillis();
        elapsed = 0;
        invalidate();
    }

    @Override protected void onMeasure(int w,int h) {
        int width = MeasureSpec.getSize(w);
        setMeasuredDimension(width, resolveSize(Math.round(width*739f/854),h));
    }

    private void ink(int color,float width) {
        pen.setColor(color);
        pen.setStyle(width==0 ? Paint.Style.FILL : Paint.Style.STROKE);
        pen.setStrokeWidth(width);
    }

    private void shape(Canvas c, Path p, int fill, int edge, float width) {
        ink(fill,0);
        c.drawPath(p,pen);
        ink(edge,width);
        c.drawPath(p,pen);
    }

    private void orbit(Canvas c, boolean front, double angle) {
        c.save();
        c.translate(427,348);
        c.rotate(-19);
        ink(0xff58bff5,2);
        c.drawArc(-380,-145,380,145,front?0:180,180,false,pen);
        if ((Math.sin(angle)>=0)!=front) angle+=Math.PI;
        c.translate((float)(380*Math.cos(angle)),(float)(145*Math.sin(angle)));
        c.rotate((float)(19+9*Math.sin(2*angle)));
        float scale=(float)(1+.1*Math.sin(angle));
        c.scale(scale,scale);
        shape(c,star,0xff7cd5ff,SKY,5);
        c.restore();
    }

    private void drawCloud(Canvas c,float x,float y) {
        c.save();
        c.translate(x,y);
        shape(c,cloud,Color.WHITE,SKY,4);
        c.restore();
    }

    private void drawLock(Canvas c,float lift,float bounce) {
        c.save();
        c.translate(0,85*bounce);
        c.scale(1+.85f*bounce,1-bounce,427,458);
        c.save();
        c.translate(0,-82*lift);
        shape(c,beam,Color.WHITE,BLUE,5);
        c.restore();
        ink(Color.WHITE,0);
        c.drawRoundRect(238,303,616,613,68,68,pen);
        ink(BLUE,5);
        c.drawRoundRect(238,303,616,613,68,68,pen);
        ink(0xff54c3ff,3);
        pen.setPathEffect(seam);
        c.drawRoundRect(263,328,591,588,43,43,pen);
        pen.setPathEffect(null);
        ink(BLUE,0);
        c.drawPath(key,pen);
        for(int i=0;i<4;i++) {
            c.save();
            c.translate(311+232*(i%2),362+180*(i/2));
            shape(c,jewel,0xff65ceff,SKY,3);
            c.restore();
        }
        for(int i=-1;i<=1;i++) {
            c.save();
            c.translate(427,580);
            c.rotate(i*52);
            shape(c,petal,0xff65ceff,SKY,3);
            c.restore();
        }
        c.restore();
    }

    @Override protected void onDraw(Canvas c) {
        long now=SystemClock.uptimeMillis();
        boolean motion=android.os.Build.VERSION.SDK_INT<26 || ValueAnimator.areAnimatorsEnabled();
        if (elapsed<DURATION) {
            elapsed=motion ? Math.min(DURATION,now-started) : DURATION;
            if (!clicked && elapsed>=(opening?400:480)) {
                clicked=true;
                performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
            }
        }
        float scale=Math.min(getWidth()/854f,getHeight()/739f);
        c.save();
        c.translate(getWidth()/2f,getHeight()/2f);
        c.scale(scale,scale);
        c.translate(-427,-314.5f);
        double p=elapsed/(double)DURATION;
        double angle=-.46+Math.PI*p*p*(3-2*p);
        orbit(c,false,angle);
        ink(0xffd5f1ff,0);
        c.drawCircle(427,348,285,pen);
        double phase=motion ? (now-epoch)*Math.PI/2440 : 0;
        float dx=(float)(24*Math.sin(phase)), dy=(float)(6*Math.cos(phase));
        drawCloud(c,60-dx,136-dy);
        drawCloud(c,594+dx,485+dy);
        orbit(c,true,angle);

        // Contact at 400/480 ms, followed by a damped spring. Only the shackle slides.
        double t=elapsed/40., hit=opening?10:12, j=t-hit, u=t/hit;
        double spring=j<=0 || j>=20 ? 0 : Math.sin(Math.PI*j/5)*Math.exp(-j*.14)*(1-j/20);
        double a=j<0 ? u*u*(opening?2-u:1) : 1+(opening?.16:.11)*spring;
        drawLock(c,(float)(opening?a:1-a),(float)((opening?-.056:.085)*spring));
        c.restore();
        if (motion && isShown()) {
            if (elapsed<DURATION) postInvalidateOnAnimation();
            else postInvalidateDelayed(50);
        }
    }
}
