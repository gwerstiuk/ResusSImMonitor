/**
 * ResusSim Monitor - Shared clinical constants, alarm evaluation engine,
 * unit conversions, SSE session client, and QR pairing helpers.
 */

(function (global) {
  "use strict";

  const KPA_TO_MMHG = 7.50062;
  const ARREST_RHYTHMS = new Set(["r_asystole", "r_pea", "r_pvt", "r_vf"]);

  const RHYTHM_GROUPS = [
    {
      label: "Sinus rhythm",
      options: [
        { id: "r_sr", name: "Sinus rhythm", defaults: null },
      ],
    },
    {
      label: "ACS and Bundle Branch Block",
      options: [
        { id: "r_wideqrs", name: "Wide QRS (LBBB or RBBB)", defaults: null },
        { id: "r_stemi", name: "ST elevation - Infarction", defaults: null },
        { id: "r_stdep", name: "ST depression - Ischaemia", defaults: null },
      ],
    },
    {
      label: "Arrhythmia",
      options: [
        { id: "r_svt", name: "SVT - Supraventricular tachycardia", defaults: { hr: 180 } },
        { id: "r_af", name: "AF - Atrial fibrillation", defaults: { hr: 120 } },
        { id: "r_flutter", name: "Atrial flutter", defaults: { hr: 150 } },
        { id: "r_vt", name: "VT - Ventricular tachycardia with pulse", defaults: { hr: 180 } },
      ],
    },
    {
      label: "Heart block",
      options: [
        { id: "r_hb1", name: "1st degree heart block", defaults: { hr: 60 } },
        { id: "r_hbwenckebach", name: "Mobitz Type 1 - Wenckebach", defaults: { hr: 60 } },
        { id: "r_hbmobitz2", name: "Mobitz Type 2 - 2:1", defaults: { hr: 60 } },
        { id: "r_hbcomplete", name: "Complete heart block", defaults: { hr: 40 } },
      ],
    },
    {
      label: "Pacing",
      options: [
        { id: "r_pacingspike", name: "Pacing spikes - no electrical capture", defaults: { hr: 24 } },
        { id: "r_pacedqrs", name: "Paced rhythm with capture", defaults: { hr: 60 } },
      ],
    },
    {
      label: "Cardiac arrest",
      options: [
        {
          id: "r_asystole",
          name: "Asystole",
          defaults: { hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
        },
        {
          id: "r_pea",
          name: "PEA - Pulseless Electrical Activity",
          defaults: { hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
        },
        {
          id: "r_pvt",
          name: "pVT - Pulseless ventricular tachycardia",
          defaults: { hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
        },
        {
          id: "r_vf",
          name: "VF - Ventricular fibrillation",
          defaults: { hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
        },
      ],
    },
  ];

  const RHYTHM_MAP = {};
  RHYTHM_GROUPS.forEach((g) => {
    g.options.forEach((opt) => {
      RHYTHM_MAP[opt.id] = opt;
    });
  });

  const DEFAULT_VITALS = {
    rhythm: "r_sr",
    hr: 60,
    rr: 14,
    spo2: 100,
    sbp: 120,
    dbp: 80,
    etco2: 5.066,
  };

  const QUICK_PRESETS = [
    {
      id: "reset",
      title: "Reset defaults",
      subtitle: "HR 60 | RR 14 | SpO₂ 100 | BP 120/80",
      vitals: { rhythm: "r_sr", hr: 60, rr: 14, spo2: 100, sbp: 120, dbp: 80, etco2: 5.066 },
    },
    {
      id: "shock",
      title: "Shock",
      subtitle: "HR 140 | RR 25 | BP 80/60",
      vitals: { rhythm: "r_sr", hr: 140, rr: 25, spo2: 96, sbp: 80, dbp: 60, etco2: 3.733 },
    },
    {
      id: "hypoxia",
      title: "Hypoxia",
      subtitle: "RR 25 | SpO₂ 86",
      vitals: { rr: 25, spo2: 86 },
    },
    {
      id: "icp",
      title: "Increased ICP",
      subtitle: "HR 50 | RR 10 | BP 190/100",
      vitals: { rhythm: "r_sr", hr: 50, rr: 10, sbp: 190, dbp: 100 },
    },
    {
      id: "asystole",
      title: "Asystole",
      subtitle: "Cardiac arrest",
      danger: true,
      vitals: { rhythm: "r_asystole", hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
    },
    {
      id: "pea",
      title: "PEA",
      subtitle: "Cardiac arrest",
      danger: true,
      vitals: { rhythm: "r_pea", hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
    },
    {
      id: "pvt",
      title: "Pulseless VT",
      subtitle: "Cardiac arrest",
      danger: true,
      vitals: { rhythm: "r_pvt", hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
    },
    {
      id: "vf",
      title: "VF",
      subtitle: "Cardiac arrest",
      danger: true,
      vitals: { rhythm: "r_vf", hr: 0, rr: 0, spo2: 0, sbp: 0, dbp: 0, etco2: 1.2 },
    },
  ];

  const ALARM_PARAMS = [
    { key: "hr", label: "Heart Rate", shortLabel: "HR", unit: "bpm", min: 0, max: 250, step: 1, color: "green" },
    { key: "spo2", label: "SpO₂", shortLabel: "SpO₂", unit: "%", min: 0, max: 100, step: 1, color: "cyan" },
    { key: "sbp", label: "Systolic BP", shortLabel: "SBP", unit: "mmHg", min: 0, max: 250, step: 1, color: "darkred" },
    { key: "dbp", label: "Diastolic BP", shortLabel: "DBP", unit: "mmHg", min: 0, max: 250, step: 1, color: "darkred" },
    { key: "map", label: "Mean Arterial Pressure", shortLabel: "MAP", unit: "mmHg", min: 0, max: 250, step: 1, color: "darkred" },
    { key: "rr", label: "Respiratory Rate", shortLabel: "RR", unit: "/min", min: 0, max: 60, step: 1, color: "yellow" },
    { key: "etco2", label: "ETCO₂", shortLabel: "ETCO₂", unit: "dynamic", min: 0, max: 20, step: 0.1, color: "white" },
  ];

  const DEFAULT_CHANNEL_COLORS = {
    ecg: "#18ff3c",
    spo2: "#3ae8ff",
    abp: "#d92626",
    resp: "#ffd426",
    etco2: "#f8fafc",
    nbp: "#e066ff",
  };

  const COLOR_CHANNELS = [
    { key: "ecg", label: "ECG / HR", cssVar: "--vital-ecg" },
    { key: "spo2", label: "SpO₂ / Pleth", cssVar: "--vital-spo2" },
    { key: "abp", label: "ABP (Arterial)", cssVar: "--vital-bp" },
    { key: "resp", label: "RR (Resp)", cssVar: "--vital-resp" },
    { key: "etco2", label: "EtCO₂ / awRR", cssVar: "--vital-etco2" },
    { key: "nbp", label: "NBP (Cuff BP)", cssVar: "--vital-nbp" },
  ];

  const COLOR_PALETTE = [
    { name: "Neon Green", hex: "#18ff3c" },
    { name: "Light Blue", hex: "#3ae8ff" },
    { name: "Dark Red", hex: "#d92626" },
    { name: "Yellow", hex: "#ffd426" },
    { name: "White", hex: "#f8fafc" },
    { name: "Pink / Purple", hex: "#e066ff" },
    { name: "Bright Red", hex: "#ff3b30" },
    { name: "Orange", hex: "#ff8c1a" },
    { name: "Royal Blue", hex: "#4d8dff" },
    { name: "Teal", hex: "#2dd4bf" },
  ];

  function resolveChannelColors(display) {
    const raw = (display && display.colors) || {};
    const out = { ...DEFAULT_CHANNEL_COLORS };
    COLOR_CHANNELS.forEach((ch) => {
      if (typeof raw[ch.key] === "string" && /^#[0-9a-fA-F]{6}$/.test(raw[ch.key])) {
        out[ch.key] = raw[ch.key].toLowerCase();
      }
    });
    return out;
  }

  function applyVitalColorsToDocument(display) {
    const colors = resolveChannelColors(display);
    const root = document.documentElement;
    COLOR_CHANNELS.forEach((ch) => {
      root.style.setProperty(ch.cssVar, colors[ch.key]);
    });
    return colors;
  }

  /**
   * Render touch-friendly vital + waveform color swatch rows into containerEl.
   */
  function renderColorPicker(containerEl, colors, onPick) {
    if (!containerEl) return;
    const activeColors = colors || DEFAULT_CHANNEL_COLORS;
    containerEl.innerHTML = COLOR_CHANNELS.map((ch) => {
      const currentHex = (activeColors[ch.key] || DEFAULT_CHANNEL_COLORS[ch.key]).toLowerCase();
      const swatches = COLOR_PALETTE.map((sw) => {
        const isSel = sw.hex.toLowerCase() === currentHex;
        return `<button type="button" class="color-swatch${isSel ? " selected" : ""}"
          data-color-channel="${ch.key}" data-color-hex="${sw.hex}"
          style="background:${sw.hex};" title="${ch.label}: ${sw.name}"
          aria-label="Set ${ch.label} color to ${sw.name}" aria-pressed="${isSel}"></button>`;
      }).join("");
      return `<div class="color-channel-row">
        <span class="color-channel-label" style="color:${currentHex};">${ch.label}</span>
        <div class="color-swatch-row">${swatches}</div>
      </div>`;
    }).join("");

    containerEl.querySelectorAll("[data-color-channel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const channel = btn.getAttribute("data-color-channel");
        const hex = btn.getAttribute("data-color-hex");
        if (onPick) onPick(channel, hex);
      });
    });
  }

  const ALARM_SOUND_PROFILES = [
    {
      id: "philips_traditional",
      name: "Philips IntelliVue MP30 (Traditional 960/480 Hz)",
    },
    {
      id: "philips_iso",
      name: "Philips IntelliVue MP30 (ISO 5-Beep / 3-Beep)",
    },
    {
      id: "philips_single",
      name: "Philips CareNet Classic (960/480 Hz 1s/2s Pulse)",
    },
    {
      id: "custom",
      name: "Custom Uploaded Audio Clip",
    },
  ];

  const ALARM_PROFILES = {
    adult: {
      name: "Adult Default",
      patientType: "adult",
      alarms: {
        hr: { enabled: true, low: 50, high: 120 },
        spo2: { enabled: true, low: 90, high: 100 },
        sbp: { enabled: true, low: 90, high: 160 },
        dbp: { enabled: true, low: 50, high: 100 },
        map: { enabled: true, low: 65, high: 110 },
        etco2: { enabled: true, low: 4.666, high: 6.0 },
        rr: { enabled: true, low: 8, high: 25 },
        arrest_alarm: true,
      },
    },
    copd: {
      name: "COPD (SpO₂ 88–92%)",
      patientType: "adult",
      alarms: {
        hr: { enabled: true, low: 50, high: 120 },
        spo2: { enabled: true, low: 88, high: 92 },
        sbp: { enabled: true, low: 90, high: 160 },
        dbp: { enabled: true, low: 50, high: 100 },
        map: { enabled: true, low: 65, high: 110 },
        etco2: { enabled: true, low: 4.666, high: 7.333 },
        rr: { enabled: true, low: 8, high: 25 },
        arrest_alarm: true,
      },
    },
    pediatric: {
      name: "Pediatric",
      patientType: "pediatric",
      alarms: {
        hr: { enabled: true, low: 70, high: 150 },
        spo2: { enabled: true, low: 92, high: 100 },
        sbp: { enabled: true, low: 75, high: 120 },
        dbp: { enabled: true, low: 45, high: 80 },
        map: { enabled: true, low: 55, high: 90 },
        etco2: { enabled: true, low: 4.666, high: 6.0 },
        rr: { enabled: true, low: 14, high: 35 },
        arrest_alarm: true,
      },
    },
    neonatal: {
      name: "Neonatal",
      patientType: "neonatal",
      alarms: {
        hr: { enabled: true, low: 100, high: 180 },
        spo2: { enabled: true, low: 90, high: 95 },
        sbp: { enabled: true, low: 50, high: 85 },
        dbp: { enabled: true, low: 25, high: 55 },
        map: { enabled: true, low: 35, high: 65 },
        etco2: { enabled: true, low: 4.666, high: 6.666 },
        rr: { enabled: true, low: 30, high: 60 },
        arrest_alarm: true,
      },
    },
  };

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function isArrestRhythm(rhythm) {
    return ARREST_RHYTHMS.has(rhythm);
  }

  function calcMAP(sbp, dbp) {
    if (!sbp || sbp <= 0) return 0;
    return Math.round((Number(sbp) + 2 * Number(dbp)) / 3);
  }

  function etco2ToDisplayNumber(kpa, units) {
    const val = Number(kpa) || 0;
    if (units === "mmHg") {
      return Math.round(val * KPA_TO_MMHG);
    }
    return Math.round(val * 10) / 10;
  }

  function etco2FromDisplayNumber(displayVal, units) {
    const val = Number(displayVal) || 0;
    if (units === "mmHg") {
      return Math.round((val / KPA_TO_MMHG) * 1000) / 1000;
    }
    return Math.round(val * 1000) / 1000;
  }

  function formatEtco2(kpa, units) {
    const num = etco2ToDisplayNumber(kpa, units);
    return units === "mmHg" ? String(num) : num.toFixed(1);
  }

  function plethThresholdsForDisplay(display) {
    const pt = (display && display.patient_type) || "adult";
    if (pt === "neonatal") return { lowMap: 35, flatMap: 25, mildMap: 45 };
    return { lowMap: 60, flatMap: 45, mildMap: 75 };
  }

  /**
   * Evaluate all active alarms against current vitals and user-configured limits.
   * Strict threshold semantics: triggers when value < low OR value > high.
   */
  function evaluateAlarms(vitals, alarms, display, nowMs) {
    const now = typeof nowMs === "number" ? nowMs : Date.now();
    const units = (display && display.etco2_units) || "mmHg";
    const plethThresh = plethThresholdsForDisplay(display);
    const active = [];
    const byParam = {};
    const arrest = isArrestRhythm(vitals.rhythm);

    if (arrest && alarms.arrest_alarm !== false) {
      const arrestLabels = {
        r_asystole: "ASYSTOLE",
        r_vf: "VFIB",
        r_pvt: "PULSELESS VT",
        r_pea: "PEA",
      };
      const tag = arrestLabels[vitals.rhythm] || "CARDIAC ARREST";
      const item = {
        param: "arrest",
        direction: "arrest",
        severity: "critical",
        label: tag,
        message: `${tag} — CARDIAC ARREST`,
      };
      active.push(item);
      byParam.arrest = item;
    }

    function checkNumeric(param, label, currentVal, cfg, unitLabel, criticalCheck) {
      if (!cfg || !cfg.enabled) return;
      const low = Number(cfg.low);
      const high = Number(cfg.high);
      const val = Number(currentVal);
      const forceRed = Boolean(alarms.red_for_all);
      if (val < low) {
        const sev = forceRed || (criticalCheck && criticalCheck(val, "low")) ? "critical" : "warning";
        const isApnea = param === "rr" && val === 0;
        const item = {
          param,
          direction: "low",
          severity: sev,
          label: isApnea ? "APNEA" : `${label} LOW`,
          valueText: String(val),
          limitText: String(low),
          message: isApnea
            ? `APNEA (RR 0 < ${low})`
            : `▼ ${label} LOW (${val} < ${low}${unitLabel ? " " + unitLabel : ""})`,
        };
        active.push(item);
        byParam[param] = item;
      } else if (val > high) {
        const sev = forceRed || (criticalCheck && criticalCheck(val, "high")) ? "critical" : "warning";
        const item = {
          param,
          direction: "high",
          severity: sev,
          label: `${label} HIGH`,
          valueText: String(val),
          limitText: String(high),
          message: `▲ ${label} HIGH (${val} > ${high}${unitLabel ? " " + unitLabel : ""})`,
        };
        active.push(item);
        byParam[param] = item;
      }
    }

    if (!arrest) {
      checkNumeric("hr", "HR", vitals.hr, alarms.hr, "bpm", (v, dir) =>
        dir === "low" ? v <= 35 : v >= 165
      );
      const mapVal = calcMAP(vitals.sbp, vitals.dbp);

      // Low Pleth / poor peripheral perfusion alarm when MAP drops below perfusion threshold
      if (alarms.spo2 && alarms.spo2.enabled && mapVal < plethThresh.lowMap) {
        const isFlat = mapVal < plethThresh.flatMap;
        const plethSev = alarms.red_for_all || isFlat ? "critical" : "warning";
        const plethItem = {
          param: "pleth",
          direction: "low",
          severity: plethSev,
          label: "LOW PLETH",
          valueText: String(mapVal),
          limitText: String(plethThresh.lowMap),
          message: isFlat
            ? `▼ SpO₂ LOW PLETH / NO SIGNAL (MAP ${mapVal} < ${plethThresh.flatMap} mmHg)`
            : `▼ SpO₂ LOW PLETH (MAP ${mapVal} < ${plethThresh.lowMap} mmHg)`,
        };
        active.push(plethItem);
        byParam.pleth = plethItem;
      }

      // Only evaluate SpO2 numeric limit when pleth signal is still readable
      if (mapVal >= plethThresh.flatMap) {
        checkNumeric("spo2", "SpO₂", vitals.spo2, alarms.spo2, "%", (v, dir) =>
          dir === "low" ? v < 85 : false
        );
      }
      checkNumeric("sbp", "SBP", vitals.sbp, alarms.sbp, "mmHg", (v, dir) =>
        dir === "low" ? v < 70 : v >= 210
      );
      checkNumeric("dbp", "DBP", vitals.dbp, alarms.dbp, "mmHg", (v, dir) =>
        dir === "low" ? v < 40 : v >= 125
      );
      checkNumeric("map", "MAP", mapVal, alarms.map, "mmHg", (v, dir) =>
        dir === "low" ? v < 55 : v >= 145
      );
      checkNumeric("rr", "RR", vitals.rr, alarms.rr, "/min", (v, dir) =>
        dir === "low" ? v === 0 || v <= 4 : v >= 38
      );
    }

    // Evaluate ETCO2 in displayed precision so threshold matches UI exactly
    if (alarms.etco2 && alarms.etco2.enabled) {
      const dispVal = etco2ToDisplayNumber(vitals.etco2, units);
      const dispLow = etco2ToDisplayNumber(alarms.etco2.low, units);
      const dispHigh = etco2ToDisplayNumber(alarms.etco2.high, units);
      const fmtVal = formatEtco2(vitals.etco2, units);
      const fmtLow = formatEtco2(alarms.etco2.low, units);
      const fmtHigh = formatEtco2(alarms.etco2.high, units);
      if (dispVal < dispLow) {
        const item = {
          param: "etco2",
          direction: "low",
          severity: arrest || alarms.red_for_all ? "critical" : "warning",
          label: "ETCO₂ LOW",
          valueText: fmtVal,
          limitText: fmtLow,
          message: `▼ ETCO₂ LOW (${fmtVal} < ${fmtLow} ${units})`,
        };
        active.push(item);
        byParam.etco2 = item;
      } else if (dispVal > dispHigh) {
        const item = {
          param: "etco2",
          direction: "high",
          severity: alarms.red_for_all ? "critical" : "warning",
          label: "ETCO₂ HIGH",
          valueText: fmtVal,
          limitText: fmtHigh,
          message: `▲ ETCO₂ HIGH (${fmtVal} > ${fmtHigh} ${units})`,
        };
        active.push(item);
        byParam.etco2 = item;
      }
    }

    // Sort critical alarms before warnings
    active.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "critical" ? -1 : 1));

    const silencedUntil = Number(alarms.silenced_until) || 0;
    const silenceRemainingMs = Math.max(0, silencedUntil - now);
    const isSilenced = silenceRemainingMs > 0;
    const isMuted = Boolean(alarms.muted);
    const hasAny = active.length > 0;
    const highestSeverity = active.some((a) => a.severity === "critical")
      ? "critical"
      : hasAny
      ? "warning"
      : null;

    return {
      active,
      byParam,
      hasAny,
      highestSeverity,
      isSilenced,
      silenceRemainingSec: Math.ceil(silenceRemainingMs / 1000),
      isMuted,
      shouldSound: hasAny && !isSilenced && !isMuted,
    };
  }

  // ---- Session ID & URL helpers ----
  const STORAGE_KEY_SID = "resussim_session_id";
  const STORAGE_KEY_BASE_URL = "resussim_custom_base_url";

  function getUrlParam(name) {
    return new URLSearchParams(window.location.search).get(name);
  }

  function getSavedSessionId() {
    const fromUrl = getUrlParam("id");
    if (fromUrl && /^[A-Za-z0-9_-]{3,24}$/.test(fromUrl.trim())) {
      const clean = fromUrl.trim().toUpperCase();
      try {
        localStorage.setItem(STORAGE_KEY_SID, clean);
      } catch (_) {}
      return clean;
    }
    try {
      const stored = localStorage.getItem(STORAGE_KEY_SID);
      if (stored && /^[A-Za-z0-9_-]{3,24}$/.test(stored)) {
        return stored.toUpperCase();
      }
    } catch (_) {}
    return null;
  }

  function saveSessionId(sid) {
    const clean = String(sid || "").trim().toUpperCase();
    try {
      if (clean) {
        localStorage.setItem(STORAGE_KEY_SID, clean);
      } else {
        localStorage.removeItem(STORAGE_KEY_SID);
      }
    } catch (_) {}
    return clean;
  }

  function buildPageHref(path, sessionId) {
    return sessionId ? `${path}?id=${encodeURIComponent(sessionId)}` : path;
  }

  async function apiJson(url, options) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function createSession(customId) {
    return apiJson("/api/sessions", {
      method: "POST",
      body: JSON.stringify(customId ? { session_id: customId } : {}),
    });
  }

  async function fetchSession(sessionId, createIfMissing) {
    const q = createIfMissing ? "?create=1" : "";
    return apiJson(`/api/sessions/${encodeURIComponent(sessionId)}${q}`);
  }

  async function fetchNetworkInfo() {
    try {
      return await apiJson("/api/network");
    } catch (_) {
      return { suggested_base_url: window.location.origin, lan_ip: window.location.hostname };
    }
  }

  /**
   * Real-time SSE + polling fallback client for a session.
   */
  class SessionClient {
    constructor(sessionId, role, callbacks) {
      this.sessionId = sessionId;
      this.role = role || "hub";
      this.callbacks = callbacks || {};
      this.eventSource = null;
      this.pollTimer = null;
      this.reconnectTimer = null;
      this.closed = false;
      this.serverOffsetMs = 0;
      this.lastState = null;
      this.lastTransition = null;
      this.lastClients = { total: 1, monitor: 0, controller: 0, hub: 0 };
    }

    nowMs() {
      return Date.now() + this.serverOffsetMs;
    }

    start() {
      this.closed = false;
      this._connectSSE();
      // Gentle background poll safety net every 8 seconds in case a proxy drops SSE
      this.pollTimer = setInterval(() => {
        if (!this.eventSource || this.eventSource.readyState !== EventSource.OPEN) {
          this.refresh();
        }
      }, 8000);
    }

    stop() {
      this.closed = true;
      if (this.eventSource) {
        this.eventSource.close();
        this.eventSource = null;
      }
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
    }

    _handleEnvelope(env) {
      if (!env || !env.state) return;
      if (typeof env.server_time === "number") {
        this.serverOffsetMs = env.server_time - Date.now();
      }
      this.lastState = env.state;
      this.lastTransition = env.transition || null;
      if (env.clients) this.lastClients = env.clients;
      if (this.callbacks.onState) {
        this.callbacks.onState(env.state, env.clients || this.lastClients, this.lastTransition);
      }
    }

    _connectSSE() {
      if (this.closed) return;
      if (this.eventSource) {
        this.eventSource.close();
      }
      const url = `/api/sessions/${encodeURIComponent(this.sessionId)}/stream?role=${encodeURIComponent(
        this.role
      )}`;
      const es = new EventSource(url);
      this.eventSource = es;

      es.addEventListener("open", () => {
        if (this.callbacks.onStatus) this.callbacks.onStatus("connected");
      });

      es.addEventListener("state", (ev) => {
        try {
          this._handleEnvelope(JSON.parse(ev.data));
        } catch (_) {}
      });

      es.addEventListener("presence", (ev) => {
        try {
          this._handleEnvelope(JSON.parse(ev.data));
        } catch (_) {}
      });

      es.addEventListener("error", () => {
        if (this.closed) return;
        if (this.callbacks.onStatus) this.callbacks.onStatus("reconnecting");
        es.close();
        this.eventSource = null;
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this._connectSSE(), 2000);
      });
    }

    async refresh() {
      try {
        const env = await fetchSession(this.sessionId, true);
        this._handleEnvelope(env);
        if (this.callbacks.onStatus) this.callbacks.onStatus("connected");
        return env;
      } catch (_) {
        if (this.callbacks.onStatus) this.callbacks.onStatus("offline");
        return null;
      }
    }

    async patch(payload) {
      const env = await apiJson(`/api/sessions/${encodeURIComponent(this.sessionId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      this._handleEnvelope(env);
      return env;
    }

    async silence(durationSec) {
      const env = await apiJson(`/api/sessions/${encodeURIComponent(this.sessionId)}/silence`, {
        method: "POST",
        body: JSON.stringify({ duration_sec: durationSec || 120 }),
      });
      this._handleEnvelope(env);
      return env;
    }

    async clearSilence() {
      const env = await apiJson(`/api/sessions/${encodeURIComponent(this.sessionId)}/silence`, {
        method: "POST",
        body: JSON.stringify({ clear: true }),
      });
      this._handleEnvelope(env);
      return env;
    }

    async uploadAlarmAudio(tier, file) {
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(this.sessionId)}/alarm_audio?tier=${encodeURIComponent(tier)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-Filename": file.name || `alarm_${tier}.mp3`,
          },
          body: file,
        }
      );
      const env = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(env.error || `Upload failed (${res.status})`);
      this._handleEnvelope(env);
      return env;
    }

    async deleteAlarmAudio(tier) {
      const env = await apiJson(
        `/api/sessions/${encodeURIComponent(this.sessionId)}/alarm_audio?tier=${encodeURIComponent(tier)}`,
        { method: "DELETE" }
      );
      this._handleEnvelope(env);
      return env;
    }

    async addTransitionTime(addSeconds, targetVitals) {
      const env = await apiJson(`/api/sessions/${encodeURIComponent(this.sessionId)}/transition`, {
        method: "POST",
        body: JSON.stringify({ add_seconds: addSeconds, vitals: targetVitals }),
      });
      this._handleEnvelope(env);
      return env;
    }

    async cancelTransition() {
      const env = await apiJson(`/api/sessions/${encodeURIComponent(this.sessionId)}/transition`, {
        method: "POST",
        body: JSON.stringify({ cancel: true }),
      });
      this._handleEnvelope(env);
      return env;
    }
  }

  // ---- Shared QR & Pairing Card Component ----
  async function initSessionPairingCard(containerEl, sessionId, defaultTarget) {
    if (!containerEl || !sessionId) return;
    const net = await fetchNetworkInfo();
    let customBase = "";
    try {
      customBase = localStorage.getItem(STORAGE_KEY_BASE_URL) || "";
    } catch (_) {}
    let baseUrl = (customBase || net.suggested_base_url || window.location.origin).replace(/\/+$/, "");
    let qrTarget = defaultTarget || "hub"; // "hub" | "control" | "monitor"

    const idSpan = containerEl.querySelector("[data-session-id]");
    const urlText = containerEl.querySelector("[data-join-url]");
    const qrImg = containerEl.querySelector("[data-qr-img]");
    const targetSelect = containerEl.querySelector("[data-qr-target]");
    const copyIdBtn = containerEl.querySelector("[data-copy-id]");
    const copyUrlBtn = containerEl.querySelector("[data-copy-url]");
    const baseInput = containerEl.querySelector("[data-base-url-input]");
    const baseResetBtn = containerEl.querySelector("[data-base-url-reset]");

    if (idSpan) idSpan.textContent = sessionId;
    if (targetSelect) targetSelect.value = qrTarget;
    if (baseInput) baseInput.value = baseUrl;

    function computeJoinUrl() {
      const suffix = qrTarget === "hub" ? "" : `?to=${encodeURIComponent(qrTarget)}`;
      return `${baseUrl}/join/${encodeURIComponent(sessionId)}${suffix}`;
    }

    function updateQR() {
      const joinUrl = computeJoinUrl();
      if (urlText) urlText.textContent = joinUrl;
      if (qrImg) {
        qrImg.src = `/api/qr?text=${encodeURIComponent(joinUrl)}`;
        qrImg.alt = `QR code for session ${sessionId}`;
      }
    }

    function flashBtn(btn, msg) {
      if (!btn) return;
      const orig = btn.dataset.origText || btn.textContent;
      btn.dataset.origText = orig;
      btn.textContent = msg;
      setTimeout(() => {
        btn.textContent = orig;
      }, 1500);
    }

    async function copyText(text, btn) {
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        flashBtn(btn, "Copied!");
      } catch (_) {
        flashBtn(btn, "Copy failed");
      }
    }

    if (targetSelect) {
      targetSelect.addEventListener("change", () => {
        qrTarget = targetSelect.value;
        updateQR();
      });
    }
    if (copyIdBtn) {
      copyIdBtn.addEventListener("click", () => copyText(sessionId, copyIdBtn));
    }
    if (copyUrlBtn) {
      copyUrlBtn.addEventListener("click", () => copyText(computeJoinUrl(), copyUrlBtn));
    }
    if (baseInput) {
      baseInput.addEventListener("change", () => {
        const cleaned = baseInput.value.trim().replace(/\/+$/, "");
        if (cleaned) {
          baseUrl = cleaned;
          try {
            localStorage.setItem(STORAGE_KEY_BASE_URL, baseUrl);
          } catch (_) {}
          updateQR();
        }
      });
    }
    if (baseResetBtn) {
      baseResetBtn.addEventListener("click", () => {
        baseUrl = (net.suggested_base_url || window.location.origin).replace(/\/+$/, "");
        try {
          localStorage.removeItem(STORAGE_KEY_BASE_URL);
        } catch (_) {}
        if (baseInput) baseInput.value = baseUrl;
        updateQR();
      });
    }

    updateQR();
  }

  // ---- Shared Navbar Clock & Links ----
  function initNavbar(sessionId) {
    const clockEl = document.getElementById("navClock");
    if (clockEl) {
      const tick = () => {
        clockEl.textContent = new Date().toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        });
      };
      tick();
      setInterval(tick, 1000);
    }

    const menuBtn = document.getElementById("navMenuBtn");
    const navLinks = document.getElementById("navLinks");
    if (menuBtn && navLinks) {
      menuBtn.addEventListener("click", () => {
        navLinks.classList.toggle("open");
      });
    }

    if (sessionId) {
      document.querySelectorAll("[data-nav-href]").forEach((el) => {
        const base = el.getAttribute("data-nav-href");
        el.setAttribute("href", buildPageHref(base, sessionId));
      });
      const navBadge = document.getElementById("navSessionBadge");
      if (navBadge) {
        navBadge.textContent = `ID: ${sessionId}`;
        navBadge.hidden = false;
      }
    }
  }

  global.ResusApp = {
    KPA_TO_MMHG,
    ARREST_RHYTHMS,
    RHYTHM_GROUPS,
    RHYTHM_MAP,
    DEFAULT_VITALS,
    QUICK_PRESETS,
    ALARM_PARAMS,
    ALARM_PROFILES,
    ALARM_SOUND_PROFILES,
    DEFAULT_CHANNEL_COLORS,
    COLOR_CHANNELS,
    COLOR_PALETTE,
    resolveChannelColors,
    applyVitalColorsToDocument,
    renderColorPicker,
    clamp,
    isArrestRhythm,
    calcMAP,
    etco2ToDisplayNumber,
    etco2FromDisplayNumber,
    formatEtco2,
    plethThresholdsForDisplay,
    evaluateAlarms,
    getUrlParam,
    getSavedSessionId,
    saveSessionId,
    buildPageHref,
    apiJson,
    createSession,
    fetchSession,
    fetchNetworkInfo,
    SessionClient,
    initSessionPairingCard,
    initNavbar,
  };
})(window);
