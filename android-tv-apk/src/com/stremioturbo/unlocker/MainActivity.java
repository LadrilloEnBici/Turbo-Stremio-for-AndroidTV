package com.stremioturbo.unlocker;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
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
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends Activity {

    private static final String PREFS_NAME = "stremio_turbo_prefs";
    private static final String[] STREMIO_PACKAGES = new String[] {
            "com.stremio.one",
            "com.stremio.tv",
            "com.stremio.beta"
    };

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean autoApplyRunning = new AtomicBoolean(false);

    private SharedPreferences prefs;

    // Live UI refs
    private TextView tvStatusPill;
    private TextView tvCurrentValues;
    private TextView tvFeedback;
    private TextView tvCustomConns;
    private TextView tvCustomHard;
    private TextView tvCustomCache;

    // Editable custom values (persisted in SharedPreferences)
    private int customConns = 250;
    private int customHardMBps = 100;
    private int customCacheGB = 2;

    // Last selected profile for "Abrir Stremio y Aplicar"
    private String activeLabel = "Sin Limite (Fibra 500+ Mbps)";
    private int targetConns = 250;
    private long targetSoftBytes = 50L * 1048576L;
    private long targetHardBytes = 100L * 1048576L;
    private int targetMinPeers = 15;
    private int targetHandshakeMs = 20000;
    private int targetRequestMs = 4000;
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
        refreshServerStatus();
    }

    private void loadSavedPrefs() {
        customConns = prefs.getInt("customConns", 250);
        customHardMBps = prefs.getInt("customHardMBps", 100);
        customCacheGB = prefs.getInt("customCacheGB", 2);

        activeLabel = prefs.getString("activeLabel", "Sin Limite (Fibra 500+ Mbps)");
        targetConns = prefs.getInt("targetConns", 250);
        targetSoftBytes = prefs.getLong("targetSoftBytes", 50L * 1048576L);
        targetHardBytes = prefs.getLong("targetHardBytes", 100L * 1048576L);
        targetMinPeers = prefs.getInt("targetMinPeers", 15);
        targetHandshakeMs = prefs.getInt("targetHandshakeMs", 20000);
        targetRequestMs = prefs.getInt("targetRequestMs", 4000);
        targetCacheBytes = prefs.getLong("targetCacheBytes", 2L * 1073741824L);
    }

    private void saveTargetPrefs() {
        prefs.edit()
                .putInt("customConns", customConns)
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
        int pad = dp(24);
        root.setPadding(pad, dp(20), pad, dp(24));

        // === HEADER ===
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout titleBox = new LinearLayout(this);
        titleBox.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titleBox.setLayoutParams(titleLp);

        TextView tvTitle = new TextView(this);
        tvTitle.setText("⚡ Stremio Turbo — Destrabador P2P");
        tvTitle.setTextColor(Color.WHITE);
        tvTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        tvTitle.setTypeface(Typeface.DEFAULT_BOLD);
        titleBox.addView(tvTitle);

        TextView tvSub = new TextView(this);
        tvSub.setText("Quita el limite de velocidad y conexiones del motor de torrents de Stremio (sin root)");
        tvSub.setTextColor(Color.parseColor("#8EA0BE"));
        tvSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        titleBox.addView(tvSub);

        header.addView(titleBox);

        tvStatusPill = new TextView(this);
        tvStatusPill.setText("Buscando Stremio...");
        tvStatusPill.setTextColor(Color.parseColor("#FFD166"));
        tvStatusPill.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        tvStatusPill.setTypeface(Typeface.DEFAULT_BOLD);
        tvStatusPill.setPadding(dp(14), dp(8), dp(14), dp(8));
        tvStatusPill.setBackground(makeRoundedBg("#192131", "#F39C12", dp(20), dp(1)));
        header.addView(tvStatusPill);

        Button btnRefresh = makeActionButton("↻ Refrescar", "#192131", "#263147", false);
        LinearLayout.LayoutParams refLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        refLp.leftMargin = dp(10);
        btnRefresh.setLayoutParams(refLp);
        btnRefresh.setOnClickListener(v -> refreshServerStatus());
        header.addView(btnRefresh);

        root.addView(header);

        // Feedback banner
        tvFeedback = new TextView(this);
        tvFeedback.setVisibility(View.GONE);
        tvFeedback.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tvFeedback.setPadding(dp(14), dp(10), dp(14), dp(10));
        LinearLayout.LayoutParams fbLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        fbLp.topMargin = dp(12);
        tvFeedback.setLayoutParams(fbLp);
        root.addView(tvFeedback);

        // === TWO-COLUMN MAIN AREA (TV friendly) ===
        LinearLayout columns = new LinearLayout(this);
        columns.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams colLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        colLp.topMargin = dp(16);
        columns.setLayoutParams(colLp);

        // LEFT COLUMN: Presets 1-clic + Launch Stremio
        LinearLayout leftCol = new LinearLayout(this);
        leftCol.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams leftLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.15f);
        leftLp.rightMargin = dp(14);
        leftCol.setLayoutParams(leftLp);

        leftCol.addView(makeSectionHeader("1. Perfiles de velocidad (1 clic con control remoto)"));

        Button btnTurboTv = makePresetButton(
                "⚡ Turbo TV (Recomendado Wi-Fi)",
                "180 conexiones  •  Soft 25 MB/s  •  Tope 60 MB/s (480 Mbps)",
                "#192131", "#00D2FF"
        );
        btnTurboTv.setOnClickListener(v -> selectAndApply(
                "Turbo TV (Wi-Fi)", 180, 25L * 1048576L, 60L * 1048576L, 12, 20000, 4000, customCacheGB * 1073741824L));
        leftCol.addView(btnTurboTv);

        Button btnNoLimit = makePresetButton(
                "🚀 Sin Limite (Fibra 500–1000 Mbps)",
                "250 conexiones  •  Soft 50 MB/s  •  Tope 100 MB/s (800 Mbps)",
                "#1E1B3A", "#6C5CE7"
        );
        btnNoLimit.setOnClickListener(v -> selectAndApply(
                "Sin Limite (Fibra)", 250, 50L * 1048576L, 100L * 1048576L, 15, 20000, 4000, customCacheGB * 1073741824L));
        leftCol.addView(btnNoLimit);

        Button btnExtreme = makePresetButton(
                "🔥 Extremo (Maximo Absoluto)",
                "400 conexiones  •  Soft 100 MB/s  •  Tope 200 MB/s (1.6 Gbps)",
                "#2B1825", "#FF5C72"
        );
        btnExtreme.setOnClickListener(v -> selectAndApply(
                "Extremo", 400, 100L * 1048576L, 200L * 1048576L, 20, 25000, 5000, customCacheGB * 1073741824L));
        leftCol.addView(btnExtreme);

        Button btnOriginal = makePresetButton(
                "↩ Restaurar Ultra Fast Original",
                "200 conexiones  •  Soft 4 MB/s  •  Tope 37.5 MB/s (Seguro)",
                "#131823", "#263147"
        );
        btnOriginal.setOnClickListener(v -> selectAndApply(
                "Ultra Fast Original", 200, 4L * 1048576L, 39321600L, 10, 20000, 4000, 2L * 1073741824L));
        leftCol.addView(btnOriginal);

        Button btnLaunchAndUnlock = makeActionButton(
                "▶ Abrir Stremio y Destrabar Automaticamente",
                "#168049", "#2ECC71", true
        );
        LinearLayout.LayoutParams launchLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        launchLp.topMargin = dp(12);
        btnLaunchAndUnlock.setLayoutParams(launchLp);
        btnLaunchAndUnlock.setOnClickListener(v -> launchStremioAndAutoApply());
        leftCol.addView(btnLaunchAndUnlock);

        columns.addView(leftCol);

        // RIGHT COLUMN: Live status card + Manual Tuning
        LinearLayout rightCol = new LinearLayout(this);
        rightCol.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams rightLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.85f);
        rightCol.setLayoutParams(rightLp);

        rightCol.addView(makeSectionHeader("2. Valores actuales en Stremio"));

        LinearLayout statusCard = new LinearLayout(this);
        statusCard.setOrientation(LinearLayout.VERTICAL);
        statusCard.setPadding(dp(16), dp(14), dp(16), dp(14));
        statusCard.setBackground(makeRoundedBg("#131823", "#263147", dp(12), dp(1)));
        tvCurrentValues = new TextView(this);
        tvCurrentValues.setText("Consultando 127.0.0.1:11470...");
        tvCurrentValues.setTextColor(Color.parseColor("#E8EEF8"));
        tvCurrentValues.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tvCurrentValues.setLineSpacing(dp(4), 1f);
        statusCard.addView(tvCurrentValues);
        rightCol.addView(statusCard);

        TextView manualTitle = makeSectionHeader("3. Ajuste manual fino");
        LinearLayout.LayoutParams mtLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mtLp.topMargin = dp(14);
        manualTitle.setLayoutParams(mtLp);
        rightCol.addView(manualTitle);

        LinearLayout manualCard = new LinearLayout(this);
        manualCard.setOrientation(LinearLayout.VERTICAL);
        manualCard.setPadding(dp(14), dp(12), dp(14), dp(12));
        manualCard.setBackground(makeRoundedBg("#131823", "#263147", dp(12), dp(1)));

        tvCustomConns = new TextView(this);
        manualCard.addView(makeStepperRow("Conexiones", tvCustomConns,
                () -> { customConns = Math.max(50, customConns - 25); updateCustomLabels(); },
                () -> { customConns = Math.min(600, customConns + 25); updateCustomLabels(); }));

        tvCustomHard = new TextView(this);
        manualCard.addView(makeStepperRow("Tope MB/s", tvCustomHard,
                () -> { customHardMBps = Math.max(20, customHardMBps - 20); updateCustomLabels(); },
                () -> { customHardMBps = Math.min(300, customHardMBps + 20); updateCustomLabels(); }));

        tvCustomCache = new TextView(this);
        manualCard.addView(makeStepperRow("Cache disco", tvCustomCache,
                () -> { customCacheGB = prevCacheStep(customCacheGB); updateCustomLabels(); },
                () -> { customCacheGB = nextCacheStep(customCacheGB); updateCustomLabels(); }));

        updateCustomLabels();

        Button btnApplyManual = makeActionButton("Aplicar Ajuste Manual", "#4F46E5", "#6C5CE7", false);
        LinearLayout.LayoutParams amLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        amLp.topMargin = dp(10);
        btnApplyManual.setLayoutParams(amLp);
        btnApplyManual.setOnClickListener(v -> {
            long hardBytes = customHardMBps * 1048576L;
            long softBytes = Math.max(10L * 1048576L, hardBytes / 2L);
            long cacheBytes = customCacheGB * 1073741824L;
            selectAndApply(
                    "Personalizado (" + customConns + " hilos / " + customHardMBps + " MB/s)",
                    customConns, softBytes, hardBytes, 15, 20000, 4000, cacheBytes
            );
        });
        manualCard.addView(btnApplyManual);

        rightCol.addView(manualCard);

        TextView tvTip = new TextView(this);
        tvTip.setText("Tip: si Stremio estaba cerrado, usa el boton verde 'Abrir Stremio y Destrabar Automaticamente' — aplica los limites apenas arranca el motor interno.");
        tvTip.setTextColor(Color.parseColor("#8EA0BE"));
        tvTip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        LinearLayout.LayoutParams tipLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tipLp.topMargin = dp(10);
        tvTip.setLayoutParams(tipLp);
        rightCol.addView(tvTip);

        columns.addView(rightCol);
        root.addView(columns);

        scroll.addView(root);

        // Give initial D-pad focus to the recommended button
        btnNoLimit.requestFocus();
        return scroll;
    }

    private int nextCacheStep(int cur) {
        if (cur < 2) return 2;
        if (cur < 5) return 5;
        if (cur < 10) return 10;
        return 10;
    }

    private int prevCacheStep(int cur) {
        if (cur > 5) return 5;
        if (cur > 2) return 2;
        return 0;
    }

    private void updateCustomLabels() {
        tvCustomConns.setText(String.valueOf(customConns));
        tvCustomHard.setText(customHardMBps + " MB/s");
        tvCustomCache.setText(customCacheGB == 0 ? "0 GB" : customCacheGB + " GB");
    }

    private LinearLayout makeStepperRow(String label, TextView valueView, Runnable onMinus, Runnable onPlus) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);
        row.setLayoutParams(lp);

        TextView tvLbl = new TextView(this);
        tvLbl.setText(label);
        tvLbl.setTextColor(Color.parseColor("#8EA0BE"));
        tvLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tvLbl.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        row.addView(tvLbl);

        Button btnMinus = makeSmallStepperBtn("−");
        btnMinus.setOnClickListener(v -> onMinus.run());
        row.addView(btnMinus);

        valueView.setTextColor(Color.WHITE);
        valueView.setTypeface(Typeface.DEFAULT_BOLD);
        valueView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        valueView.setGravity(Gravity.CENTER);
        valueView.setMinWidth(dp(74));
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
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setFocusable(true);
        b.setAllCaps(false);
        b.setPadding(dp(12), dp(4), dp(12), dp(4));
        b.setMinimumWidth(dp(42));
        b.setMinimumHeight(dp(36));
        b.setBackground(makeFocusableBg("#192131", "#263147", dp(8)));
        return b;
    }

    private TextView makeSectionHeader(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(Color.parseColor("#00D2FF"));
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);
        tv.setLayoutParams(lp);
        return tv;
    }

    private Button makePresetButton(String title, String subtitle, String bgHex, String borderHex) {
        Button b = new Button(this);
        b.setText(title + "\n" + subtitle);
        b.setAllCaps(false);
        b.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        b.setTextColor(Color.WHITE);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        b.setLineSpacing(dp(3), 1f);
        b.setPadding(dp(16), dp(12), dp(16), dp(12));
        b.setFocusable(true);
        b.setBackground(makeFocusableBg(bgHex, borderHex, dp(12)));

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(10);
        b.setLayoutParams(lp);
        return b;
    }

    private Button makeActionButton(String text, String bgHex, String borderHex, boolean boldLarge) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, boldLarge ? 14 : 13);
        b.setPadding(dp(16), dp(11), dp(16), dp(11));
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
            try {
                StremioApiClient.SettingsSnapshot snap =
                        StremioApiClient.fetchSettings(StremioApiClient.DEFAULT_BASE_URL);
                mainHandler.post(() -> renderSnapshot(snap));
            } catch (Exception e) {
                mainHandler.post(() -> {
                    tvStatusPill.setText("🟡 Stremio cerrado");
                    tvStatusPill.setTextColor(Color.parseColor("#FFD166"));
                    tvStatusPill.setBackground(makeRoundedBg("#2B2212", "#F39C12", dp(20), dp(1)));
                    tvCurrentValues.setText(
                            "No se detecto el servidor interno de Stremio en 127.0.0.1:11470.\n\n" +
                            "Perfil guardado listo para aplicar:\n• " + activeLabel +
                            "\n\nToca el boton verde 'Abrir Stremio y Destrabar Automaticamente' para abrir Stremio y aplicar los limites sin tope apenas inicie."
                    );
                });
            }
        });
    }

    private void renderSnapshot(StremioApiClient.SettingsSnapshot snap) {
        String ver = (snap.serverVersion != null && !snap.serverVersion.isEmpty())
                ? " v" + snap.serverVersion : "";
        tvStatusPill.setText("🟢 Stremio activo" + ver);
        tvStatusPill.setTextColor(Color.parseColor("#8FF0B7"));
        tvStatusPill.setBackground(makeRoundedBg("#122B20", "#2ECC71", dp(20), dp(1)));

        String info =
                "• Conexiones max (btMaxConnections):  " + snap.btMaxConnections + "\n" +
                "• Limite suave (Soft Limit):  " + snap.softLimitMBpsStr() + "\n" +
                "• Limite duro (Hard Limit):  " + snap.hardLimitMBpsStr() + "\n" +
                "• Peers estables minimos:  " + snap.btMinPeersForStable + "\n" +
                "• Cache en disco:  " + snap.cacheSizeGBStr();
        tvCurrentValues.setText(info);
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

        showFeedback(true, "Aplicando '" + label + "' en Stremio...");

        executor.execute(() -> {
            try {
                StremioApiClient.SettingsSnapshot verified = StremioApiClient.applySettings(
                        StremioApiClient.DEFAULT_BASE_URL,
                        conns, softBytes, hardBytes, minPeers, handshakeMs, requestMs, cacheBytes
                );
                mainHandler.post(() -> {
                    renderSnapshot(verified);
                    showFeedback(true,
                            "✓ Perfil '" + label + "' aplicado y verificado (" +
                            verified.btMaxConnections + " conexiones, tope " + verified.hardLimitMBpsStr() + ").");
                    Toast.makeText(MainActivity.this,
                            "⚡ Stremio destrabado: " + verified.btMaxConnections + " hilos / " + verified.hardLimitMBpsStr(),
                            Toast.LENGTH_LONG).show();
                });
            } catch (Exception e) {
                mainHandler.post(() -> showFeedback(false,
                        "Perfil '" + label + "' guardado. Stremio no estaba abierto en este momento: toca 'Abrir Stremio y Destrabar Automaticamente' para aplicarlo apenas inicie."));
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

    private void launchStremioAndAutoApply() {
        Intent launchIntent = findStremioLaunchIntent();
        if (launchIntent == null) {
            showFeedback(false, "No se encontro Stremio instalado (com.stremio.one). Instalalo primero en el TV.");
            return;
        }

        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Toast.makeText(this, "Abriendo Stremio y aplicando '" + activeLabel + "'...", Toast.LENGTH_SHORT).show();
        startActivity(launchIntent);

        if (!autoApplyRunning.compareAndSet(false, true)) {
            return;
        }

        executor.execute(() -> {
            try {
                // Poll up to 45 seconds while Stremio boots its internal Node.js streaming server
                for (int attempt = 0; attempt < 36; attempt++) {
                    try {
                        StremioApiClient.SettingsSnapshot verified = StremioApiClient.applySettings(
                                StremioApiClient.DEFAULT_BASE_URL,
                                targetConns,
                                targetSoftBytes,
                                targetHardBytes,
                                targetMinPeers,
                                targetHandshakeMs,
                                targetRequestMs,
                                targetCacheBytes
                        );
                        mainHandler.post(() -> {
                            renderSnapshot(verified);
                            Toast.makeText(
                                    getApplicationContext(),
                                    "⚡ Stremio Turbo activo: " + verified.btMaxConnections + " hilos • " + verified.hardLimitMBpsStr(),
                                    Toast.LENGTH_LONG
                            ).show();
                        });
                        return;
                    } catch (Exception ignored) {
                        Thread.sleep(1250);
                    }
                }
                mainHandler.post(() -> Toast.makeText(
                        getApplicationContext(),
                        "Stremio tardo en iniciar el servidor local. Volve a Stremio Turbo y toca Aplicar.",
                        Toast.LENGTH_LONG
                ).show());
            } catch (InterruptedException ignored) {
            } finally {
                autoApplyRunning.set(false);
            }
        });
    }

    private int dp(int val) {
        return Math.round(val * getResources().getDisplayMetrics().density);
    }
}
