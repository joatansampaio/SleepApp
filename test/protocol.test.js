import test from "node:test";
import assert from "node:assert/strict";
import { encode, FrameReader, decodeBase, decodeFeatures, decodePump } from "../web/js/protocol.js";

const hex = (s) => Uint8Array.from(s.split(" ").map((x) => parseInt(x, 16)));
const real = { client: 0x2ce8, bed: 0x2e00 };
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

test("frames match those the real bed accepted", () => {
  const cases = [
    [{ node: 0x72, func: 0x12 }, "16 16 72 2c e8 2e 00 72 2c e8 12 00 14 48"],
    [{ node: 0x02, func: 0x02 }, "16 16 02 2c e8 2e 00 02 2c e8 02 00 0d 98"],
    [{ node: 0x02, func: 0x11, sub: 1, payload: [0, 95] }, "16 16 02 2c e8 2e 00 02 2c e8 11 12 00 5f 13 21"],
    [{ node: 0x42, func: 0x13, sub: 3, payload: [1, 0, 0] }, "16 16 42 2c e8 2e 00 42 2c e8 13 33 01 00 00 1b 10"],
    [{ node: 0x42, func: 0x11, sub: 1, payload: [10, 0, ...Array(10).fill(255)] },
      "16 16 42 2c e8 2e 00 42 2c e8 11 1c 0a 00 ff ff ff ff ff ff ff ff ff ff 6d 27"],
    [{ node: 0x52, func: 0x1b, payload: ascii("MFHL110") }, "16 16 52 2c e8 2e 00 52 2c e8 1b 07 4d 46 48 4c 31 31 30 2f c1"],
  ];
  for (const [msg, want] of cases) assert.deepEqual(encode({ ...msg, ...real }), hex(want));
});

test("preset frame matches the published example", () => {
  assert.deepEqual(encode({ node: 0x42, func: 0x15, payload: [4, 0], client: 0x1234, bed: 0x5678 }),
    hex("16 16 42 12 34 56 78 42 12 34 15 02 04 00 10 4c"));
});

test("reads real replies, split anywhere, after noise and damage", () => {
  const pos = hex("16 16 41 2e 00 2c e8 41 2e 00 92 0f 42 03 02 00 00 00 00 00 00 00 00 00 00 00 00 38 bb");
  const feat = hex("16 16 41 2e 00 2c e8 41 2e 00 a5 07 01 64 64 15 15 00 00 25 52");
  for (let cut = 1; cut < pos.length; cut++) {
    const r = new FrameReader();
    const damaged = pos.slice(); damaged[20] ^= 1;
    const got = [...r.push([0x16, 0x00]), ...r.push(damaged), ...r.push(pos.slice(0, cut)), ...r.push([...pos.slice(cut), ...feat])];
    assert.equal(got.length, 2, `cut at ${cut}`);
    const b = decodeBase(got[0].payload);
    assert.deepEqual([b.right.head.pos, b.left.head.pos, b.moving, b.configured, b.needsHoming], [3, 2, false, true, false]);
    assert.deepEqual(decodeFeatures(got[1].payload), { foot: true, light: true });
  }
});

test("right comes first in firmness replies, and short replies are refused", () => {
  assert.deepEqual(decodePump([1, 100, 95, 0, 0]), { adjusting: true, right: 100, left: 95 });
  assert.throws(() => decodeBase([66, 1]));
});
