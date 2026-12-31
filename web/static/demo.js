import { pathId, request, sendClip } from "./api.js";
import { t } from "./i18n.js";
import { qr } from "./qr.js";

export function drawCode(svg, link) {
  const grid = qr(link);
  const side = grid.length + 8;
  svg.setAttribute("viewBox", "-4 -4 " + side + " " + side);
  let path = "";
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x++;
      path += "M" + start + " " + y + "h" + (x - start + 1) + "v1H" + start + "Z";
    }
  });
  svg.querySelector("path").setAttribute("d", path);
}

// Keep the two writes separate from the refresh. A failed read must never
// cause a second station to be posted or a published message to be deleted.
export function publication(clip, secret) {
  let saved, empty;
  async function cleanup() {
    try {
      await request("stations/" + pathId(empty), "DELETE", undefined, { secret });
    } catch (e) {
      if (e.message !== "missing") throw new Error("cleanupFailed");
    }
    empty = null;
  }
  // `into` is a station the family already made and nobody has recorded for. It is never deleted.
  async function submit(details, into) {
    if (empty) await cleanup();
    if (!saved) {
      const id = into ?? (await request("stations", "POST", details, { secret })).value.id;
      try {
        await sendClip("stations/" + pathId(id) + "/messages", clip, secret);
      } catch (e) {
        if (into) throw e;
        empty = id;
        await cleanup();
        throw e;
      }
      saved = id;
    }
    const { value } = await request("family");
    if (value.role !== "radio") throw new Error("wrongKey");
    return { family: value, id: saved };
  }
  return { submit, get saved() { return !!saved; } };
}

export function voiceDialog({ discard, again, published, waiting }) {
  const dialog = document.querySelector("#voiceDialog");
  const find = selector => dialog.querySelector(selector);
  const form = find("form"), audio = find("audio"), preview = find("#preview");
  const error = find("[role=alert]"), submit = find("[type=submit]");
  let job, sending = false, live = false;

  function stop() {
    audio.pause();
    audio.currentTime = 0;
    preview.textContent = t("play");
  }
  function controls() {
    for (const field of form.elements) field.disabled = sending || job.saved;
    find(".close").disabled = submit.disabled = sending;
    preview.disabled = sending || live;
    submit.textContent = t(sending ? "sending" : job.saved ? "tryAgain" : "putMeOn");
  }
  function broadcast(active) {
    live = active;
    if (!dialog.open) return;
    if (live) stop();
    controls();
  }
  function open(clip, secret, broadcasting) {
    live = broadcasting;
    job = publication(clip, secret);
    error.textContent = "";
    audio.src = URL.createObjectURL(clip.blob);
    controls();
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  function close(repeat = false) {
    if (!dialog.open) return;
    stop();
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute("src");
    job = null;
    sending = false;
    if (!repeat) form.reset();
    dialog.close();
  }

  audio.onended = stop;
  preview.onclick = async () => {
    if (!audio.paused) return stop();
    preview.textContent = t("stop");
    try { await audio.play(); }
    catch (e) {
      if (e.name === "AbortError" || !dialog.open || live) return;
      stop();
      error.textContent = t("badAudio");
    }
  };
  for (const button of find("#relations").children) {
    button.onclick = () => { find("#relation").value = button.textContent; };
  }
  find("#again").onclick = () => { close(true); again(); };
  find(".close").onclick = () => { close(); discard(); };
  dialog.oncancel = event => {
    event.preventDefault();
    if (!sending) find(".close").click();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!job || sending) return;
    const current = job;
    const { name, relation } = form.elements;
    const details = { name: name.value.trim(), relation: relation.value.trim() };
    sending = true;
    stop();
    controls();
    error.textContent = "";
    let result;
    try {
      result = await current.submit(details, waiting(details.name));
    } catch (e) {
      if (job !== current) return;
      sending = false;
      controls();
      const reason = e.message;
      if (job.saved) error.textContent = t("refreshAgain");
      else if (reason === "stationLimit") error.textContent = t("dialFull");
      else if (reason === "cleanupFailed") error.textContent = t(reason);
      else if (["badAudio", "limits"].includes(reason)) error.textContent = t(reason) + " " + t("recordAgain");
      else error.textContent = t(reason === "wrongKey" ? "again" : reason) + " " + t("uploadAgain");
      return;
    }
    if (job === current) published(result);
  };
  return { open, close, broadcast, get active() { return dialog.open; } };
}
