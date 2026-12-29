package com.aistudio.aiphone.applock;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.graphics.PathParser;

import java.util.ArrayList;
import java.util.List;

/**
 * Flat 2D blue-and-white emergency unlock passcode keypad.
 * Strictly matches LockAnimationView / SceneBreakActivity aesthetics:
 * pure white surface, translucent sky-blue circular buttons, thin blue stroke,
 * vector backspace icon, zero dark scrims, zero heavy shadows.
 */
public final class EmergencyPasscodeKeypadView extends LinearLayout {
    public interface Listener {
        void onSubmit(String pin);
        void onCancel();
        void onForgotPassword();
    }

    private static final int INK = 0xff075e97;
    private static final int SKY = 0xff129adb;
    private static final int STROKE = 0xff58bff5;
    private static final int FILL_IDLE = 0x26a4deff;
    private static final int FILL_PRESSED = 0x557cd5ff;
    private static final int ERROR_CORAL = 0xffe56b6f;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Listener listener;
    private final int pinLength;
    private final StringBuilder input = new StringBuilder();

    private final TextView titleView;
    private final LinearLayout dotsRow;
    private final List<DotView> dots = new ArrayList<>();
    private final TextView errorView;
    private final TextView forgotView;
    private final List<LinearLayout> keyRows = new ArrayList<>();

    private boolean lockedForFeedback;

    public EmergencyPasscodeKeypadView(Context context, int pinLength, Listener listener) {
        super(context);
        this.pinLength = Math.max(4, Math.min(6, pinLength));
        this.listener = listener;

        setOrientation(VERTICAL);
        setGravity(Gravity.CENTER_HORIZONTAL);
        setPadding(dp(16), dp(4), dp(16), dp(12));
        setClipChildren(false);
        setClipToPadding(false);

        titleView = new TextView(context);
        titleView.setText("请输入紧急解锁密码");
        titleView.setTextColor(INK);
        titleView.setTextSize(17);
        titleView.setGravity(Gravity.CENTER);
        titleView.getPaint().setFakeBoldText(true);
        LayoutParams titleLp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        titleLp.bottomMargin = dp(14);
        addView(titleView, titleLp);

        dotsRow = new LinearLayout(context);
        dotsRow.setOrientation(HORIZONTAL);
        dotsRow.setGravity(Gravity.CENTER);
        dotsRow.setClipChildren(false);
        dotsRow.setClipToPadding(false);
        for (int i = 0; i < this.pinLength; i++) {
            DotView dot = new DotView(context);
            LayoutParams dlp = new LayoutParams(dp(18), dp(18));
            if (i > 0) dlp.leftMargin = dp(16);
            dotsRow.addView(dot, dlp);
            dots.add(dot);
        }
        LayoutParams rowLp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        rowLp.bottomMargin = dp(8);
        addView(dotsRow, rowLp);

        errorView = new TextView(context);
        errorView.setText(" ");
        errorView.setTextColor(ERROR_CORAL);
        errorView.setTextSize(13);
        errorView.setGravity(Gravity.CENTER);
        LayoutParams errLp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        errLp.bottomMargin = dp(2);
        addView(errorView, errLp);

        forgotView = new TextView(context);
        forgotView.setText("忘记密码？验证设备身份");
        forgotView.setTextColor(SKY);
        forgotView.setTextSize(12);
        forgotView.setGravity(Gravity.CENTER);
        forgotView.setPadding(dp(10), dp(2), dp(10), dp(6));
        forgotView.setVisibility(INVISIBLE);
        forgotView.setOnClickListener(v -> {
            if (!lockedForFeedback && this.listener != null) {
                this.listener.onForgotPassword();
            }
        });
        LayoutParams fgLp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        fgLp.bottomMargin = dp(8);
        addView(forgotView, fgLp);

        int screenW = context.getResources().getDisplayMetrics().widthPixels;
        int screenH = context.getResources().getDisplayMetrics().heightPixels;
        int btnSize = Math.min(dp(64), Math.max(dp(54), Math.min(screenW / 5, screenH / 12)));
        int hGap = dp(22);
        int vGap = Math.min(dp(14), Math.max(dp(8), screenH / 70));

        String[][] rows = new String[][]{
            {"1", "2", "3"},
            {"4", "5", "6"},
            {"7", "8", "9"},
            {"CANCEL", "0", "DELETE"},
        };

        for (int r = 0; r < rows.length; r++) {
            LinearLayout row = new LinearLayout(context);
            row.setOrientation(HORIZONTAL);
            row.setGravity(Gravity.CENTER);
            row.setClipChildren(false);
            row.setClipToPadding(false);

            for (int c = 0; c < 3; c++) {
                String code = rows[r][c];
                View key = buildKeyView(context, code, btnSize);
                LayoutParams klp = new LayoutParams(btnSize, btnSize);
                if (c > 0) klp.leftMargin = hGap;
                row.addView(key, klp);
            }

            LayoutParams rlp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
            if (r > 0) rlp.topMargin = vGap;
            addView(row, rlp);
            keyRows.add(row);
        }
    }

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private boolean motionEnabled() {
        return Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled();
    }

    private GradientDrawable keyCircle(int fill, int strokeColor) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(fill);
        if (strokeColor != Color.TRANSPARENT) {
            bg.setStroke(dp(1), strokeColor);
        }
        return bg;
    }

    @SuppressLint("ClickableViewAccessibility")
    private View buildKeyView(Context context, String code, int size) {
        FrameLayout key = new FrameLayout(context);
        boolean isDigit = code.length() == 1 && code.charAt(0) >= '0' && code.charAt(0) <= '9';
        final GradientDrawable bg = isDigit
            ? keyCircle(FILL_IDLE, STROKE)
            : keyCircle(Color.TRANSPARENT, Color.TRANSPARENT);
        key.setBackground(bg);
        key.setClickable(true);
        key.setFocusable(true);

        if (isDigit) {
            TextView tv = new TextView(context);
            tv.setText(code);
            tv.setTextColor(INK);
            tv.setTextSize(24);
            tv.setGravity(Gravity.CENTER);
            key.addView(tv, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            key.setContentDescription(code);
        } else if ("CANCEL".equals(code)) {
            TextView tv = new TextView(context);
            tv.setText("取消");
            tv.setTextColor(INK);
            tv.setTextSize(15);
            tv.setGravity(Gravity.CENTER);
            key.addView(tv, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            key.setContentDescription("取消");
        } else {
            BackspaceIconView icon = new BackspaceIconView(context);
            int iconSize = Math.round(size * 0.42f);
            FrameLayout.LayoutParams ilp = new FrameLayout.LayoutParams(iconSize, iconSize, Gravity.CENTER);
            key.addView(icon, ilp);
            key.setContentDescription("删除");
        }

        key.setOnTouchListener((v, event) -> {
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                v.animate().cancel();
                bg.setColor(isDigit ? FILL_PRESSED : 0x22a4deff);
                if (motionEnabled()) {
                    v.animate().scaleX(0.92f).scaleY(0.92f).setDuration(75)
                        .setInterpolator(new DecelerateInterpolator()).start();
                } else {
                    v.setScaleX(0.92f);
                    v.setScaleY(0.92f);
                }
            } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                bg.setColor(isDigit ? FILL_IDLE : Color.TRANSPARENT);
                v.animate().cancel();
                if (motionEnabled()) {
                    v.animate().scaleX(1.03f).scaleY(1.03f).setDuration(60)
                        .setInterpolator(new DecelerateInterpolator())
                        .withEndAction(() -> v.animate().scaleX(1f).scaleY(1f).setDuration(45).start())
                        .start();
                } else {
                    v.setScaleX(1f);
                    v.setScaleY(1f);
                }
            }
            return false;
        });

        key.setOnClickListener(v -> handleKeyPress(code));
        return key;
    }

    private void handleKeyPress(String code) {
        if (lockedForFeedback) return;
        if ("CANCEL".equals(code)) {
            if (listener != null) listener.onCancel();
            return;
        }
        if ("DELETE".equals(code)) {
            if (input.length() > 0) {
                int idx = input.length() - 1;
                input.deleteCharAt(idx);
                dots.get(idx).setFilled(false, true);
            }
            return;
        }
        if (input.length() >= pinLength) return;
        if (!" ".contentEquals(errorView.getText())) {
            errorView.setText(" ");
        }
        int idx = input.length();
        input.append(code);
        dots.get(idx).setFilled(true, true);
        if (input.length() == pinLength) {
            lockedForFeedback = true;
            String candidate = input.toString();
            handler.postDelayed(() -> {
                if (listener != null) listener.onSubmit(candidate);
            }, 90);
        }
    }

    public void resetInput() {
        handler.removeCallbacksAndMessages(null);
        lockedForFeedback = false;
        input.setLength(0);
        errorView.setText(" ");
        forgotView.setVisibility(INVISIBLE);
        dotsRow.setTranslationX(0f);
        for (DotView dot : dots) {
            dot.setErrorMode(false);
            dot.setFilled(false, false);
            dot.setScaleX(1f);
            dot.setScaleY(1f);
        }
    }

    public void playEnterAnimation() {
        boolean motion = motionEnabled();
        setVisibility(VISIBLE);
        if (!motion) {
            setAlpha(1f);
            setTranslationY(0f);
            for (LinearLayout row : keyRows) {
                row.setAlpha(1f);
                row.setTranslationY(0f);
            }
            return;
        }
        setAlpha(0f);
        setTranslationY(dp(34));
        animate().alpha(1f).translationY(0f).setDuration(380)
            .setInterpolator(new OvershootInterpolator(0.55f)).start();

        for (int i = 0; i < keyRows.size(); i++) {
            LinearLayout row = keyRows.get(i);
            row.animate().cancel();
            row.setAlpha(0f);
            row.setTranslationY(dp(18));
            row.animate().alpha(1f).translationY(0f).setDuration(290)
                .setStartDelay(55L + i * 35L)
                .setInterpolator(new OvershootInterpolator(0.65f)).start();
        }
    }

    public void playExitAnimation(Runnable onDone) {
        handler.removeCallbacksAndMessages(null);
        lockedForFeedback = true;
        if (!motionEnabled()) {
            setVisibility(GONE);
            if (onDone != null) onDone.run();
            return;
        }
        animate().cancel();
        animate().alpha(0f).translationY(dp(30)).setDuration(280)
            .setInterpolator(new DecelerateInterpolator())
            .setListener(new AnimatorListenerAdapter() {
                private boolean fired;
                @Override public void onAnimationEnd(Animator animation) {
                    if (fired) return;
                    fired = true;
                    animate().setListener(null);
                    setVisibility(GONE);
                    if (onDone != null) onDone.run();
                }
            }).start();
    }

    public void playErrorFeedback(String message) {
        errorView.setText(message != null && !message.isEmpty() ? message : "密码错误，请重新输入");
        forgotView.setVisibility(VISIBLE);
        for (DotView dot : dots) {
            dot.setErrorMode(true);
            dot.setFilled(true, false);
        }
        triggerSoftVibrate();

        if (!motionEnabled()) {
            handler.postDelayed(() -> {
                input.setLength(0);
                for (DotView dot : dots) {
                    dot.setErrorMode(false);
                    dot.setFilled(false, false);
                }
                lockedForFeedback = false;
            }, 350);
            return;
        }

        ObjectAnimator shake = ObjectAnimator.ofFloat(
            dotsRow,
            "translationX",
            0f, -dp(8), dp(8), -dp(5), dp(5), -dp(2), dp(2), 0f
        );
        shake.setDuration(350);
        shake.start();

        handler.postDelayed(() -> {
            input.setLength(0);
            for (DotView dot : dots) {
                dot.setErrorMode(false);
                dot.setFilled(false, true);
            }
            lockedForFeedback = false;
        }, 420);
    }

    public void playSuccessFeedback(Runnable onDone) {
        lockedForFeedback = true;
        errorView.setText(" ");
        forgotView.setVisibility(INVISIBLE);
        for (DotView dot : dots) {
            dot.setErrorMode(false);
            dot.setFilled(true, false);
        }
        if (!motionEnabled()) {
            if (onDone != null) onDone.run();
            return;
        }
        dotsRow.animate().cancel();
        dotsRow.animate().scaleX(1.18f).scaleY(1.18f).setDuration(95)
            .setInterpolator(new DecelerateInterpolator())
            .withEndAction(() -> dotsRow.animate().scaleX(0.95f).scaleY(0.95f).setDuration(65)
                .withEndAction(() -> {
                    dotsRow.setScaleX(1f);
                    dotsRow.setScaleY(1f);
                    if (onDone != null) onDone.run();
                }).start())
            .start();
    }

    private void triggerSoftVibrate() {
        try {
            Vibrator v = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createOneShot(32, VibrationEffect.DEFAULT_AMPLITUDE));
            } else {
                v.vibrate(32);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onDetachedFromWindow() {
        handler.removeCallbacksAndMessages(null);
        super.onDetachedFromWindow();
    }

    private final class DotView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private boolean filled;
        private boolean errorMode;

        DotView(Context context) {
            super(context);
        }

        void setFilled(boolean filled, boolean animate) {
            this.filled = filled;
            invalidate();
            if (!animate || !motionEnabled()) {
                setScaleX(1f);
                setScaleY(1f);
                return;
            }
            animate().cancel();
            if (filled) {
                animate().scaleX(1.26f).scaleY(1.26f).setDuration(90)
                    .setInterpolator(new DecelerateInterpolator())
                    .withEndAction(() -> animate().scaleX(1f).scaleY(1f).setDuration(85)
                        .setInterpolator(new OvershootInterpolator(1.2f)).start())
                    .start();
            } else {
                animate().scaleX(0.76f).scaleY(0.76f).setDuration(75)
                    .setInterpolator(new DecelerateInterpolator())
                    .withEndAction(() -> animate().scaleX(1f).scaleY(1f).setDuration(85).start())
                    .start();
            }
        }

        void setErrorMode(boolean errorMode) {
            this.errorMode = errorMode;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float cx = getWidth() / 2f;
            float cy = getHeight() / 2f;
            float stroke = dp(1.8f);
            float radius = Math.min(cx, cy) - stroke;
            if (radius <= 0) return;

            int color = errorMode ? ERROR_CORAL : SKY;
            if (filled) {
                paint.setStyle(Paint.Style.FILL);
                paint.setColor(color);
                canvas.drawCircle(cx, cy, radius, paint);
            } else {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(stroke);
                paint.setColor(color);
                canvas.drawCircle(cx, cy, radius, paint);
            }
        }
    }

    private final class BackspaceIconView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = PathParser.createPathFromPathData(
            "M21 5H9L3 12L9 19H21Q22 19 22 18V6Q22 5 21 5Z M12 9L18 15 M18 9L12 15"
        );

        BackspaceIconView(Context context) {
            super(context);
            paint.setColor(INK);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(1.9f);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float scale = Math.min(getWidth() / 24f, getHeight() / 24f);
            canvas.save();
            canvas.translate(getWidth() / 2f, getHeight() / 2f);
            canvas.scale(scale, scale);
            canvas.translate(-12f, -12f);
            canvas.drawPath(path, paint);
            canvas.restore();
        }
    }
}
