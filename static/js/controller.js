/**
 * ResusSim Monitor - Remote Controller page logic.
 * Manages all 18 rhythms, 6 vital sign sliders, Quick Settings presets,
 * Worsening/Improving Shock adjustments, real-time synced High/Low Alarm
 * threshold editor, and QR code sharing.
 */

(function () {
  "use strict";

  const App = window.ResusApp;

  let sessionId = App.getSavedSessionId();
  let client = null;
  let liveState = null;
  let activeTransition = null;
  let draftVitals = { ...App.DEFAULT_VITALS };
  let firstSyncDone = false;
  let liveSyncTimer = null;
  let alarmDirty = false;
  let toastTimer = null;

  // DOM
  const connPill = document.getElementById("connPill");
  const connText = document.getElementById("connText");
  const ctrlAlarmBanner = document.getElementById("ctrlAlarmBanner");
  const ctrlAlarmPills = document.getElementById("ctrlAlarmPills");
  const ctrlSilenceText = document.getElementById("ctrlSilenceText");
  const btnCtrlSilence = document.getElementById("btnCtrlSilence");

  const btnToggleQuick = document.getElementById("btnToggleQuick");
  const quickPanel = document.getElementById("quickPanel");
  const quickArrow = document.getElementById("quickArrow");
  const quickGrid = document.getElementById("quickGrid");

  const rhythmSelect = document.getElementById("rhythmSelect");
  const chkLinkBp = document.getElementById("chkLinkBp");
  const chkLiveSync = document.getElementById("chkLiveSync");
  const ctrlEtco2Unit = document.getElementById("ctrlEtco2Unit");
  const hintMap = document.getElementById("hint_map");

  const ctrlAlarmRows = document.getElementById("ctrlAlarmRows");
  const ctrlArrestAlarmChk = document.getElementById("ctrlArrestAlarmChk");
  const ctrlRedForAllChk = document.getElementById("ctrlRedForAllChk");
  const ctrlMuteAlarmsChk = document.getElementById("ctrlMuteAlarmsChk");
  const ctrlSoundProfileSelect = document.getElementById("ctrlSoundProfileSelect");
  const ctrlAudioClipStatus = document.getElementById("ctrlAudioClipStatus");

  App.ALARM_SOUND_PROFILES.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    ctrlSoundProfileSelect.appendChild(opt);
  });

  const ctrlQrCard = document.getElementById("ctrlQrCard");
  const ctrlBackdrop = document.getElementById("ctrlBackdrop");
  const ctrlDisplayDrawer = document.getElementById("ctrlDisplayDrawer");
  const ctrlColorPicker = document.getElementById("ctrlColorPicker");

  const trendBox = document.getElementById("trendBox");
  const trendActiveBar = document.getElementById("trendActiveBar");
  const trendCountdown = document.getElementById("trendCountdown");
  const trendTargets = document.getElementById("trendTargets");
  const trendProgressFill = document.getElementById("trendProgressFill");
  const btnCancelTrend = document.getElementById("btnCancelTrend");

  const FIELDS = ["hr", "rr", "spo2", "sbp", "dbp", "etco2"];

  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2000);
  }

  function currentUnits() {
    return (liveState && liveState.display && liveState.display.etco2_units) || "mmHg";
  }

  // ---- Build Rhythm Dropdown ----
  App.RHYTHM_GROUPS.forEach((group) => {
    const og = document.createElement("optgroup");
    og.label = group.label;
    group.options.forEach((opt) => {
      const o = document.createElement("option");
      o.value = opt.id;
      o.textContent = opt.name;
      og.appendChild(o);
    });
    rhythmSelect.appendChild(og);
  });

  // ---- Build Quick Settings Grid ----
  App.QUICK_PRESETS.forEach((preset) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `quick-btn${preset.danger ? " danger" : ""}`;
    btn.innerHTML = `<span class="q-title">${preset.title}</span><span class="q-sub">${preset.subtitle}</span>`;
    btn.addEventListener("click", async () => {
      if (!client) return;
      const merged = { ...(liveState ? liveState.vitals : draftVitals), ...preset.vitals };
      draftVitals = { ...merged };
      syncDraftControls();
      quickPanel.hidden = true;
      btnToggleQuick.setAttribute("aria-expanded", "false");
      quickArrow.textContent = "▾";
      await client.patch({ vitals: merged });
      showToast(`Applied preset: ${preset.title}`);
    });
    quickGrid.appendChild(btn);
  });

  btnToggleQuick.addEventListener("click", () => {
    const opening = quickPanel.hidden;
    quickPanel.hidden = !opening;
    btnToggleQuick.setAttribute("aria-expanded", String(opening));
    quickArrow.textContent = opening ? "▴" : "▾";
  });

  // ---- Draft Vitals <-> Sliders ----
  function syncDraftControls() {
    const units = currentUnits();
    rhythmSelect.value = draftVitals.rhythm || "r_sr";
    ctrlEtco2Unit.textContent = units;

    // Configure ETCO2 input & range bounds for active unit
    const etDraft = document.getElementById("draft_etco2");
    const etRange = document.getElementById("range_etco2");
    const etStepMinus = document.querySelector('[data-step="etco2"][data-delta^="-"]');
    const etStepPlus = document.querySelector('[data-step="etco2"]:not([data-delta^="-"])');
    if (units === "mmHg") {
      etDraft.max = "150";
      etDraft.step = "1";
      etRange.max = "150";
      etRange.step = "1";
      if (etStepMinus) etStepMinus.dataset.delta = "-1";
      if (etStepPlus) etStepPlus.dataset.delta = "1";
    } else {
      etDraft.max = "20";
      etDraft.step = "0.1";
      etRange.max = "20";
      etRange.step = "0.1";
      if (etStepMinus) etStepMinus.dataset.delta = "-0.1";
      if (etStepPlus) etStepPlus.dataset.delta = "0.1";
    }

    FIELDS.forEach((f) => {
      const draftEl = document.getElementById(`draft_${f}`);
      const rangeEl = document.getElementById(`range_${f}`);
      const val =
        f === "etco2"
          ? App.etco2ToDisplayNumber(draftVitals.etco2, units)
          : Math.round(Number(draftVitals[f]) || 0);
      if (document.activeElement !== draftEl) {
        draftEl.value = f === "etco2" && units === "kPa" ? val.toFixed(1) : String(val);
      }
      if (document.activeElement !== rangeEl) {
        rangeEl.value = String(val);
      }

      // Highlight modified fields compared to live monitor state
      if (liveState) {
        const liveVal =
          f === "etco2"
            ? App.etco2ToDisplayNumber(liveState.vitals.etco2, units)
            : Math.round(Number(liveState.vitals[f]) || 0);
        draftEl.classList.toggle("modified", Math.abs(val - liveVal) > 0.01);
      }
    });

    const draftMap = App.calcMAP(draftVitals.sbp, draftVitals.dbp);
    hintMap.textContent = draftVitals.sbp > 0 ? `MAP: ${draftMap}` : "MAP: ——";
  }

  function setDraftField(field, rawValue) {
    const units = currentUnits();
    if (field === "etco2") {
      const maxDisp = units === "mmHg" ? 150 : 20;
      const clampedDisp = App.clamp(Number(rawValue) || 0, 0, maxDisp);
      draftVitals.etco2 = App.etco2FromDisplayNumber(clampedDisp, units);
    } else if (field === "sbp") {
      const oldSbp = Number(draftVitals.sbp) || 0;
      const newSbp = Math.round(App.clamp(Number(rawValue) || 0, 0, 250));
      const delta = newSbp - oldSbp;
      draftVitals.sbp = newSbp;
      if (chkLinkBp.checked && oldSbp > 0 && newSbp > 0) {
        draftVitals.dbp = Math.round(App.clamp((Number(draftVitals.dbp) || 0) + delta, 0, newSbp));
      } else if (draftVitals.dbp > newSbp) {
        draftVitals.dbp = newSbp;
      }
    } else if (field === "dbp") {
      const newDbp = Math.round(App.clamp(Number(rawValue) || 0, 0, 250));
      draftVitals.dbp = newDbp;
      if (newDbp > draftVitals.sbp) {
        draftVitals.sbp = newDbp;
      }
    } else {
      const limits = { hr: 250, rr: 60, spo2: 100 };
      draftVitals[field] = Math.round(App.clamp(Number(rawValue) || 0, 0, limits[field] || 250));
    }

    syncDraftControls();
    maybeLivePush();
  }

  function maybeLivePush() {
    if (!chkLiveSync.checked || !client) return;
    clearTimeout(liveSyncTimer);
    liveSyncTimer = setTimeout(() => {
      client.patch({ vitals: draftVitals }).catch(() => {});
    }, 90);
  }

  FIELDS.forEach((f) => {
    const draftEl = document.getElementById(`draft_${f}`);
    const rangeEl = document.getElementById(`range_${f}`);
    const curBtn = document.getElementById(`cur_${f}`);

    rangeEl.addEventListener("input", () => setDraftField(f, rangeEl.value));
    draftEl.addEventListener("change", () => setDraftField(f, draftEl.value));
    curBtn.addEventListener("click", () => {
      if (!liveState) return;
      draftVitals[f] = liveState.vitals[f];
      syncDraftControls();
      showToast(`Reset ${f.toUpperCase()} draft to current monitor value`);
    });
  });

  document.querySelectorAll(".step-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const field = btn.dataset.step;
      const delta = parseFloat(btn.dataset.delta);
      const units = currentUnits();
      const cur =
        field === "etco2"
          ? App.etco2ToDisplayNumber(draftVitals.etco2, units)
          : Number(draftVitals[field]) || 0;
      setDraftField(field, Math.round((cur + delta) * 10) / 10);
    });
  });

  rhythmSelect.addEventListener("change", () => {
    const id = rhythmSelect.value;
    draftVitals.rhythm = id;
    const meta = App.RHYTHM_MAP[id];
    if (meta && meta.defaults) {
      draftVitals = { ...draftVitals, ...meta.defaults, rhythm: id };
    }
    syncDraftControls();
    maybeLivePush();
  });

  // Apply new settings (immediately overrides any active gradual transition!)
  document.getElementById("btnApplyVitals").addEventListener("click", async () => {
    if (!client) return;
    const wasTrending = Boolean(activeTransition);
    try {
      await client.patch({ vitals: draftVitals });
      showToast(
        wasTrending
          ? "Applied immediately (overrode timer)"
          : "Updated patient monitor vitals"
      );
    } catch (err) {
      showToast(err.message || "Update failed");
    }
  });

  // Microwave-style gradual transition (+10s / +30s / +1m — tapping again adds time!)
  document.querySelectorAll("[data-trend-add]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!client) return;
      const addSec = parseInt(btn.getAttribute("data-trend-add"), 10);
      if (!addSec || addSec <= 0) return;
      try {
        const env = await client.addTransitionTime(addSec, draftVitals);
        const remSec = env.transition
          ? Math.max(1, Math.round((env.transition.ends_at - client.nowMs()) / 1000))
          : addSec;
        showToast(`Trending to new settings over ${formatMMSS(remSec)}`);
      } catch (err) {
        showToast(err.message || "Could not start timed transition");
      }
    });
  });

  if (btnCancelTrend) {
    btnCancelTrend.addEventListener("click", async () => {
      if (!client) return;
      try {
        await client.cancelTransition();
        showToast("Gradual transition stopped at current values");
      } catch (err) {
        showToast(err.message || "Could not stop transition");
      }
    });
  }

  function renderTransitionUI() {
    if (!trendActiveBar || !trendBox) return;
    if (!activeTransition || !client) {
      trendBox.classList.remove("active");
      trendActiveBar.hidden = true;
      return;
    }
    const now = client.nowMs();
    const remMs = Math.max(0, activeTransition.ends_at - now);
    const totalMs = Math.max(1, activeTransition.total_duration_ms);
    if (remMs <= 0) {
      trendBox.classList.remove("active");
      trendActiveBar.hidden = true;
      return;
    }

    trendBox.classList.add("active");
    trendActiveBar.hidden = false;
    const remSec = Math.ceil(remMs / 1000);
    trendCountdown.textContent = `⏱ ${formatMMSS(remSec)} remaining`;
    const pct = Math.min(100, Math.max(0, ((totalMs - remMs) / totalMs) * 100));
    trendProgressFill.style.width = `${pct.toFixed(1)}%`;

    if (liveState && activeTransition.target_vitals) {
      const cur = liveState.vitals;
      const tgt = activeTransition.target_vitals;
      const units = currentUnits();
      const diffs = [];
      if (cur.hr !== tgt.hr) diffs.push(`HR → ${tgt.hr}`);
      if (cur.spo2 !== tgt.spo2) diffs.push(`SpO₂ → ${tgt.spo2}%`);
      if (cur.sbp !== tgt.sbp || cur.dbp !== tgt.dbp) diffs.push(`BP → ${tgt.sbp}/${tgt.dbp}`);
      if (cur.rr !== tgt.rr) diffs.push(`RR → ${tgt.rr}`);
      if (App.formatEtco2(cur.etco2, units) !== App.formatEtco2(tgt.etco2, units)) {
        diffs.push(`EtCO₂ → ${App.formatEtco2(tgt.etco2, units)}`);
      }
      if (cur.rhythm !== tgt.rhythm) {
        const rName = (App.RHYTHM_MAP[tgt.rhythm] && App.RHYTHM_MAP[tgt.rhythm].name) || tgt.rhythm;
        diffs.push(`Rhythm → ${rName}`);
      }
      trendTargets.textContent = diffs.length ? diffs.join(" · ") : "Holding target…";
    }
  }

  // Remotely trigger NBP Cuff cycle on Monitor
  const btnCtrlTriggerNbp = document.getElementById("btnCtrlTriggerNbp");
  if (btnCtrlTriggerNbp) {
    btnCtrlTriggerNbp.addEventListener("click", async () => {
      if (!client || !liveState) return;
      const nextTrig = (Number(liveState.nbp && liveState.nbp.trigger_id) || 0) + 1;
      try {
        await client.patch({ nbp: { trigger_id: nextTrig } });
        showToast("Triggered NBP cuff inflation on monitor");
      } catch (err) {
        showToast(err.message || "Could not trigger NBP");
      }
    });
  }

  // Worsening / Reset / Improving Shock
  document.getElementById("btnWorseningShock").addEventListener("click", () => {
    draftVitals.hr = App.clamp((Number(draftVitals.hr) || 0) + 5, 0, 250);
    draftVitals.rr = App.clamp((Number(draftVitals.rr) || 0) + 2, 0, 60);
    draftVitals.sbp = App.clamp((Number(draftVitals.sbp) || 0) - 5, 0, 250);
    draftVitals.dbp = App.clamp((Number(draftVitals.dbp) || 0) - 5, 0, draftVitals.sbp);
    syncDraftControls();
    maybeLivePush();
  });

  document.getElementById("btnImprovingShock").addEventListener("click", () => {
    draftVitals.hr = App.clamp((Number(draftVitals.hr) || 0) - 5, 0, 250);
    draftVitals.rr = App.clamp((Number(draftVitals.rr) || 0) - 2, 0, 60);
    draftVitals.sbp = App.clamp((Number(draftVitals.sbp) || 0) + 5, 0, 250);
    draftVitals.dbp = App.clamp((Number(draftVitals.dbp) || 0) + 5, 0, draftVitals.sbp);
    syncDraftControls();
    maybeLivePush();
  });

  document.getElementById("btnStageReset").addEventListener("click", () => {
    draftVitals = { ...App.DEFAULT_VITALS };
    syncDraftControls();
    showToast("Defaults staged — click Apply new settings to push");
  });

  // ---- Live Values & Alarm Banner ----
  function formatMMSS(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function updateAlarmBannerOnly(state) {
    const evalRes = App.evaluateAlarms(state.vitals, state.alarms, state.display, client.nowMs());
    if (evalRes.hasAny) {
      ctrlAlarmBanner.hidden = false;
      ctrlAlarmBanner.className = `alarm-banner severity-${evalRes.highestSeverity}`;
      ctrlAlarmPills.innerHTML = evalRes.active
        .map((it) => `<span class="alarm-pill ${it.severity}">${it.message}</span>`)
        .join("");
      if (evalRes.isMuted) {
        ctrlSilenceText.hidden = false;
        ctrlSilenceText.textContent = "Monitor audio muted";
        btnCtrlSilence.textContent = "🔔 Unmute Audio";
      } else if (evalRes.isSilenced) {
        ctrlSilenceText.hidden = false;
        ctrlSilenceText.textContent = `Silenced ${formatMMSS(evalRes.silenceRemainingSec)}`;
        btnCtrlSilence.textContent = "🔔 Resume Audio";
      } else {
        ctrlSilenceText.hidden = true;
        btnCtrlSilence.textContent = "🔇 Silence Monitor 2 min";
      }
    } else {
      ctrlAlarmBanner.hidden = true;
    }
    return evalRes;
  }

  function renderLiveCurrents(state) {
    const v = state.vitals;
    const a = state.alarms;
    const units = currentUnits();
    const evalRes = updateAlarmBannerOnly(state);

    // Update current value badges & alarm tinting
    const curVals = {
      hr: v.hr,
      rr: v.rr,
      spo2: v.spo2,
      sbp: v.sbp,
      dbp: v.dbp,
      etco2: App.formatEtco2(v.etco2, units),
    };
    FIELDS.forEach((f) => {
      const btn = document.getElementById(`cur_${f}`);
      btn.textContent = String(curVals[f]);
      btn.classList.remove("alarm-warn", "alarm-crit");
      const breach = evalRes.byParam[f];
      if (breach) {
        btn.classList.add(breach.severity === "critical" ? "alarm-crit" : "alarm-warn");
      }
    });

    // Show configured alarm range hints on sliders
    const fmtHint = (key, fmt) => {
      const cfg = a[key];
      if (!cfg) return "";
      if (!cfg.enabled) return "Alarm OFF";
      const fn = fmt || ((x) => String(x));
      return `Alarm: ${fn(cfg.low)}–${fn(cfg.high)}`;
    };
    document.getElementById("hint_hr").textContent = fmtHint("hr");
    document.getElementById("hint_rr").textContent = fmtHint("rr");
    document.getElementById("hint_spo2").textContent = fmtHint("spo2");
    document.getElementById("hint_etco2").textContent = fmtHint("etco2", (k) =>
      App.formatEtco2(k, units)
    );

    // Unit button active state & synced vital colors in Display Settings drawer
    document.getElementById("btnCtrlKpa").classList.toggle("btn-active", units === "kPa");
    document.getElementById("btnCtrlMmhg").classList.toggle("btn-active", units === "mmHg");
    const resolvedColors = App.applyVitalColorsToDocument(state.display);
    if (ctrlColorPicker) {
      App.renderColorPicker(ctrlColorPicker, resolvedColors, async (channel, hex) => {
        if (!client) return;
        const next = { ...resolvedColors, [channel]: hex };
        App.applyVitalColorsToDocument({ colors: next });
        await client.patch({ display: { colors: { [channel]: hex } } });
        showToast("Updated monitor color");
      });
    }

    const ctrlLastNbpVal = document.getElementById("ctrlLastNbpVal");
    if (ctrlLastNbpVal && state.nbp) {
      const ns = Number(state.nbp.sbp) || 0;
      const nd = Number(state.nbp.dbp) || 0;
      const nm = App.calcMAP(ns, nd);
      ctrlLastNbpVal.textContent = ns > 0 ? `${ns}/${nd} (${nm}) mmHg` : "– –/– – (– –) mmHg";
    }

    if (!alarmDirty && !ctrlAlarmRows.contains(document.activeElement)) {
      renderAlarmEditor(state, evalRes);
    }
  }

  btnCtrlSilence.addEventListener("click", async () => {
    if (!client || !liveState) return;
    const evalRes = App.evaluateAlarms(
      liveState.vitals,
      liveState.alarms,
      liveState.display,
      client.nowMs()
    );
    if (evalRes.isMuted) {
      await client.patch({ alarms: { muted: false, silenced_until: 0 } });
      showToast("Monitor alarm audio unmuted");
    } else if (evalRes.isSilenced) {
      await client.clearSilence();
      showToast("Monitor alarm resumed");
    } else {
      await client.silence(120);
      showToast("Monitor alarms silenced for 2 minutes");
    }
  });

  // ---- High / Low Alarm Editor on Controller ----
  function renderAlarmEditor(state, evalRes) {
    const units = currentUnits();
    const v = state.vitals;
    const mapVal = App.calcMAP(v.sbp, v.dbp);
    const liveDisp = {
      hr: v.hr,
      spo2: v.spo2,
      sbp: v.sbp,
      dbp: v.dbp,
      map: mapVal,
      etco2: App.formatEtco2(v.etco2, units),
      rr: v.rr,
    };

    ctrlArrestAlarmChk.checked = state.alarms.arrest_alarm !== false;
    ctrlRedForAllChk.checked = Boolean(state.alarms.red_for_all);
    ctrlMuteAlarmsChk.checked = Boolean(state.alarms.muted);
    ctrlSoundProfileSelect.value = state.alarms.sound_profile || "philips_traditional";
    const clips = [];
    if (state.alarms.custom_red_url) clips.push("Custom Red clip loaded");
    if (state.alarms.custom_yellow_url) clips.push("Custom Yellow clip loaded");
    ctrlAudioClipStatus.textContent = clips.length
      ? clips.join(" · ")
      : "Default: Philips IntelliVue MP30 synthesized tones (upload MP3/WAV to override)";
    ctrlAudioClipStatus.classList.toggle("loaded", clips.length > 0);

    ctrlAlarmRows.innerHTML = App.ALARM_PARAMS.map((meta) => {
      const cfg = state.alarms[meta.key] || { enabled: true, low: 0, high: 100 };
      const isEtco2 = meta.key === "etco2";
      const unitStr = isEtco2 ? units : meta.unit;
      const lowDisp = isEtco2 ? App.etco2ToDisplayNumber(cfg.low, units) : cfg.low;
      const highDisp = isEtco2 ? App.etco2ToDisplayNumber(cfg.high, units) : cfg.high;
      const maxAttr = isEtco2 ? (units === "mmHg" ? 150 : 20) : meta.max;
      const stepAttr = isEtco2 ? (units === "mmHg" ? 1 : 0.1) : meta.step;

      const breach =
        meta.key === "spo2" ? evalRes.byParam.pleth || evalRes.byParam.spo2 : evalRes.byParam[meta.key];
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
          ? `▲ ${liveDisp[meta.key]}`
          : `▼ ${liveDisp[meta.key]}`
        : `${liveDisp[meta.key]}`;

      return `<div class="alarm-row ${rowCls}" data-ctrl-alarm="${meta.key}">
        <input type="checkbox" class="ctrl-al-en" ${cfg.enabled ? "checked" : ""} aria-label="Enable ${meta.label} alarm" />
        <div class="alarm-param-name">
          <strong class="dot-${meta.color}">${meta.label}</strong>
          <small>${unitStr}</small>
        </div>
        <input type="number" class="alarm-num-input ctrl-al-low" min="0" max="${maxAttr}" step="${stepAttr}" value="${lowDisp}" aria-label="${meta.label} low limit" />
        <input type="number" class="alarm-num-input ctrl-al-high" min="0" max="${maxAttr}" step="${stepAttr}" value="${highDisp}" aria-label="${meta.label} high limit" />
        <span class="alarm-status-pill ${pillCls}" title="${breach ? breach.message : "Within limits"}">${pillTxt}</span>
      </div>`;
    }).join("");

    ctrlAlarmRows.querySelectorAll("input[type='number']").forEach((inp) => {
      inp.addEventListener("input", () => {
        alarmDirty = true;
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          applyControllerAlarms();
        }
      });
    });

    ctrlAlarmRows.querySelectorAll(".ctrl-al-en").forEach((chk) => {
      chk.addEventListener("change", () => applyControllerAlarms());
    });
  }

  function collectControllerAlarmPatch() {
    const units = currentUnits();
    const alarmsPatch = {
      arrest_alarm: ctrlArrestAlarmChk.checked,
      red_for_all: ctrlRedForAllChk.checked,
      muted: ctrlMuteAlarmsChk.checked,
      sound_profile: ctrlSoundProfileSelect.value,
    };
    ctrlAlarmRows.querySelectorAll("[data-ctrl-alarm]").forEach((row) => {
      const key = row.getAttribute("data-ctrl-alarm");
      const enabled = row.querySelector(".ctrl-al-en").checked;
      let low = parseFloat(row.querySelector(".ctrl-al-low").value);
      let high = parseFloat(row.querySelector(".ctrl-al-high").value);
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

  async function applyControllerAlarms() {
    if (!client) return;
    try {
      const patch = collectControllerAlarmPatch();
      alarmDirty = false;
      await client.patch({ alarms: patch });
      showToast("Alarm limits updated on monitor");
    } catch (err) {
      showToast(err.message || "Could not update alarms");
    }
  }

  document.getElementById("btnApplyAlarms").addEventListener("click", applyControllerAlarms);
  ctrlArrestAlarmChk.addEventListener("change", applyControllerAlarms);
  ctrlRedForAllChk.addEventListener("change", applyControllerAlarms);
  ctrlMuteAlarmsChk.addEventListener("change", applyControllerAlarms);
  ctrlSoundProfileSelect.addEventListener("change", applyControllerAlarms);

  function wireCtrlUpload(btnId, inputId, tier) {
    const btn = document.getElementById(btnId);
    const inp = document.getElementById(inputId);
    btn.addEventListener("click", () => inp.click());
    inp.addEventListener("change", async () => {
      const file = inp.files && inp.files[0];
      if (!file || !client) return;
      try {
        alarmDirty = false;
        await client.uploadAlarmAudio(tier, file);
        showToast(`Uploaded custom ${tier} alarm clip to monitor`);
      } catch (err) {
        showToast(err.message || "Upload failed");
      } finally {
        inp.value = "";
      }
    });
  }
  wireCtrlUpload("btnCtrlUploadRed", "ctrlUploadRedAudio", "red");
  wireCtrlUpload("btnCtrlUploadYellow", "ctrlUploadYellowAudio", "yellow");

  document.querySelectorAll("[data-ctrl-profile]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const prof = App.ALARM_PROFILES[btn.getAttribute("data-ctrl-profile")];
      if (!prof || !client) return;
      alarmDirty = false;
      await client.patch({
        alarms: prof.alarms,
        display: { patient_type: prof.patientType || "adult" },
      });
      showToast(`Applied ${prof.name} alarm limits`);
    });
  });

  document.getElementById("ctrlEnableAllAlarms").addEventListener("click", async () => {
    if (!client) return;
    const p = { arrest_alarm: true };
    App.ALARM_PARAMS.forEach((m) => (p[m.key] = { enabled: true }));
    alarmDirty = false;
    await client.patch({ alarms: p });
    showToast("All alarms enabled");
  });

  document.getElementById("ctrlDisableAllAlarms").addEventListener("click", async () => {
    if (!client) return;
    const p = { arrest_alarm: false };
    App.ALARM_PARAMS.forEach((m) => (p[m.key] = { enabled: false }));
    alarmDirty = false;
    await client.patch({ alarms: p });
    showToast("All alarms disabled");
  });

  // ---- Display Settings Drawer ----
  function closeDrawer() {
    ctrlBackdrop.hidden = true;
    ctrlDisplayDrawer.hidden = true;
  }
  document.getElementById("btnCtrlDisplayDrawer").addEventListener("click", () => {
    ctrlBackdrop.hidden = false;
    ctrlDisplayDrawer.hidden = false;
  });
  document.getElementById("btnCloseCtrlDrawer").addEventListener("click", closeDrawer);
  ctrlBackdrop.addEventListener("click", closeDrawer);

  document.getElementById("btnCtrlKpa").addEventListener("click", () => {
    if (client) {
      alarmDirty = false;
      client.patch({ display: { etco2_units: "kPa" } });
    }
  });
  document.getElementById("btnCtrlMmhg").addEventListener("click", () => {
    if (client) {
      alarmDirty = false;
      client.patch({ display: { etco2_units: "mmHg" } });
    }
  });
  document.getElementById("btnCtrlToggleQr").addEventListener("click", () => {
    ctrlQrCard.hidden = !ctrlQrCard.hidden;
    closeDrawer();
  });

  const btnCtrlResetColors = document.getElementById("btnCtrlResetColors");
  if (btnCtrlResetColors) {
    btnCtrlResetColors.addEventListener("click", async () => {
      if (!client) return;
      await client.patch({ display: { colors: { ...App.DEFAULT_CHANNEL_COLORS } } });
      showToast("Restored default monitor colors");
    });
  }

  // ---- Boot & Connect Session ----
  async function boot() {
    if (!sessionId) {
      const env = await App.createSession();
      sessionId = App.saveSessionId(env.session_id);
      window.history.replaceState({}, "", App.buildPageHref("/control", sessionId));
    } else if (!App.getUrlParam("id")) {
      window.history.replaceState({}, "", App.buildPageHref("/control", sessionId));
    }

    App.initNavbar(sessionId);
    App.initSessionPairingCard(ctrlQrCard, sessionId, "monitor");

    client = new App.SessionClient(sessionId, "controller", {
      onState: (state, clients, transition) => {
        const prevUnits = currentUnits();
        liveState = state;
        activeTransition = transition || null;
        if (!firstSyncDone) {
          draftVitals = { ...state.vitals };
          firstSyncDone = true;
          syncDraftControls();
        } else if (prevUnits !== currentUnits()) {
          syncDraftControls();
        } else {
          syncDraftControls();
        }
        renderLiveCurrents(state);
        renderTransitionUI();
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

    // Update silence countdown every second & transition progress smoothly every 250ms
    setInterval(() => {
      if (liveState && client) updateAlarmBannerOnly(liveState);
    }, 1000);
    setInterval(() => {
      if (activeTransition) renderTransitionUI();
    }, 250);
  }

  boot();
})();
