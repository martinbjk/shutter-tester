'use strict';

const SPEEDS = [
  ['1 s', 1], ['1/2', 1 / 2], ['1/4', 1 / 4], ['1/8', 1 / 8], ['1/15', 1 / 15],
  ['1/30', 1 / 30], ['1/60', 1 / 60], ['1/125', 1 / 125], ['1/250', 1 / 250],
  ['1/500', 1 / 500], ['1/1000', 1 / 1000]
];
const LS_REF = 'shuttertester.ref.v1';
const LS_RES = 'shuttertester.results.v1';
const LS_SET = 'shuttertester.settings.v1';

const $ = id => document.getElementById(id);
const A = window.ShutterAnalysis;

function loadJSON(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }

let ref = loadJSON(LS_REF, null);
let results = loadJSON(LS_RES, []);
const settings = loadJSON(LS_SET, { camera: '', fps: 240, speed: 3 });
let busy = false;

// ---------- formatting ----------
function fmtTime(t) {
  if (t == null || !isFinite(t)) return '–';
  if (t >= 0.5) return t.toFixed(2) + ' s';
  return '1/' + Math.round(1 / t) + ' (' + (t * 1000).toFixed(t < 0.01 ? 2 : 1) + ' ms)';
}
function evOf(t, nominal) { return Math.log2(t / nominal); }
function fmtEv(ev) { const r = Math.round(ev * 100) / 100; return (r > 0 ? '+' : r < 0 ? '−' : '±') + Math.abs(r).toFixed(2) + ' EV'; }
function evClass(ev) { const a = Math.abs(ev); return a <= 1 / 3 ? 'ok' : a <= 2 / 3 ? 'warn' : 'bad'; }
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---------- setup ----------
function init() {
  const sel = $('speed');
  SPEEDS.forEach(([label], i) => {
    const o = document.createElement('option');
    o.value = i; o.textContent = label;
    sel.appendChild(o);
  });
  sel.value = settings.speed;
  $('camera').value = settings.camera;
  $('fps').value = settings.fps;

  const persist = () => {
    settings.camera = $('camera').value.trim();
    settings.fps = Number($('fps').value) || 240;
    settings.speed = Number(sel.value);
    saveJSON(LS_SET, settings);
  };
  ['camera', 'fps', 'speed'].forEach(id => $(id).addEventListener('change', persist));

  $('file').addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) runClip(f);
  });
  $('clearref').addEventListener('click', () => {
    if (!ref || confirm('Clear the reference?')) { ref = null; localStorage.removeItem(LS_REF); renderRef(); }
  });
  $('clear').addEventListener('click', () => {
    if (results.length && confirm('Clear all results?')) { results = []; saveJSON(LS_RES, results); renderResults(); }
  });
  $('copy').addEventListener('click', copyText);

  renderRef();
  renderResults();
}

function setStatus(msg) { $('status').textContent = msg; }
function setProgress(p) {
  const bar = $('progress');
  if (p == null) { bar.style.display = 'none'; return; }
  bar.style.display = 'block';
  bar.firstElementChild.style.width = Math.round(p * 100) + '%';
}

// ---------- read video frames ----------
// Plays the video slowly and grabs every frame with requestVideoFrameCallback.
// Each frame is shrunk to a small grid of brightness values.
function extractFrames(file, video, targetFps, onProgress) {
  return new Promise((resolve, reject) => {
    if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) {
      reject(new Error('This browser cannot read video frames one by one. Please use Chrome.'));
      return;
    }
    const url = URL.createObjectURL(file);
    const frames = [];
    let gw, gh, ctx, lastT = -1, rateSet = false, finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      video.pause();
      URL.revokeObjectURL(url);
      resolve({ frames, gw, gh });
    };

    video.muted = true;
    video.playsInline = true;
    video.style.display = 'block';
    video.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open this video file.')); };
    video.onloadedmetadata = async () => {
      const vw = video.videoWidth, vh = video.videoHeight;
      if (!vw || !vh) { reject(new Error('Could not read the video size.')); return; }
      gw = 80;
      gh = Math.max(20, Math.min(160, Math.round(80 * vh / vw)));
      const canvas = document.createElement('canvas');
      canvas.width = gw; canvas.height = gh;
      ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      video.currentTime = 0;
      video.playbackRate = 0.25;

      const onFrame = (now, meta) => {
        if (finished) return;
        const t = meta.mediaTime;
        if (t > lastT + 1e-6) {
          ctx.drawImage(video, 0, 0, gw, gh);
          const d = ctx.getImageData(0, 0, gw, gh).data;
          const lum = new Uint8Array(gw * gh);
          for (let i = 0, j = 0; j < lum.length; i += 4, j++) lum[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
          frames.push({ t, lum });
          lastT = t;
          if (!rateSet && frames.length >= 12) {
            // Slow playback down so the phone has time to read every frame
            const dt = A.medianDelta(frames);
            if (dt > 0) video.playbackRate = Math.min(1, Math.max(0.0625, targetFps * dt));
            rateSet = true;
          }
        }
        if (video.duration) onProgress(Math.min(1, t / video.duration));
        video.requestVideoFrameCallback(onFrame);
      };
      video.requestVideoFrameCallback(onFrame);
      video.onended = () => setTimeout(finish, 200);
      try { await video.play(); } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    video.src = url;
  });
}

// ---------- analyse one clip ----------
async function runClip(file) {
  if (busy) return;
  busy = true;
  $('filelabel').style.opacity = 0.5;
  const speedIdx = Number($('speed').value);
  const [speedLabel, nominal] = SPEEDS[speedIdx];
  const camera = $('camera').value.trim() || 'Camera';
  const fps = Number($('fps').value) || 240;
  const video = $('preview');

  try {
    let data, res, tries = 0;
    let target = 35;
    while (true) {
      tries++;
      setStatus(tries === 1 ? 'Reading video frames…' : 'Some frames were skipped. Reading again more slowly…');
      setProgress(0);
      data = await extractFrames(file, video, target, setProgress);
      res = A.analyze(data, { captureFps: fps, ref });
      if (res.dropped > 0.03 * res.K && tries < 3) { target = target / 2.5; continue; }
      break;
    }
    setProgress(null);
    video.style.display = 'none';

    if (res.refUpdate) {
      ref = Object.assign({ label: speedLabel, camera }, res.refUpdate);
      saveJSON(LS_REF, ref);
    }

    const good = res.events.filter(e => e.t != null);
    good.forEach(e => results.push({ camera, speedIdx, nominal, t: e.t, at: Date.now(), doubt: e.notes.length > 0 }));
    saveJSON(LS_RES, results);

    renderClip(res, speedLabel, nominal);
    renderRef();
    renderResults();
    setStatus(good.length
      ? good.length + ' firing(s) measured and added to Results.'
      : 'Firings found, but they could not be timed. See the notes below.');
  } catch (err) {
    setProgress(null);
    video.style.display = 'none';
    setStatus('Error: ' + (err && err.message ? err.message : err));
  } finally {
    busy = false;
    $('filelabel').style.opacity = 1;
  }
}

// ---------- drawing ----------
function renderClip(res, speedLabel, nominal) {
  $('clipcard').style.display = 'block';
  const info = [];
  info.push('Set: <b>' + esc(speedLabel) + '</b>');
  info.push('Video: ' + Math.round(res.fileFps) + ' fps' + (res.stretched ? ' (slow-motion file, timed as ' + res.capFps + ' fps)' : ''));
  info.push('Gate area: ' + (res.maskSrc === 'this clip' ? 'from this clip' : res.maskSrc === 'reference' ? 'from reference' : 'estimated'));
  info.push('Light patch: ' + (res.patch ? 'yes' : 'no'));
  if (res.refUpdate) info.push('<span class="ok">Saved as new reference</span>');
  let html = info.join(' · ');
  res.warnings.forEach(w => { html += '<div class="note">' + esc(w) + '</div>'; });
  if (res.PrefNote) html += '<div class="small">' + esc(res.PrefNote) + '</div>';
  $('clipinfo').innerHTML = html;

  drawPlot(res);

  let t = '<table><tr><th>#</th><th>Measured</th><th>Error</th></tr>';
  res.events.forEach((e, i) => {
    let ev = '–', cls = '';
    if (e.t != null) { const x = evOf(e.t, nominal); ev = fmtEv(x); cls = evClass(x); }
    t += '<tr><td>' + (i + 1) + '</td><td>' + fmtTime(e.t) +
      e.notes.map(n => '<div class="note">' + esc(n) + '</div>').join('') +
      '</td><td class="' + cls + '">' + ev + '</td></tr>';
  });
  t += '</table>';
  $('clipevents').innerHTML = t;
}

function drawPlot(res) {
  const c = $('plot');
  const dpr = window.devicePixelRatio || 1;
  const W = c.clientWidth, H = c.clientHeight;
  c.width = W * dpr; c.height = H * dpr;
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, W, H);
  const m = res.m, n = m.length;
  let max = res.base;
  for (const v of m) if (v > max) max = v;
  const pad = 6;
  const x = k => pad + (W - 2 * pad) * k / Math.max(1, n - 1);
  const y = v => H - 18 - (H - 30) * (v - res.base) / Math.max(1, max - res.base);

  g.fillStyle = 'rgba(242,184,75,0.18)';
  res.events.forEach(e => g.fillRect(x(e.lo), 4, Math.max(2, x(e.hi) - x(e.lo)), H - 22));

  g.strokeStyle = '#3a4049'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(pad, y(res.base)); g.lineTo(W - pad, y(res.base)); g.stroke();

  g.strokeStyle = '#f2b84b'; g.lineWidth = 1.5;
  g.beginPath();
  for (let k = 0; k < n; k++) { const px = x(k), py = y(m[k]); k ? g.lineTo(px, py) : g.moveTo(px, py); }
  g.stroke();

  g.fillStyle = '#9aa0a8'; g.font = '11px system-ui';
  const total = n / res.capFps;
  g.fillText('0', pad, H - 4);
  const lbl = total.toFixed(2) + ' s (real time)';
  g.fillText(lbl, W - pad - g.measureText(lbl).width, H - 4);
}

function renderRef() {
  const el = $('refinfo');
  if (!ref) {
    el.innerHTML = '<span class="warn">No reference yet.</span> Film a slow speed first (1/8 s is a good choice). It is needed for 1/60 and faster.';
    return;
  }
  const d = new Date(ref.time);
  el.innerHTML = 'From <b>' + esc(ref.camera || '') + ' ' + esc(ref.label || '') + '</b> clip, ' +
    d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
    '<br><span class="pill">light patch: ' + (ref.patchLevel ? 'yes' : 'no') + '</span>' +
    '<div class="small" style="margin-top:6px">Make a new reference whenever you move the phone, the camera or the light. Any slow speed clip (1/30 s or longer) updates it automatically.</div>';
}

function groupResults() {
  const groups = new Map();
  results.forEach(r => {
    const key = r.camera + '|' + r.speedIdx;
    if (!groups.has(key)) groups.set(key, { camera: r.camera, speedIdx: r.speedIdx, nominal: r.nominal, ts: [], doubt: 0 });
    const g = groups.get(key);
    g.ts.push(r.t);
    if (r.doubt) g.doubt++;
  });
  return Array.from(groups.values()).sort((a, b) => a.camera.localeCompare(b.camera) || a.speedIdx - b.speedIdx);
}

function renderResults() {
  const el = $('results');
  if (!results.length) { el.innerHTML = '<div class="small">No measurements yet.</div>'; return; }
  const groups = groupResults();
  let html = '';
  let cam = null;
  groups.forEach(g => {
    if (g.camera !== cam) {
      if (cam !== null) html += '</table>';
      cam = g.camera;
      html += '<div style="margin-top:10px;font-weight:600">' + esc(cam) + '</div><table><tr><th>Set</th><th>Measured (avg)</th><th>Error</th><th>n</th><th></th></tr>';
    }
    const mean = g.ts.reduce((a, b) => a + b, 0) / g.ts.length;
    const ev = evOf(mean, g.nominal);
    let spread = '';
    if (g.ts.length > 1) {
      const lo = Math.min(...g.ts), hi = Math.max(...g.ts);
      spread = '<div class="small">spread ' + Math.log2(hi / lo).toFixed(2) + ' EV</div>';
    }
    html += '<tr><td>' + SPEEDS[g.speedIdx][0] + '</td><td>' + fmtTime(mean) + spread +
      (g.doubt ? '<div class="note">' + g.doubt + ' reading(s) with notes</div>' : '') +
      '</td><td class="' + evClass(ev) + '">' + fmtEv(ev) + '</td><td>' + g.ts.length +
      '</td><td><button class="x" data-cam="' + esc(g.camera) + '" data-sp="' + g.speedIdx + '" title="Remove">×</button></td></tr>';
  });
  html += '</table>';
  el.innerHTML = html;
  el.querySelectorAll('button.x').forEach(b => b.addEventListener('click', () => {
    const c = b.getAttribute('data-cam'), s = Number(b.getAttribute('data-sp'));
    results = results.filter(r => !(r.camera === c && r.speedIdx === s));
    saveJSON(LS_RES, results);
    renderResults();
  }));
}

function copyText() {
  if (!results.length) return;
  const lines = [];
  let cam = null;
  groupResults().forEach(g => {
    if (g.camera !== cam) { cam = g.camera; lines.push('', cam); }
    const mean = g.ts.reduce((a, b) => a + b, 0) / g.ts.length;
    lines.push(SPEEDS[g.speedIdx][0].padEnd(7) + ' → ' + fmtTime(mean).padEnd(18) + fmtEv(evOf(mean, g.nominal)) + '  (n=' + g.ts.length + ')');
  });
  const text = 'Shutter test ' + new Date().toLocaleDateString() + '\n' + lines.join('\n');
  const done = () => setStatus('Results copied.');
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => prompt('Copy:', text));
  else prompt('Copy:', text);
}

init();
