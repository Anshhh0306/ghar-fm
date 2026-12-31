import { local, t } from "./i18n.js";
import { neighbour } from "./controls.js";

const icons = {
  power: '<path d="M12 2v10M6 5a9 9 0 1 0 12 0"/>',
  mic: '<rect x="13" y="3" width="14" height="23" rx="7" fill="currentColor"/><path d="M5 19a15 15 0 0 0 30 0M20 34v7"/>',
  prev: '<path d="m15 5-7 7 7 7"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="M12 4v15M5 12l7 7 7-7"/>',
  done: '<path d="m3 12 6 6L21 5"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="1" fill="currentColor"/>'
};

export function icon(key) {
  const size = key === "mic" ? "40 44" : "24 24";
  return `<svg viewBox="0 0 ${size}" aria-hidden="true">${icons[key]}</svg>`;
}

function knob() {
  const teeth = Array.from({ length: 20 }, (_, i) =>
    `<circle cx="100" cy="20" r="13" transform="rotate(${18 * i} 100 100)"/>`).join("");
  return `<div id="tuning" role="slider" tabindex="0" aria-valuemin="88" aria-valuemax="108" data-label="tuning">
    <svg viewBox="0 0 200 206" aria-hidden="true">
      <defs><g id="rim">${teeth}<circle cx="100" cy="100" r="82"/></g></defs>
      <use href="#rim" fill="#143239" y="7"/>
      <g class="face">
        <use href="#rim" fill="#1f4a53"/>
        <circle cx="100" cy="100" r="64" fill="#2c6470"/>
        <path d="M100 82V44" stroke="#ffe7a0" stroke-width="12" stroke-linecap="round"/>
      </g>
    </svg>
  </div>`;
}

function placeNames(names, list) {
  const rows = list.length > 6 ? 3 : 2;
  names.classList.toggle("dense", rows === 3);
  const edges = [0, 0, 0];
  const inset = 24 / names.clientWidth * 100;
  list.forEach((station, i) => {
    const label = names.children[i];
    const x = inset + (station.freq - 88) / 20 * (100 - 2 * inset);
    const row = i % rows;
    const count = Math.ceil((list.length - row) / rows);
    const width = Math.min(38, 100 / count);
    // Reserve space for the remaining names, even at the ends of the scale.
    const right = 100 - width * (count - Math.floor(i / rows));
    const left = Math.min(right, Math.max(edges[row], x - width / 2));
    edges[row] = left + width;
    label.style.setProperty("left", left + "%");
    label.style.setProperty("width", width + "%");
    label.style.setProperty("--anchor", (x - left) / width * 100 + "cqw");
    label.style.setProperty("--row", row);
  });
}

// Measure the rendered script, including ligatures, after font and size changes.
function fitName(name) {
  const text = name.firstElementChild;
  text.style.setProperty("font-size", "inherit");
  text.style.setProperty("width", "100%");
  text.style.setProperty("transform", "none");
  text.style.setProperty("white-space", "nowrap");
  if (!name.clientWidth || text.scrollWidth <= name.clientWidth) return;
  let size = parseFloat(getComputedStyle(name).fontSize);
  size = Math.floor(size * name.clientWidth / text.scrollWidth);
  if (size >= 32) {
    text.style.setProperty("font-size", size + "px");
    if (text.scrollWidth <= name.clientWidth) return;
  }
  text.style.setProperty("white-space", "normal");
  size = Math.floor(name.clientHeight / 2.15);
  do {
    text.style.setProperty("font-size", Math.max(18, size--) + "px");
  } while (size >= 18 && text.offsetHeight > name.clientHeight);
  // Two lines of very wide letters may need narrower glyphs on a small phone.
  for (let scale = .95; text.offsetHeight > name.clientHeight && scale > .25; scale -= .05) {
    text.style.setProperty("width", 100 / scale + "%");
    text.style.setProperty("transform", `scaleX(${scale})`);
  }
}

export function createRadio() {
  const root = document.querySelector("#set");
  root.innerHTML = `
    <div class="dial">
      <div class="scale" aria-hidden="true"><div class="needle"></div></div>
      <div class="names"></div>
    </div>
    <div class="readout" aria-live="polite" aria-atomic="true">
      <h1><span></span></h1>
      <p><span></span><b data-t="onAir" hidden></b></p>
    </div>
    <div class="controls">
      <button id="prev">${icon("prev")}<span></span></button>
      ${knob()}
      <button id="next">${icon("next")}<span></span></button>
    </div>
    <div class="sound">
      <div role="meter" id="volume" data-label="volume" aria-valuemin="0" aria-valuemax="100">${"<i></i>".repeat(10)}</div>
      <button id="softer" data-t="softer"></button>
      <button id="louder" data-t="louder"></button>
      <button id="power"></button>
    </div>`;
  const find = selector => root.querySelector(selector);
  const names = find(".names"), tune = find("#tuning"), volume = find("#volume");
  const name = find("h1"), relation = find("p span");
  for (let i = 0; i <= 40; i++) {
    const tick = document.createElement("i");
    tick.style.setProperty("left", i * 2.5 + "%");
    if (i % 8 === 0) tick.className = "big";
    find(".scale").append(tick);
  }

  let list = [];
  function stations(items, history) {
    list = items;
    list.forEach((station, i) => {
      let slot = names.children[i];
      if (!slot) {
        slot = document.createElement("div");
        slot.innerHTML = "<button><span></span></button>";
        names.append(slot);
      }
      const button = slot.firstChild;
      button.firstChild.textContent = button.title = local(station.name);
      button.dataset.id = station.id;
      button.classList.toggle("fresh", !!history?.hasNew(station));
    });
    while (names.childElementCount > list.length) names.lastChild.remove();
    placeNames(names, list);
  }

  function dial(freq) {
    root.style.setProperty("--position", (freq - 88) * 5 + "%");
    tune.style.setProperty("--turn", (freq - 98) * 33 + "deg");
    tune.setAttribute("aria-valuenow", freq.toFixed(2));
  }

  function sound(level) {
    Array.from(volume.children).forEach((bar, i) => bar.classList.toggle("filled", i * 10 < level));
    volume.setAttribute("aria-valuenow", level);
    volume.setAttribute("aria-valuetext", level + "%");
  }

  function controls(freq, on, locked) {
    root.classList.toggle("off", !on);
    const power = find("#power");
    const label = t(on ? "turnOff" : "turnOn");
    if (power.textContent !== label) power.textContent = label;
    tune.setAttribute("aria-disabled", locked);
    for (const direction of [-1, 1]) {
      const id = direction < 0 ? "prev" : "next";
      const button = find("#" + id);
      const target = neighbour(freq, list, direction);
      button.disabled = locked || !target;
      const label = local(target?.name);
      if (button.lastElementChild.textContent !== label) button.lastElementChild.textContent = label;
      button.setAttribute("aria-label", target ? t("goTo", target) : t(id));
    }
    for (const button of names.querySelectorAll("button")) button.disabled = locked;
  }

  function identify(station, status, headline, subtitle, live = false) {
    const line = headline || local(station?.name) || t("brand");
    if (name.textContent !== line) {
      name.firstChild.textContent = line;
      fitName(name);
    }
    const sub = subtitle ?? (station ? local(station.relation) : status);
    if (relation.textContent !== sub) relation.textContent = relation.title = sub;
    find("p b").hidden = !live;
    for (const label of names.querySelectorAll("button")) {
      label.setAttribute("aria-pressed", label.dataset.id === station?.id);
      if (label.classList.contains("fresh")) label.setAttribute("aria-label", t("fresh", { name: label.title }));
      else label.removeAttribute("aria-label");
    }
    const text = [Number(tune.getAttribute("aria-valuenow")).toFixed(1), local(station?.name), status].filter(Boolean);
    tune.setAttribute("aria-valuetext", text.join(", "));
  }

  const observer = new ResizeObserver(() => {
    placeNames(names, list);
    fitName(name);
  });
  observer.observe(name);
  document.fonts.addEventListener("loadingdone", () => fitName(name));
  dial(98);
  return { root, find, stations, dial, sound, identify, tune, controls };
}
