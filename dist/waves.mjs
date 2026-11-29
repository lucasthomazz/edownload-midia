const palettes = {
  tiktok: [[178, 345, 184], -.32, 1.4],
  x: [[218, 225, 210], .42, .65],
  idle: [[260, 301, 224], 0.19, 1],
  youtube: [[354, 14, 325], 0.36, 1.3],
  spotify: [[147, 176, 102], -0.18, 0.8],
  instagram: [[316, 26, 264], 0.28, 1.1]
};

function blendHue(from, to, amount) {
  return (from + (((to - from + 540) % 360) - 180) * amount + 360) % 360;
}

const profiles = {
  tiktok: (x, wave, ripple, band) => .56 + (band - 1) * .19 + wave * .18 + ripple * .09,
  x: (x, wave, ripple, band) => .52 + (band - 1) * (.4 - x) + wave * .04,
  idle: (x, wave, ripple, band, depth) =>
    .56 + (band - 1) * .22 + wave * (.16 + depth * .07) + ripple * .05,
  youtube: (x, wave, ripple, band, depth) =>
    .65 + (band - 1) * .12 + wave * .06 + ripple * (.035 + depth * .025),
  spotify: (x, wave, ripple, band) =>
    .62 + (band - 1) * .16 + wave * .06 + ripple * (.15 * Math.sin(Math.PI * x)),
  instagram: (x, wave, ripple, band, depth) =>
    .5 + (band - 1) * .19 + wave * .13 + ripple * .08 + (x - .5) ** 2 * (depth - .8)
};

export function animateWaves(canvas) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const scene = canvas.parentElement;
  const viewport = window.visualViewport;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const compactScreen = matchMedia('(max-width: 600px), (pointer: coarse)');
  const layers = Object.entries(profiles);
  const hues = [...palettes.idle[0]];
  let tilt = palettes.idle[1];
  let speed = 1;
  let phase = 0;
  let previousTime;
  const weights = { idle: 1, youtube: 0, spotify: 0, instagram: 0, x: 0, tiktok: 0 };
  let frame;
  let measure = true;
  let width = 0;
  let height = 0;
  let scale = 1;
  let visibleRight = 0;
  let visibleBottom = 0;

  function resizeCanvas() {
    const normalScale = viewport && Math.abs(viewport.scale - 1) < .01;
    const right = normalScale ? Math.ceil(viewport.width + Math.max(0, viewport.offsetLeft)) : 0;
    const bottom = normalScale ? Math.ceil(viewport.height + Math.max(0, viewport.offsetTop)) : 0;
    if (right !== visibleRight || bottom !== visibleBottom) {
      scene.style.setProperty('--visible-right', right + 'px');
      scene.style.setProperty('--visible-bottom', bottom + 'px');
      visibleRight = right;
      visibleBottom = bottom;
    }
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    scale = Math.min(devicePixelRatio || 1, 1.6);
    const pixelsWide = Math.round(width * scale);
    const pixelsHigh = Math.round(height * scale);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    measure = false;
  }

  function draw(time) {
    frame = undefined;
    if (document.hidden) return;
    if (!measure && compactScreen.matches && !reducedMotion.matches && previousTime !== undefined && time - previousTime < 32) {
      requestDraw();
      return;
    }
    if (measure) resizeCanvas();
    if (!width || !height) return;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);

    const elapsed = Math.min(50, time - (previousTime ?? time));
    previousTime = time;
    const theme = document.body.dataset.theme;
    const still = reducedMotion.matches;
    const [targetHues, targetTilt, targetSpeed] = palettes[theme];
    const amount = still ? 1 : 1 - Math.exp(-elapsed / 420);
    for (const key of Object.keys(weights)) {
      weights[key] += (Number(key === theme) - weights[key]) * amount;
    }
    const visibleLayers = layers.filter(([key]) => weights[key] > .001);
    const strands = compactScreen.matches ? 16 : 21;
    const segments = Math.max(24, Math.min(84, Math.ceil(width / 10)));
    const portraitSpread = Math.min(1, Math.max(0, (height / width - 1.35) / .65));
    tilt += (targetTilt - tilt) * amount;
    speed += (targetSpeed - speed) * amount;
    phase += still ? 0 : elapsed * .00055 * speed;

    // Soft travelling highlights trace the crests of each ribbon.
    const lightPosition = .5 + .22 * Math.sin(phase * .56);
    targetHues.forEach((target, band) => {
      const hue = hues[band] = blendHue(hues[band], target, amount);
      const portraitCenter = .16 + band * .325;
      const drift = Math.sin(phase * .72 + band * 2.1) * .05;
      const centerX = width * (.13 + band * .36 + drift * portraitSpread);
      const baseGlowY = band === 1 ? .18 + weights.youtube * .45 : .83 - weights.instagram * band * .23;
      const centerY = height * (baseGlowY + (portraitCenter - baseGlowY + drift) * portraitSpread);
      const radius = Math.max(width * .43, height * .43);
      const glow = context.createRadialGradient(centerX, centerY, 0, centerX, centerY, radius);
      glow.addColorStop(0, `hsla(${hue}, 85%, 49%, .27)`);
      glow.addColorStop(1, `hsla(${hue}, 85%, 49%, 0)`);
      context.fillStyle = glow;
      context.fillRect(0, 0, width, height);

      const ribbon = context.createLinearGradient(0, 0, width, height * .32);
      const lowerRibbon = band === 2 ? portraitSpread : 0;
      ribbon.addColorStop(0, `hsla(${hue}, 92%, 67%, ${.02 + lowerRibbon * .06})`);
      ribbon.addColorStop(.25, `hsla(${hue}, 96%, 70%, ${.3 + lowerRibbon * .08})`);
      ribbon.addColorStop(lightPosition, `hsla(${hue}, 100%, 84%, ${.48 + lowerRibbon * .14})`);
      ribbon.addColorStop(.78, `hsla(${(hue + 24) % 360}, 95%, 76%, ${.19 + lowerRibbon * .14})`);
      ribbon.addColorStop(1, `hsla(${hue}, 95%, 65%, ${.02 + lowerRibbon * .06})`);
      context.strokeStyle = ribbon;
      context.lineWidth = .85;

      const ribbonCenter = visibleLayers.reduce((position, [key, profile]) =>
        position + weights[key] * profile(.5, 0, 0, band, .5), 0);
      const ribbonOffset = (portraitCenter - ribbonCenter) * portraitSpread;
      for (let strand = 0; strand < strands; strand++) {
        const depth = strand / (strands - 1);
        context.beginPath();
        for (let point = 0; point <= segments; point++) {
          const x = point / segments;
          const wave = Math.sin(x * 5.1 + phase + band * 1.85 + depth * .8);
          const ripple = Math.cos(x * 9 - phase * .68 + band + depth * 1.3);
          let y = ribbonOffset + (x - .5) * tilt + (depth - .5) * .105;
          for (const [key, profile] of visibleLayers) {
            y += weights[key] * profile(x, wave, ripple, band, depth);
          }
          point ? context.lineTo(x * width, y * height) : context.moveTo(0, y * height);
        }
        context.stroke();
      }
    });

    if (!still) requestDraw();
  }

  function requestDraw() {
    if (frame === undefined && !document.hidden) frame = requestAnimationFrame(draw);
  }
  function onResize() {
    measure = true;
    requestDraw();
  }
  new MutationObserver(() => { if (reducedMotion.matches) requestDraw(); })
    .observe(document.body, { attributeFilter: ['data-theme'] });
  if ('ResizeObserver' in window) new ResizeObserver(onResize).observe(scene);
  addEventListener('resize', onResize);
  viewport?.addEventListener('resize', onResize);
  viewport?.addEventListener('scroll', onResize);
  document.addEventListener('visibilitychange', () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    previousTime = undefined;
    onResize();
  });
  reducedMotion.addEventListener('change', requestDraw);
  requestDraw();
}
