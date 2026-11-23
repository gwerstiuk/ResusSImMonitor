/**
 * ResusSim Monitor - Live Patient Monitor display controller.
 * Manages real-time SSE sync, waveforms, SpO2-pitched QRS tones,
 * high/low parameter alarm evaluation (visual + audio), Display Settings,
 * and Alarm Limits drawer.
 */

(function () {
  "use strict";

  const App = window.ResusApp;
  const audio = new window.MonitorAudioEngine();

  let sessionId = App.getSavedSessionId();
  let client = null;
  let currentState = null;
  let lastAlarmEval = null;
  let fontScale = 1;
  let showRhythmName = false;
  let alarmDrawerDirty = false;
  let toastTimer = null;

  // DOM Elements
  const connPill = document.getElementById("connPill");
  const connText = document.getElementById("connText");
  const alarmBanner = document.getElementById("alarmBanner");
  const alarmBannerPills = document.getElementById("alarmBannerPills");
  const bannerSilenceText = document.getElementById("bannerSilenceText");
  const btnBannerSilence = document.getElementById("btnBannerSilence");
  const btnBannerLimits = document.getElementById("btnBannerLimits");

  const cardHr = document.getElementById("cardHr");
  const cardSpo2 = document.getElementById("cardSpo2");
  const cardBp = document.getElementById("cardBp");
  const cardEtco2 = document.getElementById("cardEtco2");

  const vsHr = document.getElementById("vsHr");
  const vsSpo2 = document.getElementById("vsSpo2");
  const vsSbp = document.getElementById("vsSbp");
  const vsDbp = document.getElementById("vsDbp");
  const vsMap = document.getElementById("vsMap");
  const vsEtco2 = document.getElementById("vsEtco2");
  const vsRr = document.getElementById("vsRr");
  const rrWrap = document.getElementById("rrWrap");
  const etco2UnitsLabel = document.getElementById("etco2UnitsLabel");
  const ecgLeadLabel = document.getElementById("ecgLeadLabel");
  const spo2FooterNote = document.getElementById("spo2FooterNote");
  const etco2FooterNote = document.getElementById("etco2FooterNote");
  const heartDot = document.getElementById("heartDot");

  const limitsHr = document.getElementById("limitsHr");
  const limitsSpo2 = document.getElementById("limitsSpo2");
  const limitsBp = document.getElementById("limitsBp");
  const limitsEtco2 = document.getElementById("limitsEtco2");

  const badgeHr = document.getElementById("badgeHr");
  const badgeSpo2 = document.getElementById("badgeSpo2");
  const badgeBp = document.getElementById("badgeBp");
  const badgeEtco2 = document.getElementById("badgeEtco2");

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
  const monitorAlarmRows = document.getElementById("monitorAlarmRows");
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

  // Initialize 60 FPS sweep-bar waveform engine
  const engine = new window.PatientWaveformEngine(
    {
      ecg: document.getElementById("canvasEcg"),
      pleth: document.getElementById("canvasPleth"),
      bp: document.getElementById("canvasBp"),
      etco2: document.getElementById("canvasEtco2"),
    },
    {
      sweepSeconds: 6.5,
      onHeartbeat: (vitals) => {
        // Pulse heart icon
        if (heartDot) {
          heartDot.classList.add("beat");
          setTimeout(() => heartDot.classList.remove("beat"), 110);
        }
        // Play SpO2-pitched QRS tone
        audio.playHeartbeat(vitals.spo2);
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
      if (!audio.unlocked) {
        audioHint.hidden = false;
      }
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

  // ---- Drawers ----
  function closeAllDrawers() {
    drawerBackdrop.hidden = true;
    displayDrawer.hidden = true;
    alarmDrawer.hidden = true;
    alarmDrawerDirty = false;
  }

  function openDrawer(drawerEl) {
    closeAllDrawers();
    drawerBackdrop.hidden = false;
    drawerEl.hidden = false;
    if (drawerEl === alarmDrawer && currentState) {
      renderMonitorAlarmEditor(currentState);
    }
  }

  document.getElementById("btnOpenDisplay").addEventListener("click", () => openDrawer(displayDrawer));
  document.getElementById("btnOpenAlarms").addEventListener("click", () => openDrawer(alarmDrawer));
  btnBannerLimits.addEventListener("click", () => openDrawer(alarmDrawer));
  drawerBackdrop.addEventListener("click", closeAllDrawers);
  document.querySelectorAll("[data-close-drawers]").forEach((b) =>
    b.addEventListener("click", closeAllDrawers)
  );
  document.addEventListener("keydown", (e) => {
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
    "cardEtco2",
    "waveBoxEtco2",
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
      const basic = ["cardHr", "waveBoxEcg", "cardSpo2", "waveBoxPleth", "cardBp"].includes(id);
      setElementVisible(id, basic);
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
    fontScale = Math.min(1.5, Math.round((fontScale + 0.1) * 10) / 10);
    applyFontScale();
  });

  document.getElementById("btnFullscreen").addEventListener("click", () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });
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
    cardEl.classList.remove("alarm-warning", "alarm-critical");
    if (severity === "critical") cardEl.classList.add("alarm-critical");
    else if (severity === "warning") cardEl.classList.add("alarm-warning");
  }

  function setBadge(badgeEl, item) {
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
    const units = (state.display && state.display.etco2_units) || "mmHg";
    const arrest = App.isArrestRhythm(v.rhythm);
    const mapVal = App.calcMAP(v.sbp, v.dbp);

    engine.setVitals(v);

    // Numeric values (use spaced double en-dashes so dashes stay distinct in display fonts)
    const DASH = "– –";
    vsHr.textContent = arrest || v.hr <= 0 ? DASH : String(v.hr);
    vsSpo2.textContent = arrest || v.spo2 <= 0 ? DASH : String(v.spo2);
    vsSbp.textContent = arrest || v.sbp <= 0 ? DASH : String(v.sbp);
    vsDbp.textContent = arrest || v.sbp <= 0 ? DASH : String(v.dbp);
    vsMap.textContent = arrest || v.sbp <= 0 ? DASH : String(mapVal);

    etco2UnitsLabel.textContent = units;
    vsEtco2.textContent = v.etco2 <= 0 ? DASH : App.formatEtco2(v.etco2, units);
    vsRr.textContent = v.rr <= 0 ? DASH : String(v.rr);

    // Footers
    const rhythmObj = App.RHYTHM_MAP[v.rhythm];
    ecgLeadLabel.textContent =
      showRhythmName && rhythmObj ? `Lead II · ${rhythmObj.name}` : "Lead II";
    spo2FooterNote.textContent = !arrest && v.sbp > 0 && v.sbp < 100 ? "Low perfusion" : "";
    etco2FooterNote.textContent = "";

    // Card header alarm limit indicators
    const fmtEt = (kpa) => App.formatEtco2(kpa, units);
    limitsHr.innerHTML = limitStackHtml(a.hr);
    limitsSpo2.innerHTML = limitStackHtml(a.spo2);
    limitsBp.innerHTML =
      limitStackHtml(a.sbp, "S") + limitStackHtml(a.dbp, "D") + limitStackHtml(a.map, "M");
    limitsEtco2.innerHTML = limitStackHtml(a.etco2, "CO₂", fmtEt) + limitStackHtml(a.rr, "RR");

    // Unit button active highlights
    document.getElementById("btnUnitKpa").classList.toggle("btn-active", units === "kPa");
    document.getElementById("btnUnitMmhg").classList.toggle("btn-active", units === "mmHg");

    refreshAlarmsOnly();

    // Keep alarm drawer live status updated if open and user isn't editing it
    if (!alarmDrawer.hidden && !alarmDrawerDirty && !alarmDrawer.contains(document.activeElement)) {
      renderMonitorAlarmEditor(state);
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
    lastAlarmEval = evalRes;

    // 1. Update audio engine
    audio.setAlarmState(evalRes.highestSeverity, evalRes.shouldSound);

    // 2. Top Alarm Banner
    const prevHasBanner = document.body.classList.contains("has-alarm-banner");
    document.body.classList.toggle("has-alarm-banner", evalRes.hasAny);
    if (evalRes.hasAny) {
      alarmBanner.hidden = false;
      alarmBanner.className = `alarm-banner severity-${evalRes.highestSeverity}`;
      alarmBannerPills.innerHTML = evalRes.active
        .map((it) => `<span class="alarm-pill ${it.severity}">${it.message}</span>`)
        .join("");
      if (evalRes.isMuted) {
        bannerSilenceText.hidden = false;
        bannerSilenceText.textContent = "Audio muted";
        btnBannerSilence.textContent = "🔔 Unmute Audio";
      } else if (evalRes.isSilenced) {
        bannerSilenceText.hidden = false;
        bannerSilenceText.textContent = `Silenced ${formatMMSS(evalRes.silenceRemainingSec)}`;
        btnBannerSilence.textContent = "🔔 Resume Audio";
      } else {
        bannerSilenceText.hidden = true;
        btnBannerSilence.textContent = "🔇 Silence 2 min";
      }
    } else {
      alarmBanner.hidden = true;
    }
    if (prevHasBanner !== evalRes.hasAny) {
      requestAnimationFrame(() => engine.resizeAll());
    }

    // 3. Bottom Alarm Bell button
    btnAlarmBell.classList.remove("silenced", "muted-alarm");
    if (evalRes.isMuted) {
      btnAlarmBell.classList.add("muted-alarm");
      alarmBellIcon.textContent = "🔕";
      alarmBellText.textContent = "Alarms Muted";
    } else if (evalRes.isSilenced) {
      btnAlarmBell.classList.add("silenced");
      alarmBellIcon.textContent = "🔕";
      alarmBellText.textContent = `Silenced ${formatMMSS(evalRes.silenceRemainingSec)}`;
    } else {
      alarmBellIcon.textContent = "🔔";
      alarmBellText.textContent = evalRes.hasAny ? "Silence 2m" : "Alarms On";
    }

    // 4. Individual Vital Card Flashing + Badges
    const bp = evalRes.byParam;
    const arrest = bp.arrest || null;

    applyCardAlarmClass(cardHr, worstSeverity([arrest, bp.hr]));
    setBadge(badgeHr, arrest || bp.hr);

    applyCardAlarmClass(cardSpo2, worstSeverity([arrest, bp.spo2]));
    setBadge(badgeSpo2, arrest ? { label: "NO PULSE", severity: "critical" } : bp.spo2);

    const bpAlarm = bp.sbp || bp.map || bp.dbp || null;
    applyCardAlarmClass(cardBp, worstSeverity([arrest, bp.sbp, bp.dbp, bp.map]));
    setBadge(
      badgeBp,
      arrest ? { label: "NO BP", severity: "critical" } : bpAlarm
    );
    setSubBreach(vsSbp, bp.sbp);
    setSubBreach(vsDbp, bp.dbp);
    setSubBreach(vsMap, bp.map);

    const respAlarm = bp.rr || bp.etco2 || null;
    applyCardAlarmClass(cardEtco2, worstSeverity([bp.rr, bp.etco2]));
    setBadge(badgeEtco2, respAlarm);
    setSubBreach(vsEtco2, bp.etco2);
    setSubBreach(rrWrap, bp.rr);
  }

  // ---- Monitor Alarm Limits Drawer ----
  function renderMonitorAlarmEditor(state) {
    const units = (state.display && state.display.etco2_units) || "mmHg";
    const evalRes = App.evaluateAlarms(state.vitals, state.alarms, state.display, client.nowMs());
    monArrestAlarmChk.checked = state.alarms.arrest_alarm !== false;
    monRedForAllChk.checked = Boolean(state.alarms.red_for_all);
    monMuteAlarmsChk.checked = Boolean(state.alarms.muted);
    monSoundProfileSelect.value = state.alarms.sound_profile || "philips_traditional";

    const hasRed = Boolean(state.alarms.custom_red_url);
    const hasYellow = Boolean(state.alarms.custom_yellow_url);
    monRedAudioStatus.textContent = hasRed ? "Custom clip loaded" : "Using built-in MP30";
    monRedAudioStatus.classList.toggle("loaded", hasRed);
    btnClearRedAudio.hidden = !hasRed;
    monYellowAudioStatus.textContent = hasYellow ? "Custom clip loaded" : "Using built-in MP30";
    monYellowAudioStatus.classList.toggle("loaded", hasYellow);
    btnClearYellowAudio.hidden = !hasYellow;

    monitorAlarmRows.innerHTML = App.ALARM_PARAMS.map((meta) => {
      const cfg = state.alarms[meta.key] || { enabled: true, low: 0, high: 100 };
      const isEtco2 = meta.key === "etco2";
      const unitStr = isEtco2 ? units : meta.unit;
      const lowDisp = isEtco2 ? App.etco2ToDisplayNumber(cfg.low, units) : cfg.low;
      const highDisp = isEtco2 ? App.etco2ToDisplayNumber(cfg.high, units) : cfg.high;
      const maxAttr = isEtco2 ? (units === "mmHg" ? 150 : 20) : meta.max;
      const stepAttr = isEtco2 ? (units === "mmHg" ? 1 : 0.1) : meta.step;

      const breach = evalRes.byParam[meta.key];
      const rowCls = !cfg.enabled
        ? "disabled"
        : breach
        ? `breach-${breach.severity}`
        : "";
      const pillCls = !cfg.enabled ? "off" : breach ? breach.severity : "ok";
      const pillTxt = !cfg.enabled
        ? "OFF"
        : breach
        ? breach.direction === "high"
          ? "▲ HIGH"
          : "▼ LOW"
        : "OK";

      return `<div class="alarm-row ${rowCls}" data-mon-alarm="${meta.key}">
        <input type="checkbox" class="mon-al-en" ${cfg.enabled ? "checked" : ""} aria-label="Enable ${meta.label} alarm" />
        <div class="alarm-param-name">
          <strong class="dot-${meta.color}">${meta.shortLabel}</strong>
          <small>${unitStr}</small>
        </div>
        <input type="number" class="alarm-num-input mon-al-low" min="0" max="${maxAttr}" step="${stepAttr}" value="${lowDisp}" aria-label="${meta.label} low limit" />
        <input type="number" class="alarm-num-input mon-al-high" min="0" max="${maxAttr}" step="${stepAttr}" value="${highDisp}" aria-label="${meta.label} high limit" />
        <span class="alarm-status-pill ${pillCls}">${pillTxt}</span>
      </div>`;
    }).join("");

    monitorAlarmRows.querySelectorAll("input").forEach((inp) => {
      inp.addEventListener("input", () => {
        alarmDrawerDirty = true;
      });
      inp.addEventListener("change", () => {
        alarmDrawerDirty = true;
      });
    });
  }

  monArrestAlarmChk.addEventListener("change", () => {
    alarmDrawerDirty = true;
  });
  monRedForAllChk.addEventListener("change", () => {
    alarmDrawerDirty = true;
  });
  monMuteAlarmsChk.addEventListener("change", () => {
    alarmDrawerDirty = true;
  });

  monSoundProfileSelect.addEventListener("change", async () => {
    if (!client) return;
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
        alarmDrawerDirty = false;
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
      alarmDrawerDirty = false;
      await client.deleteAlarmAudio(tier);
      showToast(`Cleared custom ${tier} alarm clip`);
    });
  }
  wireAudioUpload("btnUploadRedAudio", "monUploadRedAudio", btnClearRedAudio, "red");
  wireAudioUpload("btnUploadYellowAudio", "monUploadYellowAudio", btnClearYellowAudio, "yellow");

  function collectMonitorAlarmPatch() {
    const units = (currentState && currentState.display && currentState.display.etco2_units) || "mmHg";
    const alarmsPatch = {
      arrest_alarm: monArrestAlarmChk.checked,
      red_for_all: monRedForAllChk.checked,
      muted: monMuteAlarmsChk.checked,
      sound_profile: monSoundProfileSelect.value,
    };
    monitorAlarmRows.querySelectorAll("[data-mon-alarm]").forEach((row) => {
      const key = row.getAttribute("data-mon-alarm");
      const enabled = row.querySelector(".mon-al-en").checked;
      let low = parseFloat(row.querySelector(".mon-al-low").value);
      let high = parseFloat(row.querySelector(".mon-al-high").value);
      if (Number.isNaN(low)) low = 0;
      if (Number.isNaN(high)) high = low;
      if (low > high) [low, high] = [high, low];
      if (key === "etco2") {
        low = App.etco2FromDisplayNumber(low, units);
        high = App.etco2FromDisplayNumber(high, units);
      }
      alarmsPatch[key] = { enabled, low, high };
    });
    return alarmsPatch;
  }

  document.getElementById("btnSaveMonitorAlarms").addEventListener("click", async () => {
    if (!client) return;
    try {
      const alarmsPatch = collectMonitorAlarmPatch();
      alarmDrawerDirty = false;
      await client.patch({ alarms: alarmsPatch });
      showToast("Alarm limits saved & synced");
    } catch (err) {
      showToast(err.message || "Failed to save alarm limits");
    }
  });

  document.querySelectorAll("[data-alarm-profile]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const prof = App.ALARM_PROFILES[btn.getAttribute("data-alarm-profile")];
      if (!prof || !client) return;
      alarmDrawerDirty = false;
      await client.patch({ alarms: prof.alarms });
      showToast(`Applied ${prof.name} alarm limits`);
    });
  });

  document.getElementById("monEnableAllAlarms").addEventListener("click", async () => {
    if (!client) return;
    const p = { arrest_alarm: true };
    App.ALARM_PARAMS.forEach((m) => (p[m.key] = { enabled: true }));
    alarmDrawerDirty = false;
    await client.patch({ alarms: p });
    showToast("All alarms enabled");
  });

  document.getElementById("monDisableAllAlarms").addEventListener("click", async () => {
    if (!client) return;
    const p = { arrest_alarm: false };
    App.ALARM_PARAMS.forEach((m) => (p[m.key] = { enabled: false }));
    alarmDrawerDirty = false;
    await client.patch({ alarms: p });
    showToast("All alarms disabled");
  });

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
        connPill.className = `conn-pill ${status}`;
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

    // Tick every second to update alarm silence countdown & auto-resume audio
    setInterval(refreshAlarmsOnly, 1000);
  }

  boot();
})();
