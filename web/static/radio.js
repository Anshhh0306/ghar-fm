import { forget, isDemo, key, link, measureClock, recall, request, sendClip, watchFamily } from "./api.js";
import { broadcastTitle, cover, isNewYear, local, t, translate } from "./i18n.js";
import { createRadio, icon } from "./radio-view.js";
import { Engine } from "./engine.js";
import { fireworks } from "./fireworks.js";
import { Player } from "./player.js";
import { ListeningHistory } from "./history.js";
import { record } from "./recorder.js";
import { drawCode, voiceDialog } from "./demo.js";
import { bindKnob, neighbour, volumeStep } from "./controls.js";
import { photoLoader, wallpaperName } from "./wallpaper.js";
import { replyBox, speaker } from "./replies.js";
import { guide } from "./guide.js";
import { broadcastPhase, nearestStation, signalStrength, snap } from "./tuner.js";

const view = createRadio();
const { root, find } = view;
const wall = document.querySelector("#wall");
const showPhoto = photoLoader(wall.querySelector("img"));
const action = document.querySelector("#action");
const notice = document.querySelector("#notice");
const demoActions = document.querySelector("#demoActions");
const studioLink = document.querySelector("#demoStudio");
const more = document.querySelector("#more");
const demoNote = document.querySelector("#demo");
const demoAgain = document.querySelector("#demoAgain");
const addVoice = document.querySelector("#addVoice");
const dialFull = document.querySelector("#dialFull");
const hear = document.querySelector("#hear");
const phone = document.querySelector("#phone");
const phoneDialog = document.querySelector("#phoneDialog");
const hearTogether = document.querySelector("#hearTogether");
const desktop = matchMedia("(min-width: 800px)");
const second = document.querySelector("#second");
const history = new ListeningHistory();
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const power = find("#power");
let family, engine, player, station;
let freq = 98, level = 70, offset = 0;
let on = false, warm = false, live = false, interrupted = false;
let countdown = 0, hushed = false, airing = false, closing = false, lastItem, lastCue;
let startTimer, pendingClock;
// The show this radio started, and the one it walked out of, by start time.
let started, left;
let studioKey, scheduling = false, lock, requestingLock = false;
let adding = false, highlight = false, pendingStation;
let over = false, problem = "", status = "", feedback = "", state = "", stopRecording, draft;
const now = () => Date.now() + offset;
const celebrate = fireworks(root, now);
const busy = () => ["recording", "loading", "sending"].includes(state);
const stations = () => family?.stations || [];
// Nobody has recorded yet, so there is nothing to speak back to. The red button adds a voice.
const recorded = () => stations().filter(s => s.messages.length).length;
const silent = () => !!family && stations().length < 12 && !recorded();
const voice = voiceDialog({
  discard() {
    engine.volume(level);
    addVoice.focus();
  },
  again: () => beginRecording(true),
  waiting: name => stations().find(s => !s.messages.length && s.name.toLowerCase() === name.toLowerCase())?.id,
  published({ family: updated, id }) {
    receive(updated);
    me.remember(updated.stations.find(s => s.id === id)?.name);  // They may reply next.
    voice.close();
    pendingStation = id;
    engine.volume(level);
    tick();
    render();
  }
});

const me = speaker();
const replies = replyBox(history, playing => engine?.volume(playing ? 0 : level));

const tour = guide("radio", [
  { at: ["#action"], text: () => "guideOn", must: true, done: () => on },
  { at: ["#tuning"], text: () => "guideKnob", must: true, skip: silent, done: () => station, after: 1500 },
  { at: ["#action"], text: () => "guideTalk", skip: silent, done: () => state === "sent" },
  {
    at: ["#action.recording", "#addVoice:enabled"], text: () => adding ? "guideStop" : "guideAdd",
    skip: () => stations().length >= 12 && !pendingStation,
    count: recorded, done: before => recorded() > before && !pendingStation
  },
  { at: ["#phone"], text: () => "guidePhone", when: () => desktop.matches },
  { at: ["#hear"], text: () => "guideHear" },
  { at: ["#guide"], text: () => "guideEnd" }
], { blocked: () => over || !!countdown || airing || closing });

function hint(title) {
  if (state === "sent") return me.name ? t("sentAs", { name: me.name }) : "";
  if (state === "recording") return t("speaking");
  if (over) return key() ? t("demoOver") : "";
  const audioIssue = ["badAudio", "connection", "loading"].includes(status) ? status
    : station && !station.messages.length && !live ? "empty" : "";
  const message = feedback || problem || (on && audioIssue);
  if (message && !(live && message === "loading")) return t(message, { name: t("radio") });
  if (live) return t("listening");
  if (countdown) return title;
  if (!family || state || closing) return "";
  if (!station || status !== "playing") {
    const fresh = stations().find(s => history.hasNew(s));
    if (fresh) return t("fresh", fresh);
  }
  if (on && station) return t("press");
  return !stations().length ? "" : t(silent() ? "empty" : "tapName");
}

function render() {
  const show = family?.broadcast;
  const title = show && broadcastTitle(show.title, !countdown);
  const headline = countdown ? String(countdown) : closing || (live && !station) ? title : "";
  document.body.classList.toggle("countdown", !!countdown);

  if (warm && station && player.sounding && (!player.show || lastItem === player.sounding)
      && !busy() && (!voice.active || live) && !interrupted && level && history.remember(player.sounding)) {
    view.stations(stations(), history);
  }
  const instruction = !family ? t(over ? "forFamily" : "loading")
    : !stations().length ? t("silent") : t("hint");
  const tuned = on && station;
  const description = tuned ? (status ? t(status) : "") : instruction;
  view.identify(tuned, description, headline || (!on && local(family?.name)), headline ? "" : undefined, live);
  const mode = state || (over ? "start" : !on ? countdown ? "almost" : "on"
    : interrupted ? "resume" : silent() ? "addVoice" : station ? "speak" : "reply");
  const symbol = { on: "power", almost: "power", resume: "power", recording: "stop", sent: "done" }[mode] || "mic";
  const label = t(adding && mode === "recording" ? "stop" : mode, { name: station?.name });
  if (action.textContent !== label) {
    action.innerHTML = over ? "" : icon(symbol);
    const text = document.createElement("span");
    text.textContent = label;
    text.classList.toggle("long", label.length > 24);
    action.append(text);
  }
  action.classList.toggle("recording", mode === "recording");
  action.disabled = !family && !over || ["loading", "sending", "sent"].includes(state);
  demoActions.hidden = !family;
  demoNote.hidden = !family?.demo;
  demoAgain.hidden = !over;
  // Keep the cabinet in place when the demo controls disappear at zero.
  demoActions.classList.toggle("airing", airing && !voice.active);
  replies.render(family?.replies);
  if (family) {
    const full = stations().length >= 12;
    dialFull.hidden = !full;
    if (full) addVoice.setAttribute("aria-describedby", "dialFull");
    else addVoice.removeAttribute("aria-describedby");
    addVoice.disabled = full || !!state || scheduling || !!pendingStation;
    phone.disabled = busy();
    // Only the Studio key may replace a planned show.
    const showing = !!countdown || airing;
    const locked = busy() || scheduling || (!studioKey && family.broadcast?.ends_at_ms > now() && !walkedOut());
    hear.disabled = showing ? scheduling : locked;
    hearTogether.disabled = showing || locked;
    hear.classList.toggle("showing", showing);
    document.querySelector("#stopShow").textContent = showing ? t(family.broadcast?.starts_at_ms === started ? "stopAll" : "stopHere") : "";
    hear.classList.toggle("accent", highlight);
  }
  power.disabled = busy() || !!draft || !family;
  view.controls(station?.freq ?? freq, on, live || closing || busy() || !family);
  find("#softer").disabled = !family || busy() || !level;
  find("#louder").disabled = !family || busy() || level === 100;
  const line = hint(title);
  if (notice.textContent !== line) notice.textContent = line;
}

function tune(value) {
  if (live || closing) return;
  const near = nearestStation(value, stations());
  const old = station;
  freq = snap(value, near);
  const strength = signalStrength(freq, near);
  station = freq === near?.freq ? near : null;
  view.dial(freq);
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

const walkedOut = () => family?.broadcast?.ends_at_ms > now() && family.broadcast.starts_at_ms === left;

function tick(force = false) {
  const show = walkedOut() ? null : family?.broadcast;
  const phase = broadcastPhase(show, now());
  const festive = isNewYear(show?.title);
  phase.closing &&= festive;
  updateBroadcast(show, phase, force);
  if (warm) {
    engine.bells(festive ? show : null, now);
    celebrate(festive ? phase.celebration : null, reduced.matches);
    if (pendingStation && !live && !closing && !hushed && !player.show && !busy()) playAdded();
  }
}

function playAdded() {
  const target = stations().find(s => s.id === pendingStation);
  pendingStation = null;
  if (!target) { feedback = "missing"; render(); return; }
  // Keep the dial and the family key on one screen when a phone is tall enough.
  if (innerHeight >= 760) hear.scrollIntoView({ block: "end" });
  else window.scrollTo(0, 0);
  root.classList.add("travelling");
  setTimeout(() => root.classList.remove("travelling"), 650);
  highlight = true;
  feedback = "hearYourself";
  player.reset();
  tune(target.freq);
}

function updateBroadcast(show, { countdown: count, moment, cue, closing: greeting }, force) {
  document.body.classList.toggle("night", !!(count || moment || greeting));
  const item = moment?.item?.message_id;
  const changed = count !== countdown;
  if (!force && !changed && airing === !!moment && closing === (warm && greeting)
      && lastItem === item && lastCue === cue?.message_id) return;
  const wasBroadcasting = airing || closing;
  countdown = count;
  airing = !!moment;
  if (changed && count && count <= 10 && on) engine.click(2);
  if (warm && count && show.items[0] && (count % 10 === 0 || force)) player.preload(show.items[0].message_id);
  const wasClosing = closing || hushed;
  // The last ten seconds fall silent so only the ticks lead into the first voice.
  hushed = warm && count > 0 && count <= 10 && !cue;
  live = warm && airing;
  closing = warm && greeting;
  if (wasBroadcasting !== (airing || closing)) {
    replies.close();
    voice.broadcast(airing || closing);
    if (voice.active) engine.volume(airing || closing ? level : 0);
  }
  lastItem = item;
  lastCue = cue?.message_id;
  if (warm && cue) {
    const next = stations().find(s => s.id === cue.station_id);
    station = item ? next : null;
    if (live && next) view.dial(next.freq);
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
  const estimate = await measureClock();
  pendingClock = false;
  if (estimate !== null) {
    const changed = Math.abs(estimate - offset) > 80;
    offset = estimate;
    tick(changed);
  }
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

function activate(silent = false) {
  if (!family || busy()) return false;
  if (on && !interrupted) return true;
  try {
    if (!engine) {
      engine = new Engine();
      player = new Player(engine, now, value => { status = value; render(); });
      engine.context.onstatechange = soundState;
    }
    engine.unlock().then(() => { soundState(); if (live) tick(true); }).catch(soundState);
    engine.volume(silent ? 0 : level);
  } catch {
    feedback = "again";
    render();
    return false;
  }
  if (on) return true;
  on = true;
  keepAwake();
  feedback = "";
  if (!silent) engine.click();
  startTimer = setTimeout(() => {
    warm = true;
    station = null;
    tick(true);
    if (!live && !closing) tune(freq);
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
  pendingStation = null;
  engine.signal(0, false);
  engine.bells(null, now);
  celebrate(null);
  engine.click();
  player.reset();
  tune(freq);
}

function recordFailed(message) {
  adding = false;
  feedback = message;
  state = "";
  engine.volume(level);
  render();
}

async function beginRecording(forDial = false) {
  if (forDial && !family) return;
  const heard = station?.messages.find(m => m.id === player.sounding) ?? station?.messages[0];
  const reply = { to: station?.id ?? "", about: heard?.id ?? "" };
  adding = forDial;
  feedback = "";
  state = "loading";
  engine.volume(0);
  render();
  try {
    stopRecording = await record(clip => {
      if (!forDial) { draft = { ...clip, reply }; me.ask(send); return; }
      adding = false;
      state = "";
      if (!family) { engine.volume(level); render(); return; }
      voice.open(clip, studioKey ?? key(), airing || closing);
      if (airing || closing) engine.volume(level);
      render();
    }, recordFailed);
    if (forDial && !family) { stopRecording(); return; }
    state = "recording";
    render();
    if (forDial) action.focus();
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
    draft.reply.by = me.name;
    const { value } = await sendClip("replies", draft);
    history.remember(value.id);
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
  if (over) location.assign("/studio");
  else if (state === "recording") {
    state = adding ? "loading" : "sending";
    render();
    stopRecording();
  } else if (draft) send();
  else if (!on || interrupted) activate();
  else beginRecording(silent());
};
// A double tap must not switch it straight back on.
let offAt = -Infinity;
power.onclick = () => {
  if (on) { turnOff(); offAt = performance.now(); }
  else if (performance.now() - offAt > 800) activate();
};
// A first touch anywhere may start the radio. Once it was turned off, only a button does.
const touched = () => (on || !engine) && activate();
addVoice.onclick = () => {
  if (!family || state || stations().length >= 12 || !activate(true)) return;
  beginRecording(true);
};
async function stopShow() {
  const show = family.broadcast;
  if (show.starts_at_ms === started) {
    scheduling = true;
    render();
    try {
      await request("broadcast", "DELETE", undefined, { secret: studioKey ?? key() });
      if (family) family.broadcast = null;
    } catch (e) { feedback = e.message === "wrongKey" ? "again" : e.message; return; }
    finally { scheduling = false; render(); }
  }
  left = show.starts_at_ms;  // A poll already on its way may still bring the stopped show back.
  tick(true);
}
async function startShow() {
  if (!family || countdown || airing || scheduling) return;
  if (walkedOut()) {
    left = null;
    if (activate()) tick(true);
    return;
  }
  const planned = family.broadcast?.starts_at_ms > now() + 60000;
  if (planned && !window.confirm(t("replaceShow", { title: broadcastTitle(family.broadcast.title) }))) return;
  if (!activate()) return;
  if (phoneDialog.open) phoneDialog.close();
  window.scrollTo(0, 0);
  highlight = false;
  scheduling = true;
  feedback = "";
  render();
  try {
    const data = { title: t(family.demo ? "newYear" : "familyTime"), starts_at_ms: Math.round(now() + 12000) };
    const { value } = await request("broadcast", "PUT", data, { secret: studioKey ?? key() });
    started = value.starts_at_ms;
    if (family) {
      family.broadcast = value;
      tick(true);
    }
  } catch (e) { feedback = e.message === "wrongKey" ? "again" : e.message; }
  finally { scheduling = false; render(); }
}
hear.onclick = () => countdown || airing ? stopShow() : startShow();
hearTogether.onclick = startShow;
phone.onclick = () => {
  if (!family || !desktop.matches) return;
  try { drawCode(document.querySelector("#qr"), link("radio?2", key())); }
  catch { window.prompt(t("manualCopy"), second.href); return; }
  phoneDialog.showModal();
};
phoneDialog.querySelector(".close").onclick = () => phoneDialog.close();
desktop.addEventListener("change", () => { if (!desktop.matches) phoneDialog.close(); });
document.querySelector("#copy").onclick = async event => {
  if (!family) return;
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText(second.href);
    button.textContent = t("copied");
    setTimeout(() => { button.textContent = t("copyLink"); }, 2200);
  } catch { window.prompt(t("manualCopy"), second.href); }
};

function goTo(target) {
  if (target && !live && !closing && activate()) tune(target.freq);
}
function changeStation(direction) {
  goTo(neighbour(freq, stations(), direction));
}
find("#prev").onclick = () => changeStation(-1);
find("#next").onclick = () => changeStation(1);
find(".names").onclick = event => {
  const button = event.target.closest("button");
  if (button) goTo(stations().find(s => s.id === button.dataset.id));
};
bindKnob(view.tune, { get: () => freq, set: tune, page: changeStation, activate: () => !live && !closing && touched() });

function adjustVolume(direction) {
  if (!activate()) return;
  level = volumeStep(level, direction);
  view.sound(level);
  engine.volume(level);
  render();
}
view.sound(level);
find("#softer").onclick = () => adjustVolume(-1);
find("#louder").onclick = () => adjustVolume(1);
root.addEventListener("click", e => {
  if (!on && !e.target.closest('button,[role="slider"]')) touched();
});

function wake() {
  if (document.hidden) return;
  measure();
  if (!on) return;
  keepAwake();
  if (engine.context.state !== "running") engine.context.resume().then(soundState, soundState);
  tick(true);
}
document.addEventListener("visibilitychange", wake);
window.addEventListener("pageshow", wake);
window.addEventListener("pagehide", () => { if (state === "recording") stopRecording(); });

function clearDemo() {
  studioKey = pendingStation = null;
  highlight = false;
  if (feedback === "hearYourself") feedback = "";
  if (voice.active) {
    voice.close();
    engine.volume(level);
  }
  phoneDialog.close();
  second.removeAttribute("href");
  studioLink.removeAttribute("href");
}

function receive(data) {
  // A poll started before the voice upload can finish after its fresh read.
  if (family && data.version < family.version) return;
  const first = !family;
  const prior = family?.broadcast;
  family = data;
  cover("");
  wall.className = wallpaperName(data);
  showPhoto(wall.className === "photo" ? data.photo : null);
  family.stations.sort((a,b) => a.freq - b.freq);
  view.stations(stations(), history);
  if (first) {
    const middle = nearestStation(98, stations());
    if (middle) freq = middle.freq + (middle.freq < 89 ? .95 : -.95);
    studioKey = recall("studio", key());
    studioLink.hidden = !studioKey;
    if (studioKey) studioLink.href = link("studio", studioKey);
    second.href = link("radio", key());
  }
  if (!live) tune(freq);
  tick(JSON.stringify(prior) !== JSON.stringify(data.broadcast));
  render();
  // The phone that scanned the code goes straight to the radio.
  if (first && !location.search) tour.open();
}

// Buttons below the edge of a small screen get an arrow that goes down to them.
more.innerHTML = icon("down");
more.onclick = () => demoActions.scrollIntoView({ block: "end", behavior: reduced.matches ? "auto" : "smooth" });
new IntersectionObserver(([seen]) => more.classList.toggle("needed", seen.intersectionRatio < .7),
  { threshold: .7 }).observe(demoActions);

// Nobody's radio: the demo behind this link has ended, or there was no link at all.
function showStart() {
  if (over) return;
  over = true;
  root.classList.add("empty");
  cover("");
  render();
  guide("start", [
    { at: ["#set"], text: () => "guideRadio" },
    { at: ["#demoAgain"], text: () => "guideExample" },
    { at: ["#action"], text: () => "guideStart", must: true }
  ]).open();
}

translate(() => {
  view.stations(stations(), history);
  render();
});
if (key()) {
  watchFamily("radio", receive, message => {
    problem = message;
    if (problem === "wrongKey") {
      if (state === "recording") stopRecording();
      if (on) turnOff();
      family = null;
      wall.className = "plain";
      showPhoto(null);
      station = null;
      clearDemo();
      forget(key());
      tick(true);
      view.stations([]);
      if (isDemo()) showStart();
      else cover("gone");
    }
    render();
  }, now);
  measure();
  setInterval(measure, 120000);
  setInterval(tick, 100);
} else {
  showStart();
}
