/**
 * ResusSim Monitor - Web Audio API Philips IntelliVue MP30 clinical sound synthesizer
 * with support for custom uploaded audio clips.
 *
 * Profiles:
 *  - philips_traditional (default): Philips IntelliVue MP30 Red (960 Hz rapid 3-pulse / 1.1s)
 *    & Yellow (480 Hz resonant 2-pulse / 2.2s) through a clinical speaker-presence filter bus.
 *  - philips_iso: Philips IntelliVue ISO/IEC 5-pulse (960 Hz) & 3-pulse (480 Hz) bursts.
 *  - philips_single: Philips CareNet classic 960 Hz (0.48s / 1.0s) & 480 Hz (0.85s / 2.0s).
 *  - custom: Seamless looping user-uploaded Red / Yellow audio clip (falls back to MP30 Traditional).
 */

(function (global) {
  "use strict";

  const { clamp } = global.ResusApp;

  class MonitorAudioEngine {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.alarmBus = null;
      this.unlocked = false;
      this.volume = 0.0; // Starts muted until user clicks volume icon (browser autoplay policy)
      this.prevVolume = 0.6;

      this.profile = "philips_traditional";
      this.customUrls = { red: "", yellow: "" };
      this.decodedBuffers = new Map(); // url -> AudioBuffer
      this.pendingFetches = new Map(); // url -> Promise<AudioBuffer|null>

      this.alarmSeverity = null; // null | "warning" | "critical"
      this.alarmActive = false;
      this.alarmTimer = null;
      this.customLoopNode = null;
      this.activeNodes = new Set();
      this.testStopTimer = null;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return false;
        this.ctx = new AudioCtx();

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.volume;
        this.masterGain.connect(this.ctx.destination);

        // Clinical enclosure speaker presence bus (models Philips MP30 internal speaker)
        const presence = this.ctx.createBiquadFilter();
        presence.type = "peaking";
        presence.frequency.value = 2150;
        presence.Q.value = 1.25;
        presence.gain.value = 4.2;

        const lp = this.ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 5400;
        lp.Q.value = 0.7;

        presence.connect(lp);
        lp.connect(this.masterGain);
        this.alarmBus = presence;
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      this.unlocked = true;
      return true;
    }

    setVolume(vol) {
      const clean = clamp(Number(vol) || 0, 0, 1);
      if (clean > 0) {
        this.prevVolume = clean;
        this.ensureContext();
      }
      this.volume = clean;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(clean, this.ctx.currentTime, 0.02);
      }
      if (clean === 0) {
        this._stopAlarmLoop();
      } else if (this.alarmActive && !this.alarmTimer && !this.customLoopNode) {
        this._startAlarmLoop();
      }
    }

    toggleMute() {
      if (this.volume > 0) {
        this.setVolume(0);
      } else {
        this.setVolume(this.prevVolume > 0.05 ? this.prevVolume : 0.6);
      }
      return this.volume;
    }

    /**
     * Configure active alarm sound profile & custom uploaded audio URLs.
     */
    setSoundConfig(profile, customRedUrl, customYellowUrl) {
      const nextProf = profile || "philips_traditional";
      const nextRed = customRedUrl || "";
      const nextYellow = customYellowUrl || "";
      const changed =
        nextProf !== this.profile ||
        nextRed !== this.customUrls.red ||
        nextYellow !== this.customUrls.yellow;

      this.profile = nextProf;
      this.customUrls.red = nextRed;
      this.customUrls.yellow = nextYellow;

      // Preload custom clips in background if context exists
      if (this.unlocked) {
        if (nextRed) this._loadBuffer(nextRed);
        if (nextYellow) this._loadBuffer(nextYellow);
      }

      if (changed && this.alarmActive && this.unlocked && this.volume > 0.005) {
        this._stopAlarmLoop();
        this._startAlarmLoop();
      }
    }

    async _loadBuffer(url) {
      if (!url || !this.ctx) return null;
      if (this.decodedBuffers.has(url)) return this.decodedBuffers.get(url);
      if (this.pendingFetches.has(url)) return this.pendingFetches.get(url);

      const p = fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error("Audio fetch failed");
          return res.arrayBuffer();
        })
        .then((ab) => this.ctx.decodeAudioData(ab))
        .then((buf) => {
          this.decodedBuffers.set(url, buf);
          this.pendingFetches.delete(url);
          return buf;
        })
        .catch(() => {
          this.pendingFetches.delete(url);
          return null;
        });
      this.pendingFetches.set(url, p);
      return p;
    }

    /**
     * Play Philips-style SpO2-pitch-modulated QRS pulse beep (660 Hz at 100% -> 340 Hz at <=65%).
     */
    playHeartbeat(spo2) {
      if (!this.unlocked || this.volume <= 0.005 || !this.ctx || !this.masterGain) return;
      if (this.ctx.state === "suspended") return;

      const sat = clamp(Number(spo2) || 0, 65, 100);
      const norm = (sat - 65) / 35;
      const freq = 340 + Math.pow(norm, 1.2) * 320;

      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const g2 = this.ctx.createGain();
      const gain = this.ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(freq * 2, now);
      g2.gain.value = 0.12;

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.24, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);

      osc.connect(gain);
      osc2.connect(g2);
      g2.connect(gain);
      gain.connect(this.masterGain);

      osc.start(now);
      osc2.start(now);
      osc.stop(now + 0.075);
      osc2.stop(now + 0.075);
    }

    /**
     * Update live alarm loop state.
     */
    setAlarmState(severity, shouldSound) {
      const wantActive = Boolean(shouldSound && severity);
      const changed = wantActive !== this.alarmActive || severity !== this.alarmSeverity;
      this.alarmActive = wantActive;
      this.alarmSeverity = severity;

      if (!wantActive || this.volume <= 0.005 || !this.unlocked) {
        this._stopAlarmLoop();
        return;
      }

      if (changed || (!this.alarmTimer && !this.customLoopNode)) {
        this._stopAlarmLoop();
        this._startAlarmLoop();
      }
    }

    /**
     * Play a single audition preview burst for either "critical" (Red) or "warning" (Yellow).
     * Automatically unlocks audio and sets an audible default volume if currently muted.
     */
    async playTestAlarm(severity) {
      this.ensureContext();
      if (this.volume <= 0.02) {
        this.setVolume(this.prevVolume > 0.05 ? this.prevVolume : 0.6);
      }
      clearTimeout(this.testStopTimer);

      const customUrl = this._customUrlForSeverity(severity);
      if (this.profile === "custom" && customUrl) {
        const buf = await this._loadBuffer(customUrl);
        if (buf && this.ctx && this.masterGain) {
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.connect(this.masterGain);
          src.start();
          this.activeNodes.add(src);
          src.onended = () => this.activeNodes.delete(src);
          // Limit long custom uploads to a clean 3.5s test snippet
          this.testStopTimer = setTimeout(() => {
            try {
              src.stop();
            } catch (_) {}
          }, Math.min(3500, buf.duration * 1000 + 50));
          return;
        }
      }

      this._playSynthesizedBurst(severity);
    }

    _customUrlForSeverity(severity) {
      if (severity === "critical") return this.customUrls.red || "";
      return this.customUrls.yellow || this.customUrls.red || "";
    }

    /**
     * Synthesize a single Philips IntelliVue harmonic pulse routed through the speaker bus.
     */
    _schedulePhilipsPulse(startOffset, fundamentalHz, durationSec, peakGain) {
      if (!this.ctx || !this.alarmBus || this.volume <= 0.005) return;
      const start = this.ctx.currentTime + startOffset;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(peakGain, start + 0.006);
      env.gain.setValueAtTime(peakGain, start + Math.max(0.015, durationSec - 0.016));
      env.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);
      env.connect(this.alarmBus);

      // Philips IntelliVue speaker harmonic signature (1x, 2x, 3x, 4x)
      const harmonics = [
        [1, 1.0],
        [2, 0.46],
        [3, 0.3],
        [4, 0.14],
      ];

      harmonics.forEach(([mult, weight]) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(fundamentalHz * mult, start);
        g.gain.value = weight * 0.56;
        osc.connect(g);
        g.connect(env);
        osc.start(start);
        osc.stop(start + durationSec + 0.02);
        this.activeNodes.add(osc);
        osc.onended = () => this.activeNodes.delete(osc);
      });
    }

    _burstSpec(severity) {
      const isRed = severity === "critical";

      if (this.profile === "philips_iso") {
        if (isRed) {
          // Philips ISO High Priority: 960 Hz 5-pulse (3 + 2) burst
          return {
            intervalMs: 2600,
            pulses: [
              [0.0, 960, 0.1, 0.38],
              [0.145, 960, 0.1, 0.38],
              [0.29, 960, 0.1, 0.38],
              [0.54, 960, 0.1, 0.38],
              [0.685, 960, 0.115, 0.38],
            ],
          };
        }
        // Philips ISO Medium Priority: 480 Hz 3-pulse burst
        return {
          intervalMs: 3800,
          pulses: [
            [0.0, 480, 0.145, 0.34],
            [0.215, 480, 0.145, 0.34],
            [0.43, 480, 0.16, 0.34],
          ],
        };
      }

      if (this.profile === "philips_single") {
        if (isRed) {
          // Philips CareNet Classic Red: 960 Hz 0.48s every 1.0s
          return {
            intervalMs: 1000,
            pulses: [[0.0, 960, 0.48, 0.36]],
          };
        }
        // Philips CareNet Classic Yellow: 480 Hz 0.85s every 2.0s
        return {
          intervalMs: 2000,
          pulses: [[0.0, 480, 0.85, 0.32]],
        };
      }

      // Default: Philips IntelliVue MP30 Traditional
      if (isRed) {
        // Iconic Philips MP30 Red Alarm: rapid urgent 960 Hz triple-pulse repeating every 1.1s
        return {
          intervalMs: 1100,
          pulses: [
            [0.0, 960, 0.105, 0.38],
            [0.155, 960, 0.105, 0.38],
            [0.31, 960, 0.115, 0.38],
          ],
        };
      }
      // Iconic Philips MP30 Yellow Alarm: lower 480 Hz double-pulse repeating every 2.2s
      return {
        intervalMs: 2200,
        pulses: [
          [0.0, 480, 0.165, 0.34],
          [0.255, 480, 0.185, 0.34],
        ],
      };
    }

    _playSynthesizedBurst(severity) {
      if (!this.unlocked || this.volume <= 0.005 || !this.ctx) return;
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
        return;
      }
      const spec = this._burstSpec(severity);
      spec.pulses.forEach(([off, freq, dur, gain]) =>
        this._schedulePhilipsPulse(off, freq, dur, gain)
      );
    }

    async _startAlarmLoop() {
      if (!this.alarmActive || !this.unlocked || this.volume <= 0.005) return;
      const severity = this.alarmSeverity;

      // Custom uploaded audio clip loop
      const customUrl = this._customUrlForSeverity(severity);
      if (this.profile === "custom" && customUrl) {
        const buf = await this._loadBuffer(customUrl);
        if (buf && this.alarmActive && this.alarmSeverity === severity && this.volume > 0.005) {
          this._stopAlarmLoop();
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.connect(this.masterGain);
          src.start();
          this.customLoopNode = src;
          return;
        }
      }

      // Synthesized Philips IntelliVue MP30 loop
      if (!this.alarmActive || this.alarmSeverity !== severity) return;
      const spec = this._burstSpec(severity);
      this._playSynthesizedBurst(severity);
      this.alarmTimer = setInterval(() => {
        if (this.alarmActive && this.volume > 0.005) {
          this._playSynthesizedBurst(this.alarmSeverity);
        }
      }, spec.intervalMs);
    }

    _stopAlarmLoop() {
      if (this.alarmTimer) {
        clearInterval(this.alarmTimer);
        this.alarmTimer = null;
      }
      if (this.customLoopNode) {
        try {
          this.customLoopNode.stop();
        } catch (_) {}
        this.customLoopNode = null;
      }
      this.activeNodes.forEach((node) => {
        try {
          node.stop();
        } catch (_) {}
      });
      this.activeNodes.clear();
    }
  }

  global.MonitorAudioEngine = MonitorAudioEngine;
})(window);
