# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""Read whether Responsive Air (auto-adjust) is on for each side.

Usage: <address>          read only
       <address> --trial  turn the left side the other way, then restore it
"""
import asyncio, sys
import bed_status as b
from light_test import session

b.ALLOWED[(0x52, 0x1C, 0)] = "hub_read"

async def read(bed):
    pump = (await bed.ask(2, 0x12))[12:-2]
    f = await bed.ask(0x52, 0x1C, 0, b"LRSG")
    sub, p = f[11] >> 4, f[12:-2]
    print(f"firmness: right {pump[1]}, left {pump[2]}")
    if sub in (14, 15) or not p:
        print(f"no direct answer (sub={sub}, payload={list(p)})")
    else:
        on = lambda bit: "on" if p[0] & bit else "off"
        print(f"auto-adjust: right {on(1)}, left {on(2)} (payload={list(p)})")

b.ALLOWED[(0x52, 0x1B, 0)] = "hub_write"
original = None
restored = False

async def flags(bed):
    f = await bed.ask(0x52, 0x1C, 0, b"LRSG")
    if f[11] >> 4 >= 14 or len(f) < 15:
        raise RuntimeError("no direct answer")
    return f[12]

async def set_left(bed, on):
    await bed.ask(0x52, 0x1B, 0, b"LRLE" + int(on).to_bytes(4, "big"))
    got = await flags(bed)
    print(f"asked left {'on' if on else 'off'}: right {'on' if got & 1 else 'off'}, left {'on' if got & 2 else 'off'}")
    return bool(got & 2) == on

async def restore(bed):
    global restored
    restored = await set_left(bed, original)

async def trial(bed):
    global original
    original = bool(await flags(bed) & 2)
    await set_left(bed, not original)
    await restore(bed)

if "--trial" in sys.argv:
    asyncio.run(session(sys.argv[1], trial))
    if original is not None and not restored:
        asyncio.run(session(sys.argv[1], restore))
    print("restored:", restored)
    sys.exit(0 if restored else 1)
sys.exit(0 if asyncio.run(session(sys.argv[1], read)) else 1)
