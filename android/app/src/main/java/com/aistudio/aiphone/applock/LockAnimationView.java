package com.aistudio.aiphone.applock;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.BlurMaskFilter;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.LinearInterpolator;
import android.view.animation.OvershootInterpolator;

/**
 * LockAnimationView
 * Pure-vector custom Canvas padlock sharing a single unified 220x220 coordinate system
 * pivoted at the lock body's top-left slot (86, 104) so the shackle and body remain
 * naturally connected with zero gap, fracture, or DPI misalignment.
 *
 * Palette:
 * - Lock state: Soft clear red (#E85D5D / #EF6464 / #D94F4F)
 * - Unlock state: Clear high-contrast blue (#45A9E8 / #4DAFE8 / #399BD6)
 *
 * Timelines (~4000ms each):
 * - Lock:   0-600ms fade/scale open -> 600-1800ms swing & align -> 1800-2300ms snap + rebound + haptic
 *           -> 2300-3200ms red ripple & keyhole glow + "已上锁" -> 3200-4000ms shrink/fade to reveal lock screen
 * - Unlock: 0-600ms closed blue lock in -> 600-1700ms pop up + swing open -> 1700-2400ms blue keyhole halo
 *           + haptic + "已解锁" -> 2400-3400ms fade out -> 3400-4000ms fully clear
 */
public class LockAnimationView extends View {

    public interface LockTimelineListener {
        default void onBackgroundAlphaChanged(float alpha) {}
        default void onContentRevealChanged(float contentAlpha, float overlayLockAlpha, float overlayLockScale) {}
        default void onStatusDisplayChanged(String statusText, float statusAlpha, boolean isUnlockColor) {}
        default void onTimelineCompleted(boolean cancelled) {}
    }

    private static final float BASE_VIEWBOX = 220f;
    private static final float BODY_LEFT = 64f;
    private static final float BODY_TOP = 104f;
    private static final float BODY_RIGHT = 156f;
    private static final float BODY_BOTTOM = 178f;
    private static final float BODY_CORNER_R = 16f;
    private static final float LEFT_LEG_X = 86f;
    private static final float RIGHT_LEG_X = 134f;
    private static final float ARCH_CENTER_Y = 70f;
    private static final float SHACKLE_R = 24f;
    private static final float SHACKLE_STROKE = 11f;
    private static final float MAX_LIFT_UNITS = 15f;
    private static final float MAX_OPEN_DEG = 25f;

    // Color constants
    private static final int RED_LIGHT = Color.parseColor("#EF6464");
    private static final int RED_PRIMARY = Color.parseColor("#E85D5D");
    private static final int RED_DEEP = Color.parseColor("#D94F4F");
    private static final int RED_STROKE = Color.parseColor("#C23F3F");
    private static final int RED_KEYHOLE = Color.parseColor("#5C1717");
    private static final int RED_GLOW_CORE = Color.parseColor("#FFE4E6");

    private static final int BLUE_LIGHT = Color.parseColor("#4DAFE8");
    private static final int BLUE_PRIMARY = Color.parseColor("#45A9E8");
    private static final int BLUE_DEEP = Color.parseColor("#399BD6");
    private static final int BLUE_STROKE = Color.parseColor("#2A7EB3");
    private static final int BLUE_KEYHOLE = Color.parseColor("#113E61");
    private static final int BLUE_GLOW_CORE = Color.parseColor("#E0F2FE");

    private final Paint shadowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint bodyPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint bodyStrokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint highlightPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint slotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shacklePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shackleHighlightPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint keyholePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint haloPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private final RectF bodyRect = new RectF();
    private final RectF shadowRect = new RectF();
    private final RectF slotRect = new RectF();
    private final RectF archBox = new RectF();
    private final Path shacklePath = new Path();
    private final Path keyholePath = new Path();

    private boolean isDarkTheme = false;
    private boolean isUnlockVisualMode = false;

    // Animated state
    private float shackleLiftFraction = 0f;   // 0 = seated in slot, 1 = popped up
    private float shackleRotateFraction = 0f; // 0 = aligned vertically, 1 = rotated open (-25deg)
    private float lockScale = 1f;
    private float lockAlpha = 1f;
    private float glowFraction = 0f;
    private float halo1Progress = 0f;
    private float halo1Alpha = 0f;
    private float halo2Progress = 0f;
    private float halo2Alpha = 0f;

    private ValueAnimator activeAnimator = null;
    private boolean snapHapticFired = false;
    private boolean timelineCancelled = false;

    public LockAnimationView(Context context) {
        super(context);
        setLayerType(LAYER_TYPE_SOFTWARE, null);
        initPaints();
    }

    public void setDarkTheme(boolean dark) {
        this.isDarkTheme = dark;
        invalidate();
    }

    private void initPaints() {
        shadowPaint.setStyle(Paint.Style.FILL);
        bodyPaint.setStyle(Paint.Style.FILL);
        bodyStrokePaint.setStyle(Paint.Style.STROKE);
        highlightPaint.setStyle(Paint.Style.STROKE);
        highlightPaint.setStrokeCap(Paint.Cap.ROUND);
        slotPaint.setStyle(Paint.Style.FILL);

        shacklePaint.setStyle(Paint.Style.STROKE);
        shacklePaint.setStrokeCap(Paint.Cap.ROUND);
        shacklePaint.setStrokeJoin(Paint.Join.ROUND);

        shackleHighlightPaint.setStyle(Paint.Style.STROKE);
        shackleHighlightPaint.setStrokeCap(Paint.Cap.ROUND);

        keyholePaint.setStyle(Paint.Style.FILL);
        glowPaint.setStyle(Paint.Style.FILL);
        haloPaint.setStyle(Paint.Style.STROKE);
    }

    public void setSettledLockedImmediate() {
        cancelAnimation();
        isUnlockVisualMode = false;
        shackleLiftFraction = 0f;
        shackleRotateFraction = 0f;
        lockScale = 1f;
        lockAlpha = 1f;
        glowFraction = 0.25f;
        halo1Progress = 0f;
        halo1Alpha = 0f;
        halo2Progress = 0f;
        halo2Alpha = 0f;
        invalidate();
    }

    public void playLockIntro(LockTimelineListener listener) {
        cancelAnimation();
        timelineCancelled = false;
        snapHapticFired = false;
        isUnlockVisualMode = false;

        shackleLiftFraction = 1f;
        shackleRotateFraction = 1f;
        lockScale = 0.84f;
        lockAlpha = 0f;
        glowFraction = 0f;
        halo1Progress = 0f;
        halo1Alpha = 0f;
        halo2Progress = 0f;
        halo2Alpha = 0f;
        invalidate();

        final OvershootInterpolator overshoot = new OvershootInterpolator(2.1f);
        final AccelerateDecelerateInterpolator accDec = new AccelerateDecelerateInterpolator();
        final DecelerateInterpolator decel = new DecelerateInterpolator();

        ValueAnimator anim = ValueAnimator.ofFloat(0f, 4000f);
        anim.setDuration(4000L);
        anim.setInterpolator(new LinearInterpolator());
        anim.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            if (t <= 600f) {
                // 0-600ms: Padlock fades in & scales gently to normal size with shackle open (red)
                float p = decel.getInterpolation(t / 600f);
                float bgP = decel.getInterpolation(Math.min(1f, t / 360f));
                shackleLiftFraction = 1f;
                shackleRotateFraction = 1f;
                lockScale = 0.84f + 0.16f * p;
                lockAlpha = p;
                glowFraction = 0f;
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(bgP);
                    listener.onContentRevealChanged(0f, 1f, 1f);
                    listener.onStatusDisplayChanged("", 0f, false);
                }
            } else if (t <= 1800f) {
                // 600-1800ms: Open shackle rotates smoothly toward body & shifts downward to align with slots
                float p = accDec.getInterpolation((t - 600f) / 1200f);
                shackleRotateFraction = 1f - p;
                shackleLiftFraction = 1f - 0.45f * p;
                lockScale = 1f;
                lockAlpha = 1f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 1f, 1f);
                    listener.onStatusDisplayChanged("", 0f, false);
                }
            } else if (t <= 2300f) {
                // 1800-2300ms: Shackle snaps into slots + subtle compression/rebound + single short vibration
                float p = (t - 1800f) / 500f;
                float seatP = Math.min(1f, p / 0.30f);
                shackleRotateFraction = 0f;
                shackleLiftFraction = 0.55f * (1f - decel.getInterpolation(seatP));
                if (!snapHapticFired) {
                    snapHapticFired = true;
                    triggerSingleShortHaptic();
                }
                if (p < 0.32f) {
                    float down = p / 0.32f;
                    lockScale = 1f - 0.055f * down;
                } else {
                    float up = (p - 0.32f) / 0.68f;
                    lockScale = 0.945f + 0.055f * overshoot.getInterpolation(up);
                }
                glowFraction = Math.min(0.65f, p * 0.9f);
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 1f, 1f);
                    listener.onStatusDisplayChanged("", 0f, false);
                }
            } else if (t <= 3200f) {
                // 2300-3200ms: Soft red ripple/halo + keyhole lights up + red text "已上锁"
                float p = (t - 2300f) / 900f;
                shackleRotateFraction = 0f;
                shackleLiftFraction = 0f;
                lockScale = 1f;
                lockAlpha = 1f;
                glowFraction = 0.65f + 0.35f * (float) Math.sin(p * Math.PI);
                halo1Progress = p;
                halo1Alpha = (1f - p) * 0.72f;
                halo2Progress = Math.max(0f, (p - 0.22f) / 0.78f);
                halo2Alpha = p > 0.22f ? (1f - halo2Progress) * 0.48f : 0f;
                float labelAlpha = Math.min(1f, p * 2.8f);
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 1f, 1f);
                    listener.onStatusDisplayChanged("已上锁", labelAlpha, false);
                }
            } else {
                // 3200-4000ms: Large central lock shrinks/fades while real lock screen content reveals smoothly
                float p = decel.getInterpolation((t - 3200f) / 800f);
                shackleRotateFraction = 0f;
                shackleLiftFraction = 0f;
                lockScale = 1f;
                lockAlpha = 1f;
                glowFraction = 0.55f * (1f - p);
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                float overlayAlpha = 1f - p;
                float overlayScale = 1f - 0.34f * p;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(p, overlayAlpha, overlayScale);
                    listener.onStatusDisplayChanged("已上锁", overlayAlpha, false);
                }
            }
            invalidate();
        });
        anim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationCancel(Animator animation) {
                timelineCancelled = true;
            }

            @Override
            public void onAnimationEnd(Animator animation) {
                activeAnimator = null;
                if (!timelineCancelled) {
                    shackleLiftFraction = 0f;
                    shackleRotateFraction = 0f;
                    lockScale = 1f;
                    lockAlpha = 1f;
                    glowFraction = 0.25f;
                    halo1Alpha = 0f;
                    halo2Alpha = 0f;
                    invalidate();
                    if (listener != null) {
                        listener.onBackgroundAlphaChanged(1f);
                        listener.onContentRevealChanged(1f, 0f, 0.66f);
                        listener.onStatusDisplayChanged("已上锁", 0f, false);
                    }
                }
                if (listener != null) {
                    listener.onTimelineCompleted(timelineCancelled);
                }
            }
        });
        activeAnimator = anim;
        anim.start();
    }

    public void playUnlockSequence(LockTimelineListener listener) {
        cancelAnimation();
        timelineCancelled = false;
        snapHapticFired = false;
        isUnlockVisualMode = true;

        shackleLiftFraction = 0f;
        shackleRotateFraction = 0f;
        lockScale = 0.90f;
        lockAlpha = 0f;
        glowFraction = 0.2f;
        halo1Progress = 0f;
        halo1Alpha = 0f;
        halo2Progress = 0f;
        halo2Alpha = 0f;
        invalidate();

        final OvershootInterpolator overshoot = new OvershootInterpolator(1.6f);
        final AccelerateDecelerateInterpolator accDec = new AccelerateDecelerateInterpolator();
        final DecelerateInterpolator decel = new DecelerateInterpolator();

        ValueAnimator anim = ValueAnimator.ofFloat(0f, 4000f);
        anim.setDuration(4000L);
        anim.setInterpolator(new LinearInterpolator());
        anim.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            if (t <= 600f) {
                // 0-600ms: Complete CLOSED blue padlock appears in center while lock screen details fade out
                float p = decel.getInterpolation(t / 600f);
                shackleLiftFraction = 0f;
                shackleRotateFraction = 0f;
                lockScale = 0.90f + 0.10f * p;
                lockAlpha = p;
                glowFraction = 0.20f;
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                float contentAlpha = 1f - decel.getInterpolation(Math.min(1f, t / 480f));
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(contentAlpha, p, 1f);
                    listener.onStatusDisplayChanged("", 0f, true);
                }
            } else if (t <= 1700f) {
                // 600-1700ms: Shackle pops slightly upward first (600-950ms), then swings smoothly outward (950-1700ms)
                lockScale = 1f;
                lockAlpha = 1f;
                if (t <= 950f) {
                    float liftP = decel.getInterpolation((t - 600f) / 350f);
                    shackleLiftFraction = liftP;
                    shackleRotateFraction = 0f;
                } else {
                    float rotP = accDec.getInterpolation((t - 950f) / 750f);
                    shackleLiftFraction = 1f;
                    shackleRotateFraction = overshoot.getInterpolation(rotP);
                }
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 1f, 1f);
                    listener.onStatusDisplayChanged("", 0f, true);
                }
            } else if (t <= 2400f) {
                // 1700-2400ms: Blue glow spreads from keyhole + single short vibration + blue text "已解锁"
                float p = (t - 1700f) / 700f;
                shackleLiftFraction = 1f;
                shackleRotateFraction = 1f;
                lockScale = 1f;
                lockAlpha = 1f;
                if (!snapHapticFired) {
                    snapHapticFired = true;
                    triggerSingleShortHaptic();
                }
                glowFraction = 0.35f + 0.65f * (float) Math.sin(Math.min(1f, p) * Math.PI * 0.75f);
                halo1Progress = p;
                halo1Alpha = (1f - p) * 0.78f;
                halo2Progress = Math.max(0f, (p - 0.18f) / 0.82f);
                halo2Alpha = p > 0.18f ? (1f - halo2Progress) * 0.52f : 0f;
                float labelAlpha = Math.min(1f, p * 3.0f);
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 1f, 1f);
                    listener.onStatusDisplayChanged("已解锁", labelAlpha, true);
                }
            } else if (t <= 3400f) {
                // 2400-3400ms: Open padlock & lock overlay fade out smoothly together
                float p = decel.getInterpolation((t - 2400f) / 1000f);
                shackleLiftFraction = 1f;
                shackleRotateFraction = 1f;
                lockScale = 1f + 0.04f * p;
                lockAlpha = 1f - p;
                glowFraction = 0.50f * (1f - p);
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                float bgAlpha = 1f - p;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(bgAlpha);
                    listener.onContentRevealChanged(0f, 1f - p, 1f);
                    listener.onStatusDisplayChanged("已解锁", 1f - p, true);
                }
            } else {
                // 3400-4000ms: Completely vanished, clean handoff before overlay removal
                shackleLiftFraction = 1f;
                shackleRotateFraction = 1f;
                lockAlpha = 0f;
                glowFraction = 0f;
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(0f);
                    listener.onContentRevealChanged(0f, 0f, 1f);
                    listener.onStatusDisplayChanged("已解锁", 0f, true);
                }
            }
            invalidate();
        });
        anim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationCancel(Animator animation) {
                timelineCancelled = true;
            }

            @Override
            public void onAnimationEnd(Animator animation) {
                activeAnimator = null;
                if (listener != null) {
                    listener.onTimelineCompleted(timelineCancelled);
                }
            }
        });
        activeAnimator = anim;
        anim.start();
    }

    public void cancelAnimation() {
        if (activeAnimator != null) {
            timelineCancelled = true;
            try {
                activeAnimator.cancel();
            } catch (Throwable ignored) {}
            activeAnimator = null;
        }
        // Never leave the shackle frozen mid-animation
        if (isUnlockVisualMode) {
            shackleLiftFraction = 1f;
            shackleRotateFraction = 1f;
        } else {
            shackleLiftFraction = 0f;
            shackleRotateFraction = 0f;
        }
        invalidate();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0) return;

        float u = Math.min(w, h) / BASE_VIEWBOX;
        float ox = (w - BASE_VIEWBOX * u) * 0.5f;
        float oy = (h - BASE_VIEWBOX * u) * 0.5f;
        float cx = ox + 110f * u;
        float cy = oy + 124f * u;

        int primaryColor = isUnlockVisualMode ? BLUE_PRIMARY : RED_PRIMARY;
        int lightColor = isUnlockVisualMode ? BLUE_LIGHT : RED_LIGHT;
        int deepColor = isUnlockVisualMode ? BLUE_DEEP : RED_DEEP;
        int strokeColor = isUnlockVisualMode ? BLUE_STROKE : RED_STROKE;
        int keyholeColor = isUnlockVisualMode ? BLUE_KEYHOLE : RED_KEYHOLE;
        int glowCoreColor = isUnlockVisualMode ? BLUE_GLOW_CORE : RED_GLOW_CORE;

        // 1. Concentric halo rings centered on lock body
        float haloCenterY = oy + 138f * u;
        if (halo1Alpha > 0.01f && lockAlpha > 0.01f) {
            haloPaint.setColor(lightColor);
            haloPaint.setAlpha(Math.round(halo1Alpha * lockAlpha * 255f));
            haloPaint.setStrokeWidth(Math.max(2f, 3.2f * u * (1f - halo1Progress * 0.45f)));
            float radius1 = (46f + 56f * halo1Progress) * u;
            canvas.drawCircle(cx, haloCenterY, radius1, haloPaint);
        }
        if (halo2Alpha > 0.01f && lockAlpha > 0.01f) {
            haloPaint.setColor(primaryColor);
            haloPaint.setAlpha(Math.round(halo2Alpha * lockAlpha * 255f));
            haloPaint.setStrokeWidth(Math.max(1.5f, 2.2f * u * (1f - halo2Progress * 0.45f)));
            float radius2 = (42f + 72f * halo2Progress) * u;
            canvas.drawCircle(cx, haloCenterY, radius2, haloPaint);
        }

        if (lockAlpha <= 0.005f) return;

        canvas.save();
        canvas.scale(lockScale, lockScale, cx, cy);

        // 2. Inverted-U Shackle (drawn behind bodyTop so both legs seat flush into top slots)
        float leftX = ox + LEFT_LEG_X * u;
        float rightX = ox + RIGHT_LEG_X * u;
        float bodyTopPx = oy + BODY_TOP * u;
        float archCenterPx = oy + ARCH_CENTER_Y * u;
        float shackleRPx = SHACKLE_R * u;
        float strokePx = SHACKLE_STROKE * u;

        shacklePath.reset();
        shacklePath.moveTo(leftX, oy + 138f * u);
        shacklePath.lineTo(leftX, archCenterPx);
        archBox.set(leftX, archCenterPx - shackleRPx, rightX, archCenterPx + shackleRPx);
        shacklePath.arcTo(archBox, 180f, 180f, false);
        shacklePath.lineTo(rightX, oy + 112f * u);

        float liftPx = MAX_LIFT_UNITS * u * shackleLiftFraction;
        float openDeg = MAX_OPEN_DEG * shackleRotateFraction;

        shacklePaint.setStrokeWidth(strokePx);
        shacklePaint.setShader(new LinearGradient(
            leftX, archCenterPx - shackleRPx,
            rightX, bodyTopPx,
            lightColor, deepColor,
            Shader.TileMode.CLAMP
        ));
        shacklePaint.setAlpha(Math.round(lockAlpha * 255f));

        shackleHighlightPaint.setStrokeWidth(strokePx * 0.28f);
        shackleHighlightPaint.setColor(Color.WHITE);
        shackleHighlightPaint.setAlpha(Math.round(lockAlpha * 115f));

        canvas.save();
        canvas.rotate(-openDeg, leftX, bodyTopPx);
        canvas.translate(0f, -liftPx);
        canvas.drawPath(shacklePath, shacklePaint);
        canvas.drawPath(shacklePath, shackleHighlightPaint);
        canvas.restore();

        // 3. Rounded Lock Body (width 92 > height 74)
        float bLeft = ox + BODY_LEFT * u;
        float bTop = bodyTopPx;
        float bRight = ox + BODY_RIGHT * u;
        float bBottom = oy + BODY_BOTTOM * u;
        float cR = BODY_CORNER_R * u;
        bodyRect.set(bLeft, bTop, bRight, bBottom);

        // Subtle drop shadow
        shadowRect.set(bLeft + 1f * u, bTop + 4f * u, bRight - 1f * u, bBottom + 6f * u);
        shadowPaint.setColor(isDarkTheme ? Color.BLACK : deepColor);
        shadowPaint.setAlpha(Math.round(lockAlpha * (isDarkTheme ? 90f : 42f)));
        shadowPaint.setMaskFilter(new BlurMaskFilter(Math.max(2f, 8f * u), BlurMaskFilter.Blur.NORMAL));
        canvas.drawRoundRect(shadowRect, cR, cR, shadowPaint);
        shadowPaint.setMaskFilter(null);

        // Body fill gradient
        bodyPaint.setShader(new LinearGradient(
            bLeft, bTop, bLeft, bBottom,
            lightColor, deepColor,
            Shader.TileMode.CLAMP
        ));
        bodyPaint.setAlpha(Math.round(lockAlpha * 255f));
        canvas.drawRoundRect(bodyRect, cR, cR, bodyPaint);

        // Crisp subtle border & inner top bevel highlight
        bodyStrokePaint.setStrokeWidth(Math.max(1.5f, 1.8f * u));
        bodyStrokePaint.setColor(strokeColor);
        bodyStrokePaint.setAlpha(Math.round(lockAlpha * 185f));
        canvas.drawRoundRect(bodyRect, cR, cR, bodyStrokePaint);

        highlightPaint.setStrokeWidth(Math.max(1.2f, 2f * u));
        highlightPaint.setColor(Color.WHITE);
        highlightPaint.setAlpha(Math.round(lockAlpha * 95f));
        canvas.drawLine(bLeft + cR, bTop + 2.5f * u, bRight - cR, bTop + 2.5f * u, highlightPaint);

        // Precision top slot sockets aligned with shackle legs
        slotPaint.setColor(strokeColor);
        slotPaint.setAlpha(Math.round(lockAlpha * 150f));
        float slotW = strokePx * 1.15f;
        float slotH = 3.6f * u;
        slotRect.set(leftX - slotW * 0.5f, bTop + 0.5f * u, leftX + slotW * 0.5f, bTop + slotH);
        canvas.drawRoundRect(slotRect, 2f * u, 2f * u, slotPaint);
        slotRect.set(rightX - slotW * 0.5f, bTop + 0.5f * u, rightX + slotW * 0.5f, bTop + slotH);
        canvas.drawRoundRect(slotRect, 2f * u, 2f * u, slotPaint);

        // 4. Keyhole & keyhole glow
        float khY = oy + 134f * u;
        float khR = 8f * u;
        float slotTopHalf = 4.2f * u;
        float slotBotHalf = 6.2f * u;
        float slotBotY = oy + 158f * u;

        if (glowFraction > 0.02f) {
            glowPaint.setColor(glowCoreColor);
            glowPaint.setAlpha(Math.round(glowFraction * lockAlpha * 215f));
            glowPaint.setMaskFilter(new BlurMaskFilter(Math.max(3f, 11f * u), BlurMaskFilter.Blur.NORMAL));
            canvas.drawCircle(cx, khY + 6f * u, 22f * u, glowPaint);
            glowPaint.setMaskFilter(null);
        }

        keyholePath.reset();
        keyholePath.addCircle(cx, khY, khR, Path.Direction.CW);
        keyholePath.moveTo(cx - slotTopHalf, khY + khR * 0.35f);
        keyholePath.lineTo(cx + slotTopHalf, khY + khR * 0.35f);
        keyholePath.lineTo(cx + slotBotHalf, slotBotY);
        keyholePath.lineTo(cx - slotBotHalf, slotBotY);
        keyholePath.close();

        keyholePaint.setColor(glowFraction > 0.55f ? glowCoreColor : keyholeColor);
        keyholePaint.setAlpha(Math.round(lockAlpha * 242f));
        canvas.drawPath(keyholePath, keyholePaint);

        canvas.restore();
    }

    private void triggerSingleShortHaptic() {
        try {
            performHapticFeedback(HapticFeedbackConstants.LONG_PRESS, HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING);
        } catch (Throwable ignored) {}
        try {
            Context ctx = getContext();
            Vibrator vib = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vib = vm.getDefaultVibrator();
            } else {
                Object raw = ctx.getSystemService(Context.VIBRATOR_SERVICE);
                if (raw instanceof Vibrator) vib = (Vibrator) raw;
            }
            if (vib != null && vib.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(VibrationEffect.createOneShot(28L, 110));
                } else {
                    vib.vibrate(28L);
                }
            }
        } catch (Throwable ignored) {
        }
    }
}
