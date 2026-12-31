// HydraBear visualizer probe for the Cast player. Loaded ONLY when HydraBear asks (a PROBE message on the player's
// channel, sent by dev/VizProbe.java); the everyday player never loads it. Question it answers: can this device draw
// the web app's visualizers? It measures, on this device's own screen:
//   env       WebGL2 / WebGL1, the GPU's name, screen size, cores, memory, Web Audio, captureStream
//   media     whether Web Audio can hear a media element (createMediaElementSource and captureStream)
//   2d        a canvas scene like the app's 2D visualizers (gradients, glow, additive blend, 64 bands)
//   milkdrop  real MilkDrop presets through Butterchurn -- the same vendored library and preset pack the app uses,
//             at full size and at half size
// Everything is silent (the test sound goes to a zero-gain node). Each result goes back as it finishes:
//   {type:"PROBE_STEP", id, step, at, ...}, then {type:"PROBE_DONE", id, ms}.
// Never put anything secret in this file: it is public (GitHub Pages).
window.hbVizProbe = (window.hbProbe = window.hbProbe || {}).viz = async function (say, opts) {
  const id = opts.id;
  const secs = Math.max(3, Math.min(15, Number(opts.secs) || 8));
  const base = opts.base;
  const t0 = performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const errText = (e) => String((e && e.message) || e).slice(0, 300);
  const step = (name, data) => say(Object.assign({ type: "PROBE_STEP", id, step: name, at: Math.round(performance.now() - t0) }, data));
  const pct = (a, p) => (a.length ? Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))] * 10) / 10 : 0);
  const loadScript = (src) => new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res; s.onerror = () => rej(new Error("couldn't load " + src.split("/").pop()));
    document.head.appendChild(s);
  });

  // ---- the stage: covers the player while the test runs ----
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;z-index:2147483600;background:#000;";
  const label = document.createElement("div");
  label.style.cssText = "position:absolute;left:3vw;top:3vh;z-index:2;font:600 3vh system-ui;color:#7fe08a;text-shadow:0 0 6px #000";
  host.appendChild(label);
  document.body.appendChild(host);
  const W = Math.round(innerWidth), H = Math.round(innerHeight);
  const newCanvas = (w, h) => {
    const c = document.createElement("canvas");
    c.width = w || W; c.height = h || H;
    c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
    host.appendChild(c);
    return c;
  };

  // ---- env ----
  const env = { page: location.pathname, ua: navigator.userAgent, screen: screen.width + "x" + screen.height,
    view: W + "x" + H, dpr: devicePixelRatio, cores: navigator.hardwareConcurrency || 0, memGB: navigator.deviceMemory || 0 };
  try { if (performance.memory) env.heapLimitMB = Math.round(performance.memory.jsHeapSizeLimit / 1048576); } catch (e) {}
  const gl2 = document.createElement("canvas").getContext("webgl2");
  const gl1 = gl2 || document.createElement("canvas").getContext("webgl");
  env.webgl2 = !!gl2;
  env.webgl1 = !!gl1;
  if (gl1) {
    const dbg = gl1.getExtension("WEBGL_debug_renderer_info");
    env.gpu = String(dbg ? gl1.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl1.getParameter(gl1.RENDERER));
    env.gpuVendor = String(dbg ? gl1.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl1.getParameter(gl1.VENDOR));
    env.maxTexture = gl1.getParameter(gl1.MAX_TEXTURE_SIZE);
    if (gl2) env.floatTargets = !!gl2.getExtension("EXT_color_buffer_float");
  }
  [gl2, gl1].forEach((g) => { try { const x = g && g.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); } catch (e) {} });
  const AC = window.AudioContext || window.webkitAudioContext;
  env.audioContext = !!AC;
  env.captureStream = typeof HTMLMediaElement.prototype.captureStream === "function";
  step("env", env);

  // ---- test sound: a 120 bpm bass pulse + a chord, into an analyser, out through a zero gain (silent) ----
  let ac = null, an = null, feed = null, sink = null;
  if (AC) {
    try {
      ac = new AC();
      try { await ac.resume(); } catch (e) {}
      sink = ac.createGain(); sink.gain.value = 0; sink.connect(ac.destination);
      an = ac.createAnalyser(); an.fftSize = 2048; an.smoothingTimeConstant = 0.72; an.connect(sink);
      feed = ac.createGain(); feed.connect(an);
      const osc = (type, f, g) => { const o = ac.createOscillator(), gg = ac.createGain(); o.type = type; o.frequency.value = f;
        gg.gain.value = g; o.connect(gg); gg.connect(feed); o.start(); return gg; };
      const bass = osc("sine", 55, 0.5);
      [220, 277.2, 329.6].forEach((f) => osc("sawtooth", f, 0.04));
      const lfo = ac.createOscillator(), lg = ac.createGain(); lfo.type = "square"; lfo.frequency.value = 2; lg.gain.value = 0.5;
      lfo.connect(lg); lg.connect(bass.gain); lfo.start();
    } catch (e) { step("audio", { error: errText(e) }); }
  }
  const fbuf = new Uint8Array(an ? an.frequencyBinCount : 1024);
  const bands = () => {
    if (an) an.getByteFrequencyData(fbuf);
    const b = new Array(64);
    for (let i = 0; i < 64; i++) b[i] = fbuf[Math.min(fbuf.length - 1, 1 + Math.floor(Math.pow(i / 64, 2) * fbuf.length * 0.5))] / 255;
    return b;
  };

  // ---- media: can Web Audio hear a media element? (a 440 Hz WAV made here, so no network or CORS question) ----
  if (ac) {
    const media = { audioState: ac.state };
    await sleep(300);
    media.testSoundMax = Math.max(...bands().map((v) => Math.round(v * 255)));
    const sr = 22050, n = sr, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true);
    v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 440 * i / sr) * 12000), true);
    const url = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    try { // createMediaElementSource: the element then plays only through Web Audio -> the zero gain -> silent
      const el = new Audio(); el.src = url; el.loop = true;
      const src = ac.createMediaElementSource(el), a2 = ac.createAnalyser(); src.connect(a2); a2.connect(sink);
      await el.play(); await sleep(700);
      const d = new Uint8Array(a2.frequencyBinCount); a2.getByteFrequencyData(d);
      media.elementSourceMax = Math.max(...d);
      el.pause();
    } catch (e) { media.elementSourceError = errText(e); }
    if (env.captureStream) { // the web app's way (a tap): at volume 0 so the room hears nothing
      try {
        const el = new Audio(); el.src = url; el.loop = true; el.volume = 0;
        await el.play(); await sleep(200);
        const ms = el.captureStream(), src = ac.createMediaStreamSource(ms), a3 = ac.createAnalyser(); src.connect(a3); a3.connect(sink);
        await sleep(700);
        const d = new Uint8Array(a3.frequencyBinCount); a3.getByteFrequencyData(d);
        media.captureStreamMaxAtVolume0 = Math.max(...d);
        el.pause();
      } catch (e) { media.captureStreamError = errText(e); }
    }
    URL.revokeObjectURL(url);
    step("media", media);
  }

  // ---- the frame timer: secs seconds of frames after a 1 s warm-up ----
  async function runFor(name, frame, extra) {
    label.textContent = "HydraBear visualizer test: " + name;
    const times = []; let last = 0, err = "";
    const start = performance.now(), warm = start + 1000, end = start + 1000 + secs * 1000;
    await new Promise((res) => {
      const guard = setTimeout(res, (secs + 8) * 1000); // a device that stops drawing still gets a result
      const tick = (t) => {
        try { frame(t); } catch (e) { err = errText(e); clearTimeout(guard); res(); return; }
        if (t > warm && last > warm) times.push(t - last);
        last = t;
        if (t >= end) { clearTimeout(guard); res(); } else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0;
    times.sort((a, b) => a - b);
    const out = Object.assign({ fps: avg ? Math.round(10000 / avg) / 10 : 0, p50ms: pct(times, 0.5), p95ms: pct(times, 0.95),
      frames: times.length }, extra || {});
    if (err) out.error = err;
    step(name, out);
    return out;
  }

  // ---- 2d ----
  {
    const c = newCanvas(), g = c.getContext("2d");
    await runFor("2d", () => {
      const s = bands(), cx = W / 2, cy = H / 2, m = Math.min(W, H);
      let lv = 0; for (let i = 0; i < 64; i++) lv += s[i]; lv /= 64;
      g.globalCompositeOperation = "source-over"; g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
      const bg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.7);
      bg.addColorStop(0, "hsla(152,62%,40%,.8)"); bg.addColorStop(1, "#000"); g.fillStyle = bg; g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = "lighter"; g.beginPath(); g.moveTo(0, H);
      for (let j = 0; j <= 96; j++) { const u = j / 96, cc = Math.abs(u - 0.5) * 2; g.lineTo(u * W, H - s[Math.min(63, Math.floor(cc * 56))] * H * 0.5); }
      g.lineTo(W, H); g.closePath();
      const gr = g.createLinearGradient(0, H * 0.5, 0, H); gr.addColorStop(0, "hsla(205,85%,60%,.55)"); gr.addColorStop(1, "hsla(285,75%,64%,0)");
      g.fillStyle = gr; g.fill();
      g.globalCompositeOperation = "source-over";
      const sz = m * 0.55 * (1 + lv * 0.1);
      g.save(); g.shadowColor = "hsla(152,62%,60%,.85)"; g.shadowBlur = 22 + lv * 70; g.fillStyle = "#1c3a2c";
      g.fillRect(cx - sz / 2, cy - sz / 2, sz, sz); g.restore();
      const bw = W / 64;
      for (let i = 0; i < 64; i++) { const h = s[i] * H * 0.35; g.fillStyle = "hsl(" + (150 + i * 2) + ",70%,55%)"; g.fillRect(i * bw + 1, H - h, bw - 2, h); }
    });
    c.remove();
  }

  // ---- milkdrop (Butterchurn: needs WebGL2) ----
  if (!env.webgl2) {
    step("milkdrop", { error: "no WebGL2 on this device -- MilkDrop can't run" });
  } else if (!ac) {
    step("milkdrop", { error: "no Web Audio on this device" });
  } else {
    let B = null, presets = null;
    const tl = performance.now();
    try {
      await loadScript(base + "vendor/butterchurn-2.6.7/butterchurn.min.js");
      await loadScript(base + "vendor/butterchurn-presets-2.4.7/butterchurnPresets.min.js");
      B = window.butterchurn; B = (B && B.createVisualizer) ? B : (B && B.default);
      let P = window.butterchurnPresets; P = (P && P.getPresets) ? P : (P && P.default);
      presets = P.getPresets();
    } catch (e) { step("milkdrop", { error: "Butterchurn didn't load: " + errText(e) }); B = null; }
    if (B && presets) {
      const loadMs = Math.round(performance.now() - tl);
      const names = Object.keys(presets);
      const pick = [names[0], names[Math.floor(names.length / 2)], names[Math.floor(Math.random() * names.length)]];
      const runs = pick.map((p) => [p, 1]).concat([[pick[1], 0.5]]);
      for (const [name, scale] of runs) {
        const w = Math.round(W * scale), h = Math.round(H * scale);
        const c = newCanvas(w, h);
        try {
          const viz = B.createVisualizer(ac, c, { width: w, height: h, pixelRatio: 1, textureRatio: 1 });
          viz.connectAudio(feed);
          viz.loadPreset(presets[name], 0);
          await runFor(scale === 1 ? "milkdrop" : "milkdrop-half", () => viz.render(),
            { preset: name, size: w + "x" + h, presetsInPack: names.length, libLoadMs: loadMs });
        } catch (e) { step("milkdrop", { preset: name, error: errText(e) }); }
        try { const g = c.getContext("webgl2"); const x = g && g.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); } catch (e) {}
        c.remove();
      }
    }
  }

  // ---- done: put the screen back ----
  host.remove();
  try { if (ac) await ac.close(); } catch (e) {}
  say({ type: "PROBE_DONE", id, ms: Math.round(performance.now() - t0) });
};
