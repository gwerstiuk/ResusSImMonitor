"""
Pure-Python ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1-10).
Generates crisp SVG QR codes with zero external dependencies.
"""

from __future__ import annotations

# GF(256) lookup tables using QR primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
_GF_EXP = [0] * 512
_GF_LOG = [0] * 256
_x = 1
for _i in range(255):
    _GF_EXP[_i] = _x
    _GF_LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _GF_EXP[_i] = _GF_EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _GF_EXP[_GF_LOG[a] + _GF_LOG[b]]


def _rs_generator_poly(degree: int) -> list[int]:
    poly = [1]
    for i in range(degree):
        # Multiply poly by (x + alpha^i)
        next_poly = [0] * (len(poly) + 1)
        factor = _GF_EXP[i]
        for j, coef in enumerate(poly):
            next_poly[j] ^= coef
            next_poly[j + 1] ^= _gf_mul(coef, factor)
        poly = next_poly
    return poly


def _rs_encode(data: list[int], ec_count: int) -> list[int]:
    gen = _rs_generator_poly(ec_count)
    reg = [0] * ec_count
    for byte in data:
        factor = byte ^ reg[0]
        reg = reg[1:] + [0]
        if factor != 0:
            for i in range(ec_count):
                reg[i] ^= _gf_mul(gen[i + 1], factor)
    return reg


# Version 1..10 table for Error Correction Level M:
# version -> (ec_per_block, [(num_blocks, data_codewords_per_block), ...], alignment_centers)
_VERSION_M_SPEC: dict[int, tuple[int, list[tuple[int, int]], list[int]]] = {
    1: (10, [(1, 16)], []),
    2: (16, [(1, 28)], [6, 18]),
    3: (26, [(1, 44)], [6, 22]),
    4: (18, [(2, 32)], [6, 26]),
    5: (24, [(2, 43)], [6, 30]),
    6: (16, [(4, 27)], [6, 34]),
    7: (18, [(4, 31)], [6, 22, 38]),
    8: (22, [(2, 38), (2, 39)], [6, 24, 42]),
    9: (22, [(3, 36), (2, 37)], [6, 26, 46]),
    10: (26, [(4, 43), (1, 44)], [6, 28, 50]),
}

_FORMAT_EC_M = 0b00


def _bch_format_info(ec_bits: int, mask_id: int) -> int:
    data = (ec_bits << 3) | mask_id
    rem = data << 10
    for i in range(4, -1, -1):
        if rem & (1 << (i + 10)):
            rem ^= 0x537 << i
    return ((data << 10) | rem) ^ 0x5412


def _bch_version_info(version: int) -> int:
    rem = version << 12
    for i in range(5, -1, -1):
        if rem & (1 << (i + 12)):
            rem ^= 0x1F25 << i
    return (version << 12) | rem


def _select_version(payload_len: int) -> int:
    for version in range(1, 11):
        _, groups, _ = _VERSION_M_SPEC[version]
        total_data_bytes = sum(cnt * cw for cnt, cw in groups)
        count_bits = 8 if version <= 9 else 16
        # 4-bit mode + count_bits + 8 * payload_len must fit inside total_data_bytes * 8
        needed_bits = 4 + count_bits + 8 * payload_len
        if needed_bits <= total_data_bytes * 8:
            return version
    raise ValueError(f"Payload too long for QR Version 1-10 ({payload_len} bytes)")


def _encode_data_codewords(payload: bytes, version: int) -> list[int]:
    _, groups, _ = _VERSION_M_SPEC[version]
    total_data_bytes = sum(cnt * cw for cnt, cw in groups)
    count_bits = 8 if version <= 9 else 16

    bits: list[int] = []

    def append_bits(val: int, length: int) -> None:
        for shift in range(length - 1, -1, -1):
            bits.append((val >> shift) & 1)

    # Byte mode indicator: 0100
    append_bits(0b0100, 4)
    append_bits(len(payload), count_bits)
    for b in payload:
        append_bits(b, 8)

    # Terminator (up to 4 zero bits)
    capacity_bits = total_data_bytes * 8
    terminator = min(4, capacity_bits - len(bits))
    append_bits(0, terminator)

    # Pad to byte boundary
    while len(bits) % 8 != 0:
        bits.append(0)

    # Convert to bytes
    codewords = []
    for i in range(0, len(bits), 8):
        byte = 0
        for j in range(8):
            byte = (byte << 1) | bits[i + j]
        codewords.append(byte)

    # Pad with alternating 0xEC and 0x11
    pad_bytes = (0xEC, 0x11)
    idx = 0
    while len(codewords) < total_data_bytes:
        codewords.append(pad_bytes[idx & 1])
        idx += 1

    return codewords


def _interleave_blocks(data_codewords: list[int], version: int) -> list[int]:
    ec_per_block, groups, _ = _VERSION_M_SPEC[version]
    data_blocks: list[list[int]] = []
    ec_blocks: list[list[int]] = []

    offset = 0
    for count, data_len in groups:
        for _ in range(count):
            block = data_codewords[offset : offset + data_len]
            offset += data_len
            data_blocks.append(block)
            ec_blocks.append(_rs_encode(block, ec_per_block))

    result: list[int] = []
    max_data_len = max(len(b) for b in data_blocks)
    for i in range(max_data_len):
        for b in data_blocks:
            if i < len(b):
                result.append(b[i])
    for i in range(ec_per_block):
        for eb in ec_blocks:
            result.append(eb[i])

    return result


def _mask_condition(mask_id: int, r: int, c: int) -> bool:
    if mask_id == 0:
        return (r + c) % 2 == 0
    if mask_id == 1:
        return r % 2 == 0
    if mask_id == 2:
        return c % 3 == 0
    if mask_id == 3:
        return (r + c) % 3 == 0
    if mask_id == 4:
        return ((r // 2) + (c // 3)) % 2 == 0
    if mask_id == 5:
        return ((r * c) % 2) + ((r * c) % 3) == 0
    if mask_id == 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
    if mask_id == 7:
        return (((r + c) % 2) + ((r * c) % 3)) % 2 == 0
    raise ValueError(f"Invalid mask_id: {mask_id}")


def _place_finder(matrix: list[list[int]], is_func: list[list[bool]], r0: int, c0: int) -> None:
    size = len(matrix)
    for dr in range(-1, 8):
        for dc in range(-1, 8):
            r, c = r0 + dr, c0 + dc
            if 0 <= r < size and 0 <= c < size:
                is_func[r][c] = True
                if 0 <= dr <= 6 and 0 <= dc <= 6:
                    if dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4):
                        matrix[r][c] = 1
                    else:
                        matrix[r][c] = 0
                else:
                    matrix[r][c] = 0


def _place_alignment(matrix: list[list[int]], is_func: list[list[bool]], cr: int, cc: int) -> None:
    for dr in range(-2, 3):
        for dc in range(-2, 3):
            r, c = cr + dr, cc + dc
            is_func[r][c] = True
            if max(abs(dr), abs(dc)) in (0, 2):
                matrix[r][c] = 1
            else:
                matrix[r][c] = 0


def _place_format_info(matrix: list[list[int]], is_func: list[list[bool]], mask_id: int) -> None:
    size = len(matrix)
    fmt = _bch_format_info(_FORMAT_EC_M, mask_id)

    def bit(pos: int) -> int:
        return (fmt >> pos) & 1

    # Top-left horizontal (row 8)
    cols_tl = [0, 1, 2, 3, 4, 5, 7, 8]
    for idx, c in enumerate(cols_tl):
        matrix[8][c] = bit(14 - idx)
        is_func[8][c] = True

    # Top-left vertical (col 8)
    rows_tl = [7, 5, 4, 3, 2, 1, 0]
    for idx, r in enumerate(rows_tl):
        matrix[r][8] = bit(6 - idx)
        is_func[r][8] = True

    # Bottom-left vertical (col 8)
    for idx in range(7):
        r = size - 1 - idx
        matrix[r][8] = bit(14 - idx)
        is_func[r][8] = True

    # Top-right horizontal (row 8)
    for idx in range(8):
        c = size - 8 + idx
        matrix[8][c] = bit(7 - idx)
        is_func[8][c] = True


def _place_version_info(matrix: list[list[int]], is_func: list[list[bool]], version: int) -> None:
    if version < 7:
        return
    size = len(matrix)
    vinfo = _bch_version_info(version)
    for i in range(18):
        val = (vinfo >> i) & 1
        a = size - 11 + (i % 3)
        b = i // 3
        matrix[a][b] = val
        is_func[a][b] = True
        matrix[b][a] = val
        is_func[b][a] = True


def _penalty_score(matrix: list[list[int]]) -> int:
    size = len(matrix)
    penalty = 0

    # Rule 1: Runs of >=5 same-colored modules in rows and columns
    for r in range(size):
        run_color = matrix[r][0]
        run_len = 1
        for c in range(1, size):
            if matrix[r][c] == run_color:
                run_len += 1
            else:
                if run_len >= 5:
                    penalty += 3 + (run_len - 5)
                run_color = matrix[r][c]
                run_len = 1
        if run_len >= 5:
            penalty += 3 + (run_len - 5)

    for c in range(size):
        run_color = matrix[0][c]
        run_len = 1
        for r in range(1, size):
            if matrix[r][c] == run_color:
                run_len += 1
            else:
                if run_len >= 5:
                    penalty += 3 + (run_len - 5)
                run_color = matrix[r][c]
                run_len = 1
        if run_len >= 5:
            penalty += 3 + (run_len - 5)

    # Rule 2: 2x2 blocks of same color
    for r in range(size - 1):
        for c in range(size - 1):
            v = matrix[r][c]
            if v == matrix[r][c + 1] == matrix[r + 1][c] == matrix[r + 1][c + 1]:
                penalty += 3

    # Rule 3: Finder-like patterns 10111010000 or 00001011101
    p1 = (1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0)
    p2 = (0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1)
    for r in range(size):
        row = matrix[r]
        for c in range(size - 10):
            seg = tuple(row[c : c + 11])
            if seg == p1 or seg == p2:
                penalty += 40
    for c in range(size):
        for r in range(size - 10):
            seg = tuple(matrix[r + k][c] for k in range(11))
            if seg == p1 or seg == p2:
                penalty += 40

    # Rule 4: Proportion of dark modules
    dark = sum(sum(row) for row in matrix)
    total = size * size
    pct_diff = abs(dark * 100 - total * 50) // (total * 5)
    penalty += pct_diff * 10

    return penalty


def encode_qr_matrix(text: str) -> list[list[int]]:
    """Encode a UTF-8 string into a QR code 2D matrix of 0s (light) and 1s (dark)."""
    payload = text.encode("utf-8")
    version = _select_version(len(payload))
    size = 17 + 4 * version

    data_cw = _encode_data_codewords(payload, version)
    stream_cw = _interleave_blocks(data_cw, version)

    matrix = [[0] * size for _ in range(size)]
    is_func = [[False] * size for _ in range(size)]

    # 1. Finder patterns & separators
    _place_finder(matrix, is_func, 0, 0)
    _place_finder(matrix, is_func, 0, size - 7)
    _place_finder(matrix, is_func, size - 7, 0)

    # 2. Alignment patterns
    _, _, centers = _VERSION_M_SPEC[version]
    for cr in centers:
        for cc in centers:
            if (cr <= 8 and cc <= 8) or (cr <= 8 and cc >= size - 8) or (cr >= size - 8 and cc <= 8):
                continue
            _place_alignment(matrix, is_func, cr, cc)

    # 3. Timing patterns
    for i in range(8, size - 8):
        val = 1 if (i % 2 == 0) else 0
        if not is_func[6][i]:
            matrix[6][i] = val
            is_func[6][i] = True
        if not is_func[i][6]:
            matrix[i][6] = val
            is_func[i][6] = True

    # 4. Dark module + reserve format & version areas
    matrix[size - 8][8] = 1
    is_func[size - 8][8] = True
    _place_format_info(matrix, is_func, 0)
    _place_version_info(matrix, is_func, version)

    # 5. Place data + EC bits in zigzag order
    bit_stream: list[int] = []
    for cw in stream_cw:
        for shift in range(7, -1, -1):
            bit_stream.append((cw >> shift) & 1)

    bit_idx = 0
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
                    matrix[row][c] = bit_stream[bit_idx] if bit_idx < len(bit_stream) else 0
                    bit_idx += 1
        upward = not upward
        col -= 2

    # 6. Try all 8 masks and pick lowest penalty score
    best_matrix = None
    best_penalty = 10**9
    for mask_id in range(8):
        cand = [row[:] for row in matrix]
        for r in range(size):
            for c in range(size):
                if not is_func[r][c] and _mask_condition(mask_id, r, c):
                    cand[r][c] ^= 1
        _place_format_info(cand, is_func, mask_id)
        score = _penalty_score(cand)
        if score < best_penalty:
            best_penalty = score
            best_matrix = cand

    assert best_matrix is not None
    return best_matrix


def render_qr_svg(text: str, quiet_zone: int = 4, dark: str = "#111111", light: str = "#ffffff") -> str:
    """Return a crisp, scannable SVG string for the given text."""
    matrix = encode_qr_matrix(text)
    size = len(matrix)
    total = size + 2 * quiet_zone

    # Build a single compact SVG <path> for all dark modules
    path_parts: list[str] = []
    for r, row in enumerate(matrix):
        y = r + quiet_zone
        c = 0
        while c < size:
            if row[c]:
                start = c
                while c < size and row[c]:
                    c += 1
                width = c - start
                path_parts.append(f"M{start + quiet_zone} {y}h{width}v1h-{width}z")
            else:
                c += 1

    path_d = "".join(path_parts)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total} {total}" '
        f'shape-rendering="crispEdges" role="img" aria-label="Session QR Code">'
        f'<rect width="{total}" height="{total}" fill="{light}"/>'
        f'<path d="{path_d}" fill="{dark}"/>'
        f"</svg>"
    )
