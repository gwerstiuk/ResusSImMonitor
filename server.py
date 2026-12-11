"""
ResusSim Monitor - Zero-dependency Python web server for simulated patient monitoring
with real-time multi-device sync (SSE + REST), QR/code pairing, and configurable
per-parameter high/low alarms.

Run with:
    python server.py --port 8080
"""

from __future__ import annotations

import argparse
import contextlib
import copy
import json
import mimetypes
import os
import queue
import re
import secrets
import socket
import sqlite3
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from qr_encoder import render_qr_svg

BASE_DIR = Path(__file__).resolve().parent
TEMPLATES_DIR = BASE_DIR / "templates"
STATIC_DIR = BASE_DIR / "static"
UPLOADS_DIR = STATIC_DIR / "uploads"
DB_PATH = BASE_DIR / "sessions.db"

VALID_ALARM_SOUNDS = {
    "philips_traditional",
    "philips_iso",
    "philips_single",
    "custom",
}

ALLOWED_AUDIO_EXTS = {
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/aac": ".aac",
    "audio/webm": ".webm",
}

# Unambiguous uppercase alphanumeric characters for effortless phone entry
ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{3,24}$")

VALID_RHYTHMS = {
    "r_sr",
    "r_wideqrs",
    "r_stemi",
    "r_stdep",
    "r_svt",
    "r_af",
    "r_flutter",
    "r_vt",
    "r_hb1",
    "r_hbwenckebach",
    "r_hbmobitz2",
    "r_hbcomplete",
    "r_pacingspike",
    "r_pacedqrs",
    "r_asystole",
    "r_pea",
    "r_pvt",
    "r_vf",
}

ARREST_RHYTHMS = {"r_asystole", "r_pea", "r_pvt", "r_vf"}

DEFAULT_VITALS: dict[str, Any] = {
    "rhythm": "r_sr",
    "hr": 60,
    "rr": 14,
    "spo2": 100,
    "sbp": 120,
    "dbp": 80,
    "etco2": 5.066,  # kPa internally (5.066 kPa == 38 mmHg)
}

DEFAULT_ALARMS: dict[str, Any] = {
    "hr": {"enabled": True, "low": 50, "high": 120},
    "spo2": {"enabled": True, "low": 90, "high": 100},
    "sbp": {"enabled": True, "low": 90, "high": 160},
    "dbp": {"enabled": True, "low": 50, "high": 100},
    "map": {"enabled": True, "low": 65, "high": 110},
    "etco2": {"enabled": True, "low": 4.666, "high": 6.0},  # kPa internally (35 - 45 mmHg)
    "rr": {"enabled": True, "low": 8, "high": 25},
    "arrest_alarm": True,
    "silenced_until": 0,  # epoch milliseconds
    "muted": False,
    "sound_profile": "philips_traditional",
    "red_for_all": False,
    "custom_red_url": "",
    "custom_yellow_url": "",
}

DEFAULT_COLORS: dict[str, str] = {
    "ecg": "#18ff3c",
    "spo2": "#3ae8ff",
    "abp": "#d92626",
    "resp": "#ffd426",
    "etco2": "#f8fafc",
    "nbp": "#e066ff",
}

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

DEFAULT_DISPLAY: dict[str, Any] = {
    "etco2_units": "mmHg",  # "mmHg" or "kPa"
    "patient_type": "adult",  # "adult" | "pediatric" | "neonatal"
    "colors": copy.deepcopy(DEFAULT_COLORS),
}

DEFAULT_NBP: dict[str, Any] = {
    "sbp": 120,
    "dbp": 80,
    "measured_at": 0,
    "trigger_id": 0,
}

ALARM_LIMIT_BOUNDS: dict[str, tuple[float, float, bool]] = {
    # param -> (min_val, max_val, is_float)
    "hr": (0, 250, False),
    "spo2": (0, 100, False),
    "sbp": (0, 250, False),
    "dbp": (0, 250, False),
    "map": (0, 250, False),
    "etco2": (0.0, 20.0, True),
    "rr": (0, 60, False),
}


def now_ms() -> int:
    return int(time.time() * 1000)


def clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def normalize_session_id(raw: str) -> str:
    cleaned = raw.strip().upper()
    if not SESSION_ID_RE.match(cleaned):
        raise ValueError("Session ID must be 3-24 characters using letters, numbers, '-' or '_'.")
    return cleaned


def generate_session_id(length: int = 6) -> str:
    return "".join(secrets.choice(ID_ALPHABET) for _ in range(length))


def default_state() -> dict[str, Any]:
    return {
        "vitals": copy.deepcopy(DEFAULT_VITALS),
        "alarms": copy.deepcopy(DEFAULT_ALARMS),
        "display": copy.deepcopy(DEFAULT_DISPLAY),
        "nbp": copy.deepcopy(DEFAULT_NBP),
        "updated_at": now_ms(),
        "version": 1,
    }


def detect_lan_ip() -> str:
    """Best-effort detection of the local network IPv4 address for phone QR pairing."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()

    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                return ip
    except OSError:
        pass

    return "127.0.0.1"


def sanitize_state_patch(current: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    """Validate and merge a partial update into the current session state."""
    updated = copy.deepcopy(current)
    prev_rhythm = updated["vitals"]["rhythm"]

    if isinstance(patch.get("vitals"), dict):
        v_in = patch["vitals"]
        v_out = updated["vitals"]

        if "rhythm" in v_in and v_in["rhythm"] in VALID_RHYTHMS:
            v_out["rhythm"] = str(v_in["rhythm"])

        int_ranges = {
            "hr": (0, 250),
            "rr": (0, 60),
            "spo2": (0, 100),
            "sbp": (0, 250),
            "dbp": (0, 250),
        }
        for key, (lo, hi) in int_ranges.items():
            if key in v_in:
                try:
                    v_out[key] = int(round(clamp(float(v_in[key]), lo, hi)))
                except (TypeError, ValueError):
                    pass

        if "etco2" in v_in:
            try:
                v_out["etco2"] = round(clamp(float(v_in["etco2"]), 0.0, 20.0), 3)
            except (TypeError, ValueError):
                pass

        # Ensure DBP does not exceed SBP unless both are 0
        if v_out["sbp"] > 0 and v_out["dbp"] > v_out["sbp"]:
            v_out["dbp"] = v_out["sbp"]

        # If newly transitioning into a cardiac arrest rhythm, break temporary silence
        if v_out["rhythm"] in ARREST_RHYTHMS and prev_rhythm not in ARREST_RHYTHMS:
            if not updated["alarms"].get("muted", False):
                updated["alarms"]["silenced_until"] = 0

    if isinstance(patch.get("alarms"), dict):
        a_in = patch["alarms"]
        a_out = updated["alarms"]

        for param, (lo, hi, is_float) in ALARM_LIMIT_BOUNDS.items():
            if isinstance(a_in.get(param), dict):
                p_in = a_in[param]
                p_out = a_out[param]
                if "enabled" in p_in:
                    p_out["enabled"] = bool(p_in["enabled"])
                if "low" in p_in:
                    try:
                        val = clamp(float(p_in["low"]), lo, hi)
                        p_out["low"] = round(val, 3) if is_float else int(round(val))
                    except (TypeError, ValueError):
                        pass
                if "high" in p_in:
                    try:
                        val = clamp(float(p_in["high"]), lo, hi)
                        p_out["high"] = round(val, 3) if is_float else int(round(val))
                    except (TypeError, ValueError):
                        pass
                # Guarantee low <= high
                if p_out["low"] > p_out["high"]:
                    p_out["low"], p_out["high"] = p_out["high"], p_out["low"]

        if "arrest_alarm" in a_in:
            a_out["arrest_alarm"] = bool(a_in["arrest_alarm"])
        if "muted" in a_in:
            a_out["muted"] = bool(a_in["muted"])
        if "red_for_all" in a_in:
            a_out["red_for_all"] = bool(a_in["red_for_all"])
        if a_in.get("sound_profile") in VALID_ALARM_SOUNDS:
            a_out["sound_profile"] = str(a_in["sound_profile"])
        if "custom_red_url" in a_in and isinstance(a_in["custom_red_url"], str):
            val = a_in["custom_red_url"]
            if val == "" or val.startswith("/static/uploads/"):
                a_out["custom_red_url"] = val
        if "custom_yellow_url" in a_in and isinstance(a_in["custom_yellow_url"], str):
            val = a_in["custom_yellow_url"]
            if val == "" or val.startswith("/static/uploads/"):
                a_out["custom_yellow_url"] = val
        if "silenced_until" in a_in:
            try:
                a_out["silenced_until"] = max(0, int(a_in["silenced_until"]))
            except (TypeError, ValueError):
                pass

    if isinstance(patch.get("display"), dict):
        d_in = patch["display"]
        d_out = updated["display"]
        if d_in.get("etco2_units") in ("kPa", "mmHg"):
            d_out["etco2_units"] = d_in["etco2_units"]
        if d_in.get("patient_type") in ("adult", "pediatric", "neonatal"):
            d_out["patient_type"] = d_in["patient_type"]
        if isinstance(d_in.get("colors"), dict):
            c_out = d_out.setdefault("colors", copy.deepcopy(DEFAULT_COLORS))
            for ch_key in DEFAULT_COLORS:
                raw_hex = d_in["colors"].get(ch_key)
                if isinstance(raw_hex, str) and HEX_COLOR_RE.match(raw_hex.strip()):
                    c_out[ch_key] = raw_hex.strip().lower()

    if isinstance(patch.get("nbp"), dict):
        n_in = patch["nbp"]
        n_out = updated["nbp"]
        if "sbp" in n_in:
            try:
                n_out["sbp"] = int(round(clamp(float(n_in["sbp"]), 0, 250)))
            except (TypeError, ValueError):
                pass
        if "dbp" in n_in:
            try:
                n_out["dbp"] = int(round(clamp(float(n_in["dbp"]), 0, 250)))
            except (TypeError, ValueError):
                pass
        if n_out["sbp"] > 0 and n_out["dbp"] > n_out["sbp"]:
            n_out["dbp"] = n_out["sbp"]
        if "measured_at" in n_in:
            try:
                n_out["measured_at"] = max(0, int(n_in["measured_at"]))
            except (TypeError, ValueError):
                pass
        if "trigger_id" in n_in:
            try:
                n_out["trigger_id"] = max(0, int(n_in["trigger_id"]))
            except (TypeError, ValueError):
                pass

    updated["updated_at"] = now_ms()
    updated["version"] = int(current.get("version", 0)) + 1
    return updated


class SessionStore:
    """Thread-safe SQLite session store + SSE real-time pub/sub broker + gradual transitions."""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._lock = threading.RLock()
        self._subscribers: dict[str, dict[int, tuple[queue.Queue[str], str]]] = {}
        self._transitions: dict[str, dict[str, Any]] = {}
        self._next_sub_id = 1
        self._stop_event = threading.Event()
        self._init_db()
        self._transition_thread = threading.Thread(
            target=self._transition_loop, name="transition-worker", daemon=True
        )
        self._transition_thread.start()

    def close(self) -> None:
        self._stop_event.set()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self._db_path), timeout=10)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._lock:
            with contextlib.closing(self._connect()) as conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS sessions (
                        session_id TEXT PRIMARY KEY,
                        state_json TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL
                    )
                    """
                )
                conn.commit()

    def _merge_missing_defaults(self, state: dict[str, Any]) -> dict[str, Any]:
        base = default_state()
        for section in ("vitals", "display", "nbp"):
            if isinstance(state.get(section), dict):
                if section == "display":
                    d_in = state["display"]
                    for dk, dv in d_in.items():
                        if dk == "colors" and isinstance(dv, dict):
                            base["display"]["colors"].update(dv)
                        elif dk in ("etco2_units", "patient_type"):
                            base["display"][dk] = dv
                else:
                    base[section].update(state[section])
        if isinstance(state.get("alarms"), dict):
            for k, v in state["alarms"].items():
                if k in ALARM_LIMIT_BOUNDS and isinstance(v, dict):
                    base["alarms"][k].update(v)
                elif k in (
                    "arrest_alarm",
                    "silenced_until",
                    "muted",
                    "sound_profile",
                    "red_for_all",
                    "custom_red_url",
                    "custom_yellow_url",
                ):
                    base["alarms"][k] = v
        base["updated_at"] = state.get("updated_at", base["updated_at"])
        base["version"] = state.get("version", 1)
        return base

    def create_session(self, requested_id: str | None = None) -> tuple[str, dict[str, Any]]:
        with self._lock:
            if requested_id:
                sid = normalize_session_id(requested_id)
                existing = self.get_session(sid, create_if_missing=False)
                if existing is not None:
                    return sid, existing
            else:
                sid = generate_session_id()
                while self.get_session(sid, create_if_missing=False) is not None:
                    sid = generate_session_id()

            state = default_state()
            ts = now_ms()
            with contextlib.closing(self._connect()) as conn:
                conn.execute(
                    "INSERT INTO sessions (session_id, state_json, created_at, updated_at) VALUES (?, ?, ?, ?)",
                    (sid, json.dumps(state), ts, ts),
                )
                conn.commit()
            return sid, state

    def get_session(self, session_id: str, create_if_missing: bool = False) -> dict[str, Any] | None:
        sid = normalize_session_id(session_id)
        with self._lock:
            with contextlib.closing(self._connect()) as conn:
                row = conn.execute(
                    "SELECT state_json FROM sessions WHERE session_id = ?", (sid,)
                ).fetchone()
            if row is not None:
                return self._merge_missing_defaults(json.loads(row["state_json"]))
            if create_if_missing:
                _, state = self.create_session(sid)
                return state
            return None

    def update_session(
        self, session_id: str, patch: dict[str, Any], *, _from_transition: bool = False
    ) -> dict[str, Any]:
        sid = normalize_session_id(session_id)
        with self._lock:
            # Explicit vitals updates (e.g. Apply new settings / Quick preset) override any active trend
            if not _from_transition and isinstance(patch.get("vitals"), dict):
                self._transitions.pop(sid, None)
            current = self.get_session(sid, create_if_missing=True)
            assert current is not None
            updated = sanitize_state_patch(current, patch)
            with contextlib.closing(self._connect()) as conn:
                conn.execute(
                    "UPDATE sessions SET state_json = ?, updated_at = ? WHERE session_id = ?",
                    (json.dumps(updated), updated["updated_at"], sid),
                )
                conn.commit()
        self.broadcast(sid, "state", self.envelope(sid, updated))
        return updated

    def start_or_extend_transition(
        self, session_id: str, add_seconds: float, target_vitals_patch: dict[str, Any]
    ) -> dict[str, Any]:
        """Microwave-style gradual transition: starts a ramp or adds time onto an active ramp."""
        sid = normalize_session_id(session_id)
        add_ms = int(round(clamp(float(add_seconds), 1.0, 1800.0) * 1000))
        with self._lock:
            current = self.get_session(sid, create_if_missing=True)
            assert current is not None
            target_state = sanitize_state_patch(current, {"vitals": target_vitals_patch})
            target_vitals = copy.deepcopy(target_state["vitals"])

            now = now_ms()
            existing = self._transitions.get(sid)
            remaining_ms = max(0, existing["ends_at"] - now) if existing else 0
            new_duration_ms = min(1800 * 1000, remaining_ms + add_ms)

            self._transitions[sid] = {
                "start_vitals": copy.deepcopy(current["vitals"]),
                "target_vitals": target_vitals,
                "started_at": now,
                "ends_at": now + new_duration_ms,
                "total_duration_ms": new_duration_ms,
            }
            env = self.envelope(sid, current)
        self.broadcast(sid, "state", env)
        return env

    def cancel_transition(self, session_id: str) -> dict[str, Any]:
        sid = normalize_session_id(session_id)
        with self._lock:
            self._transitions.pop(sid, None)
            current = self.get_session(sid, create_if_missing=True)
            assert current is not None
            env = self.envelope(sid, current)
        self.broadcast(sid, "state", env)
        return env

    def step_transitions(self, at_ms: int | None = None) -> None:
        """Advance all active gradual vitals transitions once (called by worker thread or tests)."""
        now = at_ms if at_ms is not None else now_ms()
        with self._lock:
            items = list(self._transitions.items())

        for sid, tr in items:
            finished = False
            patch_vitals: dict[str, Any] | None = None
            with self._lock:
                # Re-verify transition wasn't cancelled or replaced
                cur_tr = self._transitions.get(sid)
                if cur_tr is not tr:
                    continue
                current = self.get_session(sid, create_if_missing=False)
                if current is None:
                    self._transitions.pop(sid, None)
                    continue

                total_ms = max(1, cur_tr["total_duration_ms"])
                frac = clamp((now - cur_tr["started_at"]) / total_ms, 0.0, 1.0)
                sv = cur_tr["start_vitals"]
                tv = cur_tr["target_vitals"]

                if frac >= 1.0:
                    patch_vitals = copy.deepcopy(tv)
                    self._transitions.pop(sid, None)
                    finished = True
                else:
                    interp: dict[str, Any] = {"rhythm": sv["rhythm"]}
                    for k in ("hr", "rr", "spo2", "sbp", "dbp"):
                        interp[k] = int(round(sv[k] + (tv[k] - sv[k]) * frac))
                    interp["etco2"] = round(sv["etco2"] + (tv["etco2"] - sv["etco2"]) * frac, 3)
                    if interp["sbp"] > 0 and interp["dbp"] > interp["sbp"]:
                        interp["dbp"] = interp["sbp"]
                    # Only emit when at least one visible vital changed
                    if any(current["vitals"].get(k) != interp[k] for k in ("hr", "rr", "spo2", "sbp", "dbp", "etco2")):
                        patch_vitals = interp

            if patch_vitals is not None:
                self.update_session(sid, {"vitals": patch_vitals}, _from_transition=True)
            elif finished:
                current = self.get_session(sid, create_if_missing=False)
                if current is not None:
                    self.broadcast(sid, "state", self.envelope(sid, current))

    def _transition_loop(self) -> None:
        while not self._stop_event.wait(0.4):
            try:
                self.step_transitions()
            except Exception:
                pass

    def active_transition_info(self, session_id: str) -> dict[str, Any] | None:
        sid = normalize_session_id(session_id)
        with self._lock:
            tr = self._transitions.get(sid)
            if not tr:
                return None
            return {
                "started_at": tr["started_at"],
                "ends_at": tr["ends_at"],
                "total_duration_ms": tr["total_duration_ms"],
                "target_vitals": copy.deepcopy(tr["target_vitals"]),
            }

    def client_counts(self, session_id: str) -> dict[str, int]:
        sid = normalize_session_id(session_id)
        with self._lock:
            subs = self._subscribers.get(sid, {})
            counts = {"total": len(subs), "monitor": 0, "controller": 0, "hub": 0}
            for _, role in subs.values():
                if role in counts:
                    counts[role] += 1
            return counts

    def envelope(self, session_id: str, state: dict[str, Any]) -> dict[str, Any]:
        return {
            "session_id": session_id,
            "state": state,
            "transition": self.active_transition_info(session_id),
            "clients": self.client_counts(session_id),
            "server_time": now_ms(),
        }

    def subscribe(self, session_id: str, role: str) -> tuple[int, queue.Queue[str]]:
        sid = normalize_session_id(session_id)
        clean_role = role if role in ("monitor", "controller", "hub") else "hub"
        q: queue.Queue[str] = queue.Queue(maxsize=64)
        with self._lock:
            sub_id = self._next_sub_id
            self._next_sub_id += 1
            self._subscribers.setdefault(sid, {})[sub_id] = (q, clean_role)
        state = self.get_session(sid, create_if_missing=True)
        assert state is not None
        self.broadcast(sid, "presence", self.envelope(sid, state))
        return sub_id, q

    def unsubscribe(self, session_id: str, sub_id: int) -> None:
        sid = normalize_session_id(session_id)
        with self._lock:
            subs = self._subscribers.get(sid)
            if subs and sub_id in subs:
                del subs[sub_id]
                if not subs:
                    del self._subscribers[sid]
        state = self.get_session(sid, create_if_missing=False)
        if state is not None:
            self.broadcast(sid, "presence", self.envelope(sid, state))

    def broadcast(self, session_id: str, event_name: str, payload: dict[str, Any]) -> None:
        sid = normalize_session_id(session_id)
        message = f"event: {event_name}\ndata: {json.dumps(payload)}\n\n"
        with self._lock:
            subs = list(self._subscribers.get(sid, {}).values())
        for q, _ in subs:
            try:
                q.put_nowait(message)
            except queue.Full:
                try:
                    q.get_nowait()
                    q.put_nowait(message)
                except queue.Empty:
                    pass


class MonitorHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address: tuple[str, int], store: SessionStore, lan_ip: str) -> None:
        self.store = store
        self.lan_ip = lan_ip
        super().__init__(server_address, MonitorRequestHandler)


class MonitorRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: MonitorHTTPServer

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console output clean and readable
        pass

    def _send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = HTTPStatus.OK,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(data).encode("utf-8")
        self._send_bytes(body, "application/json; charset=utf-8", status=status)

    def _send_html(self, template_name: str) -> None:
        path = TEMPLATES_DIR / template_name
        if not path.is_file():
            self._send_json({"error": "Template not found"}, HTTPStatus.NOT_FOUND)
            return
        self._send_bytes(path.read_bytes(), "text/html; charset=utf-8")

    def _read_json_body(self) -> dict[str, Any]:
        raw_len = self.headers.get("Content-Length", "0")
        try:
            length = int(raw_len)
        except ValueError:
            raise ValueError("Invalid Content-Length")
        if length <= 0:
            return {}
        if length > 256 * 1024:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Expected JSON object")
        return data

    def _suggested_base_url(self) -> str:
        proto = self.headers.get("X-Forwarded-Proto", "http").split(",")[0].strip()
        host_hdr = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
        port = self.server.server_address[1]
        hostname = host_hdr.split(":")[0].lower() if host_hdr else ""
        if hostname in ("", "localhost", "127.0.0.1", "0.0.0.0", "::1"):
            return f"http://{self.server.lan_ip}:{port}"
        return f"{proto}://{host_hdr}"

    def _handle_static(self, rel_path: str) -> None:
        safe_path = (STATIC_DIR / rel_path.lstrip("/")).resolve()
        try:
            safe_path.relative_to(STATIC_DIR.resolve())
        except ValueError:
            self._send_json({"error": "Forbidden"}, HTTPStatus.FORBIDDEN)
            return
        if not safe_path.is_file():
            self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
            return
        mime, _ = mimetypes.guess_type(str(safe_path))
        if safe_path.suffix == ".js":
            mime = "application/javascript; charset=utf-8"
        elif safe_path.suffix == ".css":
            mime = "text/css; charset=utf-8"
        elif safe_path.suffix == ".svg":
            mime = "image/svg+xml"
        else:
            mime = mime or "application/octet-stream"
        self._send_bytes(safe_path.read_bytes(), mime)

    def _handle_sse(self, session_id: str, role: str) -> None:
        try:
            sid = normalize_session_id(session_id)
        except ValueError as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return

        state = self.server.store.get_session(sid, create_if_missing=True)
        assert state is not None
        sub_id, q = self.server.store.subscribe(sid, role)

        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()

            initial = self.server.store.envelope(sid, state)
            self.wfile.write(f"event: state\ndata: {json.dumps(initial)}\n\n".encode("utf-8"))
            self.wfile.flush()

            while True:
                try:
                    msg = q.get(timeout=15.0)
                    self.wfile.write(msg.encode("utf-8"))
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            self.server.store.unsubscribe(sid, sub_id)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(parsed.query)

        # Static assets
        if path.startswith("/static/"):
            self._handle_static(path[len("/static/") :])
            return

        # HTML routes
        if path in ("/", "/get_started", "/join", "/set_id"):
            self._send_html("index.html")
            return

        if path.startswith("/join/"):
            sid_raw = urllib.parse.unquote(path[len("/join/") :])
            try:
                sid = normalize_session_id(sid_raw)
                self.server.store.get_session(sid, create_if_missing=True)
                target = qs.get("to", ["hub"])[0]
                if target == "control":
                    dest = f"/control?id={urllib.parse.quote(sid)}"
                elif target == "monitor":
                    dest = f"/monitor?id={urllib.parse.quote(sid)}"
                else:
                    dest = f"/?id={urllib.parse.quote(sid)}&joined=1"
                self.send_response(HTTPStatus.FOUND)
                self.send_header("Location", dest)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            except ValueError:
                self._send_html("index.html")
                return

        if path in ("/monitor", "/sim_monitor"):
            self._send_html("monitor.html")
            return

        if path in ("/control", "/sim_control"):
            self._send_html("control.html")
            return

        # API routes
        if path == "/api/network":
            self._send_json(
                {
                    "lan_ip": self.server.lan_ip,
                    "port": self.server.server_address[1],
                    "suggested_base_url": self._suggested_base_url(),
                    "server_time": now_ms(),
                }
            )
            return

        if path == "/api/qr":
            text = qs.get("text", [""])[0]
            if not text or len(text) > 210:
                self._send_json({"error": "Invalid QR text"}, HTTPStatus.BAD_REQUEST)
                return
            try:
                svg = render_qr_svg(text)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return
            self._send_bytes(svg.encode("utf-8"), "image/svg+xml; charset=utf-8")
            return

        if path.startswith("/api/sessions/"):
            parts = path[len("/api/sessions/") :].split("/")
            sid_raw = urllib.parse.unquote(parts[0])

            if len(parts) == 2 and parts[1] == "stream":
                role = qs.get("role", ["hub"])[0]
                self._handle_sse(sid_raw, role)
                return

            if len(parts) == 1:
                try:
                    sid = normalize_session_id(sid_raw)
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return
                create = qs.get("create", ["0"])[0] in ("1", "true", "yes")
                state = self.server.store.get_session(sid, create_if_missing=create)
                if state is None:
                    self._send_json({"error": "Session not found"}, HTTPStatus.NOT_FOUND)
                    return
                self._send_json(self.server.store.envelope(sid, state))
                return

        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"

        if path == "/api/sessions":
            try:
                body = self._read_json_body()
                requested = body.get("session_id")
                sid, state = self.server.store.create_session(requested)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(self.server.store.envelope(sid, state), HTTPStatus.CREATED)
            return

        if path.startswith("/api/sessions/"):
            parts = path[len("/api/sessions/") :].split("/")
            sid_raw = urllib.parse.unquote(parts[0])
            if len(parts) == 2 and parts[1] == "silence":
                try:
                    sid = normalize_session_id(sid_raw)
                    body = self._read_json_body()
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return
                if body.get("clear"):
                    until = 0
                else:
                    duration_sec = int(clamp(float(body.get("duration_sec", 120)), 5, 600))
                    until = now_ms() + duration_sec * 1000
                updated = self.server.store.update_session(
                    sid, {"alarms": {"silenced_until": until}}
                )
                self._send_json(self.server.store.envelope(sid, updated))
                return

            if len(parts) == 2 and parts[1] == "transition":
                try:
                    sid = normalize_session_id(sid_raw)
                    body = self._read_json_body()
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return
                if body.get("cancel"):
                    env = self.server.store.cancel_transition(sid)
                    self._send_json(env)
                    return
                try:
                    add_seconds = float(body.get("add_seconds", 0))
                except (TypeError, ValueError):
                    self._send_json({"error": "Invalid add_seconds"}, HTTPStatus.BAD_REQUEST)
                    return
                if add_seconds <= 0:
                    self._send_json({"error": "add_seconds must be > 0"}, HTTPStatus.BAD_REQUEST)
                    return
                target_vitals = body.get("vitals")
                if not isinstance(target_vitals, dict):
                    self._send_json({"error": "Missing target vitals"}, HTTPStatus.BAD_REQUEST)
                    return
                env = self.server.store.start_or_extend_transition(sid, add_seconds, target_vitals)
                self._send_json(env)
                return

            if len(parts) == 2 and parts[1] == "alarm_audio":
                qs = urllib.parse.parse_qs(parsed.query)
                tier = qs.get("tier", ["red"])[0]
                if tier not in ("red", "yellow"):
                    self._send_json({"error": "tier must be red or yellow"}, HTTPStatus.BAD_REQUEST)
                    return
                try:
                    sid = normalize_session_id(sid_raw)
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return
                if length <= 0 or length > 5 * 1024 * 1024:
                    self._send_json(
                        {"error": "Audio file must be between 1 byte and 5 MB"},
                        HTTPStatus.BAD_REQUEST,
                    )
                    return
                ctype = self.headers.get("Content-Type", "").split(";")[0].strip().lower()
                ext = ALLOWED_AUDIO_EXTS.get(ctype)
                if not ext:
                    # Fallback to filename extension header if provided
                    fname = self.headers.get("X-Filename", "").lower()
                    for cand in (".mp3", ".wav", ".ogg", ".m4a", ".aac", ".webm"):
                        if fname.endswith(cand):
                            ext = cand
                            break
                if not ext:
                    self._send_json(
                        {"error": "Unsupported audio format (use MP3, WAV, OGG, M4A, or WebM)"},
                        HTTPStatus.BAD_REQUEST,
                    )
                    return
                raw_audio = self.rfile.read(length)
                UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
                filename = f"{sid}_{tier}_{now_ms()}{ext}"
                out_path = UPLOADS_DIR / filename
                out_path.write_bytes(raw_audio)
                url = f"/static/uploads/{filename}"
                field = "custom_red_url" if tier == "red" else "custom_yellow_url"
                updated = self.server.store.update_session(
                    sid, {"alarms": {field: url, "sound_profile": "custom"}}
                )
                self._send_json(self.server.store.envelope(sid, updated))
                return

        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(parsed.query)
        if path.startswith("/api/sessions/"):
            parts = path[len("/api/sessions/") :].split("/")
            if len(parts) == 2 and parts[1] == "alarm_audio":
                tier = qs.get("tier", ["red"])[0]
                if tier not in ("red", "yellow"):
                    self._send_json({"error": "tier must be red or yellow"}, HTTPStatus.BAD_REQUEST)
                    return
                try:
                    sid = normalize_session_id(urllib.parse.unquote(parts[0]))
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return
                field = "custom_red_url" if tier == "red" else "custom_yellow_url"
                updated = self.server.store.update_session(sid, {"alarms": {field: ""}})
                self._send_json(self.server.store.envelope(sid, updated))
                return
        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_PATCH(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"

        if path.startswith("/api/sessions/"):
            parts = path[len("/api/sessions/") :].split("/")
            if len(parts) == 1:
                sid_raw = urllib.parse.unquote(parts[0])
                try:
                    sid = normalize_session_id(sid_raw)
                    body = self._read_json_body()
                    updated = self.server.store.update_session(sid, body)
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return
                self._send_json(self.server.store.envelope(sid, updated))
                return

        self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)


def run_server(host: str = "0.0.0.0", port: int = 8080, db_path: Path = DB_PATH) -> None:
    store = SessionStore(db_path)
    lan_ip = detect_lan_ip()
    httpd = MonitorHTTPServer((host, port), store, lan_ip)
    print(f"ResusSim Monitor running on:")
    print(f"  Local:   http://localhost:{port}")
    print(f"  Network: http://{lan_ip}:{port}  (scan QR code from phones/tablets on same Wi-Fi)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="ResusSim Patient Monitor Server")
    parser.add_argument("--host", default=os.environ.get("HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    args = parser.parse_args()
    run_server(host=args.host, port=args.port)
