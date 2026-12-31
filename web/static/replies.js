import { key } from "./api.js";
import { local, t } from "./i18n.js";
import { clipPlayer, showMessages } from "./messages.js";

const find = selector => document.querySelector(selector);

// The typed names to offer again, oldest first so that no button moves. Dadi and the others have their own.
export const typed = (names, elders) => [...new Set(names.map(local))].filter(name => name && !elders.includes(name)).slice(-4);

// One phone can serve a whole family, so every reply asks who is speaking.
export function speaker() {
  const dialog = find("#speakerDialog");
  const form = dialog.querySelector("form");
  const input = form.elements.name;
  const list = find("#elders");
  const elders = [...list.children];
  const place = "speaker:" + key();
  let name = "", names = [], done;
  try { names = (localStorage.getItem(place) || "").split("\n"); } catch { /* Storage may be disabled. */ }
  const others = () => typed(names, elders.map(button => button.textContent));

  function finish(value = "") {
    name = value;
    dialog.close();
    const next = done;
    done = null;
    next?.();
  }
  function remember(value) {
    names = others().concat(others().includes(value) ? [] : value);
    try { localStorage.setItem(place, names.join("\n")); } catch { /* It is typed again next time. */ }
  }
  function choose(value) {
    remember(value);
    finish(value);
  }
  form.onsubmit = event => {
    event.preventDefault();
    choose(input.value.trim());
  };
  // Closing never loses a recording. It only goes without a name.
  dialog.querySelector(".close").onclick = () => finish();
  dialog.oncancel = event => { event.preventDefault(); finish(); };
  return {
    get name() { return name; },
    remember,
    ask(then) {
      done = then;
      input.value = "";
      list.replaceChildren(...elders, ...others().map(text => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = text;
        return button;
      }));
      for (const button of list.children) button.onclick = () => choose(button.textContent);
      dialog.showModal();
      dialog.scrollTop = 0;
    }
  };
}

export function replyBox(history, quiet) {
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
  dialog.querySelector(".close").onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  return { render, close };
}
