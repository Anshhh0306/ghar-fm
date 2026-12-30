export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const onDial = freq => clamp(freq, 88, 108);

export function nearestStation(freq, stations) {
  return stations.reduce((best, s) =>
    !best || Math.abs(s.freq - freq) < Math.abs(best.freq - freq) ? s : best, null);
}

export function snap(freq, station) {
  return station && Math.abs(freq - station.freq) <= .15 + 1e-9 ? station.freq : onDial(freq);
}

export function signalStrength(freq, station) {
  if (!station) return 0;
  const x = clamp((1.1 - Math.abs(station.freq - freq)) / .95, 0, 1);
  return x * x * (3 - 2 * x);
}

export function jump(freq, stations, direction) {
  const order = [...stations].sort((a, b) => direction * (a.freq - b.freq));
  return (order.find(s => direction * (s.freq - freq) > 1e-9) || order[0])?.freq ?? freq;
}

export function broadcastPosition(broadcast, now) {
  if (!broadcast || now < broadcast.starts_at_ms || now >= broadcast.ends_at_ms) return null;
  const elapsed = now - broadcast.starts_at_ms;
  const item = broadcast.items.find(i => elapsed >= i.offset_ms && elapsed < i.offset_ms + i.duration_ms);
  return item ? { item, position: elapsed - item.offset_ms } : { item: null, position: 0 };
}

export function broadcastPhase(show, now) {
  const remaining = show?.starts_at_ms - now;
  const countdown = remaining > 0 && remaining <= 60000 ? Math.ceil(remaining / 1000) : 0;
  const moment = broadcastPosition(show, now);
  const closing = now >= show?.ends_at_ms && now < show.ends_at_ms + 6000;
  const celebration = closing ? show.ends_at_ms : moment && remaining > -6000 ? show.starts_at_ms : null;
  // Cue the first voice just before zero and each following voice during the gap.
  let cue = moment?.item || null;
  if (!cue && (moment || (remaining > 0 && remaining <= 350))) {
    cue = show.items.find(i => show.starts_at_ms + i.offset_ms > now);
  }
  return { countdown, moment, cue, closing, celebration };
}

export function clockOffset(samples) {
  const best = samples.reduce((a, b) => !a || b.end - b.start < a.end - a.start ? b : a, null);
  return best ? best.now_ms - (best.start + best.end) / 2 : 0;
}
