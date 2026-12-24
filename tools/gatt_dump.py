# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""List a bed's GATT table and read readable values. Never writes, subscribes or pairs."""
import asyncio, sys, time
from bleak import BleakClient, BleakScanner

async def main(addr):
    end = time.monotonic() + 55
    n = 0
    while (left := end - time.monotonic()) > 5:
        n += 1
        dev = await BleakScanner.find_device_by_address(addr, timeout=min(10, left))
        if not dev:
            print(f"try {n}: not seen"); continue
        try:
            async with BleakClient(dev, timeout=min(15, left)) as c:
                print(f"try {n}: connected, mtu={c.mtu_size}")
                for s in c.services:
                    print("SERVICE", s.uuid, s.description)
                    for ch in s.characteristics:
                        val = ""
                        if "read" in ch.properties:
                            try: val = bytes(await c.read_gatt_char(ch)).hex(" ")
                            except Exception as e: val = f"read error: {e}"
                        print("  CHAR", ch.uuid, ",".join(ch.properties), val)
                return 0
        except Exception as e:
            print(f"try {n}: {type(e).__name__}: {e}")
        await asyncio.sleep(1)
    return 1
sys.exit(asyncio.run(main(sys.argv[1])))
