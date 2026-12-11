"""
Comprehensive automated tests for ResusSim Monitor:
1. Full ISO/IEC 18004 QR code decoder verification across Versions 1-10
   (verifying BCH format/version strings, RS syndromes, and exact round-trip payload decoding).
2. HTTP request handler routing (HTML pages, static assets, /api/qr, /api/network,
   /join/<ID> redirects, REST session CRUD, alarm bounds & sanitization).
3. SQLite persistence across restarts and real-time SSE pub/sub delivery from
   Controller PATCH updates to Monitor subscribers.
"""

from __future__ import annotations

import io
import json
import tempfile
import time
import types
import unittest
import urllib.parse
from pathlib import Path

import qr_encoder
import server


# ---- Pure-Python QR Code Matrix Verifier / Round-Trip Decoder ----
def _gf_poly_eval(poly: list[int], x: int) -> int:
    y = 0
    for coef in poly:
        y = qr_encoder._gf_mul(y, x) ^ coef
    return y


def decode_and_verify_qr_matrix(matrix: list[list[int]]) -> str:
    """Verify structural patterns, BCH format/version info, RS ECC syndromes, and decode payload."""
    size = len(matrix)
    assert (size - 17) % 4 == 0, f"Invalid QR matrix size: {size}"
    version = (size - 17) // 4
    assert 1 <= version <= 10

    assert matrix[size - 8][8] == 1, "Dark module must be 1"

    for i in range(8, size - 8):
        expected = 1 if i % 2 == 0 else 0
        assert matrix[6][i] == expected, f"Horizontal timing mismatch at {i}"
        assert matrix[i][6] == expected, f"Vertical timing mismatch at {i}"

    cols_tl = [0, 1, 2, 3, 4, 5, 7, 8]
    rows_tl = [7, 5, 4, 3, 2, 1, 0]
    fmt1 = 0
    for c in cols_tl:
        fmt1 = (fmt1 << 1) | matrix[8][c]
    for r in rows_tl:
        fmt1 = (fmt1 << 1) | matrix[r][8]

    fmt2 = 0
    for idx in range(7):
        fmt2 = (fmt2 << 1) | matrix[size - 1 - idx][8]
    for idx in range(8):
        fmt2 = (fmt2 << 1) | matrix[8][size - 8 + idx]

    assert fmt1 == fmt2, f"Format info copies disagree: {fmt1:#x} vs {fmt2:#x}"
    unmasked_fmt = fmt1 ^ 0x5412
    ec_bits = (unmasked_fmt >> 13) & 0b11
    mask_id = (unmasked_fmt >> 10) & 0b111
    assert ec_bits == qr_encoder._FORMAT_EC_M, f"Expected EC M (0), got {ec_bits}"
    assert qr_encoder._bch_format_info(ec_bits, mask_id) == fmt1, "Invalid BCH format string"

    if version >= 7:
        v1 = 0
        v2 = 0
        for i in range(18):
            a = size - 11 + (i % 3)
            b = i // 3
            v1 |= matrix[a][b] << i
            v2 |= matrix[b][a] << i
        assert v1 == v2 == qr_encoder._bch_version_info(version), "Version info mismatch"

    is_func = [[False] * size for _ in range(size)]
    dummy = [[0] * size for _ in range(size)]
    qr_encoder._place_finder(dummy, is_func, 0, 0)
    qr_encoder._place_finder(dummy, is_func, 0, size - 7)
    qr_encoder._place_finder(dummy, is_func, size - 7, 0)
    _, _, centers = qr_encoder._VERSION_M_SPEC[version]
    for cr in centers:
        for cc in centers:
            if (cr <= 8 and cc <= 8) or (cr <= 8 and cc >= size - 8) or (cr >= size - 8 and cc <= 8):
                continue
            qr_encoder._place_alignment(dummy, is_func, cr, cc)
    for i in range(8, size - 8):
        is_func[6][i] = True
        is_func[i][6] = True
    is_func[size - 8][8] = True
    qr_encoder._place_format_info(dummy, is_func, mask_id)
    qr_encoder._place_version_info(dummy, is_func, version)

    bits: list[int] = []
    upward = True
    col = size - 1
    while col > 0:
        if col == 6:
            col -= 1
        row_iter = range(size - 1, -1, -1) if upward else range(size)
        for row in row_iter:
            for dc in (0, -1):
                c = col + dc
                if not is_func[row][c]:
                    val = matrix[row][c]
                    if qr_encoder._mask_condition(mask_id, row, c):
                        val ^= 1
                    bits.append(val)
        upward = not upward
        col -= 2

    ec_per_block, groups, _ = qr_encoder._VERSION_M_SPEC[version]
    total_blocks = sum(cnt for cnt, _ in groups)
    total_data_cw = sum(cnt * cw for cnt, cw in groups)
    total_cw = total_data_cw + total_blocks * ec_per_block

    codewords = []
    for i in range(total_cw):
        b = 0
        for j in range(8):
            b = (b << 1) | bits[i * 8 + j]
        codewords.append(b)

    block_lens = [cw for cnt, cw in groups for _ in range(cnt)]
    data_blocks: list[list[int]] = [[] for _ in range(total_blocks)]
    ec_blocks: list[list[int]] = [[] for _ in range(total_blocks)]
    idx = 0
    max_len = max(block_lens)
    for pos in range(max_len):
        for b_i in range(total_blocks):
            if pos < block_lens[b_i]:
                data_blocks[b_i].append(codewords[idx])
                idx += 1
    for _ in range(ec_per_block):
        for b_i in range(total_blocks):
            ec_blocks[b_i].append(codewords[idx])
            idx += 1

    for b_i in range(total_blocks):
        full_poly = data_blocks[b_i] + ec_blocks[b_i]
        for root_idx in range(ec_per_block):
            syndrome = _gf_poly_eval(full_poly, qr_encoder._GF_EXP[root_idx])
            assert syndrome == 0, f"RS syndrome failure in v{version} block {b_i} root {root_idx}"

    all_data = [cw for block in data_blocks for cw in block]
    data_bits = [(cw >> s) & 1 for cw in all_data for s in range(7, -1, -1)]

    def read_bits(start: int, count: int) -> int:
        v = 0
        for k in range(count):
            v = (v << 1) | data_bits[start + k]
        return v

    mode = read_bits(0, 4)
    assert mode == 0b0100, f"Expected Byte mode (4), got {mode}"
    count_bits = 8 if version <= 9 else 16
    length = read_bits(4, count_bits)
    pos = 4 + count_bits
    out_bytes = bytes(read_bits(pos + i * 8, 8) for i in range(length))
    return out_bytes.decode("utf-8")


class _MockSocket:
    """In-memory socket transport so BaseHTTPRequestHandler runs without OS sockets."""

    def __init__(self, raw_request: bytes) -> None:
        self._rfile = io.BytesIO(raw_request)
        self._wfile = io.BytesIO()

    def makefile(self, mode: str, *args, **kwargs):
        return self._rfile if "r" in mode else self._wfile

    def sendall(self, data: bytes) -> None:
        self._wfile.write(data)

    def get_response(self) -> tuple[int, dict[str, str], bytes]:
        raw = self._wfile.getvalue()
        head, _, body = raw.partition(b"\r\n\r\n")
        lines = head.decode("iso-8859-1").split("\r\n")
        status = int(lines[0].split(" ")[1])
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        return status, headers, body


class TestQREncoder(unittest.TestCase):
    def test_round_trip_versions_1_to_10(self) -> None:
        samples = [
            "K7M4P9",  # V1
            "http://192.168.1.42:8080/join/K7M4P9",  # V3
            "https://sim-monitor.hospital.org/join/RESUS-ROOM-4?to=control",  # V4
            "https://very-long-tunnel-subdomain.trycloudflare.com/join/EMERGENCY-SIM-101?to=monitor&v=1",  # V6
            "https://example.org/sim/" + "A" * 100,  # V7 (Version Info BCH)
            "https://example.org/sim/" + "B" * 135,  # V8 (multi-size block groups)
            "https://example.org/sim/" + "C" * 185,  # V10 (16-bit byte length indicator)
        ]
        for text in samples:
            with self.subTest(text=text[:40]):
                mat = qr_encoder.encode_qr_matrix(text)
                decoded = decode_and_verify_qr_matrix(mat)
                self.assertEqual(decoded, text)
                svg = qr_encoder.render_qr_svg(text)
                self.assertTrue(svg.startswith("<svg"))
                self.assertIn("</svg>", svg)


class TestServerAPIAndSSE(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmpdir.name) / "test_sessions.db"
        self.store = server.SessionStore(self.db_path)
        self.fake_server = types.SimpleNamespace(
            store=self.store,
            lan_ip="192.168.1.99",
            server_address=("0.0.0.0", 8080),
        )

    def tearDown(self) -> None:
        self.store.close()
        self._tmpdir.cleanup()

    def _dispatch(
        self,
        method: str,
        path: str,
        body: dict | None = None,
        host: str = "localhost:8080",
    ) -> tuple[int, dict[str, str], bytes]:
        payload = json.dumps(body).encode("utf-8") if body is not None else b""
        req_lines = [
            f"{method} {path} HTTP/1.1",
            f"Host: {host}",
            "Connection: close",
        ]
        if body is not None:
            req_lines.append("Content-Type: application/json")
            req_lines.append(f"Content-Length: {len(payload)}")
        raw = ("\r\n".join(req_lines) + "\r\n\r\n").encode("utf-8") + payload
        sock = _MockSocket(raw)
        server.MonitorRequestHandler(sock, ("127.0.0.1", 55555), self.fake_server)
        return sock.get_response()

    def test_pages_and_static_assets(self) -> None:
        for route in [
            "/",
            "/join",
            "/monitor",
            "/control",
            "/static/css/styles.css",
            "/static/js/app.js",
            "/static/js/waveforms.js",
            "/static/js/audio.js",
            "/static/js/monitor.js",
            "/static/js/controller.js",
            "/static/js/home.js",
        ]:
            status, _, body = self._dispatch("GET", route)
            self.assertEqual(status, 200, f"Route {route} returned {status}")
            self.assertGreater(len(body), 100)

    def test_network_info_suggests_lan_ip_for_localhost(self) -> None:
        status, _, raw = self._dispatch("GET", "/api/network", host="localhost:8080")
        self.assertEqual(status, 200)
        info = json.loads(raw)
        self.assertEqual(info["suggested_base_url"], "http://192.168.1.99:8080")

        status, _, raw = self._dispatch("GET", "/api/network", host="sim.example.org")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["suggested_base_url"], "http://sim.example.org")

    def test_session_lifecycle_persistence_and_alarm_sanitization(self) -> None:
        status, _, raw = self._dispatch("POST", "/api/sessions", body={})
        self.assertEqual(status, 201)
        env = json.loads(raw)
        sid = env["session_id"]
        self.assertEqual(env["state"]["vitals"]["hr"], 60)
        self.assertEqual(env["state"]["display"]["etco2_units"], "mmHg")
        self.assertEqual(env["state"]["alarms"]["hr"], {"enabled": True, "low": 50, "high": 120})

        # Patch vitals + custom alarm thresholds (including inverted low > high to verify swap)
        status, _, raw = self._dispatch(
            "PATCH",
            f"/api/sessions/{sid}",
            body={
                "vitals": {"rhythm": "r_af", "hr": 145, "sbp": 85, "dbp": 95, "spo2": 88, "etco2": 6.4},
                "alarms": {
                    "hr": {"enabled": True, "low": 130, "high": 55},
                    "spo2": {"enabled": True, "low": 92, "high": 98},
                    "map": {"enabled": True, "low": 60, "high": 105},
                    "etco2": {"enabled": True, "low": 3.2, "high": 5.8},
                    "rr": {"enabled": False, "low": 10, "high": 24},
                },
                "display": {"etco2_units": "mmHg"},
            },
        )
        self.assertEqual(status, 200)
        st = json.loads(raw)["state"]
        self.assertEqual(st["vitals"]["rhythm"], "r_af")
        self.assertEqual(st["vitals"]["hr"], 145)
        self.assertEqual(st["vitals"]["dbp"], 85)  # clamped <= sbp
        self.assertEqual(st["alarms"]["hr"], {"enabled": True, "low": 55, "high": 130})
        self.assertEqual(st["alarms"]["spo2"], {"enabled": True, "low": 92, "high": 98})
        self.assertEqual(st["alarms"]["rr"], {"enabled": False, "low": 10, "high": 24})
        self.assertEqual(st["display"]["etco2_units"], "mmHg")

        # Silence alarms, then enter cardiac arrest -> silence must clear automatically
        status, _, raw = self._dispatch("POST", f"/api/sessions/{sid}/silence", body={"duration_sec": 120})
        self.assertEqual(status, 200)
        self.assertGreater(json.loads(raw)["state"]["alarms"]["silenced_until"], int(time.time() * 1000))

        status, _, raw = self._dispatch(
            "PATCH",
            f"/api/sessions/{sid}",
            body={"vitals": {"rhythm": "r_vf", "hr": 0, "rr": 0, "spo2": 0, "sbp": 0, "dbp": 0}},
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["state"]["alarms"]["silenced_until"], 0)

        # Persistence check: reload a fresh SessionStore against the same SQLite DB
        reloaded_store = server.SessionStore(self.db_path)
        reloaded = reloaded_store.get_session(sid)
        self.assertIsNotNone(reloaded)
        self.assertEqual(reloaded["vitals"]["rhythm"], "r_vf")
        self.assertEqual(reloaded["alarms"]["hr"], {"enabled": True, "low": 55, "high": 130})

    def test_qr_endpoint_and_join_redirect(self) -> None:
        join_url = "http://192.168.1.99:8080/join/SIM42?to=control"
        status, hdrs, raw = self._dispatch(
            "GET", f"/api/qr?text={urllib.parse.quote(join_url, safe='')}"
        )
        self.assertEqual(status, 200)
        self.assertIn("image/svg+xml", hdrs.get("content-type", ""))
        self.assertIn("<svg", raw.decode("utf-8"))

        status, hdrs, _ = self._dispatch("GET", "/join/sim42?to=control")
        self.assertEqual(status, 302)
        self.assertEqual(hdrs.get("location"), "/control?id=SIM42")

        status, hdrs, _ = self._dispatch("GET", "/join/sim42?to=monitor")
        self.assertEqual(status, 302)
        self.assertEqual(hdrs.get("location"), "/monitor?id=SIM42")

    def test_sse_broker_realtime_sync_controller_to_monitor(self) -> None:
        sid, _ = self.store.create_session("SYNC99")
        sub_id, monitor_q = self.store.subscribe(sid, "monitor")
        try:
            # Drain initial presence event
            presence_msg = monitor_q.get(timeout=1)
            self.assertIn("event: presence", presence_msg)

            # Controller PATCHes HR + alarm limits via HTTP handler
            status, _, _ = self._dispatch(
                "PATCH",
                f"/api/sessions/{sid}",
                body={
                    "vitals": {"rhythm": "r_svt", "hr": 172},
                    "alarms": {"hr": {"enabled": True, "low": 55, "high": 150}},
                },
            )
            self.assertEqual(status, 200)

            sse_msg = monitor_q.get(timeout=1)
            self.assertTrue(sse_msg.startswith("event: state\ndata: "))
            data_json = sse_msg.split("data: ", 1)[1].strip()
            env = json.loads(data_json)
            self.assertEqual(env["state"]["vitals"]["rhythm"], "r_svt")
            self.assertEqual(env["state"]["vitals"]["hr"], 172)
            self.assertEqual(env["state"]["alarms"]["hr"]["high"], 150)
            self.assertEqual(env["clients"]["monitor"], 1)
        finally:
            self.store.unsubscribe(sid, sub_id)

    def test_alarm_sound_profile_and_custom_audio_upload(self) -> None:
        old_uploads = server.UPLOADS_DIR
        server.UPLOADS_DIR = Path(self._tmpdir.name) / "uploads"
        try:
            _, _, raw = self._dispatch("POST", "/api/sessions", body={"session_id": "SND101"})
            env = json.loads(raw)
            self.assertEqual(env["state"]["alarms"]["sound_profile"], "philips_traditional")
            self.assertFalse(env["state"]["alarms"]["red_for_all"])

            # Switch to Philips ISO + red_for_all
            status, _, raw = self._dispatch(
                "PATCH",
                "/api/sessions/SND101",
                body={"alarms": {"sound_profile": "philips_iso", "red_for_all": True}},
            )
            self.assertEqual(status, 200)
            st = json.loads(raw)["state"]["alarms"]
            self.assertEqual(st["sound_profile"], "philips_iso")
            self.assertTrue(st["red_for_all"])

            # Upload a fake minimal WAV header as custom red alarm clip
            wav_bytes = b"RIFF$\x00\x00\x00WAVEfmt " + b"\x00" * 28
            req_lines = [
                "POST /api/sessions/SND101/alarm_audio?tier=red HTTP/1.1",
                "Host: localhost:8080",
                "Content-Type: audio/wav",
                "X-Filename: mp30_red.wav",
                f"Content-Length: {len(wav_bytes)}",
                "Connection: close",
            ]
            raw_req = ("\r\n".join(req_lines) + "\r\n\r\n").encode("utf-8") + wav_bytes
            sock = _MockSocket(raw_req)
            server.MonitorRequestHandler(sock, ("127.0.0.1", 55555), self.fake_server)
            status, _, resp_body = sock.get_response()
            self.assertEqual(status, 200)
            st = json.loads(resp_body)["state"]["alarms"]
            self.assertEqual(st["sound_profile"], "custom")
            self.assertTrue(st["custom_red_url"].startswith("/static/uploads/SND101_red_"))

            # Delete custom red audio clip
            status, _, resp_body = self._dispatch("DELETE", "/api/sessions/SND101/alarm_audio?tier=red")
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(resp_body)["state"]["alarms"]["custom_red_url"], "")

            # NBP cuff state clamping, patient_type, display colors & trigger sync
            status, _, resp_body = self._dispatch(
                "PATCH",
                "/api/sessions/SND101",
                body={
                    "nbp": {"sbp": 110, "dbp": 130, "measured_at": 1700000000000, "trigger_id": 2},
                    "display": {
                        "patient_type": "neonatal",
                        "colors": {"spo2": "#FF8C1A", "ecg": "not-a-hex"},
                    },
                },
            )
            self.assertEqual(status, 200)
            st_full = json.loads(resp_body)["state"]
            nbp = st_full["nbp"]
            self.assertEqual(nbp["sbp"], 110)
            self.assertEqual(nbp["dbp"], 110)  # clamped <= sbp
            self.assertEqual(nbp["trigger_id"], 2)
            self.assertEqual(st_full["display"]["patient_type"], "neonatal")
            self.assertEqual(st_full["display"]["colors"]["spo2"], "#ff8c1a")
            self.assertEqual(st_full["display"]["colors"]["ecg"], "#18ff3c")  # invalid hex ignored
        finally:
            server.UPLOADS_DIR = old_uploads

    def test_microwave_gradual_transition_add_time_and_override(self) -> None:
        self._dispatch("POST", "/api/sessions", body={"session_id": "TREND1"})
        self._dispatch("PATCH", "/api/sessions/TREND1", body={"vitals": {"spo2": 95, "hr": 70}})

        # Tap +10 sec twice (microwave style -> ~20s total) targeting SpO2 85, HR 110
        status, _, raw1 = self._dispatch(
            "POST",
            "/api/sessions/TREND1/transition",
            body={"add_seconds": 10, "vitals": {"spo2": 85, "hr": 110}},
        )
        self.assertEqual(status, 200)
        tr1 = json.loads(raw1)["transition"]
        self.assertIsNotNone(tr1)
        self.assertAlmostEqual(tr1["total_duration_ms"], 10000, delta=500)

        status, _, raw2 = self._dispatch(
            "POST",
            "/api/sessions/TREND1/transition",
            body={"add_seconds": 10, "vitals": {"spo2": 85, "hr": 110}},
        )
        self.assertEqual(status, 200)
        tr2 = json.loads(raw2)["transition"]
        self.assertIsNotNone(tr2)
        self.assertGreaterEqual(tr2["total_duration_ms"], 19000)

        # Halfway through the 20s ramp -> SpO2 should be 90 and HR should be 90
        mid_ms = tr2["started_at"] + tr2["total_duration_ms"] // 2
        self.store.step_transitions(at_ms=mid_ms)
        st_mid = self.store.get_session("TREND1")
        self.assertEqual(st_mid["vitals"]["spo2"], 90)
        self.assertEqual(st_mid["vitals"]["hr"], 90)
        self.assertIsNotNone(self.store.active_transition_info("TREND1"))

        # Hitting Apply new settings (PATCH vitals) mid-ramp overrides delay immediately!
        status, _, raw_override = self._dispatch(
            "PATCH",
            "/api/sessions/TREND1",
            body={"vitals": {"spo2": 85, "hr": 110}},
        )
        self.assertEqual(status, 200)
        env_ov = json.loads(raw_override)
        self.assertIsNone(env_ov["transition"])
        self.assertEqual(env_ov["state"]["vitals"]["spo2"], 85)
        self.assertEqual(env_ov["state"]["vitals"]["hr"], 110)

        # Cancel mid-ramp freezes at current interpolated value
        self._dispatch(
            "POST",
            "/api/sessions/TREND1/transition",
            body={"add_seconds": 30, "vitals": {"spo2": 99}},
        )
        tr3 = self.store.active_transition_info("TREND1")
        self.store.step_transitions(at_ms=tr3["started_at"] + tr3["total_duration_ms"] // 2)
        status, _, raw_cancel = self._dispatch(
            "POST",
            "/api/sessions/TREND1/transition",
            body={"cancel": True},
        )
        self.assertEqual(status, 200)
        env_c = json.loads(raw_cancel)
        self.assertIsNone(env_c["transition"])
        self.assertEqual(env_c["state"]["vitals"]["spo2"], 92)


if __name__ == "__main__":
    unittest.main(verbosity=2)
