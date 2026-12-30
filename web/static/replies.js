import { key } from "./api.js";
import { local, t } from "./i18n.js";
import { clipPlayer, showMessages } from "./messages.js";

const find = selector => document.querySelector(selector);

// One name per radio, asked once, so Dadi only has to press and talk.
export function speaker() {
  const dialog = find("#speakerDialog");
  const form = dialog.querySelector("form");
  const input = form.elements.name;
  const place = "speaker:" + key();
  let name = "", done;
  try { name = localStorage.getItem(place) || ""; } catch { /* Storage may be disabled. */ }

  function finish() {
    dialog.close();
    const next = done;
    done = null;
    next?.();
  }
  function choose(value) {
    name = value;
    try { localStorage.setItem(place, name); } catch { /* It is asked again next time. */ }
    finish();
  }
  for (const button of dialog.querySelectorAll("#elders button")) button.onclick = () => choose(button.textContent);
  form.onsubmit = event => {
    event.preventDefault();
    choose(input.value.trim());
  };
  // Closing never loses a recording. It only goes without a name.
  dialog.querySelector(".close").onclick = finish;
  dialog.oncancel = event => { event.preventDefault(); finish(); };
  return {
    get name() { return name; },
    ask(then, sending) {
      done = then;
      input.value = local(name);
      form.querySelector("[type=submit]").textContent = t(sending ? "sendReply" : "save");
      dialog.querySelector(".close").textContent = t(sending ? "noName" : "close");
      dialog.showModal();
    }
  };
}

export function replyBox(history, me, quiet) {
  const dialog = find("#repliesDialog");
  const button = find("#replies");
  const error = dialog.querySelector("[role=alert]");
  let items = [];
  const clips = clipPlayer(message => { error.textContent = t(message); }, quiet);

  function render(replies = []) {
    items = replies;
    const fresh = items.filter(item => !history.ids.has(item.id)).length;
    button.textContent = fresh ? t(fresh === 1 ? "oneNewReply" : "newReplies", { count: fresh }) : t("replies");
    button.classList.toggle("accent", !!fresh);
    if (!dialog.open) return;
    showMessages(find("#replyList"), items, "noReplies", clips, (listen, id) => {
      error.textContent = "";
      clips.play(listen, id);
    });
    find("#speaker").hidden = !me.name;
    find("#speaker span").textContent = t("replyAs", { name: me.name });
  }
  function close() {
    clips.stop();
    dialog.close();
  }
  button.onclick = () => {
    error.textContent = "";
    dialog.showModal();
    for (const item of items) history.remember(item.id);
    render(items);
  };
  find("#changeSpeaker").onclick = () => me.ask(() => render(items));
  dialog.querySelector(".close").onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  return { render, close };
}
