# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""Turn the under-bed light on for 10 s, then off. Sends no other control command."""
import asyncio, sys, time
from bleak import BleakClient, BleakScanner
import bed_status as b

b.ALLOWED[(0x42, 0x13, 3)] = "set_light"

async def light(bed):
    return list((await bed.ask(0x42, 0x14, 3))[12:-2])

async def session(addr, work):
    """Connect and bind, retrying only until bound; then run work once."""
    end = time.monotonic() + 45
    while time.monotonic() < end:
        dev = await BleakScanner.find_device_by_address(addr, timeout=10)
        if not dev:
            print("not seen"); continue
        bound = False
        try:
            async with BleakClient(dev, timeout=15) as c:
                bed = b.Bed(c)
                await c.start_notify(b.TX, bed.on_data)
                f = await bed.ask(2, 0, payload=bytes.fromhex(b.ID_FILE.read_text().strip()))
                bed.client, bed.bed = int.from_bytes(f[20:22], "big"), int.from_bytes(f[3:5], "big")
                bound = True
                await work(bed)
                return True
        except Exception as e:
            print(f"{type(e).__name__}: {e}")
            if bound:
                return False
        await asyncio.sleep(1)
    return False

async def off(bed):
    await bed.ask(0x42, 0x13, 3, b"\0\0\0")
    print("after off:", await light(bed))

async def cycle(bed):
    before = await light(bed)
    print("before:", before)
    if before[0]:
        raise SystemExit("light is already on; leaving it alone")
    await bed.ask(0x42, 0x13, 3, b"\x01\0\0")
    print(time.strftime("%H:%M:%S"), "after on:", await light(bed))
    await asyncio.sleep(10)
    await off(bed)
    print(time.strftime("%H:%M:%S"), "done")

async def main(addr):
    if await session(addr, cycle):
        return 0
    print("cycle did not finish; reconnecting to make sure the light is off")
    await session(addr, off)
    return 1

if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1])))
