// MCR frame format and reply decoders. Facts and evidence: docs/PROTOCOL.md

export const SERVICE = "ffffd1fd-388d-938b-344a-939d1f6efee0";
export const NOTIFY = "ffffd1fd-388d-938b-344a-939d1f6efee1";
export const WRITE = "ffffd1fd-388d-938b-344a-939d1f6efee2";

export const PUMP = 0x02, BASE = 0x42, HUB = 0x52, NODES = 0x72;
export const SIDE = { right: 0, left: 1 };
export const PRESETS = { favorite: 1, flat: 4, zerog: 5, snore: 6 };

function checksum(body) {
  let run = 0, total = 0;
  for (const b of body) { run += b; total += run; }
  return total & 0xffff;
}

/** Build one frame. `client` and `bed` are the addresses assigned when binding. */
export function encode({ node, func, sub = 0, payload = [], client = 0, bed = 0 }) {
  if (payload.length > 15) throw new RangeError("payload is limited to 15 bytes");
  const c = [client >> 8, client & 255];
  const body = [node, ...c, bed >> 8, bed & 255, node, ...c, func, (sub << 4) | payload.length, ...payload];
  const sum = checksum(body);
  return Uint8Array.from([0x16, 0x16, ...body, sum >> 8, sum & 255]);
}

/** Collects notification pieces and returns whole, checksum-valid frames. */
export class FrameReader {
  #buf = [];

  push(bytes) {
    this.#buf.push(...bytes);
    const frames = [];
    for (let f; (f = this.#next()); ) frames.push(f);
    return frames;
  }

  #next() {
    const b = this.#buf;
    for (;;) {
      while (b.length >= 2 && !(b[0] === 0x16 && b[1] === 0x16)) b.shift();
      if (b.length < 14) return null;
      const size = 14 + (b[11] & 15);
      if (b.length < size) return null;
      const body = b.slice(2, size - 2);
      if (checksum(body) === (b[size - 2] << 8 | b[size - 1])) {
        b.splice(0, size);
        return {
          node: body[0], from: body[1] << 8 | body[2], to: body[3] << 8 | body[4],
          func: body[8] & 0x7f, reply: body[8] > 0x7f, sub: body[9] >> 4, payload: body.slice(10),
        };
      }
      b.shift();
    }
  }
}

function need(p, n, what) {
  if (p.length < n) throw new Error(`The bed sent an incomplete ${what} reply.`);
}

export function decodePump(p) {
  need(p, 3, "firmness");
  return { adjusting: p[0] !== 0, right: p[1], left: p[2] };
}

export function decodeFeatures(p) {
  need(p, 7, "base features");
  return { foot: !!(p[3] & 4), light: !!(p[3] & 16) };
}

export function decodeBase(p) {
  need(p, 15, "position");
  const section = (i) => ({ pos: p[1 + i], moving: !!(p[9 + i] & 1), fault: !!(p[9 + i] & 0x7e) });
  const active = (shift) => Object.keys(PRESETS).find((k) => PRESETS[k] === (p[14] >> shift & 15)) ?? null;
  const right = { head: section(0), foot: section(2), preset: active(0) };
  const left = { head: section(1), foot: section(3), preset: active(4) };
  return {
    configured: !!(p[0] & 64), needsHoming: !!(p[0] & 32), right, left,
    moving: !!(p[0] & 1) || [right, left].some((s) => s.head.moving || s.foot.moving),
  };
}

export function decodePinch(p) {
  need(p, 5, "obstruction sensor");
  return {
    // Bits for a disconnected or continuously pressed sensor.
    fault: { right: !!(p[0] & (4 | 64 | 1 | 16)), left: !!(p[0] & (8 | 128 | 2 | 32)) },
    events: p.slice(1, 5).join(),
  };
}
