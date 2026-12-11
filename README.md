# ResusSIMmonitor (v1.0)

A self-contained, zero-dependency Python web application for medical, nursing, and EMS simulation training. Inspired by [ResusMonitor](https://www.resusmonitor.com/) with a clean clinical bedside monitor aesthetic, **ResusSIMmonitor v1.0** provides real-time multi-device remote control via session code or QR code, five live physiological waveforms, non-invasive cuff BP simulation, microwave-style gradual vital trends, touch-screen configurable High/Low alarms, and customizable channel colors.

---

## Features (v1.0)

### Multi-Device Pairing & Real-Time Sync
- **Code or QR Code Pairing:** Start a session or join an existing code. Includes a pure-Python ISO/IEC 18004 QR code generator (no external APIs or CDN dependencies), automatic local Wi-Fi IP detection for same-network pairing, reverse-proxy HTTPS support, and selectable QR landing targets (Hub, Controller, or Monitor).
- **Instant Live Sync:** Server-Sent Events (SSE) push vital sign updates, gradual trends, alarm limits, NIBP cuff cycles, sound profiles, and display colors across all connected devices in milliseconds, with polling fallback and SQLite session persistence.

### Clinical Bedside Monitor Display
- **Left-Aligned Waveforms & Right-Aligned Large Numerics:** High-contrast pure-black monitor screen with neutral grey chrome, large at-a-glance parameter labels, stacked High/Low alarm limits beside each reading, and a tactile 7-button bottom softkey bar (`Silence`, `Start NIBP`, `Alarm Limits`, `Session QR`, `Display Setup`, `Full Screen`, `Controller`).
- **5 Live 60 FPS Sweep-Bar Waveforms (Top to Bottom):**
  1. **ECG (`II` / `HR`)** — All **18 rhythms** (Sinus, Wide QRS LBBB/RBBB, STEMI, ST Depression, SVT, AFib, Atrial Flutter, VT with pulse, 1st-degree / Wenckebach / Mobitz Type 2 / Complete Heart Block, Pacing spikes without capture, Paced with capture, Asystole, PEA, pVT, and VF).
  2. **SpO₂ (`Pleth` + `Pulse` subscript)** — Beat-synced plethysmography with bottom-right `Pulse` readout and **MAP-coupled peripheral perfusion**: dampens as blood pressure drops, becomes severely dampened with a **`LOW PLETH`** alarm below MAP `60 mmHg`, and flattens (`– –` / **`LOW PLETH / NO SIGNAL`**) below MAP `45 mmHg` (scaled automatically to `35 / 25 mmHg` in Neonatal mode).
  3. **ABP (Invasive Arterial Blood Pressure)** — Beat-synced arterial trace with dicrotic notch, pressure scale lines (`150 / 75 / 0`), and auto-calculated `(MAP)`.
  4. **Resp (`RR` from ECG)** — Thoracic-impedance respiration waveform phase-aligned with inspiration ahead of the EtCO₂ expiratory plateau.
  5. **EtCO₂ (`mmHg` / `kPa` + `awRR` subscript)** — Square-wave alveolar capnography defaulting to **`mmHg`** (toggleable to `kPa`), with bottom-right **`awRR`** (airway respiratory rate) derived from the capnogram.
- **Non-Invasive Cuff Blood Pressure (`NBP` / `NIBP`):**
  - Displays the **last measured Cuff BP** and timestamp at the bottom left, holding its prior reading independently of live ABP until cycled.
  - Triggering **`Start NIBP`** on the monitor (or **Cycle NBP Cuff** from the controller) runs a realistic inflation/deflation pressure gauge accompanied by a synthesized **mechanical air-pump inflation hum**, stepwise oscillometric valve release puffs, and a completion chime before displaying the new reading.

### Touch-Screen Configurable High / Low Alarms & Audio
- **Touch-First Alarm Limits Modal:** Open via the **Alarm Limits** softkey or by tapping the stacked limits next to any vital sign. Features 7 large parameter tiles (**HR**, **SpO₂**, **SBP**, **DBP**, **MAP**, **RR**, **EtCO₂**), a live visual safe-zone bar, press-and-hold fine/coarse steppers, chunky touch sliders, and a built-in on-screen touch numpad.
- **Clinical Patient Presets:** 1-click **Adult Default**, **COPD (SpO₂ 88–92%)**, **Pediatric**, and **Neonatal** alarm limit presets (automatically updating the patient category badge and Low Pleth MAP thresholds), plus **All ON / All OFF**, **Cardiac Arrest Alarm**, and a synced **2-minute Alarm Silence** timer.
- **Clinical Audio Engine (Web Audio API):**
  - SpO₂-pitch-modulated QRS pulse beeps (falling back to a neutral ECG tone if pleth is lost).
  - Built-in **Philips IntelliVue MP30/MP70** harmonic alarm profiles (*Traditional 960/480 Hz*, *ISO 5-Beep / 3-Beep*, and *CareNet Classic*), live **Test Red / Test Yellow** preview buttons, an optional **Red Alarm for all limit breaches** toggle, and **Custom Red / Yellow MP3/WAV upload** support.

### Remote Controller & Microwave-Style Gradual Trends
- **Full Scenario Control:** 8 immediate **Quick settings** presets (*Reset defaults*, *Shock*, *Hypoxia*, *Increased ICP*, *Asystole*, *PEA*, *Pulseless VT*, *VF*), 18-rhythm selector, 6 sliders with `−`/`+`, optional SBP/DBP pulse-pressure linking, staged **Apply new settings** (plus optional **Instant Live Sync**), **Worsening / Improving shock** adjustments, and remote **Cycle NBP Cuff**.
- **Apply Over Time (`+10 sec`, `+30 sec`, `+1 min`):** Server-backed microwave-style gradual transitions—tap once to start ramping toward your staged settings, tap again to stack extra time (e.g., `+10 sec` twice = `20s`), pause at current values with **Stop Here**, or hit **Apply new settings** anytime to override the timer immediately.

### Display Setup & Custom Colors
- **Synchronized Waveform & Vital Colors:** Pick from 10 high-contrast clinical color swatches per channel (plus **Reset defaults**) from either the Monitor's **Display Setup** or Controller's **Display Settings & Units**—recoloring both the vital numbers/labels and the live canvas waveform instantaneously across all connected devices.
- **Flexible Visibility & Layout:** Individual vital/waveform show/hide toggles (or click directly on any vital/trace), **No Art Line (Basic)** preset, `mmHg` / `kPa` toggle, `25` / `50 mm/s` sweep speed, font scaling, and Full Screen mode.

---

## Quick Start

Requires **Python 3.10+** (no third-party packages required):

```bash
python server.py --port 8080
```

1. Open `http://localhost:8080` in your browser and click **Start new session**.
2. Scan the QR code (or enter the 6-character session ID) from any phone, tablet, or second computer on the same Wi-Fi network.
3. Open **Display patient monitor** on the bedside screen and **Control vital signs** on the instructor device.

## Running Tests

```bash
python test_app.py
```

## Deploying Online (Render / Docker)

The repository includes `render.yaml`, `Dockerfile`, and `.dockerignore` for single-instance deployment (keep **Instances = 1** so all devices in a session share live SSE streams):

- **Render:** Connect your GitHub repository via **New → Web Service** (or **Blueprint**); Render auto-detects `Dockerfile` / `render.yaml` and exposes `PORT` automatically.
- **Docker:**
  ```bash
  docker build -t resussim-monitor .
  docker run -p 8080:8080 resussim-monitor
  ```
