// SPDX-License-Identifier: Apache-2.0
// What fills the widget Aurora Watch draws itself (ui/widgets/aurora.html): tonight's rating over the sky window, the
// screen's signature, drawn from the stored forecast. Each size gets its own sky in its own pixels, so that no star,
// curtain or cloud lands in the top right corner, which Hewn keeps for the tool's icon.
import { RATING_WORD, darkWindow, fmtKp, fmtWhen, kpNeeded, localHHMM, nightMoon, resolveNight, type Place } from "./aurora.ts";
import type { Forecast } from "./store.ts";

/** The sizes' boxes, in px, and where the horizon sits in each (a share of the height). */
const SIZES = {
  strip: { w: 158, h: 60, hz: 0.86 },
  small: { w: 158, h: 158, hz: 0.82 },
  medium: { w: 338, h: 158, hz: 0.8 },
  large: { w: 338, h: 354, hz: 0.5 },
} as const;
type Size = keyof typeof SIZES;

/** Hewn's icon corner, plus a little air: nothing drawn may reach into it. */
const KEEP = 40;

/** A small deterministic random source, so a night's sky looks the same every time (as on the screen). */
function rng(seed: string) {
  let h = 2166136261 >>> 0;
  for (const ch of seed) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// How far past their shapes the layout's CSS blurs paint (about twice the blur's radius): clouds 6 px, curtains 1.2 px.
// What blurs is kept that much further from the icon corner, since the check measures shapes, not paint.
export const BLUR_PAD = { clouds: 12, curtains: 3 };

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

type SkyIn = { seed: string; dark: boolean; known: boolean; kp: number | null; cloud: number | null; moon: number | null; place: Place };

/** One size's sky: stars, curtains, cloud banks, the moon and the hills, each kept out of the icon corner. */
function sky(size: Size, s: SkyIn) {
  const { w: W, h: H, hz: hzShare } = SIZES[size];
  const R = rng(`${s.seed}|${size}`);
  const hz = H * hzShare;
  const clear = (x0: number, y0: number, x1: number, y1: number, pad = 0) => x1 <= W - KEEP - pad || y0 >= KEEP + pad;
  const moonB = Math.max(0, Math.min(1, s.moon ?? 0));
  const cloud = s.known && s.cloud !== null ? Math.max(0, Math.min(100, s.cloud)) / 100 : 0;
  const need = kpNeeded(s.place.latitude, s.place.longitude);
  let st = 0;
  if (s.dark && s.known && s.kp !== null) {
    st = Math.max(0, Math.min(1, s.kp / Math.max(3, need.good * 2.2)));
    if (s.kp + 1e-9 < need.possible) st *= 0.35;
    else if (s.kp + 1e-9 < need.good) st *= 0.75;
  }

  // stars, washed out by moonlight and hidden by cloud
  const stars: { x: number; y: number; r: number; o: number }[] = [];
  if (s.dark) {
    const vis = (1 - 0.55 * moonB) * (1 - 0.92 * cloud);
    const n = Math.round((W * H) / 1100);
    for (let i = 0; i < n; i++) {
      const x = R() * W, y = R() * hz * 0.92, r = 0.35 + R() ** 3 * 1.05, a = (0.25 + R() * 0.75) * vis;
      if (a < 0.06 || !clear(x - r, y - r, x + r, y + r)) continue;
      stars.push({ x: r1(x), y: r1(y), r: r2(r), o: r2(a) });
    }
  }

  // the moon, with a halo as bright as it is, away from the icon
  let moon = null;
  if (s.moon !== null) {
    const mr = size === "strip" ? 5 : size === "large" ? 11 : 8;
    // top left, or (large, where the word is top left) high in the middle
    const mx = W * { strip: 0.56, small: 0.2, medium: 0.12, large: 0.76 }[size];
    const my = size === "strip" ? 13 : H * (size === "large" ? 0.09 : 0.2);
    let halo = mr * (2.4 + 3.2 * moonB);
    if (!clear(mx - halo, my - halo, mx + halo, my + halo)) halo = Math.max(mr, W - KEEP - mx);
    const f = moonB;
    const rx = r2(mr * Math.abs(1 - 2 * f));
    moon = {
      cx: r1(mx), cy: r1(my), r: mr, halo: r1(halo), ho: r2(0.15 + 0.85 * moonB),
      full: f >= 0.99,
      lit: f > 0.01 && f < 0.99 ? `M${r1(mx)} ${r1(my - mr)} A${mr} ${mr} 0 0 1 ${r1(mx)} ${r1(my + mr)} A${rx} ${mr} 0 0 ${f > 0.5 ? 1 : 0} ${r1(mx)} ${r1(my - mr)}Z` : "",
    };
  }

  // aurora curtains: rays along wavy arcs, as tall as Kp is strong for this place. Each band is drawn as two paths
  // of rays (for some depth), and the rays under the icon's column stop below the corner, in paths of their own.
  const curtains: { d: string; o: number }[] = [];
  // The highest a ray may reach: under the icon's column, below the corner; left of it, easing down to that along a
  // smooth curve, so tall curtains slope into the corner. Cut flat at the column, they left a square of bare sky
  // there on nights they ran tall at the right edge.
  const edge = W - KEEP - BLUR_PAD.curtains, floor = KEEP + 1 + BLUR_PAD.curtains, ease = 56;
  const cornerTop = (xr: number) => {
    if (xr > edge) return floor;
    const u = (xr - (edge - ease)) / ease;
    return u <= 0 ? -Infinity : floor * u * u * (3 - 2 * u);
  };
  if (st > 0.02) {
    const step = size === "strip" ? 2 : 2.6;
    for (let b = 0; b < 3; b++) {
      const x0 = W * (-0.08 + b * 0.27 + R() * 0.12), len = W * (0.42 + R() * 0.38);
      const base = hz - H * (0.06 + b * 0.05 + R() * 0.04);
      const amp = H * (0.03 + R() * 0.05), freq = (2 * Math.PI) / (W * (0.28 + R() * 0.3)), ph = R() * 6.28;
      const hMax = H * (0.2 + 0.5 * st) * (1 - b * 0.1) * (size === "large" ? 0.75 : 1);
      const parts = [["", ""], ["", ""]];
      for (let x = x0; x < x0 + len; x += step) {
        if (x < -4 || x > W + 4) continue;
        const t = (x - x0) / len;
        const env = Math.sin(Math.PI * t) ** 0.6;
        const y = base - amp * Math.sin(x * freq + ph);
        const wR = step * 0.85;
        const right = x + wR > edge ? 1 : 0;
        const reach = y - hMax * env * (0.5 + 0.5 * R());
        // A ray the column alone would cut too short is skipped before its depth is drawn, as it always was: the
        // random source then runs as before, and nothing else in the sky moves (the strip's hills and clouds).
        if (y - (right ? Math.max(reach, floor) : reach) < 3) continue;
        const depth = R() < 0.5 ? 0 : 1;
        const top = Math.max(reach, cornerTop(x + wR));
        if (y - top < 3) continue;
        parts[right][depth] += `M${r1(x)} ${r1(top)}h${r1(wR)}V${r1(y)}h${r1(-wR)}Z`;
      }
      const o = 0.3 + 0.55 * st;
      for (const side of parts) {
        if (side[0]) curtains.push({ d: side[0], o: r2(o * 0.95) });
        if (side[1]) curtains.push({ d: side[1], o: r2(o * 0.6) });
      }
    }
  }

  // cloud banks, as many and as thick as the cover (the haze over the whole sky is the layout's)
  const clouds: { cx: number; cy: number; rx: number; ry: number; o: number }[] = [];
  if (cloud > 0.02) {
    const n = Math.round(3 + cloud * 9);
    for (let i = 0; i < n; i++) {
      const cx = R() * W * 1.1 - W * 0.05, cy = H * hzShare * (0.12 + R() * 0.7);
      const rx = W * (0.1 + R() * 0.16) * (0.6 + cloud * 0.7), ry = H * (0.05 + R() * 0.06);
      const o = (0.4 + 0.5 * R()) * cloud;
      if (!clear(cx - rx, cy - ry, cx + rx, cy + ry, BLUR_PAD.clouds)) continue;
      clouds.push({ cx: r1(cx), cy: r1(cy), rx: r1(rx), ry: r1(ry), o: r2(o) });
    }
  }

  // hills, and a cabin with its light on
  const ridge = (yBase: number, rough: number, n: number) => {
    const pts: [number, number][] = [];
    for (let i = 0; i <= n; i++) pts.push([(i / n) * W, Math.max(KEEP + 1, yBase - R() * rough)]);
    let d = `M0 ${H}L${pts[0][0]} ${r1(pts[0][1])}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += `Q${r1(pts[i][0])} ${r1(pts[i][1])} ${r1(mx)} ${r1(my)}`;
    }
    const last = pts[pts.length - 1];
    return { d: `${d}L${last[0]} ${r1(last[1])}L${W} ${H}Z`, pts };
  };
  const far = ridge(hz - H * 0.02, H * (size === "strip" ? 0.1 : 0.12), size === "strip" ? 5 : 9);
  const near = ridge(hz + H * (size === "large" ? 0.05 : 0.07), H * 0.06, size === "strip" ? 4 : 7);
  let cabin = null;
  // (in a corner of the hills the words leave free: none on the strip and medium, whose words take the hills)
  if (s.dark && (size === "small" || size === "large")) {
    const cx = W * (size === "small" ? 0.84 : 0.88);
    const seg = near.pts.findIndex((q) => q[0] >= cx);
    const a = near.pts[Math.max(0, seg - 1)], b = near.pts[Math.max(0, seg)];
    const gy = Math.max(a[1], b[1]) + 2;
    const cw = size === "large" ? 15 : 12, ch = cw * 0.62;
    cabin = {
      body: `M${r1(cx)} ${r1(gy - ch)}h${cw}v${r1(ch + 4)}h${-cw}Z`,
      roof: `M${r1(cx - 2)} ${r1(gy - ch + 0.5)}L${r1(cx + cw / 2)} ${r1(gy - ch - cw * 0.45)}L${r1(cx + cw + 2)} ${r1(gy - ch + 0.5)}Z`,
      lx: r1(cx + cw * 0.58), ly: r1(gy - ch * 0.72), ls: r1(cw * 0.22),
    };
  }

  return {
    w: W, h: H,
    // userSpace gradient for the curtains: violet tops when strong, green low down
    gy1: r1(hz - H * 0.75), gy2: r1(hz - H * 0.04), vo: st > 0.68 ? 0.6 : 0.14,
    stars, moon, curtains, clouds, far: far.d, near: near.d, cabin,
  };
}

/** "crescent moon (18%)", "full moon (98%)". */
function moonText(brightness: number | null, label: string | null): string | null {
  const pct = brightness !== null ? Math.round(brightness * 100) : null;
  if (label) return `${label.endsWith("moon") ? label : `${label} moon`}${pct !== null ? ` (${pct}%)` : ""}`;
  return pct !== null ? `${pct}% moon` : null;
}

const skies = (s: SkyIn) => ({ x: sky("strip", s), s: sky("small", s), m: sky("medium", s), l: sky("large", s) });

/** The night's 3-hour Kp slots inside the dark window, as bars: how strong, against what this place needs, veiled by cloud. */
function ribbon(f: Forecast, place: Place) {
  const need = kpNeeded(place.latitude, place.longitude);
  const top = Math.max(need.good * 1.5, f.kp_max ?? 0, 3);
  const slots = f.kp_slots.slice(0, 6).map((k) => {
    const t = Date.parse(k.time);
    const cl = f.cloud_slots.filter((c) => {
      const ct = Date.parse(c.time);
      return ct >= t && ct < t + 3 * 3_600_000;
    });
    const veil = cl.length ? cl.reduce((a, c) => a + c.pct, 0) / cl.length / 100 : 0;
    return {
      at: localHHMM(t, place.timezone),
      kp: fmtKp(k.kp),
      ht: Math.max(6, Math.round((k.kp / top) * 100)),
      lvl: k.kp + 1e-9 >= need.good ? "good" : k.kp + 1e-9 >= need.possible ? "possible" : "low",
      veil: r2(veil * 0.85),
    };
  });
  return { slots, need: Math.round((need.good / top) * 100), needKp: fmtKp(need.good) };
}

/**
 * `sample`: the place is still the one the sample data chose. What the widget shows is the sample place, not yours,
 * real forecast or not: its name says so, and a line under it, until you choose your place.
 */
export function widgetData(place: Place | null, f: Forecast | null, nowMs: number, date?: string, sample = false) {
  const d = widgetCore(place, f, nowMs, date) as Record<string, unknown>;
  if (!sample || !place) return d;
  return { ...d, sample: true, place: `${place.name} (sample)`, text: `${d.text} ${place.name} is the sample place until you choose yours.` };
}

function widgetCore(place: Place | null, f: Forecast | null, nowMs: number, date?: string) {
  if (!place) {
    return {
      text: "No place chosen yet: choose where you watch from in Aurora Watch, and it rates each night's chances there.",
      noplace: true,
      dusk: true,
      // The hills at dusk, no stars or aurora: the words at the bottom sit on them (dusk alone is too light for them).
      ...skies({ seed: "noplace", dark: false, known: false, kp: null, cloud: null, moon: null, place: { name: "", latitude: 65, longitude: 0, timezone: "UTC" } }),
    };
  }
  const tz = place.timezone;
  const night = date ?? resolveNight(nowMs, place);
  const hhmm = (iso: string) => localHHMM(Date.parse(iso), tz);
  const hint = "Opening Aurora Watch fetches it; a schedule for fetch_tonight on its page (say daily 18:00) keeps it fresh.";

  if (!f) {
    // Nothing fetched for the night yet: what is known without the network (darkness, moon).
    const win = darkWindow(night, place);
    const moon = nightMoon(night, place);
    const dark = win ? `${hhmm(win.start)}–${hhmm(win.end)}` : null;
    const moonLine = moonText(moon.brightness, moon.label);
    return {
      text: `Tonight's aurora forecast for ${place.name} isn't fetched yet. ${dark ? `Dark ${dark}` : "Too light all night"}${moonLine ? `, ${moonLine}` : ""}. ${hint}`,
      unfetched: true,
      dusk: !win,
      place: place.name,
      dark: dark ?? "Too light",
      darkFrom: win ? `Dark from ${hhmm(win.start)}` : "Too light tonight",
      moon: moonLine,
      ...skies({ seed: `${night}|${place.latitude}|${place.longitude}`, dark: !!win, known: false, kp: null, cloud: null, moon: moon.brightness, place }),
    };
  }

  const fetchedMs = Date.parse(f.fetched_at);
  const fetched = Number.isFinite(fetchedMs) ? fmtWhen(fetchedMs, nowMs, tz) : null;
  const sk = skies({
    seed: `${f.night_date}|${place.latitude}|${place.longitude}`,
    dark: !!(f.dark_start && f.dark_end),
    known: true,
    kp: f.kp_max,
    cloud: f.cloud_avg_pct,
    moon: f.moon_brightness,
    place,
  });
  const moon = moonText(f.moon_brightness, f.moon_label);
  if (!f.dark_start || !f.dark_end) {
    return {
      text: `Too light for aurora at ${place.name} tonight: the sky never gets properly dark.${fetched ? ` Fetched ${fetched}.` : ""}`,
      rated: true,
      light: true,
      dusk: true,
      word: RATING_WORD.none,
      lvl: "none",
      place: place.name,
      verdict: "The sky never gets properly dark",
      fetched,
      ...sk,
    };
  }
  const word = RATING_WORD[f.rating];
  const cloud = f.cloud_avg_pct !== null ? `${Math.round(f.cloud_avg_pct)}% cloud` : null;
  const kp = f.kp_max !== null ? `Kp ${fmtKp(f.kp_max)}` : null;
  const dark = `${hhmm(f.dark_start)}–${hhmm(f.dark_end)}`;
  const best = f.best_hour ? `${f.best_hour.start_local}–${f.best_hour.end_local}` : null;
  const line = [kp, cloud].filter(Boolean).join(", ");
  const text = [
    `Aurora tonight at ${place.name}: ${word}${line ? ` (${line})` : ""}.`,
    f.verdict ? `${f.verdict}.` : "",
    `Dark ${dark}${moon ? `, ${moon}` : ""}.`,
    best ? `Best ${best}.` : "",
    fetched ? `Fetched ${fetched}.` : "",
  ].filter(Boolean).join(" ");
  return {
    text,
    rated: true,
    lvl: f.rating,
    word,
    place: place.name,
    line,
    verdict: f.verdict,
    dark,
    best,
    moon,
    fetched,
    ...ribbon(f, place),
    ...sk,
  };
}
