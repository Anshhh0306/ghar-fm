import { t } from "./i18n.js";

export const icons = {
  power: '<path d="M12 2v10M6 5a9 9 0 1 0 12 0"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>',
  prev: '<path d="m15 5-7 7 7 7"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  done: '<path d="m3 12 6 6L21 5"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="1" fill="currentColor"/>'
};

export function icon(key) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg>`;
}

const slider = (id, min, max, value) => `
  <div id="${id}" class="knob" role="slider" tabindex="0" aria-valuemin="${min}"
       aria-valuemax="${max}" aria-valuenow="${value}" data-label="${id}">
    <div class="rim"><div class="cap"><i></i></div></div>
  </div>`;

export function createRadio() {
  const root = document.querySelector("#set");
  root.innerHTML = `
    <div class="feet"></div>
    <div class="cabinet">
      <svg class="grain" aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 800 440">
        <filter id="wood" x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency=".007 .34" numOctaves="4" seed="7"/>
          <feColorMatrix type="saturate" values="0"/>
          <feComponentTransfer><feFuncR type="linear" slope="3" intercept="-1"/>
            <feFuncG type="linear" slope="3" intercept="-1"/>
            <feFuncB type="linear" slope="3" intercept="-1"/>
            <feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer>
        </filter>
        <rect width="100%" height="100%" filter="url(#wood)"/>
      </svg>
      <div class="speaker">
        <div class="cloth"></div>
        <div class="crest" aria-hidden="true"><span lang="en">Ghar FM</span></div>
        <div class="slats"></div>
      </div>
      <div class="dial">
        <div class="scale" aria-hidden="true">
          <div class="ticks"></div>
          <div class="names"></div>
          <div class="needle"></div>
        </div>
      </div>
      <div class="eye" aria-hidden="true"><div class="tube"></div></div>
      <div class="readout">
        <div class="frequency" dir="ltr"><b></b> MHz</div>
        <div class="on-air" data-t="onAir"></div>
        <div class="identity" aria-live="polite" aria-atomic="true">
          <h1></h1>
          <p></p>
        </div>
      </div>
      <div class="switches">
        <button id="power" data-label="power" aria-pressed="false">${icon('power')}</button>
        <div class="volume-wrap">
          ${slider('volume', 0, 100, 75)}
          <span data-t="volume"></span>
        </div>
      </div>
      <div class="controls">
        <button id="prev" data-label="prev">${icon('prev')}</button>
        <div class="wheel">
          ${slider('tuning', 88, 108, 98)}
          <span data-t="tuning"></span>
        </div>
        <button id="next" data-label="next">${icon('next')}</button>
      </div>
    </div>`;
  const find = selector => root.querySelector(selector);
  const ticks = find(".ticks");
  for (let i = 0; i <= 100; i++) {
    const tick = document.createElement("i");
    tick.style.setProperty("left", i + "%");
    if (i % 10 === 0) tick.textContent = 88 + i / 5;
    ticks.append(tick);
  }
  const names = find(".names");
  const tune = find("#tuning");
  const volume = find("#volume");
  const name = find("h1");
  const relation = find("p");
  function stations(list, history) {
    names.replaceChildren();
    const edges = [0, 0, 0];
    list.forEach((station, i) => {
      const label = document.createElement("span");
      const x = ((station.freq - 88) * 5 + 4) / 1.08;
      const row = i % 3;
      const count = Math.ceil((list.length - row) / 3);
      const width = Math.min(38, 100 / count);
      // Reserve enough room for the remaining names even at the ends of the scale.
      const right = 100 - width * (count - Math.floor(i / 3));
      const left = Math.min(right, Math.max(edges[row], x - width / 2));
      edges[row] = left + width;
      const text = document.createElement("b");
      text.textContent = station.name;
      label.append(text);
      label.dataset.id = station.id;
      label.classList.toggle("fresh", !!history?.hasNew(station));
      const anchor = Math.max(left, Math.min(left + width, x));
      label.style.setProperty("left", anchor + "%");
      label.style.setProperty("--align", (left - anchor) * 100 / width + "%");
      label.style.setProperty("max-width", width + "%");
      label.style.setProperty("--row", row);
      label.title = station.name;
      names.append(label);
    });
  }
  function dial(freq, strength) {
    root.style.setProperty("--position", (freq - 88) * 5 + "%");
    root.style.setProperty("--arc", (1 - strength) * 75 + 2 + "deg");
    tune.style.setProperty("--turn", (freq - 98) * 33 + "deg");
    tune.setAttribute("aria-valuenow", freq.toFixed(2));
    find(".frequency b").textContent = freq.toFixed(1);
  }
  function sound(level) {
    volume.style.setProperty("--turn", (level - 50) * 2.7 + "deg");
    volume.setAttribute("aria-valuenow", level);
    volume.setAttribute("aria-valuetext", level + "%");
  }
  function identify(station, status, headline, subtitle) {
    const line = headline || station?.name || t("brand");
    if (name.textContent !== line) {
      name.textContent = line;
      name.title = line;
      name.classList.toggle("long", line.length > 10);
    }
    const sub = subtitle ?? (station ? station.relation : status);
    if (relation.textContent !== sub) relation.textContent = sub;
    for (const label of names.children) {
      label.classList.toggle("tuned", label.dataset.id === station?.id);
    }
    const text = [Number(tune.getAttribute("aria-valuenow")).toFixed(1), station?.name, status].filter(Boolean);
    tune.setAttribute("aria-valuetext", text.join(", "));
  }
  sound(75);
  dial(98, 0);
  return { root, find, stations, dial, sound, identify, tune, volume };
}
