// Web Bluetooth transport (the Bluefy browser on iPhone, Chrome elsewhere).
import { SERVICE, NOTIFY, WRITE } from "./protocol.js";

export const supported = () => !!navigator.bluetooth?.requestDevice;

export function pickBed() {
  return navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
}

function within(ms, promise, what) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what} took too long.`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export async function openTransport(device) {
  let open = true, notify;
  const transport = {
    onData() {}, onClose() {},
    async write(bytes) {
      const send = write.writeValueWithoutResponse ?? write.writeValue;
      await within(3000, send.call(write, bytes), "Sending");
    },
    close() {
      if (!open) return;
      open = false;
      device.removeEventListener("gattserverdisconnected", gone);
      notify?.removeEventListener("characteristicvaluechanged", received);
      try { device.gatt.disconnect(); } catch { /* already gone */ }
    },
  };
  let write;
  const received = (e) => {
    const v = e.target.value;
    transport.onData(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  };
  const gone = () => { if (open) { transport.close(); transport.onClose(); } };
  device.addEventListener("gattserverdisconnected", gone);
  try {
    const gatt = await within(12000, device.gatt.connect(), "Connecting");
    const service = await within(8000, gatt.getPrimaryService(SERVICE), "Finding the bed's controls");
    write = await within(5000, service.getCharacteristic(WRITE), "Finding the bed's controls");
    notify = await within(5000, service.getCharacteristic(NOTIFY), "Finding the bed's controls");
    notify.addEventListener("characteristicvaluechanged", received);
    await within(5000, notify.startNotifications(), "Listening to the bed");
    if (!open) throw new Error("The bed disconnected.");
    return transport;
  } catch (e) {
    transport.close();
    throw e;
  }
}
