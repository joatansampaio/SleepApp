import { header } from "./wifi.js";
// A pretend bed that speaks the real protocol. Used by demo mode and the tests.
import { encode, FrameReader, PUMP, BASE, HUB, NODES } from "./protocol.js";

const CLIENT = 0x2ce8, BED = 0x2e00;
const POSES = { 1: [30, 15], 4: [0, 0], 5: [35, 45], 6: [15, 0] };

export class SimBed {
  onData = () => {}; onClose = () => {};
  log = [];                                 // every frame received, for tests
  light = 0; adjusting = 0; firm = [55, 40]; favorite = [55, 40]; stuck = false; auto = 1; ceiling = 255; short = 0;
  wifiVersion = 1;
  #scan = new TextEncoder().encode(JSON.stringify([
    { ssid: "Demo home", security: "WPA2", signal: -43 },
    { ssid: "Demo guest", security: "WPA3", signal: -67 },
  ]));
  #offset = 0;
  #remaining = null;
  network = [1, 1, 1, 0];
  pos = [0, 0, 0, 0];                       // head right, head left, foot right, foot left
  target = [0, 0, 0, 0]; preset = [0, 0];
  events = [0, 0, 0, 0]; fault = 0; homing = false; mute = () => false; ignoreStops = 0;
  #reader = new FrameReader(); #speed; #keep = [0, 0]; #timer; #pump;

  constructor({ speed = 1 } = {}) {
    this.#speed = speed;
    this.#timer = setInterval(() => this.#tick(), 100 / speed);
  }

  close() { clearInterval(this.#timer); clearTimeout(this.#pump); }
  drop() { this.close(); this.onClose(); }
  moving(i) { return this.pos[i] !== this.target[i]; }

  #tick() {
    for (let i = 0; i < 4; i++) {
      const side = i % 2;
      // A held move ends by itself when the app goes quiet. Presets carry on.
      if (!this.preset[side] && Date.now() > this.#keep[side]) this.target[i] = this.pos[i];
      this.pos[i] += Math.sign(this.target[i] - this.pos[i]);
    }
  }

  async write(bytes) {
    for (const f of this.#reader.push(bytes)) {
      const secret = f.func === 0x1d && f.sub >= 9 && f.sub <= 11;
      this.log.push({ ...f, payload: secret ? [] : f.payload, at: Date.now() });
      if (this.mute(f)) continue;
      const r = this.#handle(f);
      if (!r) continue;
      const out = encode({
        node: f.node - 1, func: f.func | 0x80, sub: r.sub ?? 0, payload: r.payload ?? [],
        client: BED, bed: f.func === 0 && f.node === PUMP ? 0 : CLIENT,
      });
      setTimeout(() => {
        for (let i = 0; i < out.length; i += 20) this.onData(out.slice(i, i + 20));
      }, 40 / this.#speed);
    }
  }

  #handle({ node, func, sub, payload: p }) {
    const keep = (s) => { this.#keep[s] = Date.now() + 1500 / this.#speed; };
    switch (node << 8 | func) {
      case PUMP << 8 | 0x00: return { sub: 1, payload: [...p, CLIENT >> 8, CLIENT & 255] };
      case NODES << 8 | 0x12: return { payload: [0x71, 0x01, 0x51, 0x41] };
      case PUMP << 8 | 0x12: return { sub: 1, payload: [this.adjusting, ...this.firm, 0, 0] };
      case PUMP << 8 | 0x02: this.adjusting = 0; clearTimeout(this.#pump); return { sub: 15 };
      case PUMP << 8 | 0x11:
        this.firm[sub] = Math.min(this.ceiling, p[1]) - (this.short-- > 0 ? 5 : 0); this.adjusting = 1;
        this.#pump = setTimeout(() => { this.adjusting = this.stuck ? 1 : 0; }, 4000 / this.#speed);
        return {};
      case PUMP << 8 | 0x13: this.favorite[sub] = p[0]; return {};
      case PUMP << 8 | 0x14: return { payload: [...this.favorite] };
      case BASE << 8 | 0x25: return { payload: [1, 100, 100, 0x15, 0x15, 0, 0] };
      case BASE << 8 | 0x28: return { payload: [0, ...this.events] };
      case BASE << 8 | 0x14: return { sub: 3, payload: [this.light, 0, 0] };
      case BASE << 8 | 0x13: this.light = p[0]; return {};
      case BASE << 8 | 0x12: {
        if (sub >= 2) keep(sub - 2);
        const flags = this.pos.map((_, i) => (this.moving(i) ? 1 : 0) | (i === 0 ? this.fault : 0));
        return { payload: [0x42 | (this.homing ? 32 : 0), ...this.pos, 0, 0, 0, 0, ...flags, 0, this.preset[1] << 4 | this.preset[0]] };
      }
      case BASE << 8 | 0x11:
        this.preset[sub] = 0; keep(sub);
        if (p[0] !== 255) this.target[sub] = p[0];
        if (p[2] !== 255) this.target[2 + sub] = p[2];
        return {};
      case BASE << 8 | 0x15:
        this.preset[sub] = p[0]; if (p[0] === 4) this.homing = false;
        [this.target[sub], this.target[2 + sub]] = POSES[p[0]];
        return {};
      case HUB << 8 | 0x1d:
        if (sub === 2 && String.fromCharCode(...p) === "SWSC") {
          this.#offset = 0;
          return { sub, payload: header(this.#scan) };
        }
        if (sub >= 12 && sub <= 14) return { sub, payload: this.#scan.slice(this.#offset, this.#offset += 15) };
        if (sub === 1 && String.fromCharCode(...p.slice(0, 4)) === "SWSS" && this.wifiVersion === 1) {
          this.#remaining = new DataView(Uint8Array.from(p).buffer).getUint32(8);
          return { sub };
        }
        if (sub >= 9 && sub <= 11 && this.#remaining !== null) {
          this.#remaining -= p.length;
          if (!this.#remaining && p.length < 15) {
            this.network = [1, 1, 1, 0];
            this.#remaining = null;
          }
          return { sub };
        }
        return { sub: 15 };
      case HUB << 8 | 0x1c:
        switch (String.fromCharCode(...p)) {
          case "SWSI": return this.wifiVersion === 1
            ? { payload: new TextEncoder().encode('{"version":1}') } : { sub: 15 };
          case "SYST": return { payload: this.network };
          case "LRSG": return { payload: [this.auto, 0, 0, 14, 16] };
          default: return { sub: 15 };
        }
      case HUB << 8 | 0x1b: {
        const text = String.fromCharCode(...p);
        const side = { MFHR110: 0, MFHL110: 1 }[text];
        if (side === undefined) return { sub: 15 };
        if (this.ignoreStops > 0) { this.ignoreStops--; return {}; }
        this.preset[side] = 0;
        this.target[side] = this.pos[side]; this.target[2 + side] = this.pos[2 + side];
        return {};
      }
    }
  }
}
