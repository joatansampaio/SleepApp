// Sleep Expert transfers use a big-endian CRC32 and byte count.
const utf8 = new TextEncoder();
const text = new TextDecoder("utf-8", { fatal: true });

export function header(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const view = new DataView(new ArrayBuffer(8));
  view.setUint32(0, ~crc);
  view.setUint32(4, bytes.length);
  return new Uint8Array(view.buffer);
}

async function readData(ask, key) {
  const start = await ask(0x1d, 2, utf8.encode(key));
  if (start.sub !== 2 || start.payload.length !== 8) throw new Error("The bed declined this Wi-Fi read.");
  const size = new DataView(Uint8Array.from(start.payload).buffer).getUint32(4);
  if (size > 32768) throw new Error("Wi-Fi response too large.");
  const bytes = new Uint8Array(size);
  for (let offset = 0, i = 0; offset < size; i++) {
    const sub = 12 + i % 3;
    const f = await ask(0x1d, sub);
    if (f.sub !== sub || f.payload.length !== Math.min(15, size - offset)) {
      throw new Error("Incomplete Wi-Fi response. Scan again.");
    }
    bytes.set(f.payload, offset);
    offset += f.payload.length;
  }
  if (!header(bytes).every((b, i) => b === start.payload[i])) throw new Error("Wi-Fi checksum failed.");
  return bytes;
}

export async function supportsSetup(ask) {
  const f = await ask(0x1c, 0, utf8.encode("SWSI"));
  if (f.sub !== 0 && f.sub !== 14) return false;
  const bytes = f.sub === 14 ? await readData(ask, "SWSI") : Uint8Array.from(f.payload);
  try { return JSON.parse(text.decode(bytes).replace(/\0+$/, ""))?.version === 1; }
  catch { return false; }
}

export async function networks(ask) {
  const raw = text.decode(await readData(ask, "SWSC")).replace(/\0+$/, "").trim();
  if (!raw) return [];
  // Some firmware leaves a trailing comma before a closing brace.
  const rows = JSON.parse(raw.replace(/("(?:\\.|[^"\\])*")|,\s*}/g, (match, str) => str ?? "}"));
  if (!Array.isArray(rows)) throw new Error("Unexpected network list.");
  const seen = new Set(), result = [];
  for (const row of rows.sort((a, b) => b?.signal - a?.signal)) {
    if (typeof row?.ssid !== "string" || !row.ssid || seen.has(row.ssid)) continue;
    seen.add(row.ssid);
    result.push({ ssid: row.ssid, security: String(row.security ?? "") });
  }
  return result;
}

export async function sendWifi(ask, ssid, password, security) {
  if (typeof ssid !== "string" || !ssid || utf8.encode(ssid).length > 32 || /[\x00-\x1f]/.test(ssid)) {
    throw new Error("Enter a network name of 1–32 bytes.");
  }
  if (!["WPA2", "WPA3"].includes(security) || typeof password !== "string" ||
      !/^[ -~]{8,63}$/.test(password)) throw new Error("Use a WPA2 or WPA3 password of 8–63 printable ASCII characters.");
  if (!await supportsSetup(ask)) throw new Error("Use the Sleep Number app to connect this bed.");
  const bytes = utf8.encode(JSON.stringify({ ssid, password, security }));
  try {
    const start = await ask(0x1d, 1, [...utf8.encode("SWSS"), ...header(bytes)]);
    if (start.sub !== 1) throw new Error("The bed refused Wi-Fi setup.");
    // A short packet ends the transfer, including an empty one for exact multiples.
    for (let offset = 0, i = 0; offset <= bytes.length; offset += 15, i++) {
      const sub = 9 + i % 3;
      const f = await ask(0x1d, sub, bytes.subarray(offset, offset + 15));
      if (f.sub !== sub) throw new Error("Wi-Fi transfer interrupted. Check connection status.");
    }
  } finally { bytes.fill(0); }
}
