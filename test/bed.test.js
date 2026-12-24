import test from "node:test";
import assert from "node:assert/strict";
import { Bed } from "../web/js/bed.js";
import { SimBed } from "../web/js/sim.js";

const speed = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms / speed));
const isStop = (f) => f.node === 0x52 && f.func === 0x1b, isMove = (f) => f.node === 0x42 && (f.func === 0x11 || f.func === 0x15);
const isKeep = (f) => f.node === 0x42 && f.func === 0x12 && f.sub >= 2;

async function setup(t) {
  const sim = new SimBed({ speed }), bed = new Bed(sim, { speed });
  t.after(() => sim.close());
  await bed.open(new Uint8Array(8).fill(7));
  await bed.load();
  return { sim, bed };
}
const o = { concurrency: true };

test("bed", o, async (t) => {
  await t.test("loads state", o, async (t) => {
    const { bed } = await setup(t);
    assert.deepEqual(bed.state.features, { base: true, foot: true, light: true, auto: true });
    assert.equal(bed.state.pump.left, 40);
    assert.equal(bed.state.light, false);
  });

  await t.test("light", o, async (t) => {
    const { bed, sim } = await setup(t);
    await bed.setLight(true); assert.equal(sim.light, 1); assert.equal(bed.state.light, true);
    await bed.setLight(false); assert.equal(sim.light, 0);
  });

  await t.test("offline 360 reports saved flags without sending control writes", o, async (t) => {
    const { bed, sim } = await setup(t);
    for (const status of [[3, 2, 4, 0], [1, 1, 4], [1, 1], [0, 0, 0]]) {
      sim.network = status;
      await bed.refresh();
      assert.equal(bed.airOnline, false);
      assert.equal(bed.state.auto.right, true);
    }
    assert.equal(sim.log.filter(f => f.func === 0x1b).length, 0);
    sim.network = [2, 1, 1];
    await bed.refresh();
    assert.equal(bed.airOnline, true);
    sim.mute = f => f.func === 0x1c && f.payload[0] === 83;
    await bed.refresh();
    assert.equal(bed.airOnline, false);
    assert.equal(bed.state.network, null);
  });

  await t.test("missing Responsive Air status leaves manual controls usable", o, async (t) => {
    const { bed, sim } = await setup(t);
    sim.mute = f => f.func === 0x1c;
    await bed.refresh();
    assert.equal(bed.state.auto, null);
    await bed.setLight(true);
    assert.equal(sim.light, 1);
  });

  await t.test("firmness: latest number wins and sides do not interrupt each other", o, async (t) => {
    const { bed, sim } = await setup(t);
    bed.setFirmness("left", 45); bed.setFirmness("right", 60);
    await sleep(1500);
    await bed.setFirmness("left", 50);
    assert.deepEqual(sim.firm, [60, 50]); assert.equal(sim.adjusting, 0); assert.deepEqual(bed.firmness, {});
  });

  await t.test("firmness is saved as Favorite, and never goes above 100", o, async (t) => {
    const { bed, sim } = await setup(t);
    await bed.setFirmness("left", 110);
    assert.deepEqual([sim.firm[1], sim.favorite], [100, [55, 100]]);
    assert.ok(sim.log.every((f) => !(f.node === 2 && [0x11, 0x13].includes(f.func)) || f.payload.at(-1) <= 100));
  });

  await t.test("a number the bed cannot reach is reported and not saved", o, async (t) => {
    const { bed, sim } = await setup(t);
    sim.ceiling = 90;
    await assert.rejects(bed.setFirmness("left", 100), /stayed at 90/);
    assert.deepEqual(sim.favorite, [55, 40]);
  });

  await t.test("a reading that settles short is corrected", o, async (t) => {
    const { bed, sim } = await setup(t);
    sim.short = 1;
    await bed.setFirmness("left", 100);
    assert.deepEqual([sim.firm[1], sim.favorite[1]], [100, 100]);
  });

  await t.test("a pump that keeps running is stopped", o, async (t) => {
    const { bed, sim } = await setup(t);
    sim.stuck = true;
    await assert.rejects(bed.setFirmness("left", 60), /pump was stopped/);
    assert.equal(sim.adjusting, 0); assert.deepEqual(sim.favorite, [55, 40]);
  });

  await t.test("hold moves only the chosen side; release stops it part way", o, async (t) => {
    const { bed, sim } = await setup(t);
    const h = bed.hold(["left"], "head", true);
    await sleep(3000);
    await bed.stopBase(["left"]); await h;
    const at = sim.pos[1];
    assert.ok(at > 5 && at < 60, `stopped at ${at}`);
    assert.deepEqual([sim.pos[0], sim.pos[2], sim.pos[3]], [0, 0, 0]);
    await sleep(2000);
    assert.equal(sim.pos[1], at); assert.equal(bed.motion, null);
  });

  await t.test("nothing that moves the bed is ever sent after release", o, async (t) => {
    for (const ms of [0, 20, 60, 100, 150, 220, 300, 500, 900]) {
      const { bed, sim } = await setup(t);
      const h = bed.hold(["right", "left"], "foot", true);
      if (ms) await sleep(ms);
      await bed.stopBase(); await h; await sleep(1500);
      const first = sim.log.findIndex(isStop);
      assert.ok(first >= 0);
      assert.equal(sim.log.slice(first).filter((f) => isMove(f) || isKeep(f)).length, 0, `released after ${ms}`);
    }
  });

  await t.test("press, release and press again quickly still ends stopped", o, async (t) => {
    const { bed, sim } = await setup(t);
    const a = bed.hold(["left"], "head", true); await sleep(700);
    const s = bed.stopBase(["left"]).catch(() => {});
    const b = bed.hold(["left"], "head", false); await sleep(30);
    await bed.stopBase(["left"]); await Promise.all([a, b, s]);
    const at = sim.pos[1]; await sleep(2000);
    assert.equal(sim.pos[1], at); assert.equal(bed.motion, null);
  });

  await t.test("preset finishes without a stop, which would clear it", o, async (t) => {
    const { bed, sim } = await setup(t);
    await bed.preset(["right", "left"], "zerog");
    assert.deepEqual(sim.pos, [35, 35, 45, 45]);
    assert.equal(sim.log.filter(isStop).length, 0); assert.equal(bed.state.base.left.preset, "zerog");
  });

  await t.test("stop button halts a preset and the pump", o, async (t) => {
    const { bed, sim } = await setup(t);
    bed.setFirmness("left", 80);
    const p = bed.preset(["left"], "zerog"); await sleep(2000);
    await bed.stopAll(); await p;
    const at = [...sim.pos]; await sleep(2000);
    assert.deepEqual(sim.pos, at); assert.ok(at[1] < 35); assert.equal(sim.adjusting, 0);
  });

  await t.test("stop is resent if the bed keeps moving", o, async (t) => {
    const { bed, sim } = await setup(t);
    const p = bed.preset(["left"], "zerog"); await sleep(1200);
    sim.ignoreStops = 3;
    await bed.stopBase(["left"]); await p;
    assert.equal(sim.moving(1), false);
  });

  await t.test("stop goes out at once while another message is unanswered", o, async (t) => {
    const { bed, sim } = await setup(t);
    const h = bed.hold(["left"], "head", true); await sleep(1200);
    sim.mute = (f) => f.func === 0x12;
    await sleep(400);
    const asked = Date.now(); const s = bed.stopBase(["left"]).catch((e) => e);
    await sleep(100);
    const stop = sim.log.find(isStop);
    assert.ok(stop && stop.at - asked <= 20);
    assert.match((await s).message, /Could not confirm/); await h.catch(() => {});
  });

  await t.test("obstruction stops the bed", o, async (t) => {
    const { bed, sim } = await setup(t);
    const p = bed.preset(["left"], "zerog"); await sleep(1500);
    sim.events[1]++;
    await assert.rejects(p, /in the way/);
    assert.equal(sim.moving(1), false); assert.equal(bed.motion, null);
  });

  await t.test("a motor fault or lost position prevents movement; Flat recovers", o, async (t) => {
    const { bed, sim } = await setup(t);
    sim.fault = 8;
    await assert.rejects(bed.hold(["right"], "head", true), /motor/);
    sim.fault = 0; sim.homing = true;
    await assert.rejects(bed.preset(["right"], "snore"), /Flat/);
    assert.equal(sim.log.filter(isMove).length, 0);
    await bed.preset(["right"], "flat");
    assert.equal(sim.homing, false);
  });

  await t.test("reports a connection lost during movement", o, async (t) => {
    const { bed, sim } = await setup(t);
    const closed = new Promise((r) => bed.addEventListener("closed", (e) => r(e.detail)));
    const h = bed.hold(["left"], "head", true); await sleep(1200);
    sim.drop();
    assert.deepEqual(await closed, { interrupted: true }); await h;
    assert.equal(bed.motion, null);
  });

  await t.test("survives lost replies", o, async (t) => {
    const { bed, sim } = await setup(t);
    let n = 0; sim.mute = () => ++n % 3 === 0;
    await bed.setLight(true); await bed.preset(["left"], "snore");
    assert.equal(sim.pos[1], 15);
  });
});
