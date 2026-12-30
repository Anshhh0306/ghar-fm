import { key, link, request, sendClip, watchFamily } from "./api.js";
import { t, translate } from "./i18n.js";
import { createRadio, icon } from "./radio-view.js";
import { Engine } from "./engine.js";
import { Player } from "./player.js";
import { record } from "./recorder.js";
import { bindKnob } from "./controls.js";
import { broadcastPosition, clockOffset, jump, nearestStation, signalStrength, snap } from "./tuner.js";

const view = createRadio();
const { root, find } = view;
const action = document.querySelector("#action");
const notice = document.querySelector("#notice");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const power = find("#power");
let family, engine, player, station;
let freq = 98, level = 75, strength = 0, offset = 0;
let on = false, warm = false, live = false, interrupted = false;
let countdown = 0, lastItem, startTimer, frame, pendingClock, lastPulse = 0;
let problem = "", status = "", feedback = "", state = "", stopRecording, draft;
const now = () => Date.now() + offset;
const busy = () => ["recording", "loading", "sending"].includes(state);
const stations = () => family?.stations || [];

function render() {
  const show = family?.broadcast;
  const title = live ? t("live", { name: show?.title })
    : countdown ? t("inSeconds", { seconds: countdown, name: show?.title }) : "";
  const instruction = !family ? t(problem === "wrongKey" ? "badLink" : "loading") : !on ? t("family", { name: family.name })
    : !stations().length ? t("silent") : t("hint");
  view.identify(on && station, on && station ? (status ? t(status) : "") : instruction, title);
  const mode = state || (problem === "wrongKey" ? "badLink" : !on ? "on" : interrupted ? "resume" : station ? "speak" : "reply");
  const symbol = { on: "power", resume: "power", recording: "stop", sent: "done" }[mode] || "mic";
  const label = t(mode, { name: station?.name });
  if (action.textContent !== label) {
    action.innerHTML = icon(symbol);
    const text = document.createElement("span");
    text.textContent = label;
    action.append(text);
  }
  action.classList.toggle("recording", mode === "recording");
  action.disabled = !family || ["loading", "sending", "sent"].includes(state);
  power.disabled = busy() || !!draft || !family;
  power.setAttribute("aria-pressed", on);
  for (const id of ["#prev", "#next"]) find(id).disabled = live || busy() || !stations().length;
  view.tune.setAttribute("aria-disabled", live || busy() || !family);
  const audioIssue = ["badAudio", "connection", "loading"].includes(status) ? status
    : station && !station.messages.length && !live ? "empty" : "";
  const message = feedback || problem || (state === "sent" ? state : on && audioIssue);
  const line = message ? t(message, { name: t("radio") }) : "";
  if (notice.textContent !== line) notice.textContent = line;
}

function tune(value) {
  if (live) return;
  const near = nearestStation(value, stations());
  const old = station;
  freq = snap(value, near);
  strength = signalStrength(freq, near);
  station = freq === near?.freq ? near : null;
  view.dial(freq, strength);
  if (warm) {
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
  const time = now();
  const moment = broadcastPosition(show, time);
  const seconds = Math.ceil((show?.starts_at_ms - time) / 1000);
  const count = seconds > 0 && seconds <= 60 ? seconds : 0;
  if (count !== countdown || force) {
    countdown = count;
    if (warm && count && show.items[0] && (count % 10 === 0 || force)) player.preload(show.items[0].message_id);
    render();
  }
  if (!warm || !moment) {
    if (live) {
      live = false;
      lastItem = null;
      player.reset();
      tune(freq);
    }
    return;
  }
  if (live && !force && lastItem === moment.item?.message_id) return;
  if (!live && time - show.starts_at_ms < 1500 && !reduced.matches) {
    root.classList.add("fireworks");
    setTimeout(() => root.classList.remove("fireworks"), 2800);
  }
  live = true;
  lastItem = moment.item?.message_id;
  if (moment.item) {
    station = stations().find(s => s.id === moment.item.station_id);
    if (station) view.dial(station.freq, 1);
  }
  engine.signal(1);
  player.broadcast(show, moment.item, force);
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
  feedback = "";
  engine.click();
  root.classList.add("warming", "lit");
  startTimer = setTimeout(() => {
    warm = true;
    root.classList.remove("warming");
    station = null;
    tick(true);
    if (!live) tune(freq);
    breathe();
    soundState();
  }, 920);
  render();
  return true;
}

function turnOff() {
  clearTimeout(startTimer);
  on = warm = interrupted = live = false;
  feedback = state = "";
  engine.signal(0, false);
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
function changeStation(direction) {
  if (!live && activate()) tune(jump(freq, stations(), direction));
}
find("#prev").onclick = () => changeStation(-1);
find("#next").onclick = () => changeStation(1);
bindKnob(view.tune, { get: () => freq, set: tune, page: changeStation, activate: () => !live && activate() });
bindKnob(view.volume, { get: () => level, set: value => {
  level = Math.round(value);
  view.sound(level);
  engine.volume(level);
}, activate });
root.addEventListener("click", e => {
  if (!on && !e.target.closest('button,[role="slider"]')) activate();
});
reduced.addEventListener("change", breathe);

function wake() {
  if (document.hidden) return;
  measure();
  if (!on) return;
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
  view.stations(stations());
  if (first) {
    const middle = nearestStation(98, stations());
    if (middle) freq = middle.freq + (middle.freq < 89 ? .95 : -.95);
    const demo = document.querySelector("#demoStudio");
    try {
      const secret = data.demo && sessionStorage.getItem("demo:" + key());
      if (secret) { demo.href = link("studio", secret); demo.hidden = false; }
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
