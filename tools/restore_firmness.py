# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""Put each side's firmness back to the bed's saved Favorite if it has changed.

Usage: restore_firmness.py [--dry-run] [--tries N]
Reads the bed's address from .bed-address in the project folder.
It never moves the base or changes the saved Favorite.
"""
import asyncio, contextlib, io, subprocess, sys, time
import bed_status as b
from light_test import session

LIMIT, TOLERANCE, CAP = 100, 2, 75
DRY = "--dry-run" in sys.argv
TRIES = int(sys.argv[sys.argv.index("--tries") + 1]) if "--tries" in sys.argv else 1
SIDES = ("right", "left")                       # the bed's own order
b.ALLOWED[(0x02, 0x02, 0)] = "stop_pump"
for i in (0, 1):
    b.ALLOWED[(0x02, 0x11, i)] = "set_firmness"
result = None                                   # (ok, message)

def plan(now, saved):
    """Which sides to change: {side index: number}."""
    out = {}
    for i in (0, 1):
        if not 5 <= saved[i] <= LIMIT:
            continue                            # no usable saved number
        goal = saved[i]
        if abs(now[i] - goal) > TOLERANCE:
            out[i] = goal
    return out

async def ask(bed, *args):
    with contextlib.redirect_stdout(io.StringIO()):
        return (await bed.ask(*args))[12:-2]

async def set_side(bed, i, goal):
    await ask(bed, 2, 2)
    await ask(bed, 2, 0x11, i, bytes([0, goal]))
    start, still = time.monotonic(), 0
    while time.monotonic() - start < CAP:
        await asyncio.sleep(1)
        p = await ask(bed, 2, 0x12)
        still = 0 if p[0] else still + 1
        if still >= 3:
            return p[1 + i] == goal
    await ask(bed, 2, 2)
    return False

async def check(bed):
    global result
    p = await ask(bed, 2, 0x12)
    saved = await ask(bed, 2, 0x14)
    now = p[1:3]
    print(f"now: right {now[0]}, left {now[1]} | saved: right {saved[0]}, left {saved[1]}")
    if p[0]:
        result = (True, "Someone is adjusting the bed, so nothing was changed.")
        return
    todo = plan(now, saved)
    if not todo or DRY:
        result = (True, "Nothing to change." if not todo else
                  "Would set " + ", ".join(f"{SIDES[i]} to {g}" for i, g in todo.items()))
        return
    done = []
    for i, goal in todo.items():
        # The reading is measured and can settle 5 short, so try once more.
        if not (await set_side(bed, i, goal) or await set_side(bed, i, goal)):
            result = (False, f"The {SIDES[i]} side did not reach {goal}.")
            return
        done.append(f"{SIDES[i]} {now[i]} to {goal}")
    result = (True, "Firmness restored: " + ", ".join(done) + ".")

async def main():
    global result
    addr = (b.ID_FILE.parent / ".bed-address").read_text().strip()
    for n in range(TRIES):
        if n:
            await asyncio.sleep(60)
        with contextlib.redirect_stdout(io.StringIO()) as quiet:
            await session(addr, check)
        print("\n".join(l for l in quiet.getvalue().splitlines() if not l.startswith(("  >", "  <", "not seen"))))
        if result:
            break
    ok, text = result or (False, "Couldn't reach the bed. A phone may be connected to it, or it is out of range.")
    print(text)
    if not DRY and (not ok or "restored" in text):
        with contextlib.suppress(Exception):
            subprocess.run(["notify-send", "SleepApp firmness check", text], timeout=5)
    return 0 if ok else 1

def self_test():
    assert plan((100, 95), (100, 100)) == {1: 100}
    assert plan((99, 100), (100, 100)) == {}
    assert plan((90, 100), (105, 105)) == {}
    assert plan((80, 40), (60, 40)) == {0: 60}
    assert plan((80, 40), (0, 255)) == {}
    print("self-test ok")

if "--self-test" in sys.argv:
    self_test()
else:
    sys.exit(asyncio.run(main()))
