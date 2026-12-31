// HydraBear SOUND probe for the Cast player. Loaded ONLY when HydraBear asks (PROBE run:"sound", sent by
// dev/VizProbe.java --run sound); the everyday player never loads it.
// Why: on a Nest display the media player's sound is hidden from Web Audio (the viz probe's analyser heard silence),
// so the web app's way of making visuals follow the music can't work there. This measures the way around it:
//   fetch    get a copy of the song (each source HydraBear offers: how fast; if refused, CORS or blocked outright)
//   decode   decode it here into a low-rate copy (memory + time)
//   analyse  turn it into a band timeline like the app's analyser gives (64 bands, 30 per second)
//   play     play the song with a media element and draw bars from the timeline at its currentTime (silent unless
//            m.listen, then at element volume m.volume, default 0.15)
// The sources' URLs carry a key, so nothing here ever sends a URL back -- only each source's label.
// Never put anything secret in this file: it is public (GitHub Pages).
(window.hbProbe = window.hbProbe || {}).sound = async function (say, m) {
  const id = m.id;
  const secs = Math.max(5, Math.min(60, Number(m.secs) || 15));
  const capMs = Math.max(5000, Math.min(60000, Number(m.fetchCapMs) || 25000));
  const rate = [11025, 22050, 44100].includes(Number(m.rate)) ? Number(m.rate) : 22050;
  const t0 = performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const errText = (e) => String((e && e.message) || e).slice(0, 200);
  const step = (name, data) => say(Object.assign({ type: "PROBE_STEP", id, step: name, at: Math.round(performance.now() - t0) }, data));
  const heapMB = () => { try { return Math.round(performance.memory.usedJSHeapSize / 104857.6) / 10; } catch (e) { return -1; } };
  const sources = (Array.isArray(m.sources) ? m.sources : []).slice(0, 4);

  // ---- fetch ----
  let chosen = null;
  for (const s of sources) {
    const r = { label: String(s.label || "?").slice(0, 80), heapBeforeMB: heapMB() };
    const ac = new AbortController(), tf = performance.now();
    const timer = setTimeout(() => ac.abort(), capMs);
    try {
      const resp = await fetch(s.url, { mode: "cors", cache: "no-store", signal: ac.signal });
      r.status = resp.status;
      r.firstByteMs = Math.round(performance.now() - tf);
      r.contentType = resp.headers.get("content-type") || "";
      if (resp.ok) {
        const reader = resp.body.getReader(), chunks = [];
        let n = 0, capped = false;
        try {
          for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; }
        } catch (e) { capped = ac.signal.aborted; if (!capped) r.readError = errText(e); }
        r.bytes = n;
        r.ms = Math.round(performance.now() - tf);
        r.kBps = r.ms ? Math.round(n / r.ms) : 0;
        if (capped) r.cappedAfterMs = capMs;
        if (!capped && !r.readError && s.analyse && !chosen) {
          const all = new Uint8Array(n);
          let o = 0;
          for (const c of chunks) { all.set(c, o); o += c.length; }
          chosen = { label: r.label, buf: all.buffer, url: s.url };
        }
      }
    } catch (e) {
      r.corsError = errText(e);
      const ac2 = new AbortController();
      try { await fetch(s.url, { mode: "no-cors", cache: "no-store", signal: ac2.signal }); r.noCors = "reached it -- so it's CORS refusing, not blocked"; }
      catch (e2) { r.noCors = "blocked or unreachable too: " + errText(e2); }
      ac2.abort();
    }
    clearTimeout(timer);
    r.heapAfterMB = heapMB();
    step("fetch", r);
  }
  if (!chosen) {
    step("decode", { error: "no source could be fetched whole, so nothing to analyse" });
    say({ type: "PROBE_DONE", id, ms: Math.round(performance.now() - t0) });
    return;
  }

  // ---- decode (resampled to `rate`) ----
  let audio = null;
  {
    const r = { label: chosen.label, rate, compressedMB: Math.round(chosen.buf.byteLength / 104857.6) / 10, heapBeforeMB: heapMB() };
    const td = performance.now();
    try {
      const off = new OfflineAudioContext(1, rate, rate);
      audio = await off.decodeAudioData(chosen.buf);
      r.ms = Math.round(performance.now() - td);
      r.durationS = Math.round(audio.duration);
      r.channels = audio.numberOfChannels;
      r.pcmMB = Math.round(audio.length * audio.numberOfChannels * 4 / 104857.6) / 10;
    } catch (e) { r.error = errText(e); }
    chosen.buf = null;
    r.heapAfterMB = heapMB();
    step("decode", r);
  }
  if (!audio) {
    say({ type: "PROBE_DONE", id, ms: Math.round(performance.now() - t0) });
    return;
  }

  // ---- analyse: 64 log bands, 30 frames a second, scaled like the app's AnalyserNode (-90..-22 dB, smoothing .72) ----
  const FPS = 30, N = 1024, BANDS = 64;
  let timeline = null, frames = 0;
  {
    const r = { heapBeforeMB: heapMB() };
    const ta = performance.now();
    try {
      const ch = [];
      for (let c = 0; c < audio.numberOfChannels; c++) ch.push(audio.getChannelData(c));
      const len = audio.length, hop = rate / FPS;
      frames = Math.floor(len / hop);
      timeline = new Uint8Array(frames * BANDS);
      const re = new Float32Array(N), im = new Float32Array(N), win = new Float32Array(N), smooth = new Float32Array(N / 2);
      for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
      const rev = new Uint16Array(N);
      for (let i = 0, bits = Math.log2(N); i < N; i++) { let x = i, y = 0; for (let b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; } rev[i] = y; }
      const cosT = new Float32Array(N / 2), sinT = new Float32Array(N / 2);
      for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos(-2 * Math.PI * i / N); sinT[i] = Math.sin(-2 * Math.PI * i / N); }
      const hz = rate / N, top = Math.min(16000, rate / 2), bins = [];
      for (let b = 0; b < BANDS; b++) {
        const lo = 40 * Math.pow(top / 40, b / BANDS), hi = 40 * Math.pow(top / 40, (b + 1) / BANDS);
        const i0 = Math.max(1, Math.floor(lo / hz)), i1 = Math.max(i0 + 1, Math.ceil(hi / hz));
        bins.push([i0, Math.min(N / 2, i1)]);
      }
      const nch = ch.length;
      for (let f = 0; f < frames; f++) {
        const start = Math.floor(f * hop);
        for (let i = 0; i < N; i++) {
          let v = 0;
          const k = start + i;
          if (k < len) { for (let c = 0; c < nch; c++) v += ch[c][k]; v /= nch; }
          re[rev[i]] = v * win[i];
          im[rev[i]] = 0;
        }
        for (let size = 2; size <= N; size <<= 1) {
          const half = size >> 1, step2 = N / size;
          for (let s0 = 0; s0 < N; s0 += size) {
            for (let j = 0; j < half; j++) {
              const a = s0 + j, b = a + half, wr = cosT[j * step2], wi = sinT[j * step2];
              const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
              re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
            }
          }
        }
        for (let k = 1; k < N / 2; k++) smooth[k] = 0.72 * smooth[k] + 0.28 * (Math.hypot(re[k], im[k]) / N);
        for (let b = 0; b < BANDS; b++) {
          let sum = 0;
          const [i0, i1] = bins[b];
          for (let k = i0; k < i1; k++) {
            const db = 20 * Math.log10(smooth[k] + 1e-12);
            sum += Math.max(0, Math.min(255, 255 * (db + 90) / 68));
          }
          timeline[f * BANDS + b] = Math.round(sum / (i1 - i0));
        }
        if (f % 300 === 299) await sleep(0); // let the Cast messages and keep-alives through
      }
      r.ms = Math.round(performance.now() - ta);
      r.frames = frames;
      r.timelineKB = Math.round(timeline.length / 1024);
      let mx = 0, sum = 0;
      for (let i = 0; i < timeline.length; i++) { if (timeline[i] > mx) mx = timeline[i]; sum += timeline[i]; }
      r.max = mx;
      r.mean = Math.round(sum / timeline.length);
    } catch (e) { r.error = errText(e); timeline = null; }
    audio = null; // the decoded copy can go now: only the timeline is kept
    r.heapAfterMB = heapMB();
    step("analyse", r);
  }
  if (!timeline) {
    say({ type: "PROBE_DONE", id, ms: Math.round(performance.now() - t0) });
    return;
  }

  // ---- play: the media element plays the song; bars come from the timeline at its currentTime ----
  {
    const r = { listen: !!m.listen };
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;inset:0;z-index:2147483600;background:#000;";
    const label = document.createElement("div");
    label.style.cssText = "position:absolute;left:3vw;top:3vh;z-index:2;font:600 3vh system-ui;color:#7fe08a";
    label.textContent = "HydraBear sound test: bars from the song's own timeline";
    host.appendChild(label);
    const W = Math.round(innerWidth), H = Math.round(innerHeight);
    const c = document.createElement("canvas");
    c.width = W; c.height = H; c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
    host.appendChild(c);
    document.body.appendChild(host);
    const g = c.getContext("2d");
    const el = new Audio();
    el.src = chosen.url;
    el.muted = !m.listen;
    el.volume = m.listen ? Math.max(0, Math.min(0.5, Number(m.volume) || 0.15)) : 0;
    try {
      const tp = performance.now();
      await el.play();
      r.startMs = Math.round(performance.now() - tp);
      const times = [];
      let last = 0, t1 = 0;
      const ct0 = el.currentTime;
      await new Promise((res) => {
        const guard = setTimeout(res, (secs + 8) * 1000);
        const tick = (t) => {
          if (!t1) t1 = t;
          const f = Math.min(frames - 1, Math.max(0, Math.floor(el.currentTime * FPS)));
          g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
          const bw = W / BANDS;
          for (let b = 0; b < BANDS; b++) {
            const v = timeline[f * BANDS + b] / 255, h = v * H * 0.7;
            g.fillStyle = "hsl(" + (150 + b * 2) + ",70%," + (40 + v * 30) + "%)";
            g.fillRect(b * bw + 1, H - h, bw - 2, h);
          }
          if (last) times.push(t - last);
          last = t;
          if (t - t1 >= secs * 1000) { clearTimeout(guard); res(); } else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0;
      r.drawFps = avg ? Math.round(10000 / avg) / 10 : 0;
      r.playedS = Math.round((el.currentTime - ct0) * 10) / 10;
      r.wallS = secs;
    } catch (e) { r.error = errText(e); }
    try { el.pause(); el.removeAttribute("src"); el.load(); } catch (e) {}
    host.remove();
    r.heapMB = heapMB();
    step("play", r);
  }
  timeline = null;
  say({ type: "PROBE_DONE", id, ms: Math.round(performance.now() - t0) });
};
