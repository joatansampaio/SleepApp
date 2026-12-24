# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""Change one side's firmness, then restore it. Usage: <address> left|right [target, 50-100]

The default target is 5 below the current number.
"""
import asyncio, contextlib, io, sys, time
import bed_status as b
from light_test import session

SIDE = {"right": 0, "left": 1}[sys.argv[2]]
b.ALLOWED[(0x02, 0x02, 0)] = "stop_pump"
b.ALLOWED[(0x02, 0x11, SIDE)] = "set_firmness"
GOAL = int(sys.argv[3]) if len(sys.argv) > 3 else None
if GOAL is not None and not 50 <= GOAL <= 100:
    sys.exit("target must be 50-100")
original = None
restored = False

async def pump(bed):
    with contextlib.redirect_stdout(io.StringIO()):
        p = (await bed.ask(2, 0x12))[12:-2]
    if bytes(p[3:]).strip(b"\0"):
        print("  extra bytes:", list(p[3:]))
    return p[0], p[1], p[2]  # adjusting, right, left

async def set_to(bed, value):
    await bed.ask(2, 2)
    await bed.ask(2, 0x11, SIDE, bytes([0, value]))
    start, last, still = time.monotonic(), None, 0
    cap = 75
    while time.monotonic() - start < cap:
        s = await pump(bed)
        if s != last:
            print(f"  {time.monotonic() - start:5.1f}s adjusting={s[0]} right={s[1]} left={s[2]}", flush=True)
            last = s
        still = still + 1 if s[0] == 0 else 0
        if still >= 4 and time.monotonic() - start > 4:
            return s[1 + SIDE] == value
        await asyncio.sleep(1)
    await bed.ask(2, 2)
    print(f"  did not settle in {cap} s; pump stopped")
    return False

async def cycle(bed):
    global original, restored
    s = await pump(bed)
    print("before: adjusting=%d right=%d left=%d" % s)
    if s[0] or s[1 + SIDE] % 5 or s[1 + SIDE] < 50:
        raise SystemExit("unexpected starting state; nothing changed")
    original = s[1 + SIDE]
    goal = original - 5 if GOAL is None else GOAL
    print(f"reached {goal}:", await set_to(bed, goal))
    restored = await set_to(bed, original)
    print("restored:", restored)

async def restore(bed):
    global restored
    restored = await set_to(bed, original)
    print("restored after retry:", restored)

async def main(addr):
    await session(addr, cycle)
    if original is not None and not restored:
        await session(addr, restore)
    return 0 if restored else 1

sys.exit(asyncio.run(main(sys.argv[1])))
