/**
 * ResusSim Monitor - Philips IntelliVue MP70 Live Patient Monitor Controller.
 * Left-aligned 5-waveform sweep display (ECG, SpO2, ABP, Resp, EtCO2),
 * right-aligned large color-coded vitals, MAP-coupled Pleth with Low Pleth alarm,
 * bottom-left NBP cuff BP + large square trigger button with mechanical pump sound,
 * and touch-screen friendly Alarm Limits modal (big tiles, hold-to-repeat steppers,
 * chunky touch sliders, and built-in on-screen numpad).
 */

(function () {
  "use strict";

  const App = window.ResusApp;
  const audio = new window.MonitorAudioEngine();

  let sessionId = App.getSavedSessionId();
  let client = null;
  let currentState = null;
  let fontScale = 1;
  let showRhythmName = false;
  let toastTimer = null;

  // Touch Alarm Modal State
  let selectedAlarmParam = "hr";
  let localAlarms = null;
  let alarmSyncTimer = null;
  let pendingAlarmSync = false;
  let numpadTarget = null; // { key, bound: "low" | "high", allowDot, max }
  let numpadBuffer = "";

  // NBP Cuff Measurement State
  let nbpMeasuring = false;
  let nbpTimerId = null;
  let lastSeenNbpTriggerId = 0;

  // DOM Elements
  const connPill = document.getElementById("connPill");
  const connText = document.getElementById("connText");
  const mp70DateTime = document.getElementById("mp70DateTime");
  const mp70PatientTag = document.getElementById("mp70PatientTag");
  const alarmBanner = document.getElementById("alarmBanner");
  const alarmBannerPills = document.getElementById("alarmBannerPills");
  const bannerSilenceText = document.getElementById("bannerSilenceText");
  const btnBannerSilence = document.getElementById("btnBannerSilence");
  const btnBannerLimits = document.getElementById("btnBannerLimits");

  const cardHr = document.getElementById("cardHr");
  const cardSpo2 = document.getElementById("cardSpo2");
  const cardBp = document.getElementById("cardBp");
  const cardRr = document.getElementById("cardRr");
  const cardEtco2 = document.getElementById("cardEtco2");
  const cardNbp = document.getElementById("cardNbp");

  const vsHr = document.getElementById("vsHr");
  const vsPulse = document.getElementById("vsPulse");
  const vsSpo2 = document.getElementById("vsSpo2");
  const vsSbp = document.getElementById("vsSbp");
  const vsDbp = document.getElementById("vsDbp");
  const vsMap = document.getElementById("vsMap");
  const vsRr = document.getElementById("vsRr");
  const rrWrap = document.getElementById("rrWrap");
  const vsEtco2 = document.getElementById("vsEtco2");
  const vsAwrr = document.getElementById("vsAwrr");
  const awrrWrap = document.getElementById("awrrWrap");
  const etco2UnitsLabel = document.getElementById("etco2UnitsLabel");
  const etco2WaveUnit = document.getElementById("etco2WaveUnit");
  const ecgLeadLabel = document.getElementById("ecgLeadLabel");
  const spo2FooterNote = document.getElementById("spo2FooterNote");
  const heartDot = document.getElementById("heartDot");

  // NBP Cuff elements
  const btnStartNbp = document.getElementById("btnStartNbp");
  const nbpBtnLabel = document.getElementById("nbpBtnLabel");
  const nbpSbp = document.getElementById("nbpSbp");
  const nbpDbp = document.getElementById("nbpDbp");
  const nbpMap = document.getElementById("nbpMap");
  const nbpTimeLabel = document.getElementById("nbpTimeLabel");
  const nbpValuesWrap = document.getElementById("nbpValuesWrap");
  const nbpProgressWrap = document.getElementById("nbpProgressWrap");
  const nbpPhaseText = document.getElementById("nbpPhaseText");
  const nbpLivePressure = document.getElementById("nbpLivePressure");
  const nbpBarFill = document.getElementById("nbpBarFill");

  // Limits & Badges
  const limitsHr = document.getElementById("limitsHr");
  const limitsSpo2 = document.getElementById("limitsSpo2");
  const limitsBp = document.getElementById("limitsBp");
  const limitsRr = document.getElementById("limitsRr");
  const limitsEtco2 = document.getElementById("limitsEtco2");
  const limitsNbp = document.getElementById("limitsNbp");

  const badgeHr = document.getElementById("badgeHr");
  const badgeSpo2 = document.getElementById("badgeSpo2");
  const badgeBp = document.getElementById("badgeBp");
  const badgeRr = document.getElementById("badgeRr");
  const badgeEtco2 = document.getElementById("badgeEtco2");
  const badgeNbp = document.getElementById("badgeNbp");

  // Audio & Softkeys
  const btnVolumeToggle = document.getElementById("btnVolumeToggle");
  const volumeIcon = document.getElementById("volumeIcon");
  const volumeSlider = document.getElementById("volumeSlider");
  const audioHint = document.getElementById("audioHint");
  const btnAlarmBell = document.getElementById("btnAlarmBell");
  const alarmBellIcon = document.getElementById("alarmBellIcon");
  const alarmBellText = document.getElementById("alarmBellText");

  const monitorQrCard = document.getElementById("monitorQrCard");
  const drawerBackdrop = document.getElementById("drawerBackdrop");
  const displayDrawer = document.getElementById("displayDrawer");
  const alarmDrawer = document.getElementById("alarmDrawer");
  const monitorColorPicker = document.getElementById("monitorColorPicker");

  // Touch Alarm Modal Elements
  const tabAlarmLimits = document.getElementById("tabAlarmLimits");
  const tabAlarmAudio = document.getElementById("tabAlarmAudio");
  const panelAlarmLimits = document.getElementById("panelAlarmLimits");
  const panelAlarmAudio = document.getElementById("panelAlarmAudio");
  const touchParamGrid = document.getElementById("touchParamGrid");
  const adjParamTitle = document.getElementById("adjParamTitle");
  const adjLiveValue = document.getElementById("adjLiveValue");
  const adjEnableBtn = document.getElementById("adjEnableBtn");
  const adjEnableText = document.getElementById("adjEnableText");
  const adjSafeBand = document.getElementById("adjSafeBand");
  const adjLiveMarker = document.getElementById("adjLiveMarker");
  const adjMinScale = document.getElementById("adjMinScale");
  const adjMaxScale = document.getElementById("adjMaxScale");
  const adjSafeCaption = document.getElementById("adjSafeCaption");

  const touchLowCard = document.getElementById("touchLowCard");
  const touchHighCard = document.getElementById("touchHighCard");
  const adjLowValBtn = document.getElementById("adjLowValBtn");
  const adjHighValBtn = document.getElementById("adjHighValBtn");
  const adjLowValText = document.getElementById("adjLowValText");
  const adjHighValText = document.getElementById("adjHighValText");
  const adjLowUnit = document.getElementById("adjLowUnit");
  const adjHighUnit = document.getElementById("adjHighUnit");
  const adjLowMinusCoarse = document.getElementById("adjLowMinusCoarse");
  const adjLowMinusFine = document.getElementById("adjLowMinusFine");
  const adjLowPlusFine = document.getElementById("adjLowPlusFine");
  const adjLowPlusCoarse = document.getElementById("adjLowPlusCoarse");
  const adjHighMinusCoarse = document.getElementById("adjHighMinusCoarse");
  const adjHighMinusFine = document.getElementById("adjHighMinusFine");
  const adjHighPlusFine = document.getElementById("adjHighPlusFine");
  const adjHighPlusCoarse = document.getElementById("adjHighPlusCoarse");
  const adjLowSlider = document.getElementById("adjLowSlider");
  const adjHighSlider = document.getElementById("adjHighSlider");

  const touchNumpadOverlay = document.getElementById("touchNumpadOverlay");
  const numpadTitle = document.getElementById("numpadTitle");
  const numpadRangeHint = document.getElementById("numpadRangeHint");
  const numpadDisplay = document.getElementById("numpadDisplay");
  const npDotBtn = document.getElementById("npDotBtn");
  const touchSyncNote = document.getElementById("touchSyncNote");

  const monArrestAlarmChk = document.getElementById("monArrestAlarmChk");
  const monRedForAllChk = document.getElementById("monRedForAllChk");
  const monMuteAlarmsChk = document.getElementById("monMuteAlarmsChk");
  const monSoundProfileSelect = document.getElementById("monSoundProfileSelect");
  const monRedAudioStatus = document.getElementById("monRedAudioStatus");
  const monYellowAudioStatus = document.getElementById("monYellowAudioStatus");
  const btnClearRedAudio = document.getElementById("btnClearRedAudio");
  const btnClearYellowAudio = document.getElementById("btnClearYellowAudio");

  App.ALARM_SOUND_PROFILES.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    monSoundProfileSelect.appendChild(opt);
  });

  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function currentUnits() {
    return (currentState && currentState.display && currentState.display.etco2_units) || "mmHg";
  }

  // MP70 Top Bar Date & Time
  function updateMp70Clock() {
    if (!mp70DateTime) return;
    const d = new Date();
    const day = String(d.getDate()).padStart(2, "0");
    const mon = d.toLocaleString("en-US", { month: "short" });
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    mp70DateTime.textContent = `${day} ${mon}  ${hh}:${mm}:${ss}`;
  }
  updateMp70Clock();
  setInterval(updateMp70Clock, 1000);

  // Initialize 60 FPS 5-channel sweep-bar waveform engine
  const engine = new window.PatientWaveformEngine(
    {
      ecg: document.getElementById("canvasEcg"),
      pleth: document.getElementById("canvasPleth"),
      bp: document.getElementById("canvasBp"),
      resp: document.getElementById("canvasResp"),
      etco2: document.getElementById("canvasEtco2"),
    },
    {
      sweepSeconds: 6.5,
      onHeartbeat: (vitals) => {
        if (heartDot) {
          heartDot.classList.add("beat");
          setTimeout(() => heartDot.classList.remove("beat"), 110);
        }
        const mapVal = App.calcMAP(vitals.sbp, vitals.dbp);
        const { flatMap } = App.plethThresholdsForDisplay(currentState && currentState.display);
        const plethLost = mapVal < flatMap || vitals.spo2 <= 0;
        audio.playHeartbeat(vitals.spo2, plethLost);
      },
    }
  );
  engine.start();

  // ---- Audio UI ----
  function syncAudioUI() {
    const vol = audio.volume;
    volumeSlider.value = String(vol);
    if (vol <= 0.005) {
      volumeIcon.textContent = "🔇";
      if (!audio.unlocked) audioHint.hidden = false;
    } else if (vol < 0.45) {
      volumeIcon.textContent = "🔉";
      audioHint.hidden = true;
    } else {
      volumeIcon.textContent = "🔊";
      audioHint.hidden = true;
    }
  }

  btnVolumeToggle.addEventListener("click", () => {
    audio.toggleMute();
    syncAudioUI();
    refreshAlarmsOnly();
  });

  volumeSlider.addEventListener("input", () => {
    audio.setVolume(parseFloat(volumeSlider.value));
    syncAudioUI();
    refreshAlarmsOnly();
  });

  // ---- Non-Invasive Cuff BP (NBP) Measurement Cycle ----
  function formatTimeHHMM(epochMs) {
    if (!epochMs) return "Baseline";
    const d = new Date(epochMs);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function cancelNbpMeasurement(silent) {
    if (nbpTimerId) {
      clearInterval(nbpTimerId);
      nbpTimerId = null;
    }
    nbpMeasuring = false;
    audio.stopNbpCuffSound();
    btnStartNbp.classList.remove("measuring");
    nbpBtnLabel.textContent = "Start NIBP";
    nbpProgressWrap.hidden = true;
    nbpValuesWrap.hidden = false;
    if (currentState) renderNbpDisplay(currentState);
    if (!silent) showToast("NIBP measurement cancelled");
  }

  function startNbpMeasurement() {
    if (nbpMeasuring) {
      cancelNbpMeasurement(false);
      return;
    }
    if (!currentState) return;

    nbpMeasuring = true;
    btnStartNbp.classList.add("measuring");
    nbpBtnLabel.textContent = "Stop NIBP";
    nbpValuesWrap.hidden = true;
    nbpProgressWrap.hidden = false;
    nbpTimeLabel.textContent = "Measuring…";

    const inflateMs = 3000;
    const totalMs = 5200;
    const targetPeak = Math.max(155, Math.min(240, (Number(currentState.vitals.sbp) || 120) + 42));

    audio.playNbpCuffSound(inflateMs / 1000, totalMs / 1000);
    syncAudioUI();

    const startTs = performance.now();
    nbpTimerId = setInterval(async () => {
      const elapsed = performance.now() - startTs;
      if (elapsed < inflateMs) {
        const frac = elapsed / inflateMs;
        const pressure = Math.round(frac * targetPeak);
        nbpPhaseText.textContent = "Inflating cuff…";
        nbpLivePressure.textContent = `${pressure} mmHg`;
        nbpBarFill.style.width = `${Math.round(frac * 100)}%`;
      } else if (elapsed < totalMs) {
        const frac = (elapsed - inflateMs) / (totalMs - inflateMs);
        const stepFrac = Math.floor(frac * 6) / 6;
        const pressure = Math.max(25, Math.round(targetPeak * (1 - stepFrac * 0.78)));
        nbpPhaseText.textContent = "Deflating…";
        nbpLivePressure.textContent = `${pressure} mmHg`;
        nbpBarFill.style.width = `${Math.max(12, Math.round((pressure / targetPeak) * 100))}%`;
      } else {
        clearInterval(nbpTimerId);
        nbpTimerId = null;
        nbpMeasuring = false;
        btnStartNbp.classList.remove("measuring");
        nbpBtnLabel.textContent = "Start NIBP";
        nbpProgressWrap.hidden = true;
        nbpValuesWrap.hidden = false;

        const v = currentState.vitals;
        const pulseless = App.isArrestRhythm(v.rhythm) || v.sbp <= 0;
        const measuredSbp = pulseless ? 0 : v.sbp;
        const measuredDbp = pulseless ? 0 : v.dbp;
        const measuredAt = Date.now();

        if (client) {
          try {
            await client.patch({
              nbp: {
                sbp: measuredSbp,
                dbp: measuredDbp,
                measured_at: measuredAt,
              },
            });
          } catch (_) {}
        }
        if (pulseless) {
          showToast("NBP: No pulse detected");
        } else {
          const mapVal = App.calcMAP(measuredSbp, measuredDbp);
          showToast(`NBP measured: ${measuredSbp}/${measuredDbp} (${mapVal}) mmHg`);
        }
      }
    }, 80);
  }

  btnStartNbp.addEventListener("click", startNbpMeasurement);

  function renderNbpDisplay(state) {
    if (nbpMeasuring) return;
    const DASH = "– –";
    const nbp = state.nbp || { sbp: 120, dbp: 80, measured_at: 0 };
    const sbpVal = Number(nbp.sbp) || 0;
    const dbpVal = Number(nbp.dbp) || 0;
    const mapVal = App.calcMAP(sbpVal, dbpVal);

    nbpSbp.textContent = sbpVal <= 0 ? DASH : String(sbpVal);
    nbpDbp.textContent = sbpVal <= 0 ? DASH : String(dbpVal);
    nbpMap.textContent = sbpVal <= 0 ? DASH : String(mapVal);
    nbpTimeLabel.textContent = formatTimeHHMM(nbp.measured_at);
  }

  // ---- Silence / Pause Alarm ----
  async function toggleSilenceAlarm() {
    if (!client || !currentState) return;
    const evalRes = App.evaluateAlarms(
      currentState.vitals,
      currentState.alarms,
      currentState.display,
      client.nowMs()
    );
    try {
      if (evalRes.isMuted) {
        await client.patch({ alarms: { muted: false, silenced_until: 0 } });
        showToast("Alarm audio unmuted");
      } else if (evalRes.isSilenced) {
        await client.clearSilence();
        showToast("Alarm silence cancelled");
      } else {
        await client.silence(120);
        showToast("Audible alarms silenced for 2 minutes");
      }
    } catch (err) {
      showToast(err.message || "Could not update alarm silence");
    }
  }

  btnAlarmBell.addEventListener("click", toggleSilenceAlarm);
  btnBannerSilence.addEventListener("click", toggleSilenceAlarm);

  // ---- Drawers & Touch Alarm Modal Open / Close ----
  function closeNumpad() {
    touchNumpadOverlay.hidden = true;
    numpadTarget = null;
    numpadBuffer = "";
  }

  function closeAllDrawers() {
    flushAlarmSync();
    closeNumpad();
    drawerBackdrop.hidden = true;
    displayDrawer.hidden = true;
    alarmDrawer.hidden = true;
  }

  function setAlarmModalTab(tab) {
    const isLimits = tab === "limits";
    tabAlarmLimits.classList.toggle("active", isLimits);
    tabAlarmLimits.setAttribute("aria-selected", String(isLimits));
    tabAlarmAudio.classList.toggle("active", !isLimits);
    tabAlarmAudio.setAttribute("aria-selected", String(!isLimits));
    panelAlarmLimits.hidden = !isLimits;
    panelAlarmAudio.hidden = isLimits;
  }

  tabAlarmLimits.addEventListener("click", () => setAlarmModalTab("limits"));
  tabAlarmAudio.addEventListener("click", () => setAlarmModalTab("audio"));

  function openDrawer(drawerEl, paramKey) {
    closeAllDrawers();
    drawerBackdrop.hidden = false;
    drawerEl.hidden = false;
    if (drawerEl === alarmDrawer && currentState) {
      if (paramKey) selectedAlarmParam = paramKey;
      localAlarms = JSON.parse(JSON.stringify(currentState.alarms));
      setAlarmModalTab("limits");
      renderTouchAlarmModal();
    }
  }

  document.getElementById("btnOpenDisplay").addEventListener("click", () => openDrawer(displayDrawer));
  document.getElementById("btnOpenAlarms").addEventListener("click", () => openDrawer(alarmDrawer));
  btnBannerLimits.addEventListener("click", () => openDrawer(alarmDrawer));
  drawerBackdrop.addEventListener("click", closeAllDrawers);
  document.querySelectorAll("[data-close-drawers]").forEach((b) =>
    b.addEventListener("click", closeAllDrawers)
  );
  document.getElementById("btnSaveMonitorAlarms").addEventListener("click", () => {
    closeAllDrawers();
    showToast("Alarm limits synced");
  });

  // Direct tap on any vital's stacked limits opens Touch Alarm Limits pre-selected to that parameter
  document.querySelectorAll("[data-limit-param]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      openDrawer(alarmDrawer, el.getAttribute("data-limit-param"));
    });
  });

  document.addEventListener("keydown", (e) => {
    if (!touchNumpadOverlay.hidden) {
      if (e.key === "Escape") {
        closeNumpad();
      } else if (e.key === "Enter") {
        commitNumpad();
      } else if (e.key === "Backspace") {
        handleNumpadKey("back");
      } else if (/^[0-9.]$/.test(e.key)) {
        handleNumpadKey(e.key);
      }
      return;
    }
    if (e.key === "Escape") closeAllDrawers();
  });

  // ---- Visibility / Blackout Toggles ----
  const VIS_IDS = [
    "cardHr",
    "waveBoxEcg",
    "cardSpo2",
    "waveBoxPleth",
    "cardBp",
    "waveBoxBp",
    "cardRr",
    "waveBoxResp",
    "cardEtco2",
    "waveBoxEtco2",
    "cardNbp",
  ];

  function setElementVisible(id, visible) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("blacked-out", !visible);
    const btn = document.querySelector(`[data-vis="${id}"]`);
    if (btn) btn.classList.toggle("btn-active", visible);
  }

  function toggleElementVisible(id) {
    const el = document.getElementById(id);
    if (!el) return;
    setElementVisible(id, el.classList.contains("blacked-out"));
  }

  VIS_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", () => toggleElementVisible(id));
    const btn = document.querySelector(`[data-vis="${id}"]`);
    if (btn) btn.addEventListener("click", () => toggleElementVisible(id));
  });

  document.getElementById("btnShowAll").addEventListener("click", () => {
    VIS_IDS.forEach((id) => setElementVisible(id, true));
  });
  document.getElementById("btnShowBasic").addEventListener("click", () => {
    VIS_IDS.forEach((id) => {
      const visible = id !== "cardBp" && id !== "waveBoxBp";
      setElementVisible(id, visible);
    });
  });
  document.getElementById("btnHideAll").addEventListener("click", () => {
    VIS_IDS.forEach((id) => setElementVisible(id, false));
  });

  // ---- Display Settings Controls ----
  document.getElementById("btnToggleQr").addEventListener("click", () => {
    monitorQrCard.hidden = !monitorQrCard.hidden;
    setTimeout(() => engine.resizeAll(), 40);
  });

  document.getElementById("btnUnitKpa").addEventListener("click", () => {
    if (client) client.patch({ display: { etco2_units: "kPa" } });
  });
  document.getElementById("btnUnitMmhg").addEventListener("click", () => {
    if (client) client.patch({ display: { etco2_units: "mmHg" } });
  });

  const btnResetColors = document.getElementById("btnResetColors");
  if (btnResetColors) {
    btnResetColors.addEventListener("click", async () => {
      if (!client) return;
      await client.patch({ display: { colors: { ...App.DEFAULT_CHANNEL_COLORS } } });
      showToast("Restored default vital & waveform colors");
    });
  }

  const btnSpeed25 = document.getElementById("btnSpeed25");
  const btnSpeed50 = document.getElementById("btnSpeed50");
  btnSpeed25.addEventListener("click", () => {
    engine.setSweepSpeed(25);
    btnSpeed25.classList.add("btn-active");
    btnSpeed50.classList.remove("btn-active");
  });
  btnSpeed50.addEventListener("click", () => {
    engine.setSweepSpeed(50);
    btnSpeed50.classList.add("btn-active");
    btnSpeed25.classList.remove("btn-active");
  });

  document.getElementById("chkShowCardLimits").addEventListener("change", (e) => {
    document.body.classList.toggle("hide-card-limits", !e.target.checked);
  });
  document.getElementById("chkShowRhythmName").addEventListener("change", (e) => {
    showRhythmName = e.target.checked;
    if (currentState) renderVitals(currentState);
  });

  function applyFontScale() {
    document.documentElement.style.setProperty("--vital-font-scale", String(fontScale));
  }
  document.getElementById("btnFontSmaller").addEventListener("click", () => {
    fontScale = Math.max(0.7, Math.round((fontScale - 0.1) * 10) / 10);
    applyFontScale();
  });
  document.getElementById("btnFontDefault").addEventListener("click", () => {
    fontScale = 1;
    applyFontScale();
  });
  document.getElementById("btnFontLarger").addEventListener("click", () => {
    fontScale = Math.min(1.4, Math.round((fontScale + 0.1) * 10) / 10);
    applyFontScale();
  });

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }
  document.getElementById("btnFullscreen").addEventListener("click", toggleFullscreen);
  document.getElementById("btnSoftkeyFullscreen").addEventListener("click", toggleFullscreen);
  document.addEventListener("fullscreenchange", () => {
    document.body.classList.toggle("monitor-fullscreen", Boolean(document.fullscreenElement));
    setTimeout(() => engine.resizeAll(), 80);
  });

  // ---- Card Limit Stack Formatter ----
  function limitStackHtml(cfg, prefix, formatter) {
    if (!cfg) return "";
    const fmt = formatter || ((x) => String(x));
    const offClass = cfg.enabled ? "" : " off";
    const tag = prefix ? `<span class="limit-tag">${prefix}</span>` : "";
    return `<span class="limit-stack${offClass}" title="${cfg.enabled ? "Alarm enabled" : "Alarm disabled"}">
      <span>${tag}${fmt(cfg.high)}</span>
      <span>${fmt(cfg.low)}</span>
    </span>`;
  }

  function applyCardAlarmClass(cardEl, severity) {
    if (!cardEl) return;
    cardEl.classList.remove("alarm-warning", "alarm-critical");
    if (severity === "critical") cardEl.classList.add("alarm-critical");
    else if (severity === "warning") cardEl.classList.add("alarm-warning");
  }

  function setBadge(badgeEl, item) {
    if (!badgeEl) return;
    if (!item) {
      badgeEl.hidden = true;
      badgeEl.textContent = "";
      badgeEl.className = "card-alarm-badge";
      return;
    }
    badgeEl.hidden = false;
    badgeEl.textContent = item.label;
    badgeEl.className = `card-alarm-badge ${item.severity}`;
  }

  function setSubBreach(el, item) {
    if (!el) return;
    el.classList.remove("param-breach-warn", "param-breach-crit");
    if (!item) return;
    el.classList.add(item.severity === "critical" ? "param-breach-crit" : "param-breach-warn");
  }

  function worstSeverity(items) {
    let best = null;
    for (const it of items) {
      if (!it) continue;
      if (it.severity === "critical") return "critical";
      best = "warning";
    }
    return best;
  }

  function formatMMSS(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  // ---- Render Vitals & Alarms ----
  function renderVitals(state) {
    const v = state.vitals;
    const a = state.alarms;
    const units = currentUnits();
    const patientType = (state.display && state.display.patient_type) || "adult";
    const { lowMap, flatMap, mildMap } = App.plethThresholdsForDisplay(state.display);
    const arrest = App.isArrestRhythm(v.rhythm);
    const mapVal = App.calcMAP(v.sbp, v.dbp);
    const plethFlat = !arrest && mapVal < flatMap;
    const plethWeak = !arrest && mapVal >= flatMap && mapVal < lowMap;

    if (mp70PatientTag) {
      const ptLabels = { adult: "Adult", pediatric: "Pediatric", neonatal: "Neonatal" };
      mp70PatientTag.textContent = ptLabels[patientType] || "Adult";
    }

    const resolvedColors = App.applyVitalColorsToDocument(state.display);
    engine.setChannelColors(resolvedColors);
    if (monitorColorPicker) {
      App.renderColorPicker(monitorColorPicker, resolvedColors, async (channel, hex) => {
        if (!client) return;
        // Optimistic instant local feedback + sync across session
        const next = { ...resolvedColors, [channel]: hex };
        App.applyVitalColorsToDocument({ colors: next });
        engine.setChannelColors(next);
        await client.patch({ display: { colors: { [channel]: hex } } });
      });
    }

    engine.setVitals(v, patientType);

    const DASH = "– –";
    const hrText = arrest || v.hr <= 0 ? DASH : String(v.hr);
    vsHr.textContent = hrText;
    vsPulse.textContent = arrest || plethFlat || v.hr <= 0 || v.spo2 <= 0 ? DASH : String(v.hr);
    vsSpo2.textContent = arrest || plethFlat || v.spo2 <= 0 ? DASH : String(v.spo2);
    vsSbp.textContent = arrest || v.sbp <= 0 ? DASH : String(v.sbp);
    vsDbp.textContent = arrest || v.sbp <= 0 ? DASH : String(v.dbp);
    vsMap.textContent = arrest || v.sbp <= 0 ? DASH : String(mapVal);
    vsRr.textContent = v.rr <= 0 ? DASH : String(v.rr);

    etco2UnitsLabel.textContent = units;
    etco2WaveUnit.textContent = units;
    vsEtco2.textContent = v.etco2 <= 0 ? DASH : App.formatEtco2(v.etco2, units);
    if (vsAwrr) {
      // awRR reflects RR measured from the EtCO2 capnogram (shows dashes if no breaths or no EtCO2 signal)
      vsAwrr.textContent = v.rr <= 0 || v.etco2 <= 0 ? DASH : String(v.rr);
    }

    // Lead / rhythm label & SpO2 perfusion note
    const rhythmObj = App.RHYTHM_MAP[v.rhythm];
    ecgLeadLabel.textContent =
      showRhythmName && rhythmObj ? `II · ${rhythmObj.name}` : "II";

    if (plethFlat) {
      spo2FooterNote.textContent = "No pleth";
    } else if (plethWeak) {
      spo2FooterNote.textContent = "Low pleth";
    } else if (!arrest && mapVal < mildMap) {
      spo2FooterNote.textContent = "Low perf.";
    } else {
      spo2FooterNote.textContent = "";
    }

    // Stacked High/Low alarm limits beside each giant number
    const fmtEt = (kpa) => App.formatEtco2(kpa, units);
    limitsHr.innerHTML = limitStackHtml(a.hr);
    limitsSpo2.innerHTML = limitStackHtml(a.spo2);
    limitsBp.innerHTML =
      limitStackHtml(a.sbp, "S") + limitStackHtml(a.dbp, "D") + limitStackHtml(a.map, "M");
    limitsRr.innerHTML = limitStackHtml(a.rr);
    limitsEtco2.innerHTML = limitStackHtml(a.etco2, "", fmtEt);
    limitsNbp.innerHTML = limitStackHtml(a.sbp, "S") + limitStackHtml(a.map, "M");

    // NBP display & remote trigger check
    renderNbpDisplay(state);
    const remoteTrig = Number(state.nbp && state.nbp.trigger_id) || 0;
    if (lastSeenNbpTriggerId === 0) {
      lastSeenNbpTriggerId = remoteTrig;
    } else if (remoteTrig > lastSeenNbpTriggerId) {
      lastSeenNbpTriggerId = remoteTrig;
      if (!nbpMeasuring) startNbpMeasurement();
    }

    document.getElementById("btnUnitKpa").classList.toggle("btn-active", units === "kPa");
    document.getElementById("btnUnitMmhg").classList.toggle("btn-active", units === "mmHg");

    refreshAlarmsOnly();

    // Keep Touch Alarm Modal live values & remote edits synced
    if (!alarmDrawer.hidden && !pendingAlarmSync) {
      localAlarms = JSON.parse(JSON.stringify(state.alarms));
      renderTouchAlarmModal();
    }
  }

  function refreshAlarmsOnly() {
    if (!currentState || !client) return;
    audio.setSoundConfig(
      currentState.alarms.sound_profile,
      currentState.alarms.custom_red_url,
      currentState.alarms.custom_yellow_url
    );
    const evalRes = App.evaluateAlarms(
      currentState.vitals,
      currentState.alarms,
      currentState.display,
      client.nowMs()
    );

    audio.setAlarmState(evalRes.highestSeverity, evalRes.shouldSound);

    const prevHasBanner = document.body.classList.contains("has-alarm-banner");
    document.body.classList.toggle("has-alarm-banner", evalRes.hasAny);
    if (evalRes.hasAny) {
      alarmBanner.hidden = false;
      alarmBanner.className = `alarm-banner mp70-alarm-banner severity-${evalRes.highestSeverity}`;
      alarmBannerPills.innerHTML = evalRes.active
        .map((it) => {
          const stars = it.severity === "critical" ? "*** " : "** ";
          return `<span class="alarm-pill ${it.severity}">${stars}${it.message}</span>`;
        })
        .join("");
      if (evalRes.isMuted) {
        bannerSilenceText.hidden = false;
        bannerSilenceText.textContent = "Audio muted";
        btnBannerSilence.textContent = "🔔 Unmute";
      } else if (evalRes.isSilenced) {
        bannerSilenceText.hidden = false;
        bannerSilenceText.textContent = `Silenced ${formatMMSS(evalRes.silenceRemainingSec)}`;
        btnBannerSilence.textContent = "🔔 Resume";
      } else {
        bannerSilenceText.hidden = true;
        btnBannerSilence.textContent = "🔇 Silence 2m";
      }
    } else {
      alarmBanner.hidden = true;
    }
    if (prevHasBanner !== evalRes.hasAny) {
      requestAnimationFrame(() => engine.resizeAll());
    }

    btnAlarmBell.classList.remove("silenced", "muted-alarm");
    if (evalRes.isMuted) {
      btnAlarmBell.classList.add("muted-alarm");
      alarmBellIcon.textContent = "🔕";
      alarmBellText.textContent = "Muted";
    } else if (evalRes.isSilenced) {
      btnAlarmBell.classList.add("silenced");
      alarmBellIcon.textContent = "🔕";
      alarmBellText.textContent = formatMMSS(evalRes.silenceRemainingSec);
    } else {
      alarmBellIcon.textContent = "🔔";
      alarmBellText.textContent = evalRes.hasAny ? "Silence 2m" : "Silence";
    }

    const bp = evalRes.byParam;
    const arrest = bp.arrest || null;

    applyCardAlarmClass(cardHr, worstSeverity([arrest, bp.hr]));
    setBadge(badgeHr, arrest || bp.hr);

    // SpO2 pane flashes & badges on cardiac arrest, LOW PLETH (MAP < 60), or SpO2 limit breach
    applyCardAlarmClass(cardSpo2, worstSeverity([arrest, bp.pleth, bp.spo2]));
    setBadge(
      badgeSpo2,
      arrest ? { label: "NO PULSE", severity: "critical" } : bp.pleth || bp.spo2
    );

    const bpAlarm = bp.sbp || bp.map || bp.dbp || null;
    applyCardAlarmClass(cardBp, worstSeverity([arrest, bp.sbp, bp.dbp, bp.map]));
    setBadge(badgeBp, arrest ? { label: "NO ABP", severity: "critical" } : bpAlarm);
    setSubBreach(vsSbp, bp.sbp);
    setSubBreach(vsDbp, bp.dbp);
    setSubBreach(vsMap, bp.map);

    applyCardAlarmClass(cardRr, bp.rr ? bp.rr.severity : null);
    setBadge(badgeRr, bp.rr);
    setSubBreach(rrWrap, bp.rr);

    applyCardAlarmClass(cardEtco2, bp.etco2 ? bp.etco2.severity : null);
    setBadge(badgeEtco2, bp.etco2);
    setSubBreach(vsEtco2, bp.etco2);
    setSubBreach(awrrWrap, currentState.vitals.etco2 > 0 ? bp.rr : null);

    const nbp = currentState.nbp || { sbp: 120, dbp: 80 };
    const nbpS = Number(nbp.sbp) || 0;
    const nbpD = Number(nbp.dbp) || 0;
    const nbpM = App.calcMAP(nbpS, nbpD);
    const a = currentState.alarms;
    let nbpBreach = null;
    if (nbpS > 0) {
      if (a.sbp && a.sbp.enabled && (nbpS < a.sbp.low || nbpS > a.sbp.high)) {
        nbpBreach = {
          label: nbpS < a.sbp.low ? "NBP LOW" : "NBP HIGH",
          severity: a.red_for_all || nbpS < 70 ? "critical" : "warning",
        };
      } else if (a.map && a.map.enabled && (nbpM < a.map.low || nbpM > a.map.high)) {
        nbpBreach = {
          label: nbpM < a.map.low ? "MAP LOW" : "MAP HIGH",
          severity: a.red_for_all || nbpM < 55 ? "critical" : "warning",
        };
      } else if (a.dbp && a.dbp.enabled && (nbpD < a.dbp.low || nbpD > a.dbp.high)) {
        nbpBreach = {
          label: nbpD < a.dbp.low ? "DBP LOW" : "DBP HIGH",
          severity: a.red_for_all ? "critical" : "warning",
        };
      }
    }
    applyCardAlarmClass(cardNbp, nbpBreach ? nbpBreach.severity : null);
    setBadge(badgeNbp, nbpBreach);
  }

  // =========================================================================
  // Touch-Screen Friendly Alarm Limits Modal
  // =========================================================================
  function paramDisplaySpec(meta) {
    const units = currentUnits();
    const isEtco2 = meta.key === "etco2";
    const isKpa = isEtco2 && units === "kPa";
    const fineStep = isKpa ? 0.1 : 1;
    let coarseStep = 10;
    if (isKpa) coarseStep = 1.0;
    else if (meta.key === "spo2" || meta.key === "rr" || isEtco2) coarseStep = 5;

    return {
      unitStr: isEtco2 ? units : meta.unit,
      min: 0,
      max: isEtco2 ? (units === "mmHg" ? 150 : 20) : meta.max,
      fineStep,
      coarseStep,
      isKpa,
    };
  }

  function formatLimitVal(meta, internalVal) {
    const units = currentUnits();
    if (meta.key === "etco2") {
      return App.formatEtco2(internalVal, units);
    }
    return String(Math.round(Number(internalVal) || 0));
  }

  function toDisplayNumeric(meta, internalVal) {
    const units = currentUnits();
    if (meta.key === "etco2") {
      return App.etco2ToDisplayNumber(internalVal, units);
    }
    return Math.round(Number(internalVal) || 0);
  }

  function fromDisplayNumeric(meta, displayVal) {
    const units = currentUnits();
    if (meta.key === "etco2") {
      return App.etco2FromDisplayNumber(displayVal, units);
    }
    return Math.round(Number(displayVal) || 0);
  }

  function liveValueNumericForParam(meta, vitals) {
    const units = currentUnits();
    if (meta.key === "map") return App.calcMAP(vitals.sbp, vitals.dbp);
    if (meta.key === "etco2") return App.etco2ToDisplayNumber(vitals.etco2, units);
    return Math.round(Number(vitals[meta.key]) || 0);
  }

  function scheduleAlarmSync() {
    if (!client || !localAlarms) return;
    pendingAlarmSync = true;
    touchSyncNote.textContent = "Syncing…";
    clearTimeout(alarmSyncTimer);
    alarmSyncTimer = setTimeout(() => flushAlarmSync(), 150);
  }

  async function flushAlarmSync() {
    if (!pendingAlarmSync || !client || !localAlarms) return;
    clearTimeout(alarmSyncTimer);
    alarmSyncTimer = null;
    const payload = {};
    App.ALARM_PARAMS.forEach((m) => {
      if (localAlarms[m.key]) {
        payload[m.key] = { ...localAlarms[m.key] };
      }
    });
    payload.arrest_alarm = Boolean(localAlarms.arrest_alarm);
    payload.red_for_all = Boolean(localAlarms.red_for_all);
    payload.muted = Boolean(localAlarms.muted);
    payload.sound_profile = localAlarms.sound_profile || "philips_traditional";
    pendingAlarmSync = false;
    try {
      await client.patch({ alarms: payload });
      touchSyncNote.textContent = "Synced to all connected devices";
    } catch (_) {
      touchSyncNote.textContent = "Sync retry pending…";
    }
  }

  function renderTouchAlarmModal() {
    if (!currentState || !localAlarms) return;
    const v = currentState.vitals;
    const units = currentUnits();
    const evalRes = App.evaluateAlarms(v, localAlarms, currentState.display, client ? client.nowMs() : Date.now());

    // 1. Render 7 Parameter Selector Touch Tiles
    touchParamGrid.innerHTML = App.ALARM_PARAMS.map((meta) => {
      const cfg = localAlarms[meta.key] || { enabled: true, low: 0, high: 100 };
      const isSelected = meta.key === selectedAlarmParam;
      const breach =
        meta.key === "spo2" ? evalRes.byParam.pleth || evalRes.byParam.spo2 : evalRes.byParam[meta.key];
      const liveNum = liveValueNumericForParam(meta, v);
      const liveStr = meta.key === "etco2" && units === "kPa" ? liveNum.toFixed(1) : String(liveNum);
      const boundsStr = cfg.enabled
        ? `${formatLimitVal(meta, cfg.low)}–${formatLimitVal(meta, cfg.high)}`
        : "OFF";

      const cls = [
        "touch-param-tile",
        isSelected ? "selected" : "",
        !cfg.enabled ? "off" : "",
        breach ? `breach-${breach.severity}` : "",
      ]
        .filter(Boolean)
        .join(" ");

      return `<button type="button" class="${cls}" data-select-param="${meta.key}" role="option" aria-selected="${isSelected}">
        <span class="tpt-name dot-${meta.color}">${meta.shortLabel}</span>
        <span class="tpt-live dot-${meta.color}">${liveStr}</span>
        <span class="tpt-bounds">${boundsStr}</span>
      </button>`;
    }).join("");

    touchParamGrid.querySelectorAll("[data-select-param]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedAlarmParam = btn.getAttribute("data-select-param");
        renderTouchAlarmModal();
      });
    });

    // 2. Render Giant Touch Adjuster for Selected Parameter
    const meta = App.ALARM_PARAMS.find((m) => m.key === selectedAlarmParam) || App.ALARM_PARAMS[0];
    const cfg = localAlarms[meta.key] || { enabled: true, low: 0, high: 100 };
    const spec = paramDisplaySpec(meta);

    const lowDisp = toDisplayNumeric(meta, cfg.low);
    const highDisp = toDisplayNumeric(meta, cfg.high);
    const liveDisp = liveValueNumericForParam(meta, v);
    const fmt = (val) => (spec.isKpa ? Number(val).toFixed(1) : String(Math.round(val)));

    adjParamTitle.textContent = `${meta.label}`;
    adjParamTitle.className = `touch-adj-title dot-${meta.color}`;
    adjLiveValue.textContent = `Live: ${fmt(liveDisp)} ${spec.unitStr}`;

    adjEnableBtn.classList.toggle("on", Boolean(cfg.enabled));
    adjEnableBtn.setAttribute("aria-pressed", String(Boolean(cfg.enabled)));
    adjEnableText.textContent = cfg.enabled ? "ALARM ON" : "ALARM OFF";
    touchLowCard.classList.toggle("disabled-card", !cfg.enabled);
    touchHighCard.classList.toggle("disabled-card", !cfg.enabled);

    // Safe zone visual track
    const leftPct = App.clamp((lowDisp / spec.max) * 100, 0, 100);
    const rightPct = App.clamp((highDisp / spec.max) * 100, leftPct, 100);
    const livePct = App.clamp((liveDisp / spec.max) * 100, 0, 100);
    adjSafeBand.style.left = `${leftPct}%`;
    adjSafeBand.style.width = `${Math.max(1.5, rightPct - leftPct)}%`;
    adjLiveMarker.style.left = `${livePct}%`;
    adjMinScale.textContent = String(spec.min);
    adjMaxScale.textContent = `${spec.max} ${spec.unitStr}`;
    adjSafeCaption.textContent = cfg.enabled
      ? `Safe zone: ${fmt(lowDisp)} – ${fmt(highDisp)} ${spec.unitStr}`
      : `${meta.shortLabel} alarm disabled`;

    // Value buttons & coarse labels
    adjLowValText.textContent = fmt(lowDisp);
    adjHighValText.textContent = fmt(highDisp);
    adjLowUnit.textContent = spec.unitStr;
    adjHighUnit.textContent = spec.unitStr;

    const coarseTxt = spec.isKpa ? "1.0" : String(spec.coarseStep);
    adjLowMinusCoarse.textContent = `−${coarseTxt}`;
    adjLowPlusCoarse.textContent = `+${coarseTxt}`;
    adjHighMinusCoarse.textContent = `−${coarseTxt}`;
    adjHighPlusCoarse.textContent = `+${coarseTxt}`;

    // Chunky sliders
    [adjLowSlider, adjHighSlider].forEach((sl) => {
      sl.min = String(spec.min);
      sl.max = String(spec.max);
      sl.step = String(spec.fineStep);
    });
    adjLowSlider.value = String(lowDisp);
    adjHighSlider.value = String(highDisp);

    // 3. Audio Tab Controls
    monArrestAlarmChk.checked = localAlarms.arrest_alarm !== false;
    monRedForAllChk.checked = Boolean(localAlarms.red_for_all);
    monMuteAlarmsChk.checked = Boolean(localAlarms.muted);
    monSoundProfileSelect.value = localAlarms.sound_profile || "philips_traditional";

    const hasRed = Boolean(currentState.alarms.custom_red_url);
    const hasYellow = Boolean(currentState.alarms.custom_yellow_url);
    monRedAudioStatus.textContent = hasRed ? "Custom clip loaded" : "Using built-in Philips";
    monRedAudioStatus.classList.toggle("loaded", hasRed);
    btnClearRedAudio.hidden = !hasRed;
    monYellowAudioStatus.textContent = hasYellow ? "Custom clip loaded" : "Using built-in Philips";
    monYellowAudioStatus.classList.toggle("loaded", hasYellow);
    btnClearYellowAudio.hidden = !hasYellow;
  }

  function applySelectedLimit(bound, newDisplayVal) {
    if (!localAlarms) return;
    const meta = App.ALARM_PARAMS.find((m) => m.key === selectedAlarmParam) || App.ALARM_PARAMS[0];
    const spec = paramDisplaySpec(meta);
    const cfg = localAlarms[meta.key];
    if (!cfg) return;

    let clean = App.clamp(Number(newDisplayVal), spec.min, spec.max);
    clean = spec.isKpa ? Math.round(clean * 10) / 10 : Math.round(clean);

    let lowDisp = toDisplayNumeric(meta, cfg.low);
    let highDisp = toDisplayNumeric(meta, cfg.high);

    if (bound === "low") {
      lowDisp = clean;
      if (lowDisp > highDisp) highDisp = lowDisp;
    } else {
      highDisp = clean;
      if (highDisp < lowDisp) lowDisp = highDisp;
    }

    cfg.low = fromDisplayNumeric(meta, lowDisp);
    cfg.high = fromDisplayNumeric(meta, highDisp);
    renderTouchAlarmModal();
    scheduleAlarmSync();
  }

  function nudgeSelectedLimit(bound, multiplier) {
    if (!localAlarms) return;
    const meta = App.ALARM_PARAMS.find((m) => m.key === selectedAlarmParam) || App.ALARM_PARAMS[0];
    const spec = paramDisplaySpec(meta);
    const cfg = localAlarms[meta.key];
    if (!cfg) return;
    const cur = toDisplayNumeric(meta, cfg[bound]);
    const delta = multiplier === "fine-"
      ? -spec.fineStep
      : multiplier === "fine+"
      ? spec.fineStep
      : multiplier === "coarse-"
      ? -spec.coarseStep
      : spec.coarseStep;
    applySelectedLimit(bound, cur + delta);
  }

  // Press-and-hold auto-repeat binder (works smoothly for both touch and mouse)
  function bindHoldStepper(btn, onStep) {
    let delayTimer = null;
    let repeatTimer = null;

    function stopHold() {
      clearTimeout(delayTimer);
      clearInterval(repeatTimer);
      delayTimer = null;
      repeatTimer = null;
    }

    btn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      onStep();
      stopHold();
      delayTimer = setTimeout(() => {
        repeatTimer = setInterval(onStep, 85);
      }, 360);
    });
    btn.addEventListener("pointerup", stopHold);
    btn.addEventListener("pointerleave", stopHold);
    btn.addEventListener("pointercancel", stopHold);
  }

  bindHoldStepper(adjLowMinusCoarse, () => nudgeSelectedLimit("low", "coarse-"));
  bindHoldStepper(adjLowMinusFine, () => nudgeSelectedLimit("low", "fine-"));
  bindHoldStepper(adjLowPlusFine, () => nudgeSelectedLimit("low", "fine+"));
  bindHoldStepper(adjLowPlusCoarse, () => nudgeSelectedLimit("low", "coarse+"));

  bindHoldStepper(adjHighMinusCoarse, () => nudgeSelectedLimit("high", "coarse-"));
  bindHoldStepper(adjHighMinusFine, () => nudgeSelectedLimit("high", "fine-"));
  bindHoldStepper(adjHighPlusFine, () => nudgeSelectedLimit("high", "fine+"));
  bindHoldStepper(adjHighPlusCoarse, () => nudgeSelectedLimit("high", "coarse+"));

  adjLowSlider.addEventListener("input", () => applySelectedLimit("low", parseFloat(adjLowSlider.value)));
  adjHighSlider.addEventListener("input", () => applySelectedLimit("high", parseFloat(adjHighSlider.value)));

  adjEnableBtn.addEventListener("click", () => {
    if (!localAlarms || !localAlarms[selectedAlarmParam]) return;
    localAlarms[selectedAlarmParam].enabled = !localAlarms[selectedAlarmParam].enabled;
    renderTouchAlarmModal();
    scheduleAlarmSync();
  });

  // ---- Built-In On-Screen Touch Numpad ----
  function openNumpad(bound) {
    if (!localAlarms) return;
    const meta = App.ALARM_PARAMS.find((m) => m.key === selectedAlarmParam) || App.ALARM_PARAMS[0];
    const spec = paramDisplaySpec(meta);
    numpadTarget = {
      key: meta.key,
      bound,
      allowDot: spec.isKpa,
      max: spec.max,
    };
    numpadBuffer = "";
    numpadTitle.textContent = `Set ${meta.shortLabel} ${bound === "low" ? "Low" : "High"} Limit`;
    numpadRangeHint.textContent = `0 – ${spec.max} ${spec.unitStr}`;
    const curDisp = toDisplayNumeric(meta, localAlarms[meta.key][bound]);
    numpadDisplay.textContent = spec.isKpa ? Number(curDisp).toFixed(1) : String(curDisp);
    npDotBtn.disabled = !spec.isKpa;
    touchNumpadOverlay.hidden = false;
  }

  function handleNumpadKey(k) {
    if (!numpadTarget) return;
    if (k === "back") {
      numpadBuffer = numpadBuffer.slice(0, -1);
    } else if (k === ".") {
      if (!numpadTarget.allowDot || numpadBuffer.includes(".")) return;
      numpadBuffer = numpadBuffer ? `${numpadBuffer}.` : "0.";
    } else if (/^[0-9]$/.test(k)) {
      if (numpadBuffer.length >= 5) return;
      numpadBuffer = numpadBuffer === "0" ? k : numpadBuffer + k;
    }
    numpadDisplay.textContent = numpadBuffer || "0";
  }

  function commitNumpad() {
    if (!numpadTarget) return;
    if (numpadBuffer !== "") {
      const val = parseFloat(numpadBuffer);
      if (!Number.isNaN(val)) {
        applySelectedLimit(numpadTarget.bound, val);
      }
    }
    closeNumpad();
  }

  adjLowValBtn.addEventListener("click", () => openNumpad("low"));
  adjHighValBtn.addEventListener("click", () => openNumpad("high"));
  document.querySelectorAll("[data-np]").forEach((btn) => {
    btn.addEventListener("click", () => handleNumpadKey(btn.getAttribute("data-np")));
  });
  document.getElementById("npCancelBtn").addEventListener("click", closeNumpad);
  document.getElementById("npClearBtn").addEventListener("click", () => {
    numpadBuffer = "";
    numpadDisplay.textContent = "0";
  });
  document.getElementById("npConfirmBtn").addEventListener("click", commitNumpad);

  // ---- Presets & Audio Options in Touch Modal ----
  document.querySelectorAll("[data-alarm-profile]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const prof = App.ALARM_PROFILES[btn.getAttribute("data-alarm-profile")];
      if (!prof || !client) return;
      pendingAlarmSync = false;
      clearTimeout(alarmSyncTimer);
      await client.patch({
        alarms: prof.alarms,
        display: { patient_type: prof.patientType || "adult" },
      });
      showToast(`Applied ${prof.name} alarm limits`);
    });
  });

  document.getElementById("monEnableAllAlarms").addEventListener("click", async () => {
    if (!client) return;
    const p = { arrest_alarm: true };
    App.ALARM_PARAMS.forEach((m) => (p[m.key] = { enabled: true }));
    pendingAlarmSync = false;
    clearTimeout(alarmSyncTimer);
    await client.patch({ alarms: p });
    showToast("All alarms enabled");
  });

  document.getElementById("monDisableAllAlarms").addEventListener("click", async () => {
    if (!client) return;
    const p = { arrest_alarm: false };
    App.ALARM_PARAMS.forEach((m) => (p[m.key] = { enabled: false }));
    pendingAlarmSync = false;
    clearTimeout(alarmSyncTimer);
    await client.patch({ alarms: p });
    showToast("All alarms disabled");
  });

  monArrestAlarmChk.addEventListener("change", () => {
    if (!localAlarms) return;
    localAlarms.arrest_alarm = monArrestAlarmChk.checked;
    scheduleAlarmSync();
  });
  monRedForAllChk.addEventListener("change", () => {
    if (!localAlarms) return;
    localAlarms.red_for_all = monRedForAllChk.checked;
    scheduleAlarmSync();
  });
  monMuteAlarmsChk.addEventListener("change", () => {
    if (!localAlarms) return;
    localAlarms.muted = monMuteAlarmsChk.checked;
    scheduleAlarmSync();
  });

  monSoundProfileSelect.addEventListener("change", async () => {
    if (!client) return;
    if (localAlarms) localAlarms.sound_profile = monSoundProfileSelect.value;
    await client.patch({ alarms: { sound_profile: monSoundProfileSelect.value } });
    showToast("Alarm sound profile updated");
  });

  document.getElementById("btnTestRedAlarm").addEventListener("click", async () => {
    await audio.playTestAlarm("critical");
    syncAudioUI();
  });

  document.getElementById("btnTestYellowAlarm").addEventListener("click", async () => {
    await audio.playTestAlarm("warning");
    syncAudioUI();
  });

  function wireAudioUpload(btnId, inputId, clearBtn, tier) {
    const btn = document.getElementById(btnId);
    const inp = document.getElementById(inputId);
    btn.addEventListener("click", () => inp.click());
    inp.addEventListener("change", async () => {
      const file = inp.files && inp.files[0];
      if (!file || !client) return;
      try {
        await client.uploadAlarmAudio(tier, file);
        showToast(`Uploaded custom ${tier} alarm clip`);
      } catch (err) {
        showToast(err.message || "Audio upload failed");
      } finally {
        inp.value = "";
      }
    });
    clearBtn.addEventListener("click", async () => {
      if (!client) return;
      await client.deleteAlarmAudio(tier);
      showToast(`Cleared custom ${tier} alarm clip`);
    });
  }
  wireAudioUpload("btnUploadRedAudio", "monUploadRedAudio", btnClearRedAudio, "red");
  wireAudioUpload("btnUploadYellowAudio", "monUploadYellowAudio", btnClearYellowAudio, "yellow");

  // ---- Boot & Connect Session ----
  async function boot() {
    if (!sessionId) {
      const env = await App.createSession();
      sessionId = App.saveSessionId(env.session_id);
      window.history.replaceState({}, "", App.buildPageHref("/monitor", sessionId));
    } else if (!App.getUrlParam("id")) {
      window.history.replaceState({}, "", App.buildPageHref("/monitor", sessionId));
    }

    App.initNavbar(sessionId);
    App.initSessionPairingCard(monitorQrCard, sessionId, "control");

    client = new App.SessionClient(sessionId, "monitor", {
      onState: (state, clients) => {
        currentState = state;
        renderVitals(state);
        if (clients) {
          const n = clients.total || 1;
          connText.textContent = `Live · ${n} ${n === 1 ? "device" : "devices"}`;
        }
      },
      onStatus: (status) => {
        connPill.className = `conn-pill mp70-conn-pill ${status}`;
        if (status === "connected") {
          const n = (client.lastClients && client.lastClients.total) || 1;
          connText.textContent = `Live · ${n} ${n === 1 ? "device" : "devices"}`;
        } else if (status === "reconnecting") {
          connText.textContent = "Reconnecting…";
        } else {
          connText.textContent = "Offline";
        }
      },
    });
    client.start();

    setInterval(refreshAlarmsOnly, 1000);
  }

  boot();
})();
