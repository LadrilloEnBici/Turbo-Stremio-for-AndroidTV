package com.stremioturbo.unlocker;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    public static final String PREFS_NAME = "stremio_turbo_prefs";
    private static final String[] STREMIO_PACKAGES = new String[] {
            "com.stremio.one",
            "com.stremio.tv",
            "com.stremio.beta"
    };

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private SharedPreferences prefs;

    // Live UI refs
    private TextView tvStatusPill;
    private TextView tvCurrentValues;
    private TextView tvFeedback;
    private TextView tvCustomConns;
    private TextView tvCustomSoft;
    private TextView tvCustomHard;
    private TextView tvCustomCache;
    private Button btnGuardToggle;

    // Calibrated defaults for 1.7-2 GB RAM Android TVs (prevents OOM & router NAT saturation)
    private int customConns = 90;
    private int customSoftMBps = 12;
    private int customHardMBps = 60;
    private int customCacheGB = 2;

    private String activeLabel = "XGIMI / 2GB RAM Optimo";
    private int targetConns = 90;
    private long targetSoftBytes = 12L * 1048576L;
    private long targetHardBytes = 60L * 1048576L;
    private int targetMinPeers = 8;
    private int targetHandshakeMs = 12000;
    private int targetRequestMs = 3000;
    private long targetCacheBytes = 2L * 1073741824L;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        loadSavedPrefs();
        setContentView(buildRootView());
        refreshServerStatus();
    }

    @Override
    protected void onResume() {
        super.onResume();
        updateGuardButtonLabel();
        refreshServerStatus();
    }

    private void loadSavedPrefs() {
        // Migrate v1 aggressive defaults (250-400 conns) down to safe v2 defaults if upgraded
        int savedVer = prefs.getInt("prefsSchemaVersion", 1);
        if (savedVer < 2) {
            prefs.edit()
                    .putInt("prefsSchemaVersion", 2)
                    .putInt("customConns", 90)
                    .putInt("customSoftMBps", 12)
                    .putInt("customHardMBps", 60)
                    .putInt("customCacheGB", 2)
                    .putString("activeLabel", "XGIMI / 2GB RAM Optimo")
                    .putInt("targetConns", 90)
                    .putLong("targetSoftBytes", 12L * 1048576L)
                    .putLong("targetHardBytes", 60L * 1048576L)
                    .putInt("targetMinPeers", 8)
                    .putInt("targetHandshakeMs", 12000)
                    .putInt("targetRequestMs", 3000)
                    .putLong("targetCacheBytes", 2L * 1073741824L)
                    .apply();
        }

        customConns = prefs.getInt("customConns", 90);
        customSoftMBps = prefs.getInt("customSoftMBps", 12);
        customHardMBps = prefs.getInt("customHardMBps", 60);
        customCacheGB = prefs.getInt("customCacheGB", 2);

        activeLabel = prefs.getString("activeLabel", "XGIMI / 2GB RAM Optimo");
        targetConns = prefs.getInt("targetConns", 90);
        targetSoftBytes = prefs.getLong("targetSoftBytes", 12L * 1048576L);
        targetHardBytes = prefs.getLong("targetHardBytes", 60L * 1048576L);
        targetMinPeers = prefs.getInt("targetMinPeers", 8);
        targetHandshakeMs = prefs.getInt("targetHandshakeMs", 12000);
        targetRequestMs = prefs.getInt("targetRequestMs", 3000);
        targetCacheBytes = prefs.getLong("targetCacheBytes", 2L * 1073741824L);
    }

    private void saveTargetPrefs() {
        prefs.edit()
                .putInt("prefsSchemaVersion", 2)
                .putInt("customConns", customConns)
                .putInt("customSoftMBps", customSoftMBps)
                .putInt("customHardMBps", customHardMBps)
                .putInt("customCacheGB", customCacheGB)
                .putString("activeLabel", activeLabel)
                .putInt("targetConns", targetConns)
                .putLong("targetSoftBytes", targetSoftBytes)
                .putLong("targetHardBytes", targetHardBytes)
                .putInt("targetMinPeers", targetMinPeers)
                .putInt("targetHandshakeMs", targetHandshakeMs)
                .putInt("targetRequestMs", targetRequestMs)
                .putLong("targetCacheBytes", targetCacheBytes)
                .apply();
    }

    private View buildRootView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#0B0E14"));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(22);
        root.setPadding(pad, dp(18), pad, dp(22));

        // === HEADER ===
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout titleBox = new LinearLayout(this);
        titleBox.setOrientation(LinearLayout.VERTICAL);
        titleBox.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView tvTitle = new TextView(this);
        tvTitle.setText("⚡ Stremio Turbo v2.0 — Anti-Cuelgues");
        tvTitle.setTextColor(Color.WHITE);
        tvTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21);
        tvTitle.setTypeface(Typeface.DEFAULT_BOLD);
        titleBox.addView(tvTitle);

        TextView tvSub = new TextView(this);
        tvSub.setText("Calibrado para Android TV de 2 GB RAM + Guardian anti-reset (evita tope 2 MB/s y cuelgues de router)");
        tvSub.setTextColor(Color.parseColor("#8EA0BE"));
        tvSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        titleBox.addView(tvSub);

        header.addView(titleBox);

        tvStatusPill = new TextView(this);
        tvStatusPill.setText("Buscando Stremio...");
        tvStatusPill.setTextColor(Color.parseColor("#FFD166"));
        tvStatusPill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tvStatusPill.setTypeface(Typeface.DEFAULT_BOLD);
        tvStatusPill.setPadding(dp(12), dp(7), dp(12), dp(7));
        tvStatusPill.setBackground(makeRoundedBg("#192131", "#F39C12", dp(20), dp(1)));
        header.addView(tvStatusPill);

        Button btnRefresh = makeActionButton("↻", "#192131", "#263147", false);
        LinearLayout.LayoutParams refLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        refLp.leftMargin = dp(8);
        btnRefresh.setLayoutParams(refLp);
        btnRefresh.setOnClickListener(v -> refreshServerStatus());
        header.addView(btnRefresh);

        root.addView(header);

        // Feedback banner
        tvFeedback = new TextView(this);
        tvFeedback.setVisibility(View.GONE);
        tvFeedback.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tvFeedback.setPadding(dp(12), dp(8), dp(12), dp(8));
        LinearLayout.LayoutParams fbLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        fbLp.topMargin = dp(10);
        tvFeedback.setLayoutParams(fbLp);
        root.addView(tvFeedback);

        // === TWO-COLUMN MAIN AREA ===
        LinearLayout columns = new LinearLayout(this);
        columns.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams colLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        colLp.topMargin = dp(14);
        columns.setLayoutParams(colLp);

        // LEFT COLUMN: Calibrated Presets + Launch with Watchdog
        LinearLayout leftCol = new LinearLayout(this);
        leftCol.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams leftLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.15f);
        leftLp.rightMargin = dp(14);
        leftCol.setLayoutParams(leftLp);

        leftCol.addView(makeSectionHeader("1. Perfiles calibrados (sin colgar RAM ni router)"));

        Button btnXgimi = makePresetButton(
                "🛡 XGIMI / 2GB RAM Optimo (Recomendado)",
                "90 hilos  •  Soft 12 MB/s  •  Tope 60 MB/s  •  Timeouts rapidos",
                "#122B20", "#2ECC71"
        );
        btnXgimi.setOnClickListener(v -> selectAndApply(
                "XGIMI / 2GB RAM Optimo", 90, 12L * 1048576L, 60L * 1048576L, 8, 12000, 3000, customCacheGB * 1073741824L));
        leftCol.addView(btnXgimi);

        Button btnFast4k = makePresetButton(
                "⚡ 4K Rapido (Wi-Fi 5GHz fuerte)",
                "120 hilos  •  Soft 18 MB/s  •  Tope 80 MB/s  •  Sin saturar NAT",
                "#192131", "#00D2FF"
        );
        btnFast4k.setOnClickListener(v -> selectAndApply(
                "4K Rapido", 120, 18L * 1048576L, 80L * 1048576L, 10, 12000, 3000, customCacheGB * 1073741824L));
        leftCol.addView(btnFast4k);

        Button btnGentle = makePresetButton(
                "🌊 Suave / Router Sensible (Anti-cortes)",
                "65 hilos  •  Soft 8 MB/s  •  Tope 40 MB/s  •  Ultra estable",
                "#1B2033", "#6C5CE7"
        );
        btnGentle.setOnClickListener(v -> selectAndApply(
                "Suave / Anti-cortes", 65, 8L * 1048576L, 40L * 1048576L, 6, 15000, 3500, customCacheGB * 1073741824L));
        leftCol.addView(btnGentle);

        Button btnRestore = makePresetButton(
                "↩ Restaurar Default Stremio",
                "55 hilos  •  Soft 2.5 MB/s  •  Tope 3.5 MB/s (Original)",
                "#131823", "#263147"
        );
        btnRestore.setOnClickListener(v -> selectAndApply(
                "Default Original", 55, 2621440L, 3670016L, 5, 20000, 4000, 2L * 1073741824L));
        leftCol.addView(btnRestore);

        Button btnLaunchAndGuard = makeActionButton(
                "▶ Abrir Stremio con Guardian Anti-Reset",
                "#168049", "#2ECC71", true
        );
        LinearLayout.LayoutParams launchLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        launchLp.topMargin = dp(8);
        btnLaunchAndGuard.setLayoutParams(launchLp);
        btnLaunchAndGuard.setOnClickListener(v -> launchStremioWithGuard());
        leftCol.addView(btnLaunchAndGuard);

        btnGuardToggle = makeActionButton("Guardian: Apagado", "#192131", "#263147", false);
        LinearLayout.LayoutParams guardLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        guardLp.topMargin = dp(8);
        btnGuardToggle.setLayoutParams(guardLp);
        btnGuardToggle.setOnClickListener(v -> toggleGuardService());
        updateGuardButtonLabel();
        leftCol.addView(btnGuardToggle);

        columns.addView(leftCol);

        // RIGHT COLUMN: Live telemetry (RAM + Stremio speed + current values) + Manual Tuning
        LinearLayout rightCol = new LinearLayout(this);
        rightCol.setOrientation(LinearLayout.VERTICAL);
        rightCol.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.85f));

        rightCol.addView(makeSectionHeader("2. Estado en vivo del proyector y Stremio"));

        LinearLayout statusCard = new LinearLayout(this);
        statusCard.setOrientation(LinearLayout.VERTICAL);
        statusCard.setPadding(dp(14), dp(12), dp(14), dp(12));
        statusCard.setBackground(makeRoundedBg("#131823", "#263147", dp(12), dp(1)));
        tvCurrentValues = new TextView(this);
        tvCurrentValues.setText("Consultando 127.0.0.1:11470...");
        tvCurrentValues.setTextColor(Color.parseColor("#E8EEF8"));
        tvCurrentValues.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tvCurrentValues.setLineSpacing(dp(3), 1f);
        statusCard.addView(tvCurrentValues);
        rightCol.addView(statusCard);

        TextView manualTitle = makeSectionHeader("3. Ajuste manual fino");
        LinearLayout.LayoutParams mtLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mtLp.topMargin = dp(12);
        manualTitle.setLayoutParams(mtLp);
        rightCol.addView(manualTitle);

        LinearLayout manualCard = new LinearLayout(this);
        manualCard.setOrientation(LinearLayout.VERTICAL);
        manualCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        manualCard.setBackground(makeRoundedBg("#131823", "#263147", dp(12), dp(1)));

        tvCustomConns = new TextView(this);
        manualCard.addView(makeStepperRow("Conexiones", tvCustomConns,
                () -> { customConns = Math.max(40, customConns - 15); updateCustomLabels(); },
                () -> { customConns = Math.min(200, customConns + 15); updateCustomLabels(); }));

        tvCustomSoft = new TextView(this);
        manualCard.addView(makeStepperRow("Soft Limit", tvCustomSoft,
                () -> { customSoftMBps = Math.max(4, customSoftMBps - 4); updateCustomLabels(); },
                () -> { customSoftMBps = Math.min(40, customSoftMBps + 4); updateCustomLabels(); }));

        tvCustomHard = new TextView(this);
        manualCard.addView(makeStepperRow("Tope Hard", tvCustomHard,
                () -> { customHardMBps = Math.max(10, customHardMBps - 10); updateCustomLabels(); },
                () -> { customHardMBps = Math.min(120, customHardMBps + 10); updateCustomLabels(); }));

        tvCustomCache = new TextView(this);
        manualCard.addView(makeStepperRow("Cache disco", tvCustomCache,
                () -> { customCacheGB = prevCacheStep(customCacheGB); updateCustomLabels(); },
                () -> { customCacheGB = nextCacheStep(customCacheGB); updateCustomLabels(); }));

        updateCustomLabels();

        Button btnApplyManual = makeActionButton("Aplicar Ajuste Manual", "#4F46E5", "#6C5CE7", false);
        LinearLayout.LayoutParams amLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        amLp.topMargin = dp(8);
        btnApplyManual.setLayoutParams(amLp);
        btnApplyManual.setOnClickListener(v -> selectAndApply(
                "Manual (" + customConns + "h / " + customSoftMBps + "-" + customHardMBps + " MB/s)",
                customConns,
                customSoftMBps * 1048576L,
                customHardMBps * 1048576L,
                8, 12000, 3000,
                customCacheGB * 1073741824L
        ));
        manualCard.addView(btnApplyManual);

        rightCol.addView(manualCard);

        columns.addView(rightCol);
        root.addView(columns);

        scroll.addView(root);
        btnXgimi.requestFocus();
        return scroll;
    }

    private String getRamSummary() {
        try {
            ActivityManager am = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                long availMB = mi.availMem / 1048576L;
                long totalMB = mi.totalMem / 1048576L;
                return availMB + " MB libres de " + totalMB + " MB" + (mi.lowMemory ? " (BAJA!)" : "");
            }
        } catch (Exception ignored) {}
        return "--";
    }

    private void updateGuardButtonLabel() {
        if (btnGuardToggle == null) return;
        if (TurboGuardService.isRunning) {
            btnGuardToggle.setText("🛡 Guardian ACTIVO (reaplicado " + TurboGuardService.reapplyCount + "x) — Tocar para detener");
            btnGuardToggle.setBackground(makeFocusableBg("#122B20", "#2ECC71", dp(10)));
        } else {
            btnGuardToggle.setText("🛡 Activar Guardian en segundo plano");
            btnGuardToggle.setBackground(makeFocusableBg("#192131", "#263147", dp(10)));
        }
    }

    private void startGuardService() {
        Intent svc = new Intent(this, TurboGuardService.class);
        svc.setAction(TurboGuardService.ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }
        mainHandler.postDelayed(this::updateGuardButtonLabel, 400);
    }

    private void stopGuardService() {
        Intent svc = new Intent(this, TurboGuardService.class);
        svc.setAction(TurboGuardService.ACTION_STOP);
        startService(svc);
        mainHandler.postDelayed(this::updateGuardButtonLabel, 400);
    }

    private void toggleGuardService() {
        if (TurboGuardService.isRunning) {
            stopGuardService();
            showFeedback(false, "Guardian detenido.");
        } else {
            startGuardService();
            showFeedback(true, "Guardian activado: evita que Stremio vuelva al limite de 2.5 MB/s.");
        }
    }

    private int nextCacheStep(int cur) {
        if (cur < 2) return 2;
        if (cur < 5) return 5;
        return 5;
    }

    private int prevCacheStep(int cur) {
        if (cur > 2) return 2;
        return 0;
    }

    private void updateCustomLabels() {
        tvCustomConns.setText(String.valueOf(customConns));
        tvCustomSoft.setText(customSoftMBps + " MB/s");
        tvCustomHard.setText(customHardMBps + " MB/s");
        tvCustomCache.setText(customCacheGB == 0 ? "0 GB" : customCacheGB + " GB");
    }

    private LinearLayout makeStepperRow(String label, TextView valueView, Runnable onMinus, Runnable onPlus) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(6);
        row.setLayoutParams(lp);

        TextView tvLbl = new TextView(this);
        tvLbl.setText(label);
        tvLbl.setTextColor(Color.parseColor("#8EA0BE"));
        tvLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tvLbl.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        row.addView(tvLbl);

        Button btnMinus = makeSmallStepperBtn("−");
        btnMinus.setOnClickListener(v -> onMinus.run());
        row.addView(btnMinus);

        valueView.setTextColor(Color.WHITE);
        valueView.setTypeface(Typeface.DEFAULT_BOLD);
        valueView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        valueView.setGravity(Gravity.CENTER);
        valueView.setMinWidth(dp(66));
        row.addView(valueView);

        Button btnPlus = makeSmallStepperBtn("+");
        btnPlus.setOnClickListener(v -> onPlus.run());
        row.addView(btnPlus);

        return row;
    }

    private Button makeSmallStepperBtn(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextColor(Color.WHITE);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setFocusable(true);
        b.setAllCaps(false);
        b.setPadding(dp(10), dp(2), dp(10), dp(2));
        b.setMinimumWidth(dp(38));
        b.setMinimumHeight(dp(32));
        b.setBackground(makeFocusableBg("#192131", "#263147", dp(8)));
        return b;
    }

    private TextView makeSectionHeader(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(Color.parseColor("#00D2FF"));
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(6);
        tv.setLayoutParams(lp);
        return tv;
    }

    private Button makePresetButton(String title, String subtitle, String bgHex, String borderHex) {
        Button b = new Button(this);
        b.setText(title + "\n" + subtitle);
        b.setAllCaps(false);
        b.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        b.setTextColor(Color.WHITE);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        b.setLineSpacing(dp(2), 1f);
        b.setPadding(dp(14), dp(10), dp(14), dp(10));
        b.setFocusable(true);
        b.setBackground(makeFocusableBg(bgHex, borderHex, dp(10)));

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);
        b.setLayoutParams(lp);
        return b;
    }

    private Button makeActionButton(String text, String bgHex, String borderHex, boolean boldLarge) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, boldLarge ? 13 : 12);
        b.setPadding(dp(14), dp(10), dp(14), dp(10));
        b.setFocusable(true);
        b.setBackground(makeFocusableBg(bgHex, borderHex, dp(10)));
        return b;
    }

    private StateListDrawable makeFocusableBg(String normalBgHex, String normalBorderHex, int radiusPx) {
        GradientDrawable focused = makeRoundedBg("#24324D", "#00D2FF", radiusPx, dp(3));
        GradientDrawable pressed = makeRoundedBg("#2F4166", "#FFFFFF", radiusPx, dp(3));
        GradientDrawable normal = makeRoundedBg(normalBgHex, normalBorderHex, radiusPx, dp(1));

        StateListDrawable sld = new StateListDrawable();
        sld.addState(new int[] { android.R.attr.state_pressed }, pressed);
        sld.addState(new int[] { android.R.attr.state_focused }, focused);
        sld.addState(new int[] {}, normal);
        return sld;
    }

    private GradientDrawable makeRoundedBg(String fillHex, String strokeHex, int radiusPx, int strokeWidthPx) {
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(Color.parseColor(fillHex));
        gd.setCornerRadius(radiusPx);
        gd.setStroke(strokeWidthPx, Color.parseColor(strokeHex));
        return gd;
    }

    private void showFeedback(boolean ok, String text) {
        tvFeedback.setVisibility(View.VISIBLE);
        tvFeedback.setText(text);
        if (ok) {
            tvFeedback.setTextColor(Color.parseColor("#8FF0B7"));
            tvFeedback.setBackground(makeRoundedBg("#122B20", "#2ECC71", dp(10), dp(1)));
        } else {
            tvFeedback.setTextColor(Color.parseColor("#FFD166"));
            tvFeedback.setBackground(makeRoundedBg("#2B2212", "#F39C12", dp(10), dp(1)));
        }
    }

    private void refreshServerStatus() {
        executor.execute(() -> {
            String ram = getRamSummary();
            try {
                StremioApiClient.SettingsSnapshot snap =
                        StremioApiClient.fetchSettings(StremioApiClient.DEFAULT_BASE_URL);
                StremioApiClient.LiveStats live =
                        StremioApiClient.fetchLiveStats(StremioApiClient.DEFAULT_BASE_URL);
                mainHandler.post(() -> renderSnapshot(snap, live, ram));
            } catch (Exception e) {
                mainHandler.post(() -> {
                    tvStatusPill.setText("🟡 Stremio cerrado");
                    tvStatusPill.setTextColor(Color.parseColor("#FFD166"));
                    tvStatusPill.setBackground(makeRoundedBg("#2B2212", "#F39C12", dp(20), dp(1)));
                    tvCurrentValues.setText(
                            "• RAM dispositivo: " + ram + "\n" +
                            "• Perfil listo: " + activeLabel + " (" + targetConns + " hilos)\n\n" +
                            "Stremio no esta corriendo en 127.0.0.1:11470.\n" +
                            "Toca el boton verde 'Abrir Stremio con Guardian Anti-Reset' para iniciar y mantener el perfil aplicado."
                    );
                });
            }
        });
    }

    private void renderSnapshot(StremioApiClient.SettingsSnapshot snap, StremioApiClient.LiveStats live, String ram) {
        String ver = (snap.serverVersion != null && !snap.serverVersion.isEmpty())
                ? " v" + snap.serverVersion : "";
        tvStatusPill.setText("🟢 Stremio activo" + ver);
        tvStatusPill.setTextColor(Color.parseColor("#8FF0B7"));
        tvStatusPill.setBackground(makeRoundedBg("#122B20", "#2ECC71", dp(20), dp(1)));

        StringBuilder sb = new StringBuilder();
        sb.append("• RAM dispositivo: ").append(ram).append("\n");
        sb.append("• Conexiones max: ").append(snap.btMaxConnections).append("\n");
        sb.append("• Soft Limit: ").append(snap.softLimitMBpsStr()).append("\n");
        sb.append("• Hard Limit: ").append(snap.hardLimitMBpsStr()).append("\n");
        sb.append("• Timeouts: ").append(snap.btHandshakeTimeout).append("ms / ").append(snap.btRequestTimeout).append("ms\n");
        sb.append("• Cache disco: ").append(snap.cacheSizeGBStr());
        if (live != null && live.activeTorrents > 0) {
            sb.append(String.format("\n• Descarga ahora: %.2f MB/s (%d peers)", live.downloadMBps, live.connectedPeers));
        }
        tvCurrentValues.setText(sb.toString());
    }

    private void selectAndApply(
            String label,
            int conns,
            long softBytes,
            long hardBytes,
            int minPeers,
            int handshakeMs,
            int requestMs,
            long cacheBytes
    ) {
        activeLabel = label;
        targetConns = conns;
        targetSoftBytes = softBytes;
        targetHardBytes = hardBytes;
        targetMinPeers = minPeers;
        targetHandshakeMs = handshakeMs;
        targetRequestMs = requestMs;
        targetCacheBytes = cacheBytes;
        saveTargetPrefs();

        showFeedback(true, "Aplicando '" + label + "'...");

        executor.execute(() -> {
            String ram = getRamSummary();
            try {
                StremioApiClient.SettingsSnapshot verified = StremioApiClient.applySettings(
                        StremioApiClient.DEFAULT_BASE_URL,
                        conns, softBytes, hardBytes, minPeers, handshakeMs, requestMs, cacheBytes
                );
                StremioApiClient.LiveStats live =
                        StremioApiClient.fetchLiveStats(StremioApiClient.DEFAULT_BASE_URL);
                mainHandler.post(() -> {
                    renderSnapshot(verified, live, ram);
                    showFeedback(true,
                            "✓ Aplicado '" + label + "': " + verified.btMaxConnections
                                    + " hilos • Soft " + verified.softLimitMBpsStr()
                                    + " • Hard " + verified.hardLimitMBpsStr());
                });
            } catch (Exception e) {
                mainHandler.post(() -> showFeedback(false,
                        "Perfil '" + label + "' guardado. Toca 'Abrir Stremio con Guardian Anti-Reset' para aplicarlo apenas inicie Stremio."));
            }
        });
    }

    private Intent findStremioLaunchIntent() {
        for (String pkg : STREMIO_PACKAGES) {
            Intent leanback = getPackageManager().getLeanbackLaunchIntentForPackage(pkg);
            if (leanback != null) return leanback;
            Intent normal = getPackageManager().getLaunchIntentForPackage(pkg);
            if (normal != null) return normal;
        }
        return null;
    }

    private void launchStremioWithGuard() {
        Intent launchIntent = findStremioLaunchIntent();
        if (launchIntent == null) {
            showFeedback(false, "No se encontro Stremio instalado (com.stremio.one).");
            return;
        }

        // Start lightweight anti-reset watchdog BEFORE launching Stremio so it catches
        // both startup AND any delayed profile overwrite by Stremio's UI!
        startGuardService();

        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Toast.makeText(this, "Abriendo Stremio con Guardian ('" + activeLabel + "')...", Toast.LENGTH_SHORT).show();
        startActivity(launchIntent);
    }

    private int dp(int val) {
        return Math.round(val * getResources().getDisplayMetrics().density);
    }
}
