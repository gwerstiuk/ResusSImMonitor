/**
 * ResusSim Monitor - 60 FPS HTML5 Canvas physiological sweep-bar waveform engine.
 * Supports all 18 ECG rhythms, SpO2 plethysmography, invasive arterial BP (with
 * dicrotic notch), and ETCO2 capnography with authentic beat-to-beat synchronization.
 */

(function (global) {
  "use strict";

  const { clamp, isArrestRhythm } = global.ResusApp;

  function gauss(t, center, width) {
    const z = (t - center) / width;
    return Math.exp(-0.5 * z * z);
  }

  /**
   * Evaluate a single cardiac complex waveform at offset dt (seconds since R-wave / reference).
   */
  function evalComplex(ev, dt) {
    const kind = ev.kind;
    if (dt < -0.55 || dt > 0.75) return 0;

    if (kind === "p_only") {
      return 0.16 * gauss(dt, 0.0, 0.028);
    }

    if (kind === "pace_spike") {
      // Razor-sharp vertical pacing spike
      if (Math.abs(dt) < 0.008) {
        return dt < 0 ? 0.95 : -0.35;
      }
      return 0;
    }

    if (kind === "paced_qrs") {
      let y = 0;
      // Sharp pacing spike at dt = -0.025
      const sp = dt + 0.025;
      if (Math.abs(sp) < 0.008) {
        y += sp < 0 ? 0.95 : -0.3;
      }
      // Broad negative/bizarre paced QRS + discordant upright T
      y += 0.22 * gauss(dt, 0.015, 0.018);
      y -= 0.85 * gauss(dt, 0.065, 0.032);
      y += 0.34 * gauss(dt, 0.26, 0.062);
      return y;
    }

    if (kind === "wide_escape") {
      // Broad ventricular escape QRS (Complete heart block / non-captured intrinsic)
      let y = 0;
      y -= 0.14 * gauss(dt, -0.045, 0.02);
      y += 0.82 * gauss(dt, 0.005, 0.032);
      y -= 0.35 * gauss(dt, 0.065, 0.028);
      y -= 0.25 * gauss(dt, 0.24, 0.06);
      return y;
    }

    if (kind === "vt") {
      // Monomorphic broad VT complex
      const scale = clamp(ev.period / 0.34, 0.72, 1.25);
      const u = dt / scale;
      let y = 0;
      y += 0.92 * gauss(u, 0.0, 0.048);
      y -= 0.58 * gauss(u, 0.11, 0.052);
      return y;
    }

    // Standard / modified supraventricular complexes
    let y = 0;
    const pr = ev.pr || 0.16;
    if (ev.hasP !== false) {
      y += 0.15 * gauss(dt, -pr, 0.025);
    }

    if (kind === "wide_qrs") {
      // Broad notched LBBB/RBBB QRS + discordant T
      y -= 0.1 * gauss(dt, -0.045, 0.015);
      y += 0.86 * gauss(dt, -0.01, 0.022);
      y += 0.62 * gauss(dt, 0.045, 0.024);
      y -= 0.28 * gauss(dt, 0.095, 0.022);
      y -= 0.24 * gauss(dt, 0.25, 0.055);
      return y;
    }

    // Narrow QRS
    y -= 0.12 * gauss(dt, -0.024, 0.009);
    y += 1.05 * gauss(dt, 0.0, 0.012);
    y -= 0.26 * gauss(dt, 0.026, 0.011);

    if (kind === "stemi") {
      // Classic convex ST elevation (tombstone) merging into T wave
      y += 0.44 * gauss(dt, 0.095, 0.052);
      y += 0.38 * gauss(dt, 0.195, 0.058);
      return y;
    }

    if (kind === "stdep") {
      // Horizontal / downsloping ST depression before T wave
      y -= 0.24 * gauss(dt, 0.09, 0.042);
      y += 0.22 * gauss(dt, 0.22, 0.048);
      return y;
    }

    if (kind === "svt") {
      // Compressed T wave for high rate
      const tPos = clamp(ev.period * 0.42, 0.11, 0.2);
      y += 0.24 * gauss(dt, tPos, 0.032);
      return y;
    }

    // Normal T wave (scales gently with rate)
    const tCenter = clamp(ev.period * 0.3, 0.16, 0.26);
    const tWidth = clamp(ev.period * 0.065, 0.032, 0.052);
    y += 0.28 * gauss(dt, tCenter, tWidth);
    return y;
  }

  /**
   * Evaluate SpO2 plethysmography pulse for a mechanical beat at dt >= 0.
   * Returns normalized value in [0, 1].
   */
  function evalPlethPulse(dt, period) {
    const dur = clamp(period * 0.92, 0.26, 0.85);
    const u = dt / dur;
    if (u <= 0 || u >= 1.05) return 0;
    // Systolic peak + dicrotic shoulder
    const primary = gauss(u, 0.22, 0.115);
    const dicrotic = 0.44 * gauss(u, 0.48, 0.145);
    const tail = 0.16 * gauss(u, 0.72, 0.15);
    // Smooth onset envelope
    const onset = u < 0.08 ? u / 0.08 : 1;
    return clamp((primary + dicrotic + tail) * onset * 0.92, 0, 1);
  }

  /**
   * Evaluate invasive arterial BP pulse for a mechanical beat at dt >= 0.
   * Returns normalized value in [0, 1] (0 = DBP, 1 = SBP).
   */
  function evalAbpPulse(dt, period) {
    const dur = clamp(period * 0.96, 0.26, 0.95);
    const u = dt / dur;
    if (u <= 0 || u >= 1.05) return 0;
    // Steep systolic upstroke, peak, sharp dicrotic notch at ~0.36, diastolic wave, exponential runoff
    let v = 0;
    if (u < 0.13) {
      // Fast systolic upstroke (smooth S-curve)
      const s = u / 0.13;
      v = s * s * (3 - 2 * s);
    } else if (u < 0.34) {
      // Systolic peak down to dicrotic notch
      const s = (u - 0.13) / 0.21;
      v = 1.0 - 0.56 * (s * s * (3 - 2 * s));
    } else if (u < 0.46) {
      // Dicrotic notch rebound wave
      const s = (u - 0.34) / 0.12;
      v = 0.44 + 0.12 * Math.sin(s * Math.PI);
    } else {
      // Exponential diastolic runoff
      const s = (u - 0.46) / 0.54;
      v = 0.44 * Math.exp(-2.8 * s) * (1 - s * 0.25);
    }
    return clamp(v, 0, 1);
  }

  /**
   * Evaluate ECG-derived thoracic impedance Resp waveform (0..1) at respiratory phase [0, 1).
   * Rises smoothly on inspiration (0.00-0.38) and descends on expiration (0.38-0.76),
   * naturally preceding the ETCO2 expiratory plateau.
   */
  function evalRespPhase(phase) {
    if (phase < 0.04 || phase >= 0.78) return 0;
    if (phase < 0.36) {
      // Smooth rounded inspiratory rise
      const s = (phase - 0.04) / 0.32;
      return 0.5 - 0.5 * Math.cos(Math.PI * s);
    }
    // Slightly gentler expiratory fall
    const s = (phase - 0.36) / 0.42;
    return 0.5 + 0.5 * Math.cos(Math.PI * s);
  }

  /**
   * Evaluate ETCO2 capnography waveform (normalized 0..1 of peak height) at respiratory phase [0, 1).
   */
  function evalCapnoPhase(phase) {
    // 0.00 - 0.34: Inspiration (flat baseline = 0)
    // 0.34 - 0.42: Phase II rapid expiratory upstroke
    // 0.42 - 0.86: Phase III alveolar plateau (gentle upward slope 0.86 -> 1.00)
    // 0.86 - 0.93: Phase 0 sharp inspiratory downstroke
    // 0.93 - 1.00: Baseline
    if (phase < 0.34 || phase >= 0.93) return 0;
    if (phase < 0.42) {
      const s = (phase - 0.34) / 0.08;
      return 0.86 * (1 - Math.pow(1 - s, 3));
    }
    if (phase < 0.86) {
      const s = (phase - 0.42) / 0.44;
      return 0.86 + 0.14 * s;
    }
    const s = (phase - 0.86) / 0.07;
    return 1.0 * Math.pow(1 - s, 2.4);
  }

  class WaveformChannel {
    constructor(canvas, color, lineWidth) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.color = color;
      this.lineWidth = lineWidth || 2.6;
      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.cursorX = 0;
      this.prevX = null;
      this.prevY = null;
      this.hidden = false;
      this.resize();
    }

    resize() {
      if (!this.canvas) return;
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(100, Math.floor(rect.width));
      const h = Math.max(50, Math.floor(rect.height));
      if (w === this.width && h === this.height && dpr === this.dpr) return;

      // Preserve existing drawn waveform smoothly across slight height shifts (e.g. alarm banner)
      let snapshot = null;
      const oldW = this.width;
      const oldH = this.height;
      if (oldW > 0 && oldH > 0 && this.canvas.width > 0 && this.canvas.height > 0) {
        snapshot = document.createElement("canvas");
        snapshot.width = this.canvas.width;
        snapshot.height = this.canvas.height;
        snapshot.getContext("2d").drawImage(this.canvas, 0, 0);
      }

      this.width = w;
      this.height = h;
      this.dpr = dpr;
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (snapshot) {
        this.ctx.drawImage(snapshot, 0, 0, w, h);
        this.cursorX = (this.cursorX / oldW) * w;
        this.prevX = this.prevX !== null ? (this.prevX / oldW) * w : null;
        this.prevY = this.prevY !== null ? (this.prevY / oldH) * h : null;
      } else {
        this.clear();
      }
    }

    clear() {
      this.ctx.clearRect(0, 0, this.width, this.height);
      this.cursorX = 0;
      this.prevX = null;
      this.prevY = null;
    }

    setColor(hex) {
      if (!hex || hex === this.color) return;
      this.color = hex;
      if (!this.canvas || this.width <= 0 || this.height <= 0) return;
      // Instantly recolor existing painted waveform pixels in-place without wiping the trace
      const ctx = this.ctx;
      ctx.save();
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = hex;
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.restore();
    }

    /**
     * Draw a sweep segment from oldX to newX (wrapping at canvas width) with an erase bar ahead.
     */
    drawSamples(samples, dxPerSample) {
      if (!this.canvas || this.width <= 0) return;
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const gapWidth = Math.max(18, Math.min(30, w * 0.038));

      ctx.strokeStyle = this.color;
      ctx.lineWidth = this.lineWidth;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      for (let i = 0; i < samples.length; i++) {
        const normY = clamp(samples[i], 0.04, 0.96);
        const y = (1 - normY) * h;
        const nextX = this.cursorX + dxPerSample;

        if (nextX >= w) {
          // Wrap cleanly to left edge
          ctx.clearRect(this.cursorX, 0, w - this.cursorX, h);
          this.cursorX = nextX - w;
          ctx.clearRect(0, 0, this.cursorX + gapWidth, h);
          this.prevX = this.cursorX;
          this.prevY = y;
          continue;
        }

        // Clear narrow sweep erase bar just ahead of write cursor
        const eraseStart = Math.floor(nextX);
        const eraseEnd = Math.ceil(nextX + gapWidth);
        if (eraseEnd <= w) {
          ctx.clearRect(eraseStart, 0, eraseEnd - eraseStart, h);
        } else {
          ctx.clearRect(eraseStart, 0, w - eraseStart, h);
          ctx.clearRect(0, 0, eraseEnd - w, h);
        }

        if (this.prevX !== null && nextX >= this.prevX) {
          ctx.beginPath();
          ctx.moveTo(this.prevX, this.prevY);
          ctx.lineTo(nextX, y);
          ctx.stroke();
        }

        this.prevX = nextX;
        this.prevY = y;
        this.cursorX = nextX;
      }
    }
  }

  class PatientWaveformEngine {
    constructor(canvases, options) {
      this.options = options || {};
      this.onHeartbeat = this.options.onHeartbeat || null;
      this.sweepSeconds = this.options.sweepSeconds || 6.5; // ~25 mm/s desktop feel
      this.vitals = { ...global.ResusApp.DEFAULT_VITALS };
      this.patientType = "adult";

      this.channels = {
        ecg: canvases.ecg ? new WaveformChannel(canvases.ecg, "#18ff3c", 2.2) : null,
        pleth: canvases.pleth ? new WaveformChannel(canvases.pleth, "#3ae8ff", 2.2) : null,
        bp: canvases.bp ? new WaveformChannel(canvases.bp, "#d92626", 2.2) : null,
        resp: canvases.resp ? new WaveformChannel(canvases.resp, "#ffd426", 2.1) : null,
        etco2: canvases.etco2 ? new WaveformChannel(canvases.etco2, "#f8fafc", 2.2) : null,
      };

      this.running = false;
      this.rafId = null;
      this.lastFrameTs = 0;
      this.simTime = 0;

      // Physiological pacemakers
      this.nextVentTime = 0.25;
      this.nextAtrialTime = 0.15;
      this.nextPacerTime = 0.2;
      this.respPhase = 0;
      this.wenckebachIdx = 0;
      this.mobitzIdx = 0;
      this.prngState = 1337;

      // Active event buffers
      this.ecgEvents = [];
      this.mechEvents = [];

      // Bind resize observer
      this._resizeHandler = () => this.resizeAll();
      window.addEventListener("resize", this._resizeHandler);
    }

    _rand() {
      // Deterministic fast LCG for smooth AFib irregularity
      this.prngState = (this.prngState * 1664525 + 1013904223) >>> 0;
      return this.prngState / 4294967296;
    }

    setVitals(vitals, patientType) {
      const prevRhythm = this.vitals.rhythm;
      this.vitals = { ...this.vitals, ...vitals };
      if (patientType) this.patientType = patientType;
      // If rhythm changed dramatically, bring upcoming pacemaker right in so change is immediate
      if (this.vitals.rhythm !== prevRhythm) {
        this.wenckebachIdx = 0;
        this.mobitzIdx = 0;
        this.nextVentTime = Math.min(this.nextVentTime, this.simTime + 0.18);
        this.nextAtrialTime = Math.min(this.nextAtrialTime, this.simTime + 0.15);
        this.nextPacerTime = Math.min(this.nextPacerTime, this.simTime + 0.15);
      }
    }

    setSweepSpeed(mmPerSec) {
      this.sweepSeconds = mmPerSec === 50 ? 3.25 : 6.5;
    }

    setChannelColors(colors) {
      if (!colors) return;
      if (this.channels.ecg && colors.ecg) this.channels.ecg.setColor(colors.ecg);
      if (this.channels.pleth && colors.spo2) this.channels.pleth.setColor(colors.spo2);
      if (this.channels.bp && colors.abp) this.channels.bp.setColor(colors.abp);
      if (this.channels.resp && colors.resp) this.channels.resp.setColor(colors.resp);
      if (this.channels.etco2 && colors.etco2) this.channels.etco2.setColor(colors.etco2);
    }

    resizeAll() {
      Object.values(this.channels).forEach((ch) => {
        if (ch) ch.resize();
      });
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.lastFrameTs = performance.now();
      const loop = (ts) => {
        if (!this.running) return;
        const dtSec = Math.min((ts - this.lastFrameTs) / 1000, 0.08);
        this.lastFrameTs = ts;
        if (dtSec > 0) {
          this._step(dtSec);
        }
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
    }

    stop() {
      this.running = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      window.removeEventListener("resize", this._resizeHandler);
    }

    _scheduleEventsUpTo(targetTime) {
      const v = this.vitals;
      const rhythm = v.rhythm || "r_sr";
      const arrest = isArrestRhythm(rhythm);

      // 1. Independent atrial pacemaker for complete heart block (75 bpm)
      if (rhythm === "r_hbcomplete") {
        while (this.nextAtrialTime <= targetTime) {
          this.ecgEvents.push({ time: this.nextAtrialTime, kind: "p_only", period: 0.8 });
          this.nextAtrialTime += 60 / 75;
        }
      } else {
        this.nextAtrialTime = targetTime + 0.2;
      }

      // 2. Independent pacing spikes (no capture) at 60 bpm
      if (rhythm === "r_pacingspike") {
        while (this.nextPacerTime <= targetTime) {
          this.ecgEvents.push({ time: this.nextPacerTime, kind: "pace_spike", period: 1.0 });
          this.nextPacerTime += 1.0;
        }
      } else {
        this.nextPacerTime = targetTime + 0.2;
      }

      // 3. No discrete beats needed for asystole or VF
      if (rhythm === "r_asystole" || rhythm === "r_vf") {
        this.nextVentTime = targetTime + 0.2;
        return;
      }

      // Determine electrical ventricular rate
      let elecHr = Number(v.hr) || 0;
      if (rhythm === "r_pea") elecHr = elecHr > 0 ? elecHr : 55;
      if (rhythm === "r_pvt") elecHr = elecHr > 0 ? elecHr : 180;

      if (elecHr <= 0) {
        this.nextVentTime = targetTime + 0.2;
        return;
      }

      const basePeriod = 60 / clamp(elecHr, 15, 250);
      const hasMechanicalPulse = !arrest && v.hr > 0 && v.sbp > 0;

      while (this.nextVentTime <= targetTime) {
        const beatTime = this.nextVentTime;
        let nextPeriod = basePeriod;

        if (rhythm === "r_hbwenckebach") {
          // 4-atrial-beat Wenckebach cycle: 3 conducted with progressive PR, 4th dropped
          const atrialPeriod = basePeriod * 0.78;
          const step = this.wenckebachIdx % 4;
          this.wenckebachIdx++;
          if (step === 3) {
            this.ecgEvents.push({ time: beatTime, kind: "p_only", period: atrialPeriod });
          } else {
            const pr = 0.14 + step * 0.085;
            this.ecgEvents.push({
              time: beatTime,
              kind: "normal",
              pr,
              hasP: true,
              period: atrialPeriod,
            });
            if (hasMechanicalPulse) {
              this.mechEvents.push({ time: beatTime, period: basePeriod });
            }
          }
          nextPeriod = atrialPeriod;
        } else if (rhythm === "r_hbmobitz2") {
          // 2:1 AV block: every 2nd atrial impulse dropped
          const atrialPeriod = basePeriod * 0.5;
          const conducted = this.mobitzIdx % 2 === 0;
          this.mobitzIdx++;
          if (conducted) {
            this.ecgEvents.push({
              time: beatTime,
              kind: "normal",
              pr: 0.16,
              hasP: true,
              period: basePeriod,
            });
            if (hasMechanicalPulse) {
              this.mechEvents.push({ time: beatTime, period: basePeriod });
            }
          } else {
            this.ecgEvents.push({ time: beatTime, kind: "p_only", period: atrialPeriod });
          }
          nextPeriod = atrialPeriod;
        } else {
          // Map rhythm to complex morphology
          let kind = "normal";
          let pr = 0.16;
          let hasP = true;

          if (rhythm === "r_wideqrs") {
            kind = "wide_qrs";
          } else if (rhythm === "r_stemi") {
            kind = "stemi";
          } else if (rhythm === "r_stdep") {
            kind = "stdep";
          } else if (rhythm === "r_svt") {
            kind = "svt";
            hasP = false;
          } else if (rhythm === "r_af") {
            kind = "normal";
            hasP = false;
            nextPeriod = basePeriod * (0.64 + this._rand() * 0.72);
          } else if (rhythm === "r_flutter") {
            kind = "normal";
            hasP = false;
          } else if (rhythm === "r_vt" || rhythm === "r_pvt") {
            kind = "vt";
            hasP = false;
          } else if (rhythm === "r_hb1") {
            kind = "normal";
            pr = 0.3;
          } else if (rhythm === "r_hbcomplete" || rhythm === "r_pacingspike") {
            kind = "wide_escape";
            hasP = false;
          } else if (rhythm === "r_pacedqrs") {
            kind = "paced_qrs";
            hasP = false;
          } else if (rhythm === "r_pea") {
            kind = "normal";
            pr = 0.16;
          }

          this.ecgEvents.push({
            time: beatTime,
            kind,
            pr,
            hasP,
            period: basePeriod,
          });
          if (hasMechanicalPulse) {
            this.mechEvents.push({ time: beatTime, period: basePeriod });
          }
        }

        this.nextVentTime += nextPeriod;
      }

      // Prune stale events older than 2.2s
      const cutoff = this.simTime - 2.2;
      if (this.ecgEvents.length > 32) {
        this.ecgEvents = this.ecgEvents.filter((e) => e.time > cutoff);
      }
      if (this.mechEvents.length > 32) {
        this.mechEvents = this.mechEvents.filter((e) => e.time > cutoff);
      }
    }

    _sampleEcg(t) {
      const rhythm = this.vitals.rhythm || "r_sr";

      if (rhythm === "r_asystole") {
        // Subtle flatline micro-drift
        return 0.36 + 0.008 * Math.sin(t * 2.1) + 0.004 * Math.sin(t * 7.3);
      }

      if (rhythm === "r_vf") {
        // Chaotic multi-frequency ventricular fibrillation with waxing/waning amplitude
        const env = 0.55 + 0.45 * Math.sin(t * 1.9 + 0.7 * Math.sin(t * 0.8));
        const wave =
          0.42 * Math.sin(2 * Math.PI * 4.7 * t + 1.4 * Math.sin(t * 3.1)) +
          0.32 * Math.sin(2 * Math.PI * 6.9 * t + 0.9 * Math.cos(t * 2.3)) +
          0.22 * Math.sin(2 * Math.PI * 9.3 * t + 0.5 * Math.sin(t * 5.2));
        return clamp(0.48 + wave * env * 0.42, 0.06, 0.94);
      }

      let baseline = 0;
      if (rhythm === "r_af") {
        // Irregular low-amplitude fibrillatory f-waves
        baseline =
          0.032 * Math.sin(2 * Math.PI * 6.4 * t) +
          0.025 * Math.sin(2 * Math.PI * 8.9 * t + 1.2) +
          0.018 * Math.sin(2 * Math.PI * 11.7 * t + 2.4);
      } else if (rhythm === "r_flutter") {
        // Classic 300/min (5 Hz) negative sawtooth flutter waves
        const fPhase = (t * 5.0) % 1;
        baseline = 0.11 * (1 - 2 * fPhase) - 0.03 * Math.sin(2 * Math.PI * fPhase);
      }

      let sum = baseline;
      for (let i = 0; i < this.ecgEvents.length; i++) {
        const ev = this.ecgEvents[i];
        const dt = t - ev.time;
        if (dt >= -0.55 && dt <= 0.75) {
          sum += evalComplex(ev, dt);
        }
      }

      // Normalize to canvas vertical [0.06, 0.94] with isoelectric baseline at 0.34
      return clamp(0.34 + sum * 0.48, 0.06, 0.95);
    }

    _samplePleth(t) {
      const v = this.vitals;
      if (isArrestRhythm(v.rhythm) || v.hr <= 0 || v.spo2 <= 0 || v.sbp <= 0) {
        return 0.14 + 0.004 * Math.sin(t * 3.1);
      }
      const map = Math.round((Number(v.sbp) + 2 * Number(v.dbp)) / 3);
      const pulsePressure = Math.max(0, Number(v.sbp) - Number(v.dbp));
      const { lowMap, flatMap, mildMap } = global.ResusApp.plethThresholdsForDisplay({
        patient_type: this.patientType,
      });

      // Flat pleth when MAP falls below flatMap (severe shock / loss of peripheral pulse)
      if (map < flatMap) {
        return 0.14 + 0.006 * Math.sin(t * 4.3) + 0.004 * Math.sin(t * 9.7);
      }

      // Perfusion scaling roughly following ABP / MAP & pulse pressure
      let perfusion;
      if (map < lowMap) {
        const frac = (map - flatMap) / Math.max(1, lowMap - flatMap);
        perfusion = 0.06 + frac * 0.16;
      } else if (map < mildMap) {
        const frac = (map - lowMap) / Math.max(1, mildMap - lowMap);
        perfusion = 0.36 + frac * 0.46;
      } else {
        const mapFactor = clamp(0.82 + ((map - mildMap) / 45) * 0.14, 0.82, 0.98);
        const ppFactor = clamp(0.78 + (pulsePressure / 50) * 0.24, 0.72, 1.06);
        perfusion = clamp(mapFactor * ppFactor, 0.72, 1.0);
      }

      let pulse = 0;
      for (let i = 0; i < this.mechEvents.length; i++) {
        const ev = this.mechEvents[i];
        const dt = t - (ev.time + 0.17); // Finger pulse transit delay
        if (dt > 0 && dt < ev.period * 1.05) {
          pulse = Math.max(pulse, evalPlethPulse(dt, ev.period));
        }
      }

      // Add subtle low-perfusion baseline wander when MAP < lowMap
      const wander = map < lowMap ? 0.012 * Math.sin(t * 3.7) : 0;
      return clamp(0.14 + wander + pulse * 0.74 * perfusion, 0.08, 0.94);
    }

    _sampleAbp(t) {
      const v = this.vitals;
      if (isArrestRhythm(v.rhythm) || v.hr <= 0 || v.sbp <= 0) {
        return 0.14 + 0.005 * Math.sin(t * 2.7);
      }
      let pulse = 0;
      for (let i = 0; i < this.mechEvents.length; i++) {
        const ev = this.mechEvents[i];
        const dt = t - (ev.time + 0.095); // Arterial transit delay
        if (dt > 0 && dt < ev.period * 1.05) {
          pulse = Math.max(pulse, evalAbpPulse(dt, ev.period));
        }
      }
      // Map DBP..SBP onto vertical range (scale ~0..220 mmHg, keeping nice visible height)
      const dbpNorm = clamp(v.dbp / 220, 0.05, 0.65);
      const sbpNorm = clamp(v.sbp / 220, dbpNorm + 0.06, 0.92);
      const val = dbpNorm + pulse * (sbpNorm - dbpNorm);
      // Center slightly nicer for typical pressures (120/80 fills nicely)
      return clamp(0.08 + val * 0.95, 0.08, 0.94);
    }

    _sampleRespAndEtco2(dtSub) {
      const v = this.vitals;
      const rr = Number(v.rr) || 0;
      const etco2 = Number(v.etco2) || 0;
      if (rr <= 0) {
        return { resp: 0.18, etco2: 0.12 };
      }
      this.respPhase = (this.respPhase + (rr / 60) * dtSub) % 1;
      const respWave = evalRespPhase(this.respPhase);
      const respVal = clamp(0.16 + respWave * 0.68, 0.08, 0.92);

      if (etco2 <= 0) {
        return { resp: respVal, etco2: 0.12 };
      }
      const capno = evalCapnoPhase(this.respPhase);
      const heightScale = clamp(etco2 / 7.2, 0.18, 0.84);
      const etco2Val = clamp(0.12 + capno * heightScale, 0.08, 0.94);
      return { resp: respVal, etco2: etco2Val };
    }

    _step(dtSec) {
      // Sub-step at ~180 Hz for razor-sharp R-waves & pacing spikes
      const subSteps = Math.max(1, Math.min(12, Math.round(dtSec * 180)));
      const subDt = dtSec / subSteps;

      const ecgSamples = [];
      const plethSamples = [];
      const bpSamples = [];
      const respSamples = [];
      const etco2Samples = [];

      const prevSimTime = this.simTime;
      this._scheduleEventsUpTo(prevSimTime + dtSec + 0.4);

      for (let s = 0; s < subSteps; s++) {
        const t = this.simTime + subDt;
        // Fire heartbeat callback when crossing a mechanical beat
        if (this.onHeartbeat) {
          for (let i = 0; i < this.mechEvents.length; i++) {
            const bt = this.mechEvents[i].time;
            if (bt > this.simTime && bt <= t) {
              this.onHeartbeat(this.vitals);
            }
          }
        }
        this.simTime = t;
        ecgSamples.push(this._sampleEcg(t));
        plethSamples.push(this._samplePleth(t));
        bpSamples.push(this._sampleAbp(t));
        const rPair = this._sampleRespAndEtco2(subDt);
        respSamples.push(rPair.resp);
        etco2Samples.push(rPair.etco2);
      }

      const draw = (ch, samples) => {
        if (!ch || ch.width <= 0) return;
        const dxPerSample = (ch.width / this.sweepSeconds) * subDt;
        ch.drawSamples(samples, dxPerSample);
      };

      draw(this.channels.ecg, ecgSamples);
      draw(this.channels.pleth, plethSamples);
      draw(this.channels.bp, bpSamples);
      draw(this.channels.resp, respSamples);
      draw(this.channels.etco2, etco2Samples);
    }
  }

  global.PatientWaveformEngine = PatientWaveformEngine;
})(window);
