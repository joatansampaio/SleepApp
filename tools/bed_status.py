# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""Read status from a Sleep Number BAM/MCR bed. Session bind and status reads only.

Protocol facts from https://github.com/kristofferR/ha_smartbed (MIT).
Usage: uv run tools/bed_status.py <address> | --self-test
"""
import asyncio, secrets, sys, time
from pathlib import Path

TX = "ffffd1fd-388d-938b-344a-939d1f6efee1"  # bed -> us, notify
RX = "ffffd1fd-388d-938b-344a-939d1f6efee2"  # us -> bed, write without response
ID_FILE = Path(__file__).resolve().parent.parent / ".bed-client-id"

# (node, function, sub): the only frames this script will send.
# Foundation status sub 2/3 means "keep moving", so only sub 0 is allowed.
ALLOWED = {
    (0x02, 0x00, 0): "bind",
    (0x72, 0x12, 0): "nodes",
    (0x02, 0x61, 2): "chambers",
    (0x02, 0x12, 0): "pump",
    (0x02, 0x14, 0): "favorites",
    (0x42, 0x25, 0): "foundation_system",
    (0x42, 0x12, 0): "foundation_status",
    (0x42, 0x14, 3): "underbed_light",
}

def checksum(body):
    run = total = 0
    for b in body:
        run += b
        total += run
    return total & 0xFFFF

def encode(node, func, sub=0, payload=b"", client=0, bed=0):
    c = client.to_bytes(2, "big")
    body = bytes([node]) + c + bed.to_bytes(2, "big") + bytes([node]) + c
    body += bytes([func, (sub << 4) | len(payload)]) + payload
    return b"\x16\x16" + body + checksum(body).to_bytes(2, "big")

def take_frame(buf):
    """Remove and return one valid frame from buf, or None if more data is needed."""
    while True:
        i = buf.find(b"\x16\x16")
        if i < 0:
            del buf[:max(0, len(buf) - 1)]
            return None
        del buf[:i]
        if len(buf) < 14:
            return None
        n = 14 + (buf[11] & 15)
        if len(buf) < n:
            return None
        f = bytes(buf[:n])
        if checksum(f[2:-2]) == int.from_bytes(f[-2:], "big"):
            del buf[:n]
            return f
        del buf[:1]

class Bed:
    def __init__(self, c):
        self.c, self.buf, self.q = c, bytearray(), asyncio.Queue()
        self.client = self.bed = 0

    def on_data(self, _, data):
        self.buf += data
        while f := take_frame(self.buf):
            self.q.put_nowait(f)

    async def ask(self, node, func, sub=0, payload=b""):
        name = ALLOWED[(node, func, sub)]  # KeyError = refused
        frame = encode(node, func, sub, payload, self.client, self.bed)
        for _ in range(3):
            print(f"  > {name:18} {frame.hex(' ')}")
            for i in range(0, len(frame), 20):
                await self.c.write_gatt_char(RX, frame[i:i + 20], response=False)
            end = time.monotonic() + 1.5
            while (left := end - time.monotonic()) > 0:
                try:
                    f = await asyncio.wait_for(self.q.get(), left)
                except asyncio.TimeoutError:
                    break
                print(f"  < {'':18} {f.hex(' ')}")
                if f[10] == func | 0x80 and f[2] & 0xF0 == node & 0xF0:
                    return f
        raise TimeoutError(f"no reply to {name}")

async def query(bed):
    if not ID_FILE.exists():
        ID_FILE.write_text(secrets.token_hex(8))
    f = await bed.ask(2, 0, payload=bytes.fromhex(ID_FILE.read_text().strip()))
    p = f[12:-2]
    if len(p) < 10:
        raise ValueError("bind reply has no assigned address")
    bed.client, bed.bed = int.from_bytes(p[8:10], "big"), int.from_bytes(f[3:5], "big")
    for args in [(0x72, 0x12), (2, 0x61, 2, b"\0\0"), (2, 0x12), (2, 0x14),
                 (0x42, 0x25), (0x42, 0x12), (0x42, 0x14, 3)]:
        name = ALLOWED[(args[0], args[1], args[2] if len(args) > 2 else 0)]
        try:
            f = await bed.ask(*args)
            print(f"{name}: sub={f[11] >> 4} payload={list(f[12:-2])}")
        except TimeoutError as e:
            print(f"{name}: {e}")

async def main(addr):
    from bleak import BleakClient, BleakScanner
    end = time.monotonic() + 60
    while time.monotonic() < end:
        dev = await BleakScanner.find_device_by_address(addr, timeout=10)
        if not dev:
            print("not seen"); continue
        try:
            async with BleakClient(dev, timeout=15) as c:
                bed = Bed(c)
                await c.start_notify(TX, bed.on_data)
                await query(bed)
                return 0
        except Exception as e:
            print(f"{type(e).__name__}: {e}")
        await asyncio.sleep(1)
    return 1

def self_test():
    want = bytes.fromhex("16 16 42 12 34 56 78 42 12 34 15 02 04 00 10 4C")
    assert encode(0x42, 0x15, 0, b"\x04\x00", 0x1234, 0x5678) == want
    buf = bytearray(b"\x00\x16" + want[:9])
    assert take_frame(buf) is None
    buf += want[9:] + want
    assert take_frame(buf) == want and take_frame(buf) == want and take_frame(buf) is None
    bad = bytearray(want); bad[-1] ^= 1
    assert take_frame(bad) is None
    print("self-test ok")

if __name__ == "__main__":
    if sys.argv[1] == "--self-test":
        self_test()
    else:
        sys.exit(asyncio.run(main(sys.argv[1])))
