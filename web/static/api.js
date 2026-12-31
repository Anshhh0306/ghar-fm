import { clockOffset } from "./tuner.js";

export const key = () => location.hash.slice(1);
// Demo keys start with "demo". A radio page without a key is the same: nobody's radio yet.
export const isDemo = () => !key() || key().startsWith("demo");
export const link = (page, secret) => `${location.origin}/${page}#${secret}`;
// The browser that made the family knows both keys, so its radio can link back to the Studio.
export function remember(radio, studio) {
  try {
    localStorage.setItem("studio:" + radio, studio);
    localStorage.setItem("radio:" + studio, radio);
    return true;
  } catch { return false; /* Storage may be disabled. */ }
}
export function recall(role, secret) {
  try { return localStorage.getItem(role + ":" + secret); } catch { return null; }
}
export function forget(radio) {
  try {
    localStorage.removeItem("radio:" + recall("studio", radio));
    localStorage.removeItem("studio:" + radio);
  } catch { /* Storage may be disabled. */ }
}
// The new key is made here, not on the server. If the answer gets lost on the way,
// this browser still holds the key and can check whether the swap happened.
export async function renew(role) {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const random = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
  const fresh = isDemo() ? "demo" + random.slice(4) : random;
  try {
    await request("links/" + role, "PUT", { key: fresh });
  } catch (e) {
    if (e.message !== "connection") throw e;
    for (let tries = 0; ; tries++) {
      try {
        await request("family", "GET", undefined, { secret: fresh });
        break;
      } catch (check) {
        if (check.message !== "connection" || tries === 9) throw e;
        await new Promise(done => setTimeout(done, 2000));
      }
    }
  }
  return fresh;
}
export const pathId = id => encodeURIComponent(id);

function reason(status, path) {
  if (status === 401 || status === 403) return "wrongKey";
  if (status === 404) return "missing";
  if (status === 429) return "wait";
  if (path.startsWith("wallpaper") && [409, 413, 415].includes(status)) return "badPhoto";
  if (status === 409 && path === "stations") return "stationLimit";
  if (status === 409) return path === "broadcast" ? "needMessage" : "full";
  if (status === 413) return "limits";
  if (status === 415) return "badAudio";
  return status >= 500 ? "connection" : "invalid";
}

export async function request(path, method = "GET", data, { etag, by, audio, photo, timeout = 15000, secret = key() } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const headers = {};
  if (secret && !["time", "families", "demo"].includes(path)) {
    if (!/^[A-Za-z0-9_-]+$/.test(secret)) {
      clearTimeout(timer);
      throw new Error("wrongKey");
    }
    headers["X-Ghar-Key"] = secret;
  }
  if (etag) headers["If-None-Match"] = etag;
  if (by) headers["X-Ghar-By"] = encodeURIComponent(by);
  let body = data;
  if (data && !(data instanceof Blob)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(data);
  }
  try {
    const result = await fetch("/api/" + path, {
      method, headers, body, signal: controller.signal, cache: "no-store", credentials: "omit", redirect: "error"
    });
    if (result.status === 304 || result.status === 204) return {};
    if (!result.ok) throw new Error(reason(result.status, path), { cause: result.status });
    const value = audio ? await result.arrayBuffer() : photo ? await result.blob() : await result.json();
    return { value, etag: result.headers.get("ETag") };
  } catch (e) {
    if (typeof e.cause === "number") throw e;
    throw new Error("connection");
  } finally {
    clearTimeout(timer);
  }
}

export const audioBytes = async id => (await request("audio/" + pathId(id), "GET", undefined,
  { audio: true, timeout: 45000 })).value;

export function sendClip(path, clip, secret) {
  const { by, ...about } = clip.reply ?? {};
  return request(path + "?" + new URLSearchParams({ duration_ms: clip.duration, ...about }), "POST", clip.blob, { by, timeout: 90000, secret });
}

// How far this device's clock is from the server's, or null when the server cannot be reached.
export async function measureClock() {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = Date.now();
    try {
      const { value } = await request("time", "GET", undefined, { timeout: 3200 });
      samples.push({ start, end: Date.now(), now_ms: value.now_ms });
    } catch { /* Keep the last good estimate when offline. */ }
  }
  return samples.length ? clockOffset(samples) : null;
}

export function watchFamily(role, receive, error, now = Date.now) {
  let etag, running = false, pending = false;
  const original = key();
  async function poll(force = false) {
    if (original !== key()) return;
    if (running) { pending ||= force; return; }
    running = true;
    try {
      const response = await request("family", "GET", undefined, { etag, timeout: 10000 });
      if (original !== key()) return;
      if (response.value && response.value.role !== role) throw new Error("wrongKey");
      error("");
      if (response.value) {
        receive(response.value);
        etag = response.etag;
      }
    } catch (e) {
      error(e.message === "wrongKey" ? "wrongKey" : "offline");
    } finally {
      running = false;
      if (pending) { pending = false; poll(); }
    }
  }
  // Radios pass the server clock, so they all check, and change, at the same moment.
  const next = () => setTimeout(() => { poll(); next(); }, 2000 - now() % 2000);
  next();
  window.addEventListener("online", () => poll(true));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(true); });
  poll();
  return () => poll(true);
}

window.addEventListener("hashchange", () => location.reload());
