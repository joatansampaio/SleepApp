import { Bed, Cancelled, FIRMEST } from "./bed.js";
import { SimBed } from "./sim.js";
import { openTransport, pickBed, supported } from "./ble.js";

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private browsing */ } },
};

let bed = null, device = null, demo = false, linking = false, held = null;
let side = ["left", "both", "right"].includes(store.get("side")) ? store.get("side") : "both";
const draft = {}, draftTimer = {};           // firmness being tapped in, before it is sent
const sides = () => (side === "both" ? ["right", "left"] : [side]);

// ---- messages -----------------------------------------------------------

let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").dataset.on = "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => delete $("#toast").dataset.on, 4500);
}
function alarm(text) {
  $("#alarm").hidden = !text;
  $("#alarm p").textContent = text ?? "";
}
$("#alarm button").onclick = () => alarm(null);
const report = (e) => { if (!(e instanceof Cancelled)) toast(e.message || "Something went wrong."); };
const status = (text, on) => { $("#status").textContent = text; $("#status").toggleAttribute("data-on", !!on); };

// ---- connection ---------------------------------------------------------

function clientId() {
  const saved = store.get("client");
  if (/^[0-9a-f]{16}$/.test(saved ?? "")) return saved.match(/../g).map((x) => parseInt(x, 16));
  const id = crypto.getRandomValues(new Uint8Array(8));
  id[0] |= 1;
  store.set("client", [...id].map((b) => b.toString(16).padStart(2, "0")).join(""));
  return [...id];
}

async function attach(transport, { stopFirst = false } = {}) {
  const b = new Bed(transport);
  try {
    await b.open(clientId());
    if (stopFirst) await b.stopAll();
    await b.load();
  } catch (e) { b.close(); throw e; }
  if (!b.connected) throw new Error("The bed disconnected.");
  $("#wifi-next").hidden = true;
  bed = b;
  b.addEventListener("change", render);
  b.addEventListener("closed", (e) => { if (bed === b) lost(e.detail.interrupted); });
  document.body.dataset.view = "controls";
  status(demo ? "Demo bed" : "Connected", true);
  render();
}

function showStart() {
  bed = null;
  document.body.dataset.view = "start";
  $("#another").hidden = !device;
  status("Not connected");
  render();
}

async function connect(choose) {
  if (linking) return;
  linking = true; demo = false;
  $("#connect").disabled = true;
  alarm(null);
  try {
    if (choose || !device) {
      status("Looking for your bed");
      device = await pickBed();
    }
    for (let n = 1; ; n++) {
      status(n === 1 ? "Connecting" : `Connecting, try ${n}`);
      try { await attach(await openTransport(device)); break; }
      catch (e) { if (n === 4) throw e; await sleep(800); }
    }
  } catch (e) {
    showStart();
    if (e.name === "NotFoundError" || e.name === "AbortError") {
      toast("No bed chosen. If it wasn't listed, close SleepIQ, check Bluetooth is on, and move closer.");
    } else {
      toast("Couldn't connect. Close SleepIQ, move closer to the bed and try again.");
      console.error(e);
    }
  } finally { linking = false; $("#connect").disabled = false; }
}

async function lost(interrupted) {
  bed = null; held = null;
  clearDrafts();
  render();
  if (demo || linking) return showStart();
  linking = true;
  if (interrupted) alarm("Connection lost while the bed was moving. Trying to reconnect and stop it. If it is still moving, use its remote.");
  for (const wait of [300, 1000, 2000, 3000, 5000]) {
    status("Reconnecting");
    await sleep(wait);
    try {
      await attach(await openTransport(device), { stopFirst: interrupted });
      linking = false;
      if (interrupted) { alarm(null); toast("Reconnected. The bed is stopped."); }
      return;
    } catch (e) { console.warn(e); }
  }
  linking = false;
  if (interrupted) alarm("Couldn't reconnect to confirm the bed stopped. Check the bed, and use its remote if it is moving.");
  else toast("The bed disconnected.");
  showStart();
}

$("#connect").onclick = () => connect(false);
$("#another").onclick = () => connect(true);
$("#demo").onclick = async () => {
  if (linking) return;
  demo = true; alarm(null);
  try { await attach(new SimBed()); } catch (e) { showStart(); report(e); }
};
$("#disconnect").onclick = disconnect;
async function disconnect() {
  const b = bed;
  if (!b) return;
  if (b.motion) { try { await b.stopAll(); } catch (e) { alarm(e.message); return; } }
  bed = null;                                 // so closing is not treated as a lost connection
  clearDrafts(); b.close(); showStart();
}
$("#copy").onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); toast("Address copied. Paste it into Bluefy."); }
  catch { toast(location.href); }
};

// ---- Bed Wi-Fi ----------------------------------------------------------
const wifi = $("#wifi-panel"), form = $("#wifi-form"), password = $("#wifi-password");
let wifiOwner = null;
function closeWifi() {
  wifiOwner?.cancelWifi();
  wifiOwner = null;
  wifi.hidden = form.hidden = $("#wifi-legacy").hidden = true;
  $("#wifi-open").textContent = "Set up Wi-Fi";
  $("#wifi-open").setAttribute("aria-expanded", "false");
  form.reset();
  $("#wifi-list").replaceChildren();
  for (const id of ["wifi-count", "wifi-message", "wifi-result"]) $("#" + id).textContent = "";
}

$("#wifi-open").onclick = async () => {
  if (!wifi.hidden) { closeWifi(); render(); return; }
  if (!bed || bed.busy) return;
  const b = wifiOwner = bed;
  wifi.hidden = false;
  $("#wifi-open").textContent = "Close setup";
  $("#wifi-open").setAttribute("aria-expanded", "true");
  $("#wifi-message").textContent = "Checking this pump…";
  try {
    const direct = await b.wifiSupported();
    if (wifiOwner !== b) return;
    $("#wifi-message").textContent = direct ? "Choose a network or enter its name." : "";
    $("#wifi-legacy").hidden = direct;
    form.hidden = !direct;
    password.disabled = $("#wifi-secret").hidden = demo;
    $("#wifi-note").textContent = demo ? "Demo only. A sample password is supplied." :
      "Experimental. SleepApp sends the password over Bluetooth without saving it. Link encryption cannot be verified. Use a guest network and confirm you chose your own bed.";
  } catch {
    if (wifiOwner === b) $("#wifi-message").textContent = "Could not check compatibility. Close setup and retry.";
  }
};

$("#wifi-release").onclick = async () => {
  if (!bed || bed.busy || bed.wifiBusy) return;
  await disconnect();
  if (!bed) {
    $("#wifi-next").hidden = false;
    $("#wifi-next").scrollIntoView({ block: "center" });
  }
};
$("#wifi-scan").onclick = async () => {
  const b = wifiOwner;
  if (!b || b.busy || b.wifiBusy) return;
  const list = $("#wifi-list"), count = $("#wifi-count");
  list.replaceChildren();
  count.textContent = "Scanning from the bed. This may take a minute…";
  try {
    const rows = await b.scanWifi();
    if (wifiOwner !== b) return;
    count.textContent = rows.length ? "Networks seen by the bed" : "No networks yet. Scan again in a few seconds.";
    for (const { ssid, security } of rows) {
      const item = document.createElement("li");
      const choose = !form.hidden && ["WPA2", "WPA3"].includes(security);
      const label = document.createElement(choose ? "button" : "span");
      label.textContent = ssid + (security ? " · " + security : "");
      if (choose) label.onclick = () => {
        $("#wifi-name").value = ssid;
        $("#wifi-security").value = security;
        password.value = "";
        (demo ? $("#wifi-name") : password).focus();
      };
      item.append(label);
      list.append(item);
    }
  } catch {
    if (wifiOwner === b) count.textContent = "Scan interrupted or unavailable. Move closer and try again.";
  }
};

form.onsubmit = async event => {
  event.preventDefault();
  const b = wifiOwner;
  if (!b || b.busy || b.wifiBusy || form.hidden) return;
  if (!demo && !confirm("Send Wi-Fi settings to this bed? This may replace its saved network and connect it to Sleep Number.")) {
    password.value = "";
    return;
  }
  const result = $("#wifi-result");
  result.textContent = "Sending settings…";
  try {
    const transfer = b.connectWifi($("#wifi-name").value, demo ? "demo-only" : password.value, $("#wifi-security").value);
    password.value = "";
    await transfer;
    if (wifiOwner === b) result.textContent = "Settings sent. Check Bed Wi-Fi above for the current connection.";
  } catch (e) {
    if (wifiOwner === b) result.textContent = e instanceof Cancelled ? "Transfer interrupted." : e.message;
  }
};

// ---- movement -----------------------------------------------------------

/** Ask once per visit, and never for the demo bed. */
let cleared = false;
function bedIsClear() {
  if (demo || cleared) return true;
  if (!$("#safety").open) $("#safety").showModal();
  return false;
}
$("#clear").onclick = () => { cleared = true; $("#safety").close(); toast("Ready. Press again to move the bed."); };
$("#not-now").onclick = () => $("#safety").close();

function press(button, key) {
  if (held || !bed || !bedIsClear()) return;
  held = { button, key, sides: sides(), bed };
  button.dataset.held = "";
  bed.hold(held.sides, button.dataset.axis, !!button.dataset.up).catch(report);
}
function release(key) {
  if (!held || (key !== undefined && held.key !== key)) return;
  const h = held;
  held = null;
  delete h.button.dataset.held;
  if (h.bed.connected) h.bed.stopBase(h.sides).catch(stopFailed);
}
function stopFailed(e) { if (!(e instanceof Cancelled)) alarm(e.message); }

for (const b of $$(".holds button")) {
  b.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
  b.addEventListener("contextmenu", (e) => e.preventDefault());
  b.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    try { b.setPointerCapture(e.pointerId); } catch { /* pointer already up */ }
    press(b, e.pointerId);
  });
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(t, (e) => release(e.pointerId));
  b.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (!e.repeat) press(b, "key");
  });
  b.addEventListener("keyup", () => release("key"));
  b.addEventListener("blur", () => release("key"));
}
addEventListener("blur", () => release());
addEventListener("pagehide", () => release());

for (const b of $$("[data-preset]")) {
  b.onclick = () => { if (bed && !held && bedIsClear()) bed.preset(sides(), b.dataset.preset).catch(report); };
}
for (const r of $$("[name=side]")) {
  r.checked = r.value === side;
  r.onchange = () => { side = r.value; store.set("side", side); render(); };
}

function stopEverything() {
  clearDrafts();
  if (held) { delete held.button.dataset.held; held = null; }
  bed?.stopAll().then(() => toast("Stopped."), stopFailed);
}
// Act on touch, not on lift. `click` covers keyboards and VoiceOver.
let stoppedAt = 0;
$("#stop").addEventListener("pointerdown", () => { stoppedAt = Date.now(); stopEverything(); });
$("#stop").addEventListener("click", () => { if (Date.now() - stoppedAt > 1500) stopEverything(); });

// ---- firmness and light -------------------------------------------------

function clearDrafts() {
  for (const s of ["left", "right"]) { clearTimeout(draftTimer[s]); delete draft[s]; }
}
for (const panel of $$(".firm > div")) {
  const s = panel.dataset.side;
  for (const b of panel.querySelectorAll("[data-step]")) {
    b.onclick = () => {
      if (!bed?.state.pump) return;
      const now = draft[s] ?? bed.firmness[s] ?? bed.state.pump[s];
      draft[s] = Math.min(FIRMEST, Math.max(5, Math.round(now / 5) * 5 + Number(b.dataset.step)));
      clearTimeout(draftTimer[s]);
      // Wait for the tapping to finish so the pump makes one change.
      draftTimer[s] = setTimeout(() => {
        const value = draft[s];
        delete draft[s];
        if (bed) bed.setFirmness(s, value).catch(report);
      }, 900);
      render();
    };
  }
}
let lightBusy = false;
$("#light").onclick = async () => {
  if (!bed || lightBusy) return;
  lightBusy = true; render();
  try { await bed.setLight(!bed.state.light); } catch (e) { report(e); }
  lightBusy = false; render();
};

// ---- drawing ------------------------------------------------------------

const names = { flat: "Flat", zerog: "Zero G", snore: "Snore", favorite: "Favorite" };
const who = (list) => (list.length === 2 ? "both sides" : `${list[0]} side`);

function activity() {
  const m = bed?.motion;
  if (m?.kind === "preset") return `Moving ${who(m.sides)} to ${names[m.preset]}`;
  if (m) return `${m.up ? "Raising" : "Lowering"} ${m.axis}, ${who(m.sides)}`;
  const b = bed?.state.base;
  if (!b) return "";
  if (b.needsHoming) return "Position lost. Tap Flat to reset it.";
  if (b.moving) return "Moving";
  const one = (s) => `head ${b[s].head.pos}, foot ${b[s].foot.pos}`;
  if (side !== "both") return `Head ${b[side].head.pos}, foot ${b[side].foot.pos}`;
  return one("left") === one("right") ? `Both: ${one("left")}` : `Left: ${one("left")}   Right: ${one("right")}`;
}

function render() {
  const s = bed?.state;
  $("#base").hidden = !s?.features?.base;
  $("#foot").hidden = !s?.features?.foot;
  if (wifiOwner && wifiOwner !== bed) closeWifi();
  $("#wifi").hidden = !s?.features?.auto;
  $("#wifi-open").disabled = wifi.hidden && (!bed || bed.busy);
  for (const el of $$("#wifi-scan, #wifi-release, #wifi-form button, #wifi-name, #wifi-security")) {
    el.disabled = !bed || bed.busy || bed.wifiBusy;
  }
  $("#air").hidden = !s?.features?.auto;
  const n = s?.network;
  $("#air-network").textContent = bed?.airOnline ? "Connected to Sleep Number" :
    !n ? "Connection status unavailable" :
    n.wifi === 3 ? "Searching for Wi-Fi" :
    n.wifi === 4 ? "Wi-Fi password rejected" :
    n.wifi === 7 ? "Wi-Fi network not found" :
    ![1, 2, 6].includes(n.wifi) ? "Wi-Fi connection unconfirmed" :
    n.internet !== 1 ? "Network connected · Internet unavailable" :
    "Internet connected · Sleep Number unavailable";
  $("#air-warning").hidden = !!bed?.airOnline;
  for (const row of $$("[data-air]")) {
    const side = row.dataset.air, on = s?.auto?.[side];
    row.querySelector("span").textContent = on == null ? "Unknown" : on ? "On" : "Off";
    row.toggleAttribute("data-on", !!on);
  }
  $("#light-row").hidden = !s?.features?.light;
  $("#lamp").toggleAttribute("data-on", !!s?.light);
  $("#light").setAttribute("aria-checked", String(!!s?.light));
  $("#light").disabled = lightBusy || !bed;
  $("#activity").textContent = activity();
  $("#near").toggleAttribute("data-on", !bed || side !== "left");
  $("#far").toggleAttribute("data-on", !bed || side !== "right");
  for (const b of $$(".holds button, .presets button, .firm [data-step]")) b.disabled = !bed;
  for (const b of $$("[data-preset]")) {
    b.toggleAttribute("data-on", !!s?.base && sides().every((x) => s.base[x].preset === b.dataset.preset));
  }
  for (const panel of $$(".firm > div")) {
    const x = panel.dataset.side, setting = bed?.firmness[x];
    const value = draft[x] ?? setting ?? s?.pump?.[x];
    panel.querySelector("output").textContent = value ?? "–";
    panel.toggleAttribute("data-busy", setting !== undefined || draft[x] !== undefined);
    panel.querySelector(".hint").textContent = setting !== undefined ? "Adjusting" : "";
  }
  if (!frame) frame = requestAnimationFrame(draw);
}

// The picture eases toward the last reported position.
const shown = { left: { head: 0, foot: 0 }, right: { head: 0, foot: 0 } };
const still = matchMedia("(prefers-reduced-motion: reduce)");
let frame = 0;
function draw() {
  frame = 0;
  let busy = false;
  for (const [id, s] of [["#near", "right"], ["#far", "left"]]) {
    for (const axis of ["head", "foot"]) {
      const goal = bed?.state.base?.[s][axis].pos ?? 0, gap = goal - shown[s][axis];
      if (still.matches || Math.abs(gap) < .2) shown[s][axis] = goal;
      else { shown[s][axis] += gap * .09; busy = true; }
    }
    const a = shown[s].head * Math.PI / 300, t = shown[s].foot * Math.PI / 500;
    const at = (x, y, len, ang) => [x + len * Math.cos(ang), y - len * Math.sin(ang)];
    const hip = [158, 126], seat = [182, 126];
    const top = at(...hip, 104, Math.PI - a), knee = at(...seat, 58, t), toe = at(...knee, 70, -t * .45);
    const p = (list) => "M" + list.map((q) => q.map((n) => n.toFixed(1)).join(" ")).join("L");
    $(`${id} .mattress`).setAttribute("d", p([top, hip, seat, knee, toe]));
    const lift = [-Math.sin(a) * -15, -Math.cos(a) * 15];
    const pillow = [6, 34].map((d) => { const q = at(...top, d, -a); return [q[0] + lift[0], q[1] + lift[1]]; });
    $(`${id} .pillow`).setAttribute("d", p(pillow));
  }
  if (busy) frame = requestAnimationFrame(draw);
}

// ---- keeping up to date -------------------------------------------------

setInterval(() => { if (bed && !bed.busy && !bed.wifiBusy && !document.hidden) bed.refresh().catch(() => {}); }, 5000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { release(); password.value = ""; }
  else if (bed && !bed.busy) bed.refresh().catch(() => {});
});

$("#needs-browser").hidden = supported();
$("#can-connect").hidden = !supported();
render();
