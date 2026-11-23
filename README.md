# ResusSim Monitor

A self-contained, zero-dependency Python web application cloning the functionality of [ResusMonitor](https://www.resusmonitor.com/) with real-time multi-device sync, QR/code pairing, all 18 ECG rhythms, live sweep-bar waveforms, SpO₂-pitched audio tones, and **configurable High / Low alarms for every parameter**.

## Features

- **Multi-Device Pairing via Code or QR Code**: Start a new session or join an existing code. Automatically detects your machine's local Wi-Fi IP so phones/tablets on the same network can scan the QR code and connect immediately.
- **Instant Real-Time Sync**: Server-Sent Events (SSE) push vital sign changes, alarm limit updates, and alarm silences between Controller and Monitor in milliseconds (with polling fallback and SQLite persistence).
- **4 Live Sweep-Bar Waveforms (60 FPS HTML5 Canvas)**:
  - **ECG (Lead II)** — All 18 rhythms (Sinus, Wide QRS, STEMI, ST Depression, SVT, AFib, Atrial Flutter, VT with pulse, 1st-degree/Wenckebach/Mobitz II/Complete Heart Block, Pacing spikes no capture, Paced with capture, Asystole, PEA, pVT, VF).
  - **SpO₂ Plethysmography** — Beat-synced with perfusion dampening when hypotensive.
  - **Invasive Arterial Blood Pressure** — Beat-synced with dicrotic notch and auto-calculated MAP.
  - **ETCO₂ Capnography & Respiratory Rate** — Toggleable `kPa` / `mmHg` units.
- **Configurable High & Low Alarms for Every Parameter**:
  - Individual enable/disable toggles plus High and Low thresholds for **HR**, **SpO₂**, **SBP**, **DBP**, **MAP**, **ETCO₂**, and **RR**, plus a **Cardiac Arrest** alarm toggle.
  - Editable from **either** the Controller or the Monitor's **Alarm Limits** drawer, synced live across all connected devices.
  - Visual flashing vital cards, sub-parameter highlighting, active top alarm banner, and IEC 60601-1-8 inspired synthesized warning/critical audio tones with a 2-minute Silence timer.
  - Clinical presets included: **Adult Default**, **COPD (SpO₂ 88–92%)**, and **Pediatric**.

## Quick Start

Requires **Python 3.10+** (no third-party packages required):

```bash
python server.py --port 8080
```

Then open `http://localhost:8080` in your browser, click **Start new session**, and scan the QR code (or enter the session ID) from another device on the same Wi-Fi network.

## Deploying for Remote / Over-the-Internet Use

Run `server.py` behind any reverse proxy (Render, Railway, Fly.io, nginx, Cloudflare Tunnel, or ngrok). The server honors `PORT`, `HOST`, `X-Forwarded-Proto`, and `X-Forwarded-Host` automatically, and the QR card also includes an optional custom base URL field.
