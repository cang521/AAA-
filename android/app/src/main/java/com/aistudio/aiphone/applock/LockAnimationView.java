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
import android.view.animation.OvershootInterpolator;

/**
 * LockAnimationView
 * Pure-vector custom Canvas view rendering a mechanical padlock with rotating/translating
 * inverted-U shackle, keyhole glow, concentric halo rings, snap compression rebound,
 * and strict ~4000ms lock / unlock timelines.
 * Zero GIFs, zero video files, zero Emoji lock icons, zero progress bars.
 */
public class LockAnimationView extends View {

    public interface LockTimelineListener {
        default void onBackgroundAlphaChanged(float alpha) {}
        default void onContentRevealChanged(float contentAlpha, float lockSettleFraction) {}
        default void onPhaseLabelChanged(String label) {}
        default void onTimelineCompleted(boolean cancelled) {}
    }

    private final Paint bodyPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint bodyStrokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint highlightPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shacklePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shackleHighlightPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint keyholePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint haloPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private final RectF bodyRect = new RectF();
    private final Path shacklePath = new Path();
    private final Path keyholePath = new Path();

    private boolean isDarkTheme = false;
    private boolean isUnlockVisualMode = false;

    // Animated properties
    private float shackleOpenFraction = 1f;   // 1 = open (18deg + 20dp lift), 0 = seated closed
    private float lockScale = 1f;
    private float lockAlpha = 1f;
    private float glowFraction = 0f;
    private float halo1Progress = 0f;         // 0..1 expanding halo ring
    private float halo1Alpha = 0f;
    private float halo2Progress = 0f;
    private float halo2Alpha = 0f;
    private float dipOffsetDp = 0f;

    private ValueAnimator activeAnimator = null;
    private boolean snapHapticFired = false;
    private boolean timelineCancelled = false;

    public LockAnimationView(Context context) {
        super(context);
        setLayerType(LAYER_TYPE_SOFTWARE, null); // enables crisp BlurMaskFilter glow on keyhole
        initPaints();
    }

    public void setDarkTheme(boolean dark) {
        this.isDarkTheme = dark;
        invalidate();
    }

    private void initPaints() {
        bodyPaint.setStyle(Paint.Style.FILL);
        bodyStrokePaint.setStyle(Paint.Style.STROKE);
        highlightPaint.setStyle(Paint.Style.STROKE);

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
        shackleOpenFraction = 0f;
        lockScale = 1f;
        lockAlpha = 1f;
        glowFraction = 0.72f;
        halo1Progress = 0f;
        halo1Alpha = 0f;
        halo2Progress = 0f;
        halo2Alpha = 0f;
        dipOffsetDp = 0f;
        invalidate();
    }

    public void playLockIntro(LockTimelineListener listener) {
        cancelAnimation();
        timelineCancelled = false;
        snapHapticFired = false;
        isUnlockVisualMode = false;

        shackleOpenFraction = 1f;
        lockScale = 0.78f;
        lockAlpha = 0f;
        glowFraction = 0f;
        halo1Progress = 0f;
        halo1Alpha = 0f;
        halo2Progress = 0f;
        halo2Alpha = 0f;
        dipOffsetDp = 0f;
        invalidate();

        final OvershootInterpolator overshoot = new OvershootInterpolator(2.2f);
        final AccelerateDecelerateInterpolator accDec = new AccelerateDecelerateInterpolator();
        final DecelerateInterpolator decel = new DecelerateInterpolator();

        ValueAnimator anim = ValueAnimator.ofFloat(0f, 4000f);
        anim.setDuration(4000L);
        anim.setInterpolator(new android.view.animation.LinearInterpolator());
        anim.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            if (t <= 600f) {
                // Phase 1 (0..600ms): Opaque background fade-in + open lock body entry
                float p = decel.getInterpolation(t / 600f);
                shackleOpenFraction = 1f;
                lockScale = 0.78f + 0.22f * p;
                lockAlpha = p;
                glowFraction = 0f;
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(p);
                    listener.onContentRevealChanged(0f, 0f);
                    listener.onPhaseLabelChanged("正在开启专注防护...");
                }
            } else if (t <= 1800f) {
                // Phase 2 (600..1800ms): Shackle swings 18deg -> 0deg and descends 20dp -> 0dp
                float p = accDec.getInterpolation((t - 600f) / 1200f);
                shackleOpenFraction = 1f - p;
                lockScale = 1f;
                lockAlpha = 1f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 0f);
                    listener.onPhaseLabelChanged("锁扣正在闭合...");
                }
            } else if (t <= 2300f) {
                // Phase 3 (1800..2300ms): Snap compression 0.94 -> overshoot rebound -> 1.0 + halo + short haptic
                float p = (t - 1800f) / 500f;
                shackleOpenFraction = 0f;
                if (!snapHapticFired) {
                    snapHapticFired = true;
                    triggerSingleShortHaptic();
                }
                if (p < 0.28f) {
                    float down = p / 0.28f;
                    lockScale = 1f - 0.06f * down;
                } else {
                    float up = (p - 0.28f) / 0.72f;
                    lockScale = 0.94f + 0.06f * overshoot.getInterpolation(up);
                }
                glowFraction = Math.min(1f, p * 1.4f);
                halo1Progress = p;
                halo1Alpha = (1f - p) * 0.75f;
                halo2Progress = Math.max(0f, (p - 0.18f) / 0.82f);
                halo2Alpha = p > 0.18f ? (1f - halo2Progress) * 0.55f : 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 0f);
                    listener.onPhaseLabelChanged("锁扣已扣紧");
                }
            } else if (t <= 3000f) {
                // Phase 4 (2300..3000ms): Settled glow + "已锁定"
                float p = (t - 2300f) / 700f;
                shackleOpenFraction = 0f;
                lockScale = 1f;
                glowFraction = 0.85f + 0.15f * (float) Math.sin(p * Math.PI);
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 0f);
                    listener.onPhaseLabelChanged("已锁定");
                }
            } else {
                // Phase 5 (3000..4000ms): Lock lifts/shrinks to header & lock details fade in cleanly
                float p = decel.getInterpolation((t - 3000f) / 1000f);
                shackleOpenFraction = 0f;
                lockScale = 1f;
                glowFraction = 0.72f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(p, p);
                    listener.onPhaseLabelChanged("应用限时锁定已生效");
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
                    shackleOpenFraction = 0f;
                    lockScale = 1f;
                    lockAlpha = 1f;
                    glowFraction = 0.72f;
                    halo1Alpha = 0f;
                    halo2Alpha = 0f;
                    invalidate();
                    if (listener != null) {
                        listener.onContentRevealChanged(1f, 1f);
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

        shackleOpenFraction = 0f;
        lockScale = 1f;
        lockAlpha = 1f;
        glowFraction = 0.72f;
        halo1Progress = 0f;
        halo1Alpha = 0f;
        halo2Progress = 0f;
        halo2Alpha = 0f;
        dipOffsetDp = 0f;
        invalidate();

        final OvershootInterpolator overshoot = new OvershootInterpolator(2.0f);
        final DecelerateInterpolator decel = new DecelerateInterpolator();

        ValueAnimator anim = ValueAnimator.ofFloat(0f, 4000f);
        anim.setDuration(4000L);
        anim.setInterpolator(new android.view.animation.LinearInterpolator());
        anim.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            if (t <= 700f) {
                // Phase 1 (0..700ms): Content fades out while lock returns to center and enlarges
                float p = decel.getInterpolation(t / 700f);
                shackleOpenFraction = 0f;
                lockAlpha = 1f;
                lockScale = 1f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(1f - p, 1f - p);
                    listener.onPhaseLabelChanged("正在验证解锁...");
                }
            } else if (t <= 1800f) {
                // Phase 2 (700..1800ms): Subtle mechanical dip before releasing latch
                float p = (t - 700f) / 1100f;
                float dip = (float) Math.sin(p * Math.PI);
                dipOffsetDp = 3f * dip;
                lockScale = 1f - 0.04f * dip;
                shackleOpenFraction = 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onContentRevealChanged(0f, 0f);
                    listener.onPhaseLabelChanged("正在松开机械锁扣...");
                }
            } else if (t <= 2400f) {
                // Phase 3 (1800..2400ms): Shackle pops up 20dp & rotates open 18deg + halo + short haptic
                float p = (t - 1800f) / 600f;
                dipOffsetDp = 0f;
                lockScale = 1f;
                shackleOpenFraction = overshoot.getInterpolation(Math.min(1f, p));
                glowFraction = 1f - 0.6f * p;
                if (!snapHapticFired) {
                    snapHapticFired = true;
                    triggerSingleShortHaptic();
                }
                halo1Progress = p;
                halo1Alpha = (1f - p) * 0.8f;
                halo2Progress = Math.max(0f, (p - 0.15f) / 0.85f);
                halo2Alpha = p > 0.15f ? (1f - halo2Progress) * 0.55f : 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onPhaseLabelChanged("锁扣已弹开");
                }
            } else if (t <= 3200f) {
                // Phase 4 (2400..3200ms): Hold open with "锁定已解除"
                shackleOpenFraction = 1f;
                lockScale = 1f;
                glowFraction = 0.2f;
                halo1Alpha = 0f;
                halo2Alpha = 0f;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f);
                    listener.onPhaseLabelChanged("锁定已解除");
                }
            } else {
                // Phase 5 (3200..4000ms): Smooth fade out to 0 while maintaining full touch shield until removed
                float p = decel.getInterpolation((t - 3200f) / 800f);
                shackleOpenFraction = 1f;
                lockScale = 1f + 0.05f * p;
                lockAlpha = 1f - p;
                if (listener != null) {
                    listener.onBackgroundAlphaChanged(1f - p);
                    listener.onPhaseLabelChanged("正在恢复使用");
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
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0) return;

        float density = getResources().getDisplayMetrics().density;
        float cx = w * 0.5f;
        float cy = h * 0.5f + dipOffsetDp * density;
        float base = Math.min(w, h) * 0.92f;

        // Exact proportional geometry from spec
        float bodyW = 0.34f * base;
        float bodyH = 0.24f * base;
        float cornerR = 0.12f * bodyW;
        float shackleOuterW = 0.58f * bodyW;
        float shackleH = 0.85f * bodyH;
        float stroke = 0.10f * bodyW;

        int accentColor = isUnlockVisualMode
            ? Color.parseColor("#10B981")
            : (isDarkTheme ? Color.parseColor("#60A5FA") : Color.parseColor("#38BDF8"));
        int glowColor = isUnlockVisualMode
            ? Color.parseColor("#34D399")
            : (isDarkTheme ? Color.parseColor("#93C5FD") : Color.parseColor("#0EA5E9"));

        // 1. Expanding concentric halo rings
        if (halo1Alpha > 0.01f) {
            haloPaint.setColor(glowColor);
            haloPaint.setAlpha(Math.round(halo1Alpha * 255f));
            haloPaint.setStrokeWidth(Math.max(2f, stroke * 0.32f * (1f - halo1Progress * 0.5f)));
            float radius1 = bodyW * (0.45f + 0.85f * halo1Progress);
            canvas.drawCircle(cx, cy, radius1, haloPaint);
        }
        if (halo2Alpha > 0.01f) {
            haloPaint.setColor(accentColor);
            haloPaint.setAlpha(Math.round(halo2Alpha * 255f));
            haloPaint.setStrokeWidth(Math.max(1.5f, stroke * 0.22f * (1f - halo2Progress * 0.5f)));
            float radius2 = bodyW * (0.40f + 0.70f * halo2Progress);
            canvas.drawCircle(cx, cy, radius2, haloPaint);
        }

        canvas.save();
        canvas.scale(lockScale, lockScale, cx, cy);

        float bodyLeft = cx - bodyW * 0.5f;
        float bodyTop = cy - bodyH * 0.15f;
        float bodyRight = cx + bodyW * 0.5f;
        float bodyBottom = bodyTop + bodyH;
        bodyRect.set(bodyLeft, bodyTop, bodyRight, bodyBottom);

        // 2. Inverted-U Shackle (drawn behind top edge of lock body so seated closed = 0px gap!)
        float shackleRadius = (shackleOuterW - stroke) * 0.5f;
        float leftLegX = cx - shackleRadius;
        float rightLegX = cx + shackleRadius;
        float archCenterY = bodyTop - Math.max(stroke, shackleH - shackleRadius);
        float legInsertDepth = stroke * 0.65f;

        shacklePath.reset();
        shacklePath.moveTo(leftLegX, bodyTop + legInsertDepth);
        shacklePath.lineTo(leftLegX, archCenterY);
        RectF archBox = new RectF(leftLegX, archCenterY - shackleRadius, rightLegX, archCenterY + shackleRadius);
        shacklePath.arcTo(archBox, 180f, 180f, false);
        shacklePath.lineTo(rightLegX, bodyTop + legInsertDepth);

        float openLiftPx = 20f * density * shackleOpenFraction;
        float openDeg = 18f * shackleOpenFraction;

        shacklePaint.setStrokeWidth(stroke);
        shacklePaint.setColor(isDarkTheme ? Color.parseColor("#CBD5E1") : Color.parseColor("#64748B"));
        shacklePaint.setAlpha(Math.round(lockAlpha * 255f));

        shackleHighlightPaint.setStrokeWidth(stroke * 0.28f);
        shackleHighlightPaint.setColor(isDarkTheme ? Color.parseColor("#F8FAFC") : Color.parseColor("#E2E8F0"));
        shackleHighlightPaint.setAlpha(Math.round(lockAlpha * 170f));

        canvas.save();
        canvas.translate(0f, -openLiftPx);
        canvas.rotate(-openDeg, leftLegX, bodyTop);
        canvas.drawPath(shacklePath, shacklePaint);
        canvas.drawPath(shacklePath, shackleHighlightPaint);
        canvas.restore();

        // 3. Rounded Lock Body with soft metallic / sky gradient
        int topColor = isUnlockVisualMode
            ? Color.parseColor(isDarkTheme ? "#065F46" : "#34D399")
            : Color.parseColor(isDarkTheme ? "#1E3A5F" : "#59B6E8");
        int bottomColor = isUnlockVisualMode
            ? Color.parseColor(isDarkTheme ? "#064E3B" : "#059669")
            : Color.parseColor(isDarkTheme ? "#0F243E" : "#0284C7");
        bodyPaint.setShader(new LinearGradient(bodyLeft, bodyTop, bodyRight, bodyBottom, topColor, bottomColor, Shader.TileMode.CLAMP));
        bodyPaint.setAlpha(Math.round(lockAlpha * 255f));
        canvas.drawRoundRect(bodyRect, cornerR, cornerR, bodyPaint);

        // Crisp subtle outer stroke & top inner bevel highlight
        bodyStrokePaint.setStrokeWidth(Math.max(1.5f, 1.2f * density));
        bodyStrokePaint.setColor(isDarkTheme ? Color.parseColor("#60A5FA") : Color.parseColor("#BAE6FD"));
        bodyStrokePaint.setAlpha(Math.round(lockAlpha * 165f));
        canvas.drawRoundRect(bodyRect, cornerR, cornerR, bodyStrokePaint);

        highlightPaint.setStrokeWidth(Math.max(1f, 1.2f * density));
        highlightPaint.setColor(Color.WHITE);
        highlightPaint.setAlpha(Math.round(lockAlpha * 90f));
        canvas.drawLine(bodyLeft + cornerR, bodyTop + 2f * density, bodyRight - cornerR, bodyTop + 2f * density, highlightPaint);

        // 4. Keyhole & soft post-snap glow
        float khCenterY = bodyTop + bodyH * 0.44f;
        float khCircleR = 0.085f * bodyW;
        float slotTopW = khCircleR * 0.68f;
        float slotBotW = khCircleR * 0.98f;
        float slotBotY = khCenterY + 0.27f * bodyH;

        if (glowFraction > 0.02f) {
            glowPaint.setColor(glowColor);
            glowPaint.setAlpha(Math.round(glowFraction * lockAlpha * 155f));
            glowPaint.setMaskFilter(new BlurMaskFilter(Math.max(4f, 12f * density), BlurMaskFilter.Blur.NORMAL));
            canvas.drawCircle(cx, khCenterY + 2f * density, khCircleR * 2.5f, glowPaint);
            glowPaint.setMaskFilter(null);
        }

        keyholePath.reset();
        keyholePath.addCircle(cx, khCenterY, khCircleR, Path.Direction.CW);
        keyholePath.moveTo(cx - slotTopW, khCenterY + khCircleR * 0.35f);
        keyholePath.lineTo(cx + slotTopW, khCenterY + khCircleR * 0.35f);
        keyholePath.lineTo(cx + slotBotW, slotBotY);
        keyholePath.lineTo(cx - slotBotW, slotBotY);
        keyholePath.close();

        keyholePaint.setColor(isDarkTheme ? Color.parseColor("#0B1120") : Color.parseColor("#F0F9FF"));
        keyholePaint.setAlpha(Math.round(lockAlpha * 240f));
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
            // Respect systems without VIBRATE or haptic disabled
        }
    }
}
