// A change of station, track or broadcast invalidates pending fetches and timers.
export class Player {
  constructor(engine, now, report) {
    this.engine = engine;
    this.now = now;
    this.report = report;
    this.reset();
  }

  reset() {
    clearTimeout(this.timer);
    this.engine.stop();
    this.ticket = {};
    this.station = this.track = this.show = this.sounding = null;
    this.played = new Set();
    this.report("");
  }

  listen(station) {
    if (this.show || this.station?.id !== station?.id) this.reset();
    this.station = station;
    if (!station) return;
    if (this.track && !station.messages.some(m => m.id === this.track)) {
      this.reset();
      this.station = station;
    }
    if (!this.track && station.messages.length) this.next();
  }

  next() {
    const list = this.station.messages;
    const message = list.find(m => !this.played.has(m.id));
    if (!message) {
      this.played.clear();
      this.timer = setTimeout(() => this.next(), 1600);
      return;
    }
    this.played.add(message.id);
    this.track = message.id;
    const next = list.find(m => !this.played.has(m.id));
    this.start(message.id, () => {
      this.timer = setTimeout(() => this.next(), 380);
    });
    if (next) this.preload(next.id);
  }

  preload(id) { this.engine.load(id).catch(() => {}); }

  broadcast(show, item, force = false) {
    const id = item.message_id;
    if (!force && this.show?.starts_at_ms === show.starts_at_ms && this.track === id) return;
    this.reset();
    this.show = show;
    this.track = id;
    this.start(id, () => {}, item);
    const next = show.items.find(i => i.offset_ms > item.offset_ms);
    if (next) this.preload(next.message_id);
  }

  async start(id, done, item) {
    const ticket = this.ticket = {};
    this.report("loading");
    try {
      const buffer = await this.engine.load(id);
      if (this.ticket !== ticket) return;
      // Decoding may outlast a whole item. Seek against the clock after it finishes.
      const elapsed = item ? this.now() - this.show.starts_at_ms - item.offset_ms : 0;
      if (item && elapsed >= item.duration_ms) return;
      this.sounding = id;
      this.engine.play(buffer, Math.max(0, elapsed) / 1000, () => {
        if (this.ticket !== ticket) return;
        this.sounding = null;
        this.report("");
        done();
      }, Math.max(0, -elapsed) / 1000);
      if (this.sounding) this.report("playing");
    } catch (e) {
      if (this.ticket !== ticket) return;
      this.sounding = null;
      this.report(e.message === "connection" ? "connection" : "badAudio");
      this.timer = setTimeout(() => {
        if (this.show && e.message === "connection") this.start(id, done, item);
        else done();
      }, 1800);
    }
  }
}
