# /// script
# requires-python = ">=3.11"
# dependencies = ["bleak"]
# ///
"""Raise the LEFT head to 10, then return it to where it started.

Only run with someone beside an empty, clear bed. Any fault, obstruction event,
unexpected position or timeout sends stop and ends the test without moving again.
"""
import asyncio, contextlib, io, sys, time
import bed_status as b
from light_test import session

LEFT, TARGET, CAP = 1, 10, 30
b.ALLOWED[(0x42, 0x28, 0)] = "pinch"
b.ALLOWED[(0x42, 0x12, 3)] = "keep_moving_left"
b.ALLOWED[(0x42, 0x11, LEFT)] = "move_left"
b.ALLOWED[(0x52, 0x1B, 0)] = "stop_left"
motion_sent = stopped = finished = False

async def quiet(bed, *args):
    with contextlib.redirect_stdout(io.StringIO()):
        return (await bed.ask(*args))[12:-2]

async def base(bed, sub=0):
    p = await quiet(bed, 0x42, 0x12, sub)
    if len(p) < 15:
        raise RuntimeError("short position reply")
    if not p[0] & 64 or p[0] & 32 or any(f & 0x7E for f in p[9:13]):
        raise RuntimeError(f"base reports a fault: {list(p)}")
    pos = dict(zip(("head_R", "head_L", "foot_R", "foot_L"), p[1:5]))
    return pos, bool(p[0] & 1) or any(f & 1 for f in p[9:13])

async def pinch(bed):
    p = await quiet(bed, 0x42, 0x28)
    if len(p) < 5 or p[0]:
        raise RuntimeError(f"obstruction sensor fault: {list(p)}")
    return bytes(p[1:5])

async def stop(bed):
    global stopped
    f = await bed.ask(0x52, 0x1B, 0, b"MFHL110")
    if f[11] >> 4 == 15:
        raise RuntimeError("bed rejected the stop command")
    stopped = True

async def move(bed, target, events):
    global motion_sent, stopped
    start_pos, _ = await base(bed)
    lo, hi = sorted((start_pos["head_L"], target))
    motion_sent, stopped = True, False
    t0, last, seen, still = time.monotonic(), None, False, 0
    try:
        await bed.ask(0x42, 0x11, LEFT, bytes([target, 0]) + b"\xff" * 10)
        while True:
            t = time.monotonic() - t0
            pos, moving = await base(bed, 3)
            if (pos, moving) != last:
                print(f"  {t:5.1f}s {'moving' if moving else 'still '} {pos}", flush=True)
                last = (pos, moving)
            if not lo - 5 <= pos["head_L"] <= hi + 5:
                raise RuntimeError("left head is outside the expected range")
            if any(abs(pos[k] - start_pos[k]) > 12 for k in pos if k != "head_L"):
                raise RuntimeError("another section moved too far")
            if await pinch(bed) != events:
                raise RuntimeError("obstruction event")
            seen |= moving
            still = 0 if moving else still + 1
            if still >= 3 and (seen or t > 3):
                break
            if t > CAP:
                raise RuntimeError("took too long")
            await asyncio.sleep(0.2)
    finally:
        await stop(bed)
    await asyncio.sleep(0.5)
    pos, moving = await base(bed)
    print(f"  after stop: {'moving' if moving else 'still'} {pos}")
    if moving or abs(pos["head_L"] - target) >= 3:
        raise RuntimeError("did not finish at the target")

async def cycle(bed):
    global finished
    pos, moving = await base(bed)
    events = await pinch(bed)
    print(f"before: {'moving' if moving else 'still'} {pos} obstruction counters={list(events)}")
    if moving or max(pos.values()) > 5:
        raise RuntimeError("not starting near flat; nothing moved")
    print("checking the stop command while the bed is still")
    await stop(bed)
    print("raising"); await move(bed, TARGET, events)
    await asyncio.sleep(2)
    print("lowering"); await move(bed, pos["head_L"], events)
    finished = True

async def main(addr):
    await session(addr, cycle)
    if motion_sent and not stopped:
        print("reconnecting to send stop")
        await session(addr, stop)
    print("finished:", finished, "| last stop accepted:", stopped)
    return 0 if finished else 1

sys.exit(asyncio.run(main(sys.argv[1])))
