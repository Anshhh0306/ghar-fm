import { audioBytes } from "./api.js";
import { t } from "./i18n.js";

export function formatDate(time) {
  const hindi = document.documentElement.lang === "hi";
  return new Date(time).toLocaleString(hindi ? "hi-IN" : "en-IN",
    { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", dayPeriod: hindi ? "short" : undefined });
}

// `to` is a station's name, empty for everyone and missing for a station's own message.
export function describe({ to, by, about_ms, created_at_ms, duration_ms }) {
  const seconds = Math.round(duration_ms / 1000);
  const lines = [];
  if (by) lines.push(t(to ? "byTo" : to === "" ? "byToAll" : "by", { by, to }));
  else if (to != null) lines.push(t(to ? "to" : "toAll", { name: to }));
  if (about_ms) lines.push(t("about", { when: formatDate(about_ms) }));
  lines.push(formatDate(created_at_ms) + " · " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0"));
  return lines.join("\n");
}

// Plays one recording at a time, outside the radio's own dial.
export function clipPlayer(failed, changed = () => {}) {
  let context, current;
  function stop() {
    if (!current) return;
    const { source, button } = current;
    current = null;
    source?.stop();
    button.textContent = t("play");
    changed(false);
  }
  async function play(button, id) {
    const same = current?.id === id;
    stop();
    if (same) return;
    const mine = current = { id, button };
    button.textContent = t("loading");
    changed(true);
    try {
      context ??= new AudioContext();
      await context.resume();
      const buffer = await context.decodeAudioData(await audioBytes(id));
      if (current !== mine) return;
      const source = mine.source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => { if (current === mine) stop(); };
      source.start();
      button.textContent = t("stop");
    } catch (e) {
      if (current !== mine) return;
      stop();
      failed(e.message === "connection" ? "connection" : "badAudio");
    }
  }
  const label = id => t(current?.id !== id ? "play" : current.source ? "stop" : "loading");
  return { play, stop, label, get id() { return current?.id; }, get button() { return current?.button; } };
}

export function showMessages(box, items, empty, clips, play, remove) {
  const old = new Map(Array.from(box.querySelectorAll(".message"), el => [el.dataset.id, el]));
  if (items.length && !old.size) box.replaceChildren();
  if (!items.length) box.textContent = t(empty);
  items.forEach((item, index) => {
    let row = old.get(item.id);
    if (!row) {
      row = document.createElement("div");
      row.className = "message";
      row.dataset.id = item.id;
      row.innerHTML = "<button></button><p></p>" + (remove ? '<button class="remove"></button>' : "");
      box.insertBefore(row, box.children[index] || null);
    }
    old.delete(item.id);
    const [listen, del] = row.querySelectorAll("button");
    row.querySelector("p").textContent = describe(item);
    listen.textContent = clips.label(item.id);
    listen.onclick = () => play(listen, item.id);
    if (del) {
      del.textContent = t("delete");
      del.onclick = () => remove(del, item.id);
    }
  });
  for (const row of old.values()) {
    if (row.dataset.id === clips.id) clips.stop();
    row.remove();
  }
}
