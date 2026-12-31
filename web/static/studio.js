import { forget, isDemo, key, link, measureClock, pathId, recall, remember, renew, request, sendClip, watchFamily } from "./api.js";
import { wallpaperPicker } from "./studio-wallpaper.js";
import { chosenClip, record } from "./recorder.js";
import { broadcastTitle, cover, local, t, translate } from "./i18n.js";
import { clipPlayer, formatDate, showMessages } from "./messages.js";
import { guide, visible } from "./guide.js";

const $ = selector => document.querySelector(selector);
const renderWallpaper = wallpaperPicker($("#wallpaper"), job => task($("#wallFields"), async () => {
  await job();
  refresh();
}));
const cards = new Map();
let family, refresh, opened, issue = "", note = "", noteTimer;
let active, endRecording, leaving = false, offset = 0;
// A guide waits until the link is known to work.
let greet = !!key();
const clips = clipPlayer(tell);

function notice() {
  const message = issue || note;
  $("#notice").textContent = message ? t(message, { name: t("studio") }) : "";
}

function tell(message) {
  note = message;
  notice();
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { note = ""; notice(); }, 5500);
}

async function task(button, job) {
  button.disabled = true;
  try {
    await job();
  } catch (e) {
    tell(e instanceof Error && ["badPhoto", "limits", "short", "wrongKey", "missing", "invalid", "badAudio", "full", "stationLimit",
      "wait", "needMessage", "connection", "allow", "secure", "unsupported", "microphone"].includes(e.message)
      ? e.message : "again");
  } finally {
    button.disabled = false;
  }
}

function printLinks(radioKey) {
  $("#studioURL").value = link("studio", key());
  if (!radioKey) return;
  remember(radioKey, key());
  $("#listener").hidden = $("#share").hidden = $("#openRadio").hidden = false;
  const url = link("radio", radioKey);
  $("#radioURL").value = $("#openRadio").href = url;
  $("#share").href = "https://wa.me/?text=" + encodeURIComponent(url);
}

for (const button of document.querySelectorAll("[data-copy]")) {
  const field = document.getElementById(button.dataset.copy);
  field.onclick = () => field.select();
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      button.textContent = t("copied");
      setTimeout(() => { button.textContent = t("copy"); }, 2200);
    } catch {
      field.focus();
      field.select();
      tell("manualCopy");
    }
  };
}

for (const button of document.querySelectorAll("[data-renew]")) {
  button.onclick = () => {
    const role = button.dataset.renew;
    if (active || !window.confirm(t(role === "radio" ? "sureRadioLink" : "sureStudioLink"))) return;
    task(button, async () => {
      const old = recall("radio", key());
      const fresh = await renew(role);
      if (old) forget(old);
      if (role === "radio") {
        history.replaceState({ radioKey: fresh }, "");
        printLinks(fresh);
        tell("linkReady");
      } else {
        if (old) remember(old, fresh);
        history.replaceState({ radioKey: old }, "", link("studio", fresh));
        location.reload();
      }
    });
  };
}

function stopAudio() {
  clips.stop();
  for (const audio of document.querySelectorAll("audio")) audio.pause();
}

function play(button, id) {
  if (active) return;
  for (const audio of document.querySelectorAll("audio")) audio.pause();
  clips.play(button, id);
}

function remove(button, path, question, inShow) {
  if (inShow) question += " " + t("cancelAlso");
  if (!window.confirm(question)) return;
  task(button, async () => {
    await request(path, "DELETE");
    refresh();
  });
}

function messages(box, items, empty) {
  showMessages(box, items, empty, clips, play, (button, id) => remove(button, "messages/" + pathId(id), t("sure"),
    family.broadcast?.items.some(i => i.message_id === id)));
}

function controls() {
  for (const [id, card] of cards) {
    const button = card.querySelector(".record");
    const me = active === id;
    const recording = me && !!endRecording;
    button.disabled = !!active && !recording;
    button.classList.toggle("recording", recording);
    button.textContent = t(recording ? "stopRecording" : me ? "loading" : "record");
    card.querySelector(".file").disabled = !!active;
    card.querySelector(".remove").disabled = me;
  }
  for (const button of document.querySelectorAll(".message button:first-child")) button.disabled = !!active;
}

function preview(card, clip) {
  const audio = card.querySelector("audio");
  const publish = card.querySelector(".publish");
  const discard = card.querySelector(".discard");
  function clear() {
    audio.pause();
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute("src");
    card.querySelector(".preview").hidden = true;
    card.querySelector(".composer").hidden = false;
    publish.onclick = discard.onclick = null;
  }
  audio.src = URL.createObjectURL(clip.blob);
  audio.onerror = () => { if (audio.hasAttribute("src")) tell("badAudio"); };
  audio.onplay = () => {
    if (active) { audio.pause(); return; }
    clips.stop();
    for (const other of document.querySelectorAll("audio")) if (other !== audio) other.pause();
  };
  card.querySelector(".preview").hidden = false;
  card.querySelector(".composer").hidden = true;
  discard.onclick = clear;
  publish.onclick = () => task(publish, async () => {
    discard.disabled = true;
    try {
      await sendClip("stations/" + pathId(card.dataset.id) + "/messages", clip);
      clear();
      tell("published");
      refresh();
    } finally { discard.disabled = false; }
  });
}

function finish(card, clip, error) {
  active = endRecording = null;
  controls();
  if (error) tell(error);
  else if (card.isConnected) preview(card, clip);
}

async function capture(card, file) {
  if (active) return;
  stopAudio();
  active = card.dataset.id;
  controls();
  try {
    if (file) {
      finish(card, await chosenClip(file));
    } else {
      endRecording = await record(clip => finish(card, clip), e => finish(card, null, e));
      if (!card.isConnected) endRecording();
      controls();
    }
  } catch (e) { finish(card, null, e.name === "Error" ? e.message : "badAudio"); }
}

function createCard(station, index) {
  const card = $("#station").content.firstElementChild.cloneNode(true);
  card.dataset.id = station.id;
  card.open = station.id === opened || !cards.size;
  // Keep the recording buttons in view until the recording is done.
  card.querySelector("summary").onclick = event => { if (active) event.preventDefault(); };
  for (const el of card.querySelectorAll("[data-t]")) el.textContent = t(el.dataset.t);
  const del = card.querySelector(".remove");
  del.onclick = () => remove(del, "stations/" + pathId(station.id), t("sureStation", { name: station.name }),
    family.broadcast?.items.some(i => i.station_id === station.id));
  const input = card.querySelector("input");
  card.querySelector(".record").onclick = () => {
    if (endRecording) {
      endRecording();
      endRecording = null;
      controls();
    } else capture(card);
  };
  card.querySelector(".file").onclick = () => input.click();
  input.onchange = () => {
    if (input.files[0]) capture(card, input.files[0]);
    input.value = "";
  };
  cards.set(station.id, card);
  $("#stations").insertBefore(card, $("#stations").children[index] || null);
  return card;
}

function renderShow() {
  const show = family.broadcast;
  const ended = show && show.ends_at_ms <= Date.now() + offset;
  $("#plan").hidden = !!show && !ended;
  $("#scheduled").hidden = !show;
  if (!show) return;
  $("#scheduled h3").textContent = broadcastTitle(show.title);
  $("#scheduled p").textContent = ended ? t("ended") : formatDate(show.starts_at_ms);
  $("#cancel").hidden = ended;
}

function render() {
  notice();
  const title = $("#plan input[name=title]");
  if (!title.dataset.edited) title.value = t("familyTime");
  if (!family) return;
  $("#desk").hidden = false;
  renderWallpaper(family);
  $("#heading").textContent = t("family", { name: family.name });
  $("#demo").hidden = !family.demo;
  $("#addStation").hidden = family.stations.length >= 12;
  for (const [id, card] of cards) {
    if (family.stations.some(s => s.id === id)) continue;
    if (active === id) endRecording?.();
    if (card.contains(clips.button || null)) stopAudio();
    card.querySelector(".discard").onclick?.();
    card.remove();
    cards.delete(id);
  }
  family.stations.sort((a,b) => a.freq - b.freq).forEach((station, index) => {
    const card = cards.get(station.id) || createCard(station, index);
    card.querySelector("h3").textContent = local(station.name);
    card.querySelector("summary p").textContent = local(station.relation);
    card.querySelector("b").textContent = t("mhz", { n: station.freq.toFixed(1) });
    messages(card.querySelector(".messages"), station.messages, "empty");
  });
  messages($("#replies"), family.replies, "noReplies");
  renderShow();
  controls();
}

function open(radioKey) {
  $("#welcome").hidden = true;
  // Another tab may have made a newer link since this one was opened.
  printLinks(recall("radio", key()) ?? radioKey);
  // These links cannot be recovered, so a new family sees them first.
  if (radioKey) $("#desk").hidden = !($("#links").open = true);
  issue = radioKey ? "" : "loading";
  notice();
  refresh = watchFamily("studio", data => {
    family = data;
    cover("");
    render();
    if (greet) tour.open();
    greet = false;
  }, message => {
    issue = message;
    if (message === "wrongKey") {
      if (!isDemo()) cover("gone");
      else if (!leaving) location.replace(link("radio", key()));
      leaving = true;
      stopAudio();
      $("#desk").hidden = true;
      renderWallpaper({});
      family = null;
    }
    notice();
  });
}

function form(id, job) {
  const el = $(id);
  el.onsubmit = event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(el));
    task(el.querySelector("button"), () => job(values, el));
  };
}

form("#familyForm", async ({ name }) => {
  const { value } = await request("families", "POST", { name: name.trim() });
  history.replaceState({ radioKey: value.radio_key }, "", link("studio", value.studio_key));
  open(value.radio_key);
});
form("#stationForm", async ({ name, relation }, el) => {
  const { value } = await request("stations", "POST", { name: name.trim(), relation: relation.trim() });
  el.reset();
  opened = value.id;
  if (!active) $("#addStation").open = false;
  refresh();
});
const evening = new Date();
if (evening.getHours() >= 20) evening.setDate(evening.getDate() + 1);
evening.setHours(20, 0, 0, 0);
// The input wants local time, and toISOString gives UTC.
$("#plan input[name=date]").value = new Date(evening - evening.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
$("#plan input[name=title]").oninput = event => { event.target.dataset.edited = "true"; };
form("#plan", async ({ title, date }) => {
  await request("broadcast", "PUT", { title: title.trim(), starts_at_ms: new Date(date).getTime() });
  refresh();
});
$("#cancel").onclick = event => remove(event.currentTarget, "broadcast", t("confirmCancel"));
$("#addStation summary").onclick = event => { if (active) event.preventDefault(); };
function closeMenus(event) {
  for (const menu of document.querySelectorAll(".menu[open]")) {
    if (event.key === "Escape") { menu.open = false; menu.firstElementChild.focus(); }
    else if (event.type === "click" && wide.matches && !menu.contains(event.target)) menu.open = false;
  }
}
const wide = matchMedia("(min-width: 1000px) and (min-height: 560px)");
document.addEventListener("click", closeMenus);
document.addEventListener("keydown", closeMenus);
window.addEventListener("pagehide", () => { endRecording?.(); stopAudio(); });
translate(render);
const recordings = () => family.stations.reduce((sum, s) => sum + s.messages.length, 0);
const tour = guide("studio", [
  { at: ["#familyForm"], text: () => "guideName", must: true, when: () => !key(), done: key },
  { at: ["#links[open] .panel", "#links"], text: () => "guideLinks" },
  { at: ["#addStation"], text: () => "guideStation", count: () => family.stations.length, done: before => family.stations.length > before },
  {
    at: [".publish", ".record", "#stations"], text: () => visible(".publish") ? "guidePublish" : "guideRecord",
    skip: () => !family?.stations.length, count: recordings, done: before => recordings() > before
  },
  { at: ["#plan", "#scheduled"], text: () => "guidePlan" },
  { at: ["#openRadio"], text: () => "guideOpen", skip: () => !visible("#openRadio") },
  { at: ["#guide"], text: () => "guideEnd" }
]);
if (key()) open(history.state?.radioKey);
else {
  $("#welcome").hidden = false;
  cover("");
  tour.open();
}
measureClock().then(estimate => { offset = estimate ?? 0; });
setInterval(() => { if (family?.broadcast) renderShow(); }, 3000);
