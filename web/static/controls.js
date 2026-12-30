import { clamp, jump } from "./tuner.js";

export function neighbour(freq, stations, direction) {
  const target = jump(freq, stations, direction);
  return stations.find(s => s.freq === target && target !== freq) ?? null;
}

export const volumeStep = (level, direction) => clamp(level + 10 * direction, 0, 100);

export function bindKnob(node, { get, set, page, activate }) {
  const min = Number(node.getAttribute("aria-valuemin"));
  const max = Number(node.getAttribute("aria-valuemax"));
  const span = max - min;
  const step = .2;
  let drag;
  function change(value) {
    set(Math.round(clamp(value, min, max) * 1000) / 1000);
  }
  function point(event) {
    const rect = node.getBoundingClientRect();
    const x = event.clientX - rect.left - rect.width / 2;
    const y = event.clientY - rect.top - rect.height / 2;
    return { x, y, angle: Math.atan2(y, x), central: Math.hypot(x, y) < rect.width * .21 };
  }
  node.onpointerdown = event => {
    if (drag || event.button !== 0 || !activate()) return;
    node.setPointerCapture(event.pointerId);
    node.focus({ preventScroll: true });
    const start = point(event);
    drag = { id: event.pointerId, last: start, linear: start.central, value: get() };
  };
  node.onpointermove = event => {
    if (!drag || drag.id !== event.pointerId) return;
    const p = point(event);
    const d = p.angle - drag.last.angle;
    const rotation = Math.atan2(Math.sin(d), Math.cos(d)) * 180 / Math.PI;
    const delta = drag.linear ? ((p.x - drag.last.x) - (p.y - drag.last.y)) * span / 360
      : p.central || drag.last.central ? 0 : rotation * span / 660;
    drag.last = p;
    drag.value = clamp(drag.value + delta, min, max);
    change(drag.value);
  };
  node.onlostpointercapture = () => { drag = null; };
  node.onwheel = event => {
    event.preventDefault();
    if (activate()) change(get() - Math.sign(event.deltaY || event.deltaX) * step);
  };
  node.onkeydown = event => {
    const delta = { ArrowLeft: -1, ArrowDown: -1, ArrowUp: 1, ArrowRight: 1 }[event.key];
    if (!delta && !["PageUp", "PageDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (!activate()) return;
    if (delta) change(get() + step * delta);
    else if (event.key === "Home" || event.key === "End") change(event.key === "Home" ? min : max);
    else page(event.key === "PageUp" ? 1 : -1);
  };
}
