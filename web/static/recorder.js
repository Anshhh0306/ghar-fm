const MAX_SIZE = 4 * 1024 * 1024;
function validate(blob, duration) {
  if (duration < 500) throw new Error("short");
  if (!blob.size || blob.size > MAX_SIZE || !Number.isFinite(duration) || duration > 90000) {
    throw new Error("limits");
  }
  return { blob, duration };
}

export async function record(finish, fail) {
  if (!window.isSecureContext) throw new Error("secure");
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error("unsupported");
  let stream;
  const release = () => stream?.getTracks().forEach(track => track.stop());
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const formats = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/ogg;codecs=opus"];
    const mimeType = formats.find(type => MediaRecorder.isTypeSupported?.(type));
    const rec = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    let start, duration, timer, done = false;
    const parts = [];
    function stop() {
      if (duration !== undefined || done) return;
      duration = Math.min(90000, Math.round(performance.now() - start));
      clearTimeout(timer);
      if (rec.state !== "inactive") rec.stop();
      release();
    }
    rec.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
    rec.onerror = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      release();
      fail("microphone");
    };
    rec.onstop = () => {
      if (done) return;
      stop();
      done = true;
      const blob = new Blob(parts, { type: rec.mimeType || parts[0]?.type || mimeType });
      try { finish(validate(blob, duration)); } catch (e) { fail(e.message); }
    };
    start = performance.now();
    rec.start();
    timer = setTimeout(stop, 89900);
    return stop;
  } catch (e) {
    release();
    throw new Error(["NotAllowedError", "SecurityError"].includes(e.name) ? "allow" : "microphone");
  }
}

export async function chosenClip(blob) {
  validate(blob, 500);
  const ctx = new AudioContext();
  try {
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    return validate(blob, Math.round(buffer.duration * 1000));
  } catch (e) {
    throw new Error(["limits", "short"].includes(e.message) ? e.message : "badAudio");
  } finally {
    ctx.close().catch(() => {});
  }
}
