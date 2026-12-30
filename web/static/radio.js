import { key, link, request, sendClip, watchFamily } from "./api.js";
import { broadcastTitle, t, translate } from "./i18n.js";
import { createRadio, icon } from "./radio-view.js";
import { Engine } from "./engine.js";
import { fireworks } from "./fireworks.js";
import { Player } from "./player.js";
import { ListeningHistory } from "./history.js";
import { record } from "./recorder.js";
import { bindKnob } from "./controls.js";
import { broadcastPhase, clockOffset, jump, nearestStation, signalStrength, snap } from "./tuner.js";

const view = createRadio();
const { root, find } = view;
const action = document.querySelector("#action");
const notice = document.querySelector("#notice");
const demoActions = document.querySelector("#demoActions");
const hear = document.querySelector("#hear");
const second = document.querySelector("#second");
const history = new ListeningHistory();
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const power = find("#power");
let family, engine, player, station;
let freq = 98, level = 75, strength = 0, offset = 0;
let on = false, warm = false, live = false, interrupted = false;
let countdown = 0, hushed = false, airing = false, closing = false, lastItem, lastCue;
let startTimer, frame, pendingClock, lastPulse = 0;
let demoKey, scheduling = false, lock, requestingLock = false;
let problem = "", status = "", feedback = "", state = "", stopRecording, draft;
const now = () => Date.now() + offset;
const celebrate = fireworks(root, now);
const busy = () => ["recording", "loading", "sending"].includes(state);
const stations = () => family?.stations || [];

function render() {
  const show = family?.broadcast;
  const title = show && broadcastTitle(show.title, !countdown);
  const headline = countdown ? String(countdown) : closing || (live && !station) ? title : "";
  document.body.classList.toggle("countdown", !!countdown);
  root.classList.toggle("live", live);
  root.classList.toggle("closing", closing);
  if (warm && station && player.sounding && (!player.show || lastItem === player.sounding)
      && !busy() && !interrupted && level && history.remember(player.sounding)) {
    view.stations(stations(), history);
  }
  const instruction = !family ? t(problem === "wrongKey" ? "badLink" : "loading") : !on ? t("family", { name: family.name })
    : !stations().length ? t("silent") : t("hint");
  view.identify(on && station, on && station ? (status ? t(status) : "") : instruction,
    headline, countdown ? title : headline ? "" : undefined);
  const mode = state || (problem === "wrongKey" ? "badLink" : !on ? countdown ? "almost" : "on"
    : interrupted ? "resume" : station ? "speak" : "reply");
  const symbol = { on: "power", almost: "power", resume: "power", recording: "stop", sent: "done" }[mode] || "mic";
  const label = t(mode, { name: station?.name });
  if (action.textContent !== label) {
    action.innerHTML = icon(symbol);
    const text = document.createElement("span");
    text.textContent = label;
    action.append(text);
  }
  action.classList.toggle("recording", mode === "recording");
  action.classList.toggle("almost", mode === "almost");
  action.disabled = !family || ["loading", "sending", "sent"].includes(state);
  demoActions.hidden = !demoKey;
  // Keep the cabinet in place when the demo controls disappear at zero.
  demoActions.style.visibility = airing ? "hidden" : "";
  hear.disabled = busy() || scheduling;
  power.disabled = busy() || !!draft || !family;
  power.setAttribute("aria-pressed", on);
  for (const id of ["#prev", "#next"]) find(id).disabled = live || closing || busy() || !stations().length;
  view.tune.setAttribute("aria-disabled", live || closing || busy() || !family);
  const audioIssue = ["badAudio", "connection", "loading"].includes(status) ? status
    : station && !station.messages.length && !live ? "empty" : "";
  const message = feedback || problem || (on && audioIssue);
  const idle = !state && !countdown && !live && !closing && (!station || status !== "playing");
  const fresh = idle && stations().find(s => history.hasNew(s));
  let line = message ? t(message, { name: t("radio") }) : fresh ? t("fresh", { name: fresh.name }) : "";
  if (live) line = t("listening") + (line && message !== "loading" ? " " + line : "");
  if (notice.textContent !== line) notice.textContent = line;
}

function tune(value) {
  if (live || closing) return;
  const near = nearestStation(value, stations());
  const old = station;
  freq = snap(value, near);
  strength = signalStrength(freq, near);
  station = freq === near?.freq ? near : null;
  view.dial(freq, strength);
  if (warm && !player.show && !hushed) {
    if (station && old?.id !== station.id) {
      engine.click();
      // A listener may have approached very slowly. Start the newest message in full.
      if (player.station?.id === station.id) player.reset();
    }
    engine.signal(strength);
    player.listen(strength > 0 ? near : null);
  }
  render();
}

function tick(force = false) {
  const show = family?.broadcast;
  const phase = broadcastPhase(show, now());
  updateBroadcast(show, phase, force);
  if (warm) {
    engine.bells(show, now);
    celebrate(phase.celebration, reduced.matches);
  }
}

function updateBroadcast(show, { countdown: count, moment, cue, closing: greeting }, force) {
  const item = moment?.item?.message_id;
  const changed = count !== countdown;
  if (!force && !changed && airing === !!moment && closing === (warm && greeting)
      && lastItem === item && lastCue === cue?.message_id) return;
  countdown = count;
  airing = !!moment;
  if (changed && count && count <= 10) {
    if (on) engine.click(2);
    if (!reduced.matches) {
      root.classList.add("beat");
      setTimeout(() => root.classList.remove("beat"), 600);
    }
  }
  if (warm && count && show.items[0] && (count % 10 === 0 || force)) player.preload(show.items[0].message_id);
  const wasClosing = closing || hushed;
  // The last ten seconds fall silent so only the ticks lead into the first voice.
  hushed = warm && count > 0 && count <= 10 && !cue;
  live = warm && airing;
  closing = warm && greeting;
  lastItem = item;
  lastCue = cue?.message_id;
  if (warm && cue) {
    const next = stations().find(s => s.id === cue.station_id);
    station = item ? next : null;
    if (live && next) view.dial(next.freq, 1);
    engine.signal(1);
    player.broadcast(show, cue, force);
  } else if (hushed) {
    player.reset();
    engine.signal(0, false);
  } else if (closing) {
    station = null;
    player.reset();
    engine.signal(0, false);
  } else if (warm && (player.show || wasClosing)) {
    player.reset();
    tune(freq);
  }
  render();
}

async function measure() {
  if (pendingClock) return;
  pendingClock = true;
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = Date.now();
    try {
      const { value } = await request("time", "GET", undefined, { timeout: 3200 });
      samples.push({ start, end: Date.now(), now_ms: value.now_ms });
    } catch { /* Keep the last good estimate when offline. */ }
  }
  pendingClock = false;
  if (samples.length) {
    const estimate = clockOffset(samples);
    const changed = Math.abs(estimate - offset) > 80;
    offset = estimate;
    tick(changed);
  }
}

function breathe(time = 0) {
  cancelAnimationFrame(frame);
  if (reduced.matches || !warm || document.hidden) {
    root.style.setProperty("--pulse", "0");
    return;
  }
  if (time - lastPulse >= 33) {
    lastPulse = time;
    const value = engine.level().toFixed(2);
    if (root.style.getPropertyValue("--pulse") !== value) root.style.setProperty("--pulse", value);
  }
  frame = requestAnimationFrame(breathe);
}

function soundState() {
  interrupted = on && engine.context.state !== "running";
  render();
}

async function keepAwake() {
  if (!navigator.wakeLock || document.hidden || requestingLock || (lock && !lock.released)) return;
  requestingLock = true;
  try {
    lock = await navigator.wakeLock.request("screen");
    if (!on || document.hidden) await lock.release();
  } catch { /* The device may decline in power saving mode. */ }
  finally { requestingLock = false; }
}

function activate() {
  if (!family || busy()) return false;
  if (on && !interrupted) return true;
  try {
    if (!engine) {
      engine = new Engine();
      player = new Player(engine, now, value => { status = value; render(); });
      engine.context.onstatechange = soundState;
    }
    engine.unlock().then(() => { soundState(); if (live) tick(true); }).catch(soundState);
    engine.volume(level);
  } catch {
    feedback = "again";
    render();
    return false;
  }
  if (on) return true;
  on = true;
  keepAwake();
  feedback = "";
  engine.click();
  root.classList.add("warming", "lit");
  startTimer = setTimeout(() => {
    warm = true;
    root.classList.remove("warming");
    station = null;
    tick(true);
    if (!live && !closing) tune(freq);
    breathe();
    soundState();
  }, 920);
  render();
  return true;
}

function turnOff() {
  clearTimeout(startTimer);
  on = warm = interrupted = live = closing = false;
  lock?.release().catch(() => {});
  lock = null;
  feedback = state = "";
  engine.signal(0, false);
  engine.bells(null, now);
  celebrate(null);
  engine.click();
  player.reset();
  root.classList.remove("lit", "warming");
  breathe();
  tune(freq);
}

function recordFailed(message) {
  feedback = message;
  state = "";
  engine.volume(level);
  render();
}

async function beginReply() {
  feedback = "";
  state = "loading";
  engine.volume(0);
  render();
  try {
    stopRecording = await record(clip => { draft = clip; send(); }, recordFailed);
    state = "recording";
    render();
  } catch (e) { recordFailed(e.message); }
}

function confirmSent() {
  const speech = window.speechSynthesis;
  const voice = speech?.getVoices().find(v => v.localService && v.lang.startsWith(document.documentElement.lang));
  if (!voice) { engine.click(); return; }
  const words = new SpeechSynthesisUtterance(t("sent"));
  words.voice = voice;
  words.lang = voice.lang;
  words.volume = level / 100;
  speech.speak(words);
}

async function send() {
  state = "sending";
  feedback = "";
  render();
  try {
    await sendClip("replies", draft);
  } catch (e) {
    if (["connection", "wait", "full"].includes(e.message)) {
      state = "retry";
      feedback = e.message;
      engine.volume(level);
      render();
    } else {
      draft = null;
      recordFailed(e.message);
    }
    return;
  }
  draft = null;
  state = "sent";
  engine.volume(level);
  render();
  setTimeout(() => { if (state === "sent") { state = ""; render(); } }, 2400);
  confirmSent();
}

action.onclick = () => {
  if (state === "recording") {
    state = "sending";
    render();
    stopRecording();
  } else if (draft) send();
  else if (!on || interrupted) activate();
  else beginReply();
};
power.onclick = () => on ? turnOff() : activate();
hear.onclick = async () => {
  if (!demoKey || airing || !activate()) return;
  scheduling = true;
  feedback = "";
  render();
  try {
    const data = { title: t("newYear"), starts_at_ms: Math.round(now() + 12000) };
    const { value } = await request("broadcast", "PUT", data, { secret: demoKey });
    if (family) {
      family.broadcast = value;
      tick(true);
    }
  } catch (e) { feedback = e.message === "wrongKey" ? "again" : e.message; }
  finally { scheduling = false; render(); }
};
document.querySelector("#copy").onclick = async event => {
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText(second.href);
    button.textContent = t("copied");
    setTimeout(() => { button.textContent = t("copyRadio"); }, 2200);
  } catch { window.prompt(t("manualCopy"), second.href); }
};
function changeStation(direction) {
  if (!live && !closing && activate()) tune(jump(freq, stations(), direction));
}
find("#prev").onclick = () => changeStation(-1);
find("#next").onclick = () => changeStation(1);
bindKnob(view.tune, { get: () => freq, set: tune, page: changeStation, activate: () => !live && !closing && activate() });
bindKnob(view.volume, { get: () => level, set: value => {
  level = Math.round(value);
  view.sound(level);
  engine.volume(level);
  render();
}, activate });
root.addEventListener("click", e => {
  if (!on && !e.target.closest('button,[role="slider"]')) activate();
});
reduced.addEventListener("change", breathe);

function wake() {
  if (document.hidden) return;
  measure();
  if (!on) return;
  keepAwake();
  if (engine.context.state !== "running") engine.context.resume().then(soundState, soundState);
  tick(true);
  breathe();
}
document.addEventListener("visibilitychange", () => document.hidden ? breathe() : wake());
window.addEventListener("pageshow", wake);
window.addEventListener("pagehide", () => { if (state === "recording") stopRecording(); });

function receive(data) {
  const first = !family;
  const prior = family?.broadcast;
  family = data;
  family.stations.sort((a,b) => a.freq - b.freq);
  view.stations(stations(), history);
  if (first) {
    const middle = nearestStation(98, stations());
    if (middle) freq = middle.freq + (middle.freq < 89 ? .95 : -.95);
    const demo = document.querySelector("#demoStudio");
    try {
      demoKey = data.demo && sessionStorage.getItem("demo:" + key());
      if (demoKey) {
        demo.href = link("studio", demoKey);
        demo.hidden = false;
        second.href = link("radio", key());
      }
    } catch { /* Storage may be disabled. */ }
  }
  if (!live) tune(freq);
  tick(JSON.stringify(prior) !== JSON.stringify(data.broadcast));
  render();
}

translate(render);
if (key()) {
  watchFamily("radio", receive, message => {
    problem = message;
    if (problem === "wrongKey") {
      if (state === "recording") stopRecording();
      if (on) turnOff();
      family = null;
      station = null;
      demoKey = null;
      tick(true);
      view.stations([]);
      document.querySelector("#demoStudio").hidden = true;
    }
    render();
  });
  measure();
  setInterval(measure, 120000);
  setInterval(tick, 100);
} else {
  problem = "wrongKey";
  render();
}
