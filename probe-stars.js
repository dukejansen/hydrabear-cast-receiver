// HydraBear STARS probe for the Cast player. Loaded ONLY when asked (PROBE run:"stars", sent by dev/VizProbe.java
// --run stars) while a song HydraBear cast is playing; the everyday player never loads it.
// It taps the stars the way a finger would and reports what they show after each answer from HydraBear:
//   1. tap star n (default 4)                  -> n stars, saved
//   2. tap the same star again                 -> cleared, saved
//   3. tap star n twice quickly (a double tap) -> cleared: the second tap counts from what the first one shows
// Stars legend in the reports: * on, - off, p on while saving, . off while saving. The SAVING is HydraBear's (as the
// listener); this file changes nothing else. Public (GitHub Pages): nothing secret in here.
(window.hbProbe = window.hbProbe || {}).stars = async function (say, m) {
  const id = m.id;
  const n = Math.max(1, Math.min(5, Number(m.n) || 4));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const star = (i) => document.getElementById("st" + i);
  const shows = () => [1, 2, 3, 4, 5].map((i) => {
    const c = star(i).className;
    return c.includes("on") ? (c.includes("pend") ? "p" : "*") : (c.includes("pend") ? "." : "-");
  }).join("");
  const settled = async () => {
    for (let i = 0; i < 40; i++) { await sleep(250); if (!document.querySelector("#stars .pend")) return true; }
    return false;
  };
  const step = async (name, tap) => {
    const t0 = performance.now();
    tap();
    const ok = await settled();
    say({ type: "PROBE_STEP", id, step: name, answered: ok, ms: Math.round(performance.now() - t0), stars: shows() });
  };
  say({ type: "PROBE_STEP", id, step: "before", stars: shows() });
  await step("tap " + n, () => star(n).click());
  await step("tap " + n + " again", () => star(n).click());
  await step("double tap " + n, () => { star(n).click(); setTimeout(() => star(n).click(), 120); });
  say({ type: "PROBE_DONE", id, stars: shows() });
};
