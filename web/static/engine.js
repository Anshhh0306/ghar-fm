import { audioBytes } from "./api.js";

function band(context, type, frequency, q = .7) {
  const filter = context.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  filter.Q.value = q;
  return filter;
}

function connect(...nodes) {
  nodes.slice(1).forEach((node, i) => nodes[i].connect(node));
}

function noise(context) {
  const buffer = context.createBuffer(1, context.sampleRate * 8, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let level = .7, target = .7;
  for (let i = 0; i < samples.length; i++) {
    if (i % 16000 === 0) target = .55 + Math.random() * .45;
    level += (target - level) * .00025;
    samples[i] = (Math.random() * 2 - 1) * level;
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.start();
  return source;
}

// A low hum, a slightly split prime (the slow beating of bronze), then
// progressively shorter upper modes. Each row is ratio, level and decay.
const modes = [
  [.501, .57, .96], [1, 1, 1], [1.004, .35, .81], [1.197, .34, .63],
  [1.506, .19, .54], [2.013, .5, .52], [2.026, .19, .4], [2.74, .35, .46],
  [4.18, .28, .32], [5.43, .24, .18], [7.16, .17, .09]
];

export function bellSamples(closing, rate = 24000) {
  const samples = new Float32Array(rate * (closing ? 6 : 5));
  function strike(start, steps, level, sustain) {
    const pitch = 293.665 * 2 ** (steps / 12);
    const first = Math.round(start * rate);
    const end = Math.min(samples.length, first + Math.round(6 * sustain * rate));
    for (const [ratio, weight, decay] of modes) {
      // A damped sine by recurrence keeps synthesis out of the audio thread.
      const angle = 2 * Math.PI * pitch * ratio / rate;
      const fall = Math.exp(-1 / (decay * sustain * rate));
      const a = 2 * fall * Math.cos(angle), b = fall * fall;
      const attack = rate * (ratio < 2 ? .028 : .009);
      let x = 0, prev = -Math.sin(angle) * weight * level;
      for (let i = first; i < end; i++) {
        const envelope = Math.min(1, (i - first) / attack, (end - 1 - i) / (.32 * rate));
        samples[i] += x * envelope * (2 - envelope);
        const next = a * x - b * prev;
        prev = x;
        x = next;
      }
    }
  }
  if (!closing) strike(0, 0, .11, 1);
  else {
    // D major pentatonic, with a little space before the chord opens out.
    strike(0, -5, .117, .6);
    strike(.64, 0, .108, .57);
    strike(1.09, 2, .086, .48);
    strike(1.47, 4, .102, .55);
    strike(2.19, 7, .092, .54);
    strike(3.03, -12, .085, .66);
    strike(3.06, -5, .064, .62);
    strike(3.10, 4, .057, .58);
    strike(3.16, 12, .054, .55);
  }
  return samples;
}

export class Engine {
  constructor() {
    const ctx = this.context = new AudioContext();
    this.cache = new Map();
    this.master = ctx.createGain();
    this.master.gain.value = .75;
    this.master.connect(ctx.destination);
    this.hiss = ctx.createGain();
    this.whistle = ctx.createGain();
    this.voice = ctx.createGain();
    this.hiss.gain.value = this.whistle.gain.value = this.voice.gain.value = 0;
    this.noise = noise(ctx);
    connect(this.noise, band(ctx, "bandpass", 1350, .65), this.hiss, this.master);
    this.osc = ctx.createOscillator();
    this.osc.start();
    connect(this.osc, this.whistle, this.master);
    this.input = band(ctx, "highpass", 160);
    const warmth = ctx.createWaveShaper();
    warmth.curve = Float32Array.from({ length: 2049 }, (_, i) => Math.tanh(1.35 * (i / 1024 - 1)));
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.ratio.value = 3;
    compressor.knee.value = 12;
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 512;
    this.samples = new Float32Array(this.meter.fftSize);
    connect(this.input, band(ctx, "lowpass", 5500), warmth, compressor, this.voice, this.meter, this.master);
  }

  unlock() {
    const ctx = this.context;
    const resumed = ctx.resume();
    // Start a source inside the same tap, even if resume is still pending on iOS.
    const silent = ctx.createBufferSource();
    silent.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    silent.connect(ctx.destination);
    silent.start();
    return resumed;
  }

  adjust(param, value, time = .035) {
    param.setTargetAtTime(value, this.context.currentTime, time);
  }

  signal(s, on = true) {
    this.adjust(this.hiss.gain, on ? .3 * (1 - s) : 0);
    this.adjust(this.whistle.gain, on ? .006 * Math.sin(Math.PI * s) ** 2 : 0);
    this.adjust(this.osc.frequency, 380 + 1160 * (1 - s), .055);
    this.adjust(this.voice.gain, on ? s ** 1.6 : 0);
  }

  volume(value) { this.adjust(this.master.gain, value / 100, .018); }

  bells(show, now) {
    this.ring("opening", show?.starts_at_ms, now);
    this.ring("closing", show?.ends_at_ms, now);
  }

  ring(name, at, now) {
    const ctx = this.context;
    const closing = name === "closing";
    const elapsed = (now() - at) / 1000;
    const due = elapsed >= -.35 && elapsed < (closing ? 6 : 5) && ctx.state === "running";
    const old = this[name];
    if (old) {
      if (due && Math.abs(ctx.currentTime - elapsed - old.start) < .05) return;
      old.gain.gain.setTargetAtTime(0, ctx.currentTime, .003);
      old.source.stop(ctx.currentTime + .018);
      this[name] = null;
    }
    if (!due) return;
    const samples = bellSamples(closing);
    const buffer = ctx.createBuffer(1, samples.length, 24000);
    buffer.getChannelData(0).set(samples);
    const source = ctx.createBufferSource(), gain = ctx.createGain();
    source.buffer = buffer;
    connect(source, gain, this.master);
    // Seek after synthesis, just as the player does after decoding a voice.
    const position = (now() - at) / 1000;
    if (position >= buffer.duration) return;
    const start = ctx.currentTime - position;
    if (position > 0) {
      gain.gain.value = 0;
      gain.gain.setTargetAtTime(1, ctx.currentTime, .004);
    }
    source.start(Math.max(ctx.currentTime, start), Math.max(0, position));
    this[name] = { start, source, gain };
  }

  click(level = 1) {
    const ctx = this.context;
    const gain = ctx.createGain();
    const filter = band(ctx, "bandpass", 850, 1.8);
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(.45 * level, now);
    gain.gain.exponentialRampToValueAtTime(.001, now + .026);
    gain.gain.setValueAtTime(.18 * level, now + .031);
    gain.gain.exponentialRampToValueAtTime(.001, now + .063);
    connect(this.noise, filter, gain, this.master);
    setTimeout(() => { this.noise.disconnect(filter); filter.disconnect(); gain.disconnect(); }, 125);
  }

  level() {
    this.meter.getFloatTimeDomainData(this.samples);
    const power = this.samples.reduce((sum, x) => sum + x * x, 0);
    return Math.min(1, Math.sqrt(power / this.samples.length) * 5);
  }

  load(id) {
    if (!this.cache.has(id)) {
      // Bound decoded PCM memory even when the family has long recordings.
      if (this.cache.size >= 4) this.cache.delete(this.cache.keys().next().value);
      const promise = audioBytes(id).then(bytes => this.context.decodeAudioData(bytes))
        .catch(e => {
          if (this.cache.get(id) === promise) this.cache.delete(id);
          throw new Error(e.message === "connection" ? "connection" : "badAudio");
        });
      this.cache.set(id, promise);
    }
    return this.cache.get(id);
  }

  stop() {
    if (!this.source) return;
    this.source.onended = null;
    this.source.stop();
    this.source.disconnect();
    this.source = null;
  }

  play(buffer, position, ended, delay = 0) {
    this.stop();
    if (position >= buffer.duration) { ended(); return; }
    const source = this.source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.input);
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      ended();
    };
    source.start(this.context.currentTime + delay, position);
  }
}
