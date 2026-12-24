"""Read 360 connectivity, setup version and Responsive Air flags. No control writes."""
import asyncio
import contextlib
import io
import json
import zlib

import bed_status as b

WIFI = ("unknown", "connected", "connected (weak)", "searching", "bad password",
        "weak signal", "Ethernet", "network missing")
INTERNET = ("unknown", "connected", "connecting", "disconnected")
SERVER = ("unknown", "connected", "connecting", "connection error", "disconnected",
          "downloading RFS", "downloading BAMmit", "configuration error", "download error")


class StatusRejected(Exception):
    pass


async def read_key(bed, key):
    if key not in (b"SYST", b"SWSI", b"LRSG"):
        raise ValueError("unsupported status key")

    async def read(func, sub, data=b""):
        command = (0x52, func, sub)
        previous = b.ALLOWED.get(command)
        b.ALLOWED[command] = "status"
        try:
            f = await bed.ask(*command, data)
        finally:
            if previous is None:
                del b.ALLOWED[command]
            else:
                b.ALLOWED[command] = previous
        return f[11] >> 4, f[12:-2]

    sub, data = await read(0x1c, 0, key)
    if sub == 0:
        return data
    if sub == 15:
        raise StatusRejected("status rejected")
    if sub != 14:
        raise ValueError("status refused")
    sub, header = await read(0x1d, 2, key)
    if sub >= 14 or len(header) != 8:
        raise ValueError("invalid status header")
    length = int.from_bytes(header[4:], "big")
    if not 0 < length <= 256:
        raise ValueError("invalid status length")
    data = bytearray()
    index = 0
    while len(data) < length:
        sub, part = await read(0x1d, 12 + index % 3)
        if sub == 15 or not part or len(data) + len(part) > length:
            raise ValueError("invalid status chunk")
        data.extend(part)
        index += 1
    if zlib.crc32(data) != int.from_bytes(header[:4], "big"):
        raise ValueError("corrupt status")
    return bytes(data)


def describe(key, data):
    if key == b"SYST" and len(data) >= 3:
        return ", ".join(f"{name} {states[n] if n < len(states) else 'unknown'}"
                         for name, states, n in zip(("Wi-Fi", "internet", "server"),
                                                    (WIFI, INTERNET, SERVER), data))
    if key == b"SWSI":
        info = json.loads(data.rstrip(b"\x00"))
        if isinstance(info, dict) and type(info.get("version")) is int:
            return f"Wi-Fi setup version {info['version']}"
    if key == b"LRSG" and data:
        return ", ".join(f"{side} {'on' if data[0] & bit else 'off'}"
                         for side, bit in (("left", 2), ("right", 1)))
    raise ValueError("invalid status")


async def main():
    from light_test import session
    lines = []

    async def query(bed):
        for key in (b"SYST", b"SWSI", b"LRSG"):
            try:
                result = describe(key, await read_key(bed, key))
            except StatusRejected:
                result = "rejected by bed"
            except (ValueError, TimeoutError) as error:
                result = f"unavailable ({type(error).__name__})"
            lines.append(f"{key.decode()}: {result}")

    addr = b.ID_FILE.with_name(".bed-address").read_text().strip()
    # The shared transport prints raw bind frames. Only emit decoded fields.
    with contextlib.redirect_stdout(io.StringIO()):
        ok = await session(addr, query)
    for line in lines:
        print(line)
    if not ok:
        raise SystemExit("Could not complete status check. Close other bed apps and retry.")


if __name__ == "__main__":
    asyncio.run(main())
