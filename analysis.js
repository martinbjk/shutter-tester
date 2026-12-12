/* Shutter Tester – analysis of light pulses in slow-motion video.
 *
 * Idea: the phone films the film camera's gate. When the shutter opens,
 * the gate gets brighter. Each video frame collects light during its own
 * exposure. Adding up all the extra light from one firing and dividing by
 * the brightness of a fully open frame gives the open time, even when it
 * is shorter than one video frame:
 *
 *    open time = (sum of extra light in all frames) / (fully open level) × frame time
 *
 * The "fully open level" comes from a slow speed (1/30 s or longer) where
 * the gate stays fully lit for several frames. For fast speeds it is taken
 * from a reference clip filmed in the same setup.
 */
(function (root) {
  'use strict';

  function median(arr) {
    if (!arr.length) return NaN;
    const s = Float64Array.from(arr).sort();
    const h = s.length >> 1;
    return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  }

  function percentile(arr, q) {
    const s = Float64Array.from(arr).sort();
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
  }

  function medianDelta(frames) {
    const d = [];
    for (let i = 1; i < frames.length; i++) {
      const x = frames[i].t - frames[i - 1].t;
      if (x > 0) d.push(x);
    }
    return median(d);
  }

  // Snap a measured file frame rate to the usual camera rates
  function nominalFps(fps) {
    const list = [24, 25, 30, 48, 50, 60, 90, 100, 120, 240, 480, 960];
    let best = fps, err = Infinity;
    for (const n of list) {
      const e = Math.abs(n - fps) / n;
      if (e < err) { err = e; best = n; }
    }
    return err < 0.06 ? best : fps;
  }

  function encodeMask(mask) {
    let s = '';
    for (let i = 0; i < mask.length; i++) s += mask[i] ? '1' : '0';
    return s;
  }

  function decodeMask(str) {
    const m = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) m[i] = str.charCodeAt(i) === 49 ? 1 : 0;
    return m;
  }

  function countMask(mask) {
    let c = 0;
    for (let i = 0; i < mask.length; i++) c += mask[i];
    return c;
  }

  // Fill the bounding box of a mask (used when no reference mask is available)
  function boxMask(mask, gw, gh) {
    let x0 = gw, x1 = -1, y0 = gh, y1 = -1;
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      if (mask[y * gw + x]) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    const out = new Uint8Array(gw * gh);
    if (x1 < 0) return out;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out[y * gw + x] = 1;
    return out;
  }

  function dilate(mask, gw, gh, r) {
    const out = new Uint8Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      if (!mask[y * gw + x]) continue;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) out[yy * gw + xx] = 1;
      }
    }
    return out;
  }

  // Mean brightness inside the mask for every frame, placed on an even time grid.
  // Missing (dropped) frames are filled by straight-line interpolation.
  function series(frames, idx, K, mask) {
    const px = [];
    for (let p = 0; p < mask.length; p++) if (mask[p]) px.push(p);
    const out = new Float64Array(K).fill(NaN);
    for (let i = 0; i < frames.length; i++) {
      const l = frames[i].lum;
      let s = 0;
      for (let j = 0; j < px.length; j++) s += l[px[j]];
      out[idx[i]] = px.length ? s / px.length : 0;
    }
    let last = -1;
    for (let k = 0; k < K; k++) {
      if (!Number.isNaN(out[k])) {
        if (last >= 0 && k - last > 1) {
          for (let j = last + 1; j < k; j++) out[j] = out[last] + (out[k] - out[last]) * (j - last) / (k - last);
        }
        last = k;
      }
    }
    return out;
  }

  // Find the flashes (shutter firings) in a brightness series
  function findEvents(m) {
    const sorted = Array.from(m).sort((a, b) => a - b);
    const low = sorted.slice(0, Math.max(5, Math.floor(sorted.length * 0.4)));
    const base = median(low);
    const noise = median(low.map(v => Math.abs(v - base))) * 1.4826;
    const peak = sorted[sorted.length - 1];
    const th = base + Math.max(6 * noise, 0.04 * (peak - base), 0.6);

    const groups = [];
    let cur = null;
    for (let k = 0; k < m.length; k++) {
      if (m[k] > th) {
        if (cur && k - cur.b <= 3) cur.b = k;
        else { cur = { a: k, b: k }; groups.push(cur); }
      }
    }

    const events = groups.map((g, i) => {
      const prevEnd = i > 0 ? groups[i - 1].b : -1;
      const nextStart = i < groups.length - 1 ? groups[i + 1].a : m.length;
      const lo = Math.max(0, g.a - 3, Math.floor((prevEnd + g.a) / 2) + 1);
      const hi = Math.min(m.length - 1, g.b + 3, Math.floor((g.b + nextStart) / 2));
      let sum = 0, pk = 0, pkIdx = g.a;
      for (let k = lo; k <= hi; k++) sum += m[k] - base;
      for (let k = g.a; k <= g.b; k++) if (m[k] - base > pk) { pk = m[k] - base; pkIdx = k; }
      let P = null;
      const len = g.b - g.a + 1;
      if (len >= 8) {
        const top = [];
        for (let k = g.a; k <= g.b; k++) if (m[k] - base >= 0.85 * pk) top.push(m[k] - base);
        if (top.length >= 5) P = median(top);
      }
      return { a: g.a, b: g.b, lo, hi, sum, peak: pk, peakIdx: pkIdx, P };
    });
    return { base, noise, th, events };
  }

  /**
   * frames: [{t: seconds (file time), lum: Uint8Array gw*gh}]
   * opts: { captureFps: number from settings, ref: stored reference or null }
   */
  function analyze(data, opts) {
    const { frames, gw, gh } = data;
    const ref = opts.ref || null;
    const warnings = [];
    if (frames.length < 10) throw new Error('Too few frames were read from the video.');

    const dt = medianDelta(frames);
    const fileFps = 1 / dt;
    let capFps, stretched = false;
    if (fileFps >= 100) capFps = nominalFps(fileFps);
    else {
      capFps = opts.captureFps;
      stretched = capFps > fileFps * 1.5;
      if (!stretched) warnings.push('This video plays at ' + Math.round(fileFps) + ' fps. Fast speeds need a slow-motion clip (240 fps).');
    }
    const F = 1 / capFps;

    const t0 = frames[0].t;
    const idx = frames.map(f => Math.round((f.t - t0) / dt));
    const K = idx[idx.length - 1] + 1;
    const dropped = K - frames.length;

    const N = gw * gh;
    const mn = new Uint8Array(N).fill(255), mx = new Uint8Array(N);
    for (const f of frames) {
      const l = f.lum;
      for (let p = 0; p < N; p++) {
        const v = l[p];
        if (v < mn[p]) mn[p] = v;
        if (v > mx[p]) mx[p] = v;
      }
    }
    const diff = new Float64Array(N);
    for (let p = 0; p < N; p++) diff[p] = mx[p] - mn[p];
    const p99 = percentile(diff, 0.99);
    if (p99 < 6) throw new Error('No flash of light was found in the video. Check that the light shines through the camera and that the shutter fired while filming.');

    const thrMask = new Uint8Array(N);
    for (let p = 0; p < N; p++) thrMask[p] = diff[p] >= 0.25 * p99 ? 1 : 0;

    let mask = thrMask, maskSrc = 'this clip';
    let m = series(frames, idx, K, thrMask);
    let ev = findEvents(m);
    const clipHasPlateau = ev.events.some(e => e.P);
    const refUsable = ref && ref.gw === gw && ref.gh === gh;
    if (!clipHasPlateau) {
      if (refUsable) { mask = decodeMask(ref.mask); maskSrc = 'reference'; }
      else { mask = boxMask(thrMask, gw, gh); maskSrc = 'estimated'; }
      m = series(frames, idx, K, mask);
      ev = findEvents(m);
    }
    if (!ev.events.length) throw new Error('No shutter firing was found in the video.');

    // Steady light patch: pixels outside the gate that stay lit the whole clip.
    // It tells us if the phone changed its own exposure between clips.
    let patch = null;
    {
      const gate = dilate(mask, gw, gh, 2);
      const pm = new Uint8Array(N);
      for (let p = 0; p < N; p++) {
        if (!gate[p] && mn[p] >= 35 && mn[p] <= 245 && diff[p] <= Math.max(6, 0.1 * mn[p])) pm[p] = 1;
      }
      if (countMask(pm) >= 0.01 * N) {
        const ps = series(frames, idx, K, pm);
        patch = { level: median(Array.from(ps)) };
      }
    }

    const plateaus = ev.events.filter(e => e.P).map(e => e.P);
    const Pclip = plateaus.length ? median(plateaus) : null;
    let refUpdate = null;
    if (Pclip) {
      refUpdate = { P: Pclip, patchLevel: patch ? patch.level : null, mask: encodeMask(mask), gw, gh, time: Date.now() };
    }

    let Pref = null, PrefNote = '';
    if (!Pclip && ref) {
      if (!refUsable) PrefNote = 'Reference was filmed at a different video size.';
      else if (ref.patchLevel && patch) { Pref = ref.P * (patch.level / ref.patchLevel); PrefNote = 'Reference corrected with steady light patch.'; }
      else { Pref = ref.P; PrefNote = patch || ref.patchLevel ? 'Steady light patch missing in one of the clips.' : ''; }
    }

    // Saturation check on the brightest frame of each event
    const denseToFrame = new Int32Array(K).fill(-1);
    idx.forEach((k, i) => { denseToFrame[k] = i; });
    const maskPx = [];
    for (let p = 0; p < N; p++) if (mask[p]) maskPx.push(p);

    const events = ev.events.map(e => {
      const notes = [];
      let P = e.P, src = 'own';
      if (!P && Pclip) { P = Pclip; src = 'clip'; }
      if (!P && Pref) { P = Pref; src = 'reference'; }
      let t = P ? (e.sum / P) * F : null;
      const fi = denseToFrame[e.peakIdx];
      if (fi >= 0 && maskPx.length) {
        const l = frames[fi].lum;
        let sat = 0;
        for (const p of maskPx) if (l[p] >= 250) sat++;
        if (sat / maskPx.length > 0.05) notes.push('Over-bright: dim the light or move it back.');
      }
      if (!P) notes.push('Needs a reference: film a slow speed (1/30 s or longer) first, without moving anything.');
      if (src === 'reference' && !patch) notes.push('Uncertain if the phone changed its exposure since the reference.');
      if (e.peak < 8) notes.push('Weak signal: use more light.');
      if (t !== null && t < 0.3 * F) notes.push('Very short compared with one video frame: treat as approximate.');
      // Evenness: with a short firing, every part of the gate should get about
      // the same total light. Big differences mean the phone's own exposure is
      // shorter than one video frame, so parts of the flash fall into gaps.
      let cv = null;
      if (!e.P && maskPx.length >= 20 && e.peak >= 8) {
        const sums = new Float64Array(maskPx.length);
        for (let k = e.lo; k <= e.hi; k++) {
          const f = denseToFrame[k];
          if (f < 0) continue;
          const l = frames[f].lum;
          for (let j = 0; j < maskPx.length; j++) sums[j] += l[maskPx[j]] - mn[maskPx[j]];
        }
        let s = 0, s2 = 0;
        for (const v of sums) { s += v; s2 += v * v; }
        const mean = s / sums.length;
        cv = mean > 0 ? Math.sqrt(Math.max(0, s2 / sums.length - mean * mean)) / mean : null;
        if (cv !== null && cv > 0.35) notes.push('Uneven light across the gate: the phone may be filming with a short exposure. Use a dimmer light so it films with its longest exposure.');
      }
      let missing = 0;
      for (let k = e.lo; k <= e.hi; k++) if (denseToFrame[k] < 0) missing++;
      if (missing) notes.push(missing + ' video frame(s) missing during this firing.');
      return { a: e.a, b: e.b, lo: e.lo, hi: e.hi, sum: e.sum, peak: e.peak, P, src, t, cv, notes };
    });

    if (dropped > 0.03 * K) warnings.push(dropped + ' of ' + K + ' video frames could not be read.');

    return {
      fileFps, capFps, stretched, F, K, dropped,
      m: Array.from(m), base: ev.base, th: ev.th, noise: ev.noise,
      events, maskSrc, patch: !!patch, refUpdate, PrefNote, warnings
    };
  }

  const api = { analyze, medianDelta, median, nominalFps };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShutterAnalysis = api;
})(this);
