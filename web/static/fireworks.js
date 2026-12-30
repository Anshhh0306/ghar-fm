const gold = "#ffb454", green = "#6dffa0", red = "#ff5a43", ivory = "#fff0cf";
// Burst time, place on the screen (0 to 1), size and light.
const shells = [
  [.3, .5, .1, 1.15, gold], [.75, .08, .2, .9, red], [1.1, .92, .16, .95, green],
  [1.6, .3, .07, .8, ivory], [2, .74, .09, 1, gold], [2.5, .04, .36, .9, green],
  [2.85, .96, .34, .9, red], [3.3, .5, .06, 1.2, ivory], [3.75, .16, .12, .9, gold],
  [4.05, .85, .13, .9, green], [4.35, .5, .1, 1.25, gold]
];
const life = 1.6;

// The same rays serve every shell. Random speeds fill the burst instead of drawing a ring.
const rays = Array.from({ length: 84 }, (_, i) => {
  const angle = i * 2.39996, speed = .2 + .9 * Math.sqrt(Math.random());
  return { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed, life: 1 + Math.random() * .6 };
});

function shell(ctx, x, y, radius, color, age) {
  if (age < 0) {
    const fall = age * age * radius * 6;
    ctx.fillStyle = ivory;
    for (let i = 0; i < 12; i++) {
      ctx.globalAlpha = .8 * (1 - i / 12);
      ctx.fillRect(x - 1, y + fall + i * 4, 2, 4);
    }
    return;
  }
  if (age < .6) {
    const light = radius * 1.5;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, light);
    glow.addColorStop(0, color + "88");
    glow.addColorStop(.35, color + "2e");
    glow.addColorStop(1, color + "00");
    ctx.fillStyle = glow;
    ctx.globalAlpha = 1 - age / .6;
    ctx.fillRect(x - light, y - light, light * 2, light * 2);
  }
  // Drag slows the sparks while gravity bends their trails downwards.
  const at = time => 1 - Math.exp(-3.4 * time), drop = time => radius * .3 * time * time;
  const before = Math.max(0, age - .13);
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(1.4, radius / 75);
  rays.forEach((ray, i) => {
    if (age >= ray.life) return;
    const left = 1 - age / ray.life;
    ctx.globalAlpha = Math.min(1, left * 1.7) * (left < .45 && (i + Math.floor(age * 22)) % 3 === 0 ? .25 : 1);
    ctx.strokeStyle = age < .16 || i % 7 === 0 ? ivory : color;
    ctx.beginPath();
    ctx.moveTo(x + ray.x * radius * at(before), y + ray.y * radius * at(before) + drop(before));
    ctx.lineTo(x + ray.x * radius * at(age), y + ray.y * radius * at(age) + drop(age));
    ctx.stroke();
  });
}

export function fireworks(root, now) {
  let start, quiet, canvas, ctx, frame, radius;
  function resize() {
    // Sparks stay sharp on phones without filling a huge canvas.
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    ctx.scale(dpr, dpr);
    radius = Math.min(230, Math.max(110, Math.min(innerWidth, innerHeight) * .3));
  }
  function draw() {
    const time = (now() - start) / 1000;
    if (time >= 6 || time < 0) return show(null);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    let flash;
    for (const [at, x, y, size, color] of shells) {
      const age = time - at;
      if (age < -.3 || age >= life) continue;
      shell(ctx, innerWidth * x, innerHeight * y, radius * size, color, age);
      if (age >= 0 && age < .1) flash = color;
    }
    if (flash) root.style.setProperty("--flash", flash);
    root.classList.toggle("burst", !!flash);
    frame = requestAnimationFrame(draw);
  }
  function show(at, reduced) {
    if (start === at && quiet === reduced) return;
    start = at;
    quiet = reduced;
    if (canvas) {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      canvas.width = 0;
      canvas.remove();
      canvas = ctx = null;
      root.classList.remove("burst");
      root.style.removeProperty("--flash");
    }
    root.classList.toggle("glow", at !== null && reduced);
    if (at === null || reduced) return;
    canvas = document.createElement("canvas");
    canvas.className = "fireworks";
    canvas.setAttribute("aria-hidden", "true");
    ctx = canvas.getContext("2d");
    if (!ctx) return;
    document.body.append(canvas);
    resize();
    window.addEventListener("resize", resize);
    draw();
  }
  return show;
}
