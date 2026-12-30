import { chosen, setLanguage, t } from "./i18n.js";

const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};
const shown = el => el.checkVisibility?.() ?? el.getClientRects().length > 0;
export function visible(...selectors) {
  for (const selector of selectors) {
    const el = [...document.querySelectorAll(selector)].find(shown);
    if (el) return el;
  }
}

function remember(place, value) {
  try { localStorage.setItem("ghar-guide-" + place, value); } catch { /* It is offered again next time. */ }
}
function recall(place) {
  try { return localStorage.getItem("ghar-guide-" + place); } catch { return null; }
}

// Below the control if there is room, then above, then beside it.
export function place(target, box, view, gap = 18) {
  const clamp = (value, size, limit) => Math.max(8, Math.min(value, limit - size - 8));
  const left = clamp(target.left + target.width / 2 - box.width / 2, box.width, view.width);
  const top = clamp(target.top, box.height, view.height);
  if (target.bottom + gap + box.height + 8 <= view.height) return { left, top: target.bottom + gap };
  if (target.top - gap - box.height >= 8) return { left, top: target.top - gap - box.height };
  if (target.left - gap - box.width >= 8) return { left: target.left - gap - box.width, top };
  if (target.right + gap + box.width + 8 <= view.width) return { left: target.right + gap, top };
  return { left, top: view.height - box.height - 8 };
}

// Points at the real controls, one at a time, and moves on when the person has used them.
export function guide(name, all, { begin, blocked = () => false } = {}) {
  const ring = make("div", { id: "guideRing", hidden: true });
  const words = make("p", { ariaLive: "polite" });
  const count = make("span");
  const skip = make("button", { type: "button", onclick: end });
  const next = make("button", { type: "button", className: "accent", onclick: advance });
  const bubble = make("div", { id: "guideBubble", hidden: true }, words, make("div", {}, count, skip, next));
  bubble.setAttribute("role", "region");
  document.body.append(ring, bubble);
  let steps, index, frame, current, target, from, since;

  function start() {
    cancelAnimationFrame(frame);
    steps = all.filter(step => step.when?.() ?? true);
    index = 0;
    current = target = null;
    remember(name, "done");
    follow();
  }
  function end() {
    cancelAnimationFrame(frame);
    frame = null;
    ring.hidden = bubble.hidden = true;
  }
  function advance() {
    index++;
  }
  function follow() {
    frame = requestAnimationFrame(follow);
    const step = steps[index];
    if (!step || blocked()) return end();
    if (step.skip?.()) return advance();
    const el = !document.querySelector("dialog[open]") && visible(...step.at);
    ring.hidden = bubble.hidden = !el;
    if (el && current !== step) {
      current = step;
      from = step.count?.();
      since = 0;
    }
    if (current === step) {
      since = step.done?.(from) ? since || performance.now() : 0;
      if (since && performance.now() - since >= (step.after || 0)) return advance();
    }
    if (!el) return;
    if (target !== el) {
      target = el;
      el.scrollIntoView({ block: "center" });
    }
    const last = index === steps.length - 1;
    bubble.setAttribute("aria-label", t("guide"));
    const text = t(step.text());
    if (words.textContent !== text) words.textContent = text;
    count.textContent = `${index + 1}/${steps.length}`;
    skip.textContent = t("skip");
    next.textContent = t(last ? "done" : "nextStep");
    skip.hidden = last && !step.must;
    next.hidden = !!step.must;
    const box = el.getBoundingClientRect();
    for (const side of ["left", "top"]) ring.style.setProperty(side, box[side] - 7 + "px");
    for (const side of ["width", "height"]) ring.style.setProperty(side, box[side] + 14 + "px");
    const spot = place(box, bubble.getBoundingClientRect(), { width: document.documentElement.clientWidth, height: innerHeight });
    for (const side of ["left", "top"]) bubble.style.setProperty(side, spot[side] + "px");
  }

  function welcome() {
    const dialog = make("dialog", { id: "guideDialog" });
    const close = () => { dialog.close(); dialog.remove(); };
    const button = (text, onclick, className = "") => make("button", { type: "button", textContent: text, onclick, className });
    function offer() {
      if (recall(name)) return close();
      dialog.replaceChildren(
        make("h2", { textContent: t("firstTime") }),
        make("p", { textContent: t("oneMinute") }),
        button(t("showMe"), () => { close(); (begin ?? start)(); }, "primary"),
        button(t("skip"), () => { remember(name, "done"); close(); }));
      dialog.setAttribute("aria-label", t("guide"));
    }
    function language() {
      const pick = (text, lang) => {
        const el = button(text, () => { setLanguage(lang); offer(); });
        el.lang = lang;
        return el;
      };
      dialog.replaceChildren(
        make("h2", { textContent: "Choose your language" }),
        make("h2", { lang: "hi", textContent: "अपनी भाषा चुनिए" }),
        make("div", {}, pick("English", "en"), pick("हिंदी", "hi")));
      dialog.setAttribute("aria-label", "Language / भाषा");
    }
    document.body.append(dialog);
    if (chosen()) offer(); else language();
    dialog.oncancel = event => { event.preventDefault(); remember(name, "done"); close(); };
    if (dialog.isConnected) dialog.showModal();
  }

  document.querySelector("#guide").onclick = () => (begin ?? start)();
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !bubble.hidden) end(); });
  return {
    // Ask only once in each place. A guide chosen on the front page starts on the demo radio.
    open() {
      if (blocked()) return;
      if (recall(name) === "start") start();
      else if (!chosen() || !recall(name)) welcome();
    },
    startNext: () => remember(name, "start")
  };
}
