# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""Read whether Responsive Air (auto-adjust) is on for each side. Changes nothing.

Usage: <address>
Turning it off over Bluetooth works, but turning it back on does not. See docs/PROTOCOL.md.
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

sys.exit(0 if asyncio.run(session(sys.argv[1], read)) else 1)
