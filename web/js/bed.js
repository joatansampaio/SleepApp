import { networks, sendWifi, supportsSetup } from "./wifi.js";
// Talks to one bed over any transport ({ write(bytes), onData, onClose, close() }).
import {
  encode, FrameReader, decodeBase, decodeFeatures, decodePinch, decodePump,
  PUMP, BASE, HUB, NODES, SIDE, PRESETS,
} from "./protocol.js";

// Asked for 105, the real bed ran its pump and still reported 100.
export const FIRMEST = 100;

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

export class Cancelled extends Error {}
export class BedError extends Error {}


export class Bed extends EventTarget {
  state = { pump: null, base: null, light: null, auto: null, network: null, features: null };
  motion = null;                 // { kind: "hold" | "preset", sides, axis?, preset? }
  firmness = {};                 // side -> number being set
  connected = false;

  #transport; #reader = new FrameReader(); #waiting = new Map(); #keyLocks = new Map();
  #writeLock = Promise.resolve(); #serial = Promise.resolve();
  #client = 0; #bed = 0; #ms;
  #epoch = 0;                    // changes whenever a movement starts or stops
  #pumpEpoch = 0; #pumpBusy = null; #stopping = null;

  /** `speed` shortens every wait; tests use it. */
  constructor(transport, { speed = 1 } = {}) {
    super();
    this.#ms = (n) => n / speed;
    this.#transport = transport;
    transport.onData = (bytes) => this.#reader.push(bytes).forEach((f) => this.#receive(f));
    transport.onClose = () => this.#closed();
  }

  // ---- connection -------------------------------------------------------

  /** `id` is eight random bytes this phone keeps between visits. */
  async open(id) {
    this.connected = true;
    const f = await this.#request({ node: PUMP, func: 0, payload: [...id] });
    if (f.payload.length < 10) throw new BedError("The bed did not accept the connection.");
    this.#client = f.payload[8] << 8 | f.payload[9];
    this.#bed = f.from;
  }

  /** Read what this bed has, then its current state. */
  async load() {
    const nodes = (await this.#read(NODES, 0x12)).payload;
    this.state.features = { base: nodes.includes(0x41), foot: false, light: false, auto: nodes.includes(0x51) };
    if (this.state.features.base) {
      Object.assign(this.state.features, decodeFeatures((await this.#read(BASE, 0x25)).payload));
    }
    await this.refresh();
  }

  async refresh() {
    await this.#readPump();
    if (this.state.features?.base) await this.#readBase();
    if (this.state.features?.light) await this.#readLight();
    if (this.state.features?.auto) await this.#readAuto();
  }

  get busy() { return !!(this.motion || this.#pumpBusy || this.#stopping); }

  close() { this.#transport.close(); this.#closed(); }

  #closed() {
    if (!this.connected) return;
    this.connected = false;
    const interrupted = !!(this.motion || this.#stopping);
    this.#epoch++; this.#pumpEpoch++;
    this.motion = null; this.firmness = {};
    for (const w of [...this.#waiting.values()]) w.fail(new Cancelled("disconnected"));
    this.dispatchEvent(new CustomEvent("closed", { detail: { interrupted } }));
  }

  #changed() { this.dispatchEvent(new Event("change")); }

  // ---- messages ---------------------------------------------------------

  #receive(f) {
    if (!f.reply || (f.to !== this.#client && f.to !== 0)) return;
    this.#waiting.get((f.node & 0xf0) << 8 | f.func)?.done(f);
  }

  /** Write one whole frame. `guard` is checked at the last moment before sending. */
  #writeFrame(msg, guard) {
    const job = this.#writeLock.then(async () => {
      if (!this.connected || (guard && !guard())) throw new Cancelled("cancelled");
      const bytes = encode({ ...msg, client: this.#client, bed: this.#bed });
      for (let i = 0; i < bytes.length; i += 20) await this.#transport.write(bytes.slice(i, i + 20));
    });
    this.#writeLock = job.catch(() => {});
    return job;
  }

  /** Send and wait for the matching reply, retrying lost messages. */
  #request(msg, { guard, tries = 3, timeout = 1000 } = {}) {
    const key = (msg.node & 0xf0) << 8 | msg.func;
    const job = (this.#keyLocks.get(key) ?? Promise.resolve()).then(async () => {
      for (let n = 0; n < tries; n++) {
        let timer;
        const reply = new Promise((resolve, reject) => {
          this.#waiting.set(key, { done: resolve, fail: reject });
        });
        reply.catch(() => {});
        try {
          await this.#writeFrame(msg, guard);
          const late = new Promise((r) => { timer = setTimeout(r, this.#ms(timeout), null); });
          const f = await Promise.race([reply, late]);
          if (f) return f;
        } finally {
          clearTimeout(timer);
          this.#waiting.delete(key);
        }
      }
      throw new BedError("The bed is not answering. Move closer and try again.");
    });
    this.#keyLocks.set(key, job.catch(() => {}));
    return job;
  }

  /** Everything except stop goes one at a time, so stop never waits in line. */
  #queued(msg, opts) {
    const job = this.#serial.then(() => this.#request(msg, opts));
    this.#serial = job.catch(() => {});
    return job;
  }

  #read(node, func, sub = 0, opts) { return this.#queued({ node, func, sub }, opts); }

  async #readPump(opts) {
    this.state.pump = decodePump((await this.#read(PUMP, 0x12, 0, opts)).payload);
    this.#changed();
    return this.state.pump;
  }

  // sub 0 only reads. sub 2 (right) or 3 (left) also tells the base to keep moving.
  async #readBase(sub = 0, opts) {
    this.state.base = decodeBase((await this.#read(BASE, 0x12, sub, opts)).payload);
    this.#changed();
    return this.state.base;
  }

  async #readLight() {
    const p = (await this.#read(BASE, 0x14, 3)).payload;
    this.state.light = p[0] !== 0;
    this.#changed();
  }

  #wait(ms) { return new Promise((r) => setTimeout(r, this.#ms(ms))); }

  // ---- light ------------------------------------------------------------

  async setLight(on) {
    await this.#queued({ node: BASE, func: 0x13, sub: 3, payload: [on ? 1 : 0, 0, 0] });
    await this.#readLight();
    if (this.state.light !== on) throw new BedError("The light did not change.");
  }

  // ---- Wi-Fi ------------------------------------------------------------
  #wifiTask = null;
  get wifiBusy() { return !!this.#wifiTask; }
  cancelWifi() { this.#wifiTask = null; }

  async #wifi(work) {
    if (this.busy || this.wifiBusy || this.state.pump?.adjusting || this.state.base?.moving) {
      throw new BedError("Wait for the bed to finish adjusting.");
    }
    const epoch = this.#epoch, pump = this.#pumpEpoch, task = {};
    this.#wifiTask = task;
    const guard = () => this.#wifiTask === task && this.connected && !this.busy &&
      epoch === this.#epoch && pump === this.#pumpEpoch;
    this.#changed();
    try {
      return await work(async (func, sub, payload = []) => {
        const f = await this.#queued({ node: HUB, func, sub, payload }, { tries: 1, guard, timeout: 2200 });
        if (!guard()) throw new Cancelled();
        return f;
      });
    } finally {
      if (this.#wifiTask === task) this.#wifiTask = null;
      this.#changed();
    }
  }

  wifiSupported() { return this.#wifi(supportsSetup); }
  scanWifi() { return this.#wifi(networks); }
  async connectWifi(ssid, password, security) {
    await this.#wifi(ask => sendWifi(ask, ssid, password, security));
    await this.#readAuto();
  }

  // ---- auto-adjust (Responsive Air) --------------------------------------

  async #status(key) {
    try {
      const f = await this.#queued({ node: HUB, func: 0x1c, payload: ascii(key) }, { tries: 1 });
      return f.sub === 0 ? f.payload : null;
    } catch (e) {
      if (!(e instanceof BedError)) throw e;
      return null; // Optional status must not block manual control.
    }
  }

  async #readAuto() {
    const status = await this.#status("SYST");
    const flags = await this.#status("LRSG");
    this.state.network = status?.length >= 3
      ? { wifi: status[0], internet: status[1], server: status[2] } : null;
    this.state.auto = flags?.length ? { right: !!(flags[0] & 1), left: !!(flags[0] & 2) } : null;
    this.#changed();
  }

  get airOnline() {
    const n = this.state.network;
    return !!n && [1, 2, 6].includes(n.wifi) && n.internet === 1 && n.server === 1;
  }

  // ---- firmness ---------------------------------------------------------

  /** Set one side and save it as the bed's Favorite, which the scheduled check restores.
   *  A newer number for the same side replaces an older one. */
  setFirmness(side, value) {
    this.firmness[side] = Math.min(FIRMEST, Math.max(5, Math.round(value / 5) * 5));
    this.#changed();
    this.#pumpBusy ??= this.#runPump().finally(() => { this.#pumpBusy = null; this.#changed(); });
    return this.#pumpBusy;
  }

  async #runPump() {
    const epoch = this.#pumpEpoch;
    const guard = () => this.#pumpEpoch === epoch;
    try {
      // Starting one side stops the pump, so finish a side before the next.
      let retried = null;
      for (let side; (side = Object.keys(this.firmness)[0]); ) {
        const value = this.firmness[side];
        await this.#queued({ node: PUMP, func: 0x02 }, { guard });
        await this.#queued({ node: PUMP, func: 0x11, sub: SIDE[side], payload: [0, value] }, { guard });
        const start = Date.now();
        // The number updates before the pump finishes, so watch `adjusting`.
        for (let still = 0; still < 3 && this.firmness[side] === value; ) {
          if (Date.now() - start > this.#ms(75000)) {
            await this.#request({ node: PUMP, func: 0x02 });
            throw new BedError("Firmness took too long to settle, so the pump was stopped.");
          }
          await this.#wait(800);
          still = (await this.#readPump({ guard })).adjusting ? 0 : still + 1;
        }
        if (this.firmness[side] !== value) continue;
        // The reading is measured and can settle 5 short, so try once more.
        if (this.state.pump[side] !== value && retried !== `${side}${value}`) { retried = `${side}${value}`; continue; }
        delete this.firmness[side];
        if (this.state.pump[side] !== value) throw new BedError(`The ${side} side stayed at ${this.state.pump[side]} instead of ${value}.`);
        await this.#saveFavorite(side, value, guard);
      }
    } catch (e) {
      if (guard()) this.firmness = {};
      if (!(e instanceof Cancelled)) throw e;
    }
  }

  async #saveFavorite(side, value, guard) {
    await this.#queued({ node: PUMP, func: 0x13, sub: SIDE[side], payload: [value] }, { guard });
    const p = (await this.#read(PUMP, 0x14, 0, { guard })).payload;   // [right, left]
    if (p[SIDE[side]] !== value) throw new BedError("Firmness is set, but the bed did not save it as Favorite.");
  }

  // ---- movement ---------------------------------------------------------

  /** Move while the caller keeps it going; call stop() on release. */
  hold(sides, axis, up) {
    return this.#move({ kind: "hold", sides, axis, up }, async (guard) => {
      const payload = Array(12).fill(0xff);
      payload.splice(axis === "head" ? 0 : 2, 2, up ? 100 : 0, 0);
      for (const s of sides) {
        await this.#queued({ node: BASE, func: 0x11, sub: SIDE[s], payload }, { guard });
      }
    });
  }

  preset(sides, name) {
    return this.#move({ kind: "preset", sides, preset: name }, async (guard) => {
      for (const s of sides) {
        await this.#queued({ node: BASE, func: 0x15, sub: SIDE[s], payload: [PRESETS[name], 0] }, { guard });
      }
    });
  }

  async #move(motion, start) {
    // Claimed before any wait, so a release during the wait always wins.
    const epoch = ++this.#epoch;
    const guard = () => this.#epoch === epoch;
    const previous = this.motion;
    const { sides, kind } = motion;
    const homing = motion.preset === "flat";     // Flat is how the bed recovers its position
    this.motion = motion;
    this.#changed();
    try {
      await this.#stopping?.catch(() => {});
      if (previous) await this.#sendStops(previous.sides);
      this.#check(await this.#readBase(0, { guard }), sides, homing);
      const events = await this.#pinch(sides, null, guard);
      await start(guard);

      const began = Date.now();
      let seen = false;
      for (let still = 0, n = 0; still < 3; n++) {
        if (Date.now() - began > this.#ms(120000)) throw new BedError("The bed took too long to move.");
        await this.#wait(kind === "hold" ? 250 : 400);
        let moving = false;
        for (const s of kind === "hold" ? sides : [null]) {
          const base = await this.#readBase(s ? SIDE[s] + 2 : 0, { guard });
          this.#check(base, sides, homing);
          moving ||= base.moving;
        }
        if (n % 2) await this.#pinch(sides, events, guard);
        seen ||= moving;
        still = moving || (!seen && Date.now() - began < this.#ms(3000)) ? 0 : still + 1;
      }
      await this.#pinch(sides, events, guard);
      // A held move is ended with stop. After a preset, stop would clear it.
      if (kind === "hold") await this.stopBase(sides);
    } catch (e) {
      if (e instanceof Cancelled) return;
      if (guard()) await this.stopBase(sides);
      throw e;
    } finally {
      if (guard()) { this.motion = null; this.#changed(); }
    }
  }

  #check(base, sides, homing) {
    if (!base.configured) throw new BedError("The base is not set up. Set it up in the SleepIQ app.");
    for (const s of sides) {
      for (const axis of ["head", "foot"]) {
        if (base[s][axis].fault) throw new BedError(`The bed reports a problem with the ${s} ${axis} motor.`);
      }
    }
    if (base.needsHoming && !homing) throw new BedError("The bed lost track of its position. Use Flat to reset it.");
  }

  async #pinch(sides, before, guard) {
    const p = decodePinch((await this.#read(BASE, 0x28, 0, { guard })).payload);
    if (sides.some((s) => p.fault[s])) throw new BedError("An obstruction sensor needs attention.");
    if (before !== null && p.events !== before) throw new BedError("Something may be in the way. The bed was stopped.");
    return p.events;
  }

  // ---- stop -------------------------------------------------------------

  async #sendStops(sides) {
    const msg = (s) => ({
      node: HUB, func: 0x1b, payload: ascii(s === "left" ? "MFHL110" : "MFHR110"),
    });
    // Send to every side at once, then again waiting for each answer.
    await Promise.all(sides.map((s) => this.#writeFrame(msg(s))));
    for (const s of sides) {
      const f = await this.#request(msg(s));
      if (f.sub === 15) throw new BedError("The bed refused to stop.");
    }
  }

  /** Stop the base and confirm it is still. Skips ahead of all other messages. */
  stopBase(sides = ["right", "left"]) {
    const epoch = ++this.#epoch;
    this.motion = null;
    const job = (async () => {
      let problem;
      for (let n = 0; n < 4; n++) {
        try {
          await this.#sendStops(sides);
          if (this.#epoch !== epoch) return;    // a newer movement or stop has taken over
          await this.#wait(300);
          if (!(await this.#readBase()).moving) return;
        } catch (e) {
          if (e instanceof Cancelled && this.connected) throw e;
          problem = e;
          if (!this.connected) break;
        }
      }
      throw new BedError("Could not confirm the bed stopped. Use the bed's remote or unplug it.", { cause: problem });
    })();
    this.#stopping = job;
    job.catch(() => {}).then(() => { if (this.#stopping === job) this.#stopping = null; this.#changed(); });
    this.#changed();
    return job;
  }

  /** The big button: base first, then the pump. */
  async stopAll() {
    this.#pumpEpoch++;
    this.firmness = {};
    const base = this.state.features?.base === false ? Promise.resolve() : this.stopBase();
    const pump = this.#request({ node: PUMP, func: 0x02 });
    const [b, p] = await Promise.allSettled([base, pump]);
    if (b.status === "rejected") throw b.reason;
    if (p.status === "rejected") throw new BedError("The base stopped, but the pump did not answer.");
    await this.refresh();
  }
}

