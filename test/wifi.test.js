import test from "node:test";
import assert from "node:assert/strict";
import { Bed, Cancelled } from "../web/js/bed.js";
import { SimBed } from "../web/js/sim.js";
import { header, networks, sendWifi } from "../web/js/wifi.js";

async function setup(t) {
  const sim = new SimBed({ speed: 10 }), bed = new Bed(sim, { speed: 10 });
  t.after(() => bed.close());
  sim.network = [3, 2, 4, 0];
  await bed.open(new Uint8Array(8));
  await bed.load();
  return { sim, bed };
}

test("legacy pump can scan but never gets a credential write", async t => {
  const { bed, sim } = await setup(t);
  sim.wifiVersion = 0;
  assert.equal(await bed.wifiSupported(), false);
  assert.equal((await bed.scanWifi())[0].ssid, "Demo home");
  await assert.rejects(bed.connectWifi("abc", "demo-only", "WPA2"), /Sleep Number app/);
  assert.ok(!sim.log.some(f => f.func === 29 && f.sub === 1));
});

test("supported pump receives credentials only after a fresh version check", async t => {
  const { bed, sim } = await setup(t);
  assert.equal(await bed.wifiSupported(), true);
  const frames = [];
  sim.mute = f => { if (f.func === 29) frames.push(f); return false; };
  await bed.connectWifi("Demo home", "demo-only", "WPA2");
  assert.equal(bed.airOnline, true);
  const data = Uint8Array.from(frames.slice(1).flatMap(f => f.payload));
  assert.deepEqual(frames[0].payload, [...Buffer.from("SWSS"), ...header(data)]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(data)), { ssid: "Demo home", password: "demo-only", security: "WPA2" });
  assert.ok(sim.log.filter(f => f.func === 29 && f.sub >= 9).every(f => !f.payload.length));
});

test("CRC32, malformed scans and duplicate networks", async () => {
  assert.equal(Buffer.from(header(Buffer.from("123456789"))).toString("hex"), "cbf4392600000009");
  const bytes = Buffer.from('[{"ssid":"a,}","signal":-60,},{"ssid":"a,}","signal":-30,"security":"WPA2"}]');
  const h = header(bytes);
  let i = 0;
  const ask = async (_, sub) => ({ sub, payload: sub === 2 ? h : bytes.slice(i, i += 15) });
  assert.deepEqual(await networks(ask), [{ ssid: "a,}", security: "WPA2" }]);
  i = 0; h[0] ^= 1;
  await assert.rejects(networks(ask), /checksum/);
});

test("bad input and unsupported security do not reach the transport", async () => {
  for (const args of [["a", "short", "WPA2"], ["é".repeat(17), "demo-only", "WPA2"], ["a", "demo-only", "WEP"]]) {
    await assert.rejects(sendWifi(assert.fail, ...args), /password|network name/);
  }
});

test("stop cancels a Wi-Fi transfer before the next chunk", async t => {
  const { bed, sim } = await setup(t);
  let stopping;
  sim.mute = f => {
    if (f.func === 29 && f.sub === 9) stopping = bed.stopAll();
    return false;
  };
  await assert.rejects(bed.connectWifi("demo", "demo-only", "WPA2"), Cancelled);
  await stopping;
  assert.deepEqual(sim.log.filter(f => f.func === 29).map(f => f.sub), [1, 9]);
  assert.equal(bed.wifiBusy, false);
});
