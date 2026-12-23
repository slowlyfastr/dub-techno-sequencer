'use strict';

const SCOPE_MODES = ['wav', 'bar', 'spc', 'glw'];
let scopeMode = 'glw';
let scopeLoopStarted = false;
let scopeTimeData = null;
let scopeFreqData = null;
let scopeListenersBound = false;
let percPreviewEvents = [];
let percPreviewActive = false;

const canvasCache = new Map();

function getBridge() {
return window.DubUiVizBridge || {};
}

function getState() {
const bridge = getBridge();
if (typeof bridge.getState === 'function') return bridge.getState();
return window.state || {};
}

function getAnalyser() {
const bridge = getBridge();
if (typeof bridge.getAnalyser === 'function') return bridge.getAnalyser();
return window.analyserNode || null;
}

function normalizeReverbCharSafe(charMode) {
const bridge = getBridge();
if (typeof bridge.normalizeReverbChar === 'function') {
  return bridge.normalizeReverbChar(charMode);
}
if (window.DubPresets && typeof window.DubPresets.normalizeReverbChar === 'function') {
  return window.DubPresets.normalizeReverbChar(charMode);
}
if (charMode === 'dub_room' || charMode === 'dark_hall' || charMode === 'tape_plate') {
  return charMode;
}
return 'clean';
}

function clampVal(v, min, max) {
const bridge = getBridge();
if (typeof bridge.clamp === 'function') return bridge.clamp(v, min, max);
return Math.max(min, Math.min(max, v));
}

function getCanvasContext(canvasId) {
if (!canvasId) return null;
let entry = canvasCache.get(canvasId);
const el = document.getElementById(canvasId);
if (!el) {
  if (entry) canvasCache.delete(canvasId);
  return null;
}
if (!entry || entry.canvas !== el) {
  let ctx2d = null;
  try {
	ctx2d = el.getContext('2d');
  } catch (_) {
	ctx2d = null;
  }
  if (!ctx2d) return null;
  entry = { canvas: el, ctx: ctx2d };
  canvasCache.set(canvasId, entry);
}
return entry;
}

function ensureSizedCanvas(canvasId, minSize = 2, useFloor = true) {
const entry = getCanvasContext(canvasId);
if (!entry) return null;
const rect = entry.canvas.getBoundingClientRect();
if (rect.width < minSize || rect.height < minSize) return null;
const dpr = window.devicePixelRatio || 1;
const w = useFloor
  ? Math.max(1, Math.floor(rect.width * dpr))
  : Math.max(10, Math.floor(rect.width * dpr));
const h = useFloor
  ? Math.max(1, Math.floor(rect.height * dpr))
  : Math.max(10, Math.floor(rect.height * dpr));
if (entry.canvas.width !== w || entry.canvas.height !== h) {
  entry.canvas.width = w;
  entry.canvas.height = h;
}
return { canvas: entry.canvas, ctx: entry.ctx, w, h, dpr };
}

function setScopeMode(mode) {
if (!SCOPE_MODES.includes(mode)) return;
scopeMode = mode;
document.querySelectorAll('.scope-mode-btn').forEach(btn => {
  btn.classList.toggle('active', btn.dataset.scope === mode);
});
}

function bindScopeControls() {
if (scopeListenersBound) return;
const modeBtns = document.querySelectorAll('.scope-mode-btn');
const scopeCanvas = document.getElementById('scopeCanvas');
if (!modeBtns.length && !scopeCanvas) return;

modeBtns.forEach(btn => {
  btn.addEventListener('click', () => setScopeMode(btn.dataset.scope));
});

if (scopeCanvas) {
  scopeCanvas.addEventListener('click', () => {
	const nextIdx = (SCOPE_MODES.indexOf(scopeMode) + 1) % SCOPE_MODES.length;
	setScopeMode(SCOPE_MODES[nextIdx]);
  });
}
scopeListenersBound = true;
}

function startScopeLoop() {
bindScopeControls();
if (scopeLoopStarted) return;
scopeLoopStarted = true;

function draw() {
  drawPercActivity();
  const analyser = getAnalyser();
  const sized = ensureSizedCanvas('scopeCanvas', 10, false);

  if (analyser && sized) {
	if (!scopeTimeData || scopeTimeData.length !== analyser.frequencyBinCount) {
	  scopeTimeData = new Uint8Array(analyser.frequencyBinCount);
	}
	if (!scopeFreqData || scopeFreqData.length !== analyser.frequencyBinCount) {
	  scopeFreqData = new Uint8Array(analyser.frequencyBinCount);
	}

	const { ctx: ctx2d, w, h, dpr } = sized;
	const cs = getComputedStyle(document.documentElement);
	const bg = cs.getPropertyValue('--scope-bg').trim() || '#090c10';
	const wave = cs.getPropertyValue('--scope-wave').trim() || '#e09f3e';
	const grid = cs.getPropertyValue('--scope-grid').trim() || '#1b1f26';

	ctx2d.fillStyle = bg;
	ctx2d.fillRect(0, 0, w, h);

	ctx2d.save();
	if (scopeMode === 'bar') {
	  analyser.getByteTimeDomainData(scopeTimeData);
	  const bars = 24;
	  const bin = Math.floor(scopeTimeData.length / bars);
	  const gap = 2 * dpr;
	  const bw = Math.max(1, (w - gap * (bars + 1)) / bars);
	  ctx2d.fillStyle = wave;
	  for (let b = 0; b < bars; b++) {
		let peak = 0;
		for (let j = 0; j < bin; j++) {
		  const v = Math.abs(scopeTimeData[b * bin + j] - 128) / 128;
		  if (v > peak) peak = v;
		}
		const bh = Math.max(2 * dpr, peak * (h - 4 * dpr));
		ctx2d.fillRect(gap + b * (bw + gap), h - bh - 2 * dpr, bw, bh);
	  }
	} else if (scopeMode === 'spc') {
	  analyser.getByteFrequencyData(scopeFreqData);
	  const bars = 32;
	  const gap = 1.5 * dpr;
	  const bw = Math.max(1, (w - gap * (bars + 1)) / bars);
	  ctx2d.fillStyle = wave;
	  for (let b = 0; b < bars; b++) {
		const idx = Math.floor(Math.pow(b / bars, 1.5) * (scopeFreqData.length * 0.65));
		const v = scopeFreqData[idx] / 255;
		const bh = Math.max(1.5 * dpr, v * (h - 4 * dpr));
		ctx2d.globalAlpha = 0.35 + v * 0.65;
		ctx2d.fillRect(gap + b * (bw + gap), h - bh - 2 * dpr, bw, bh);
	  }
	} else {
	  ctx2d.strokeStyle = grid;
	  ctx2d.lineWidth = 1;
	  ctx2d.beginPath();
	  ctx2d.moveTo(0, h / 2);
	  ctx2d.lineTo(w, h / 2);
	  ctx2d.stroke();

	  analyser.getByteTimeDomainData(scopeTimeData);
	  if (scopeMode === 'glw') {
		ctx2d.shadowColor = wave;
		ctx2d.shadowBlur = 7 * dpr;
		ctx2d.lineWidth = 1.8 * dpr;
	  } else {
		ctx2d.lineWidth = 1.6 * dpr;
	  }
	  ctx2d.strokeStyle = wave;
	  ctx2d.beginPath();
	  const slice = w / scopeTimeData.length;
	  for (let i = 0; i < scopeTimeData.length; i++) {
		const v = scopeTimeData[i] / 128.0;
		const y = (v * h) / 2;
		if (i === 0) ctx2d.moveTo(0, y);
		else ctx2d.lineTo(i * slice, y);
	  }
	  ctx2d.stroke();
	}
	ctx2d.restore();
  }

  requestAnimationFrame(draw);
}

requestAnimationFrame(draw);
}

function drawMiniWave(canvasId, colorCss, sampleFn) {
const sized = ensureSizedCanvas(canvasId, 2, true);
if (!sized) return;
const { ctx, w, h, dpr } = sized;
ctx.clearRect(0, 0, w, h);

ctx.strokeStyle = 'rgba(255,255,255,0.06)';
ctx.lineWidth = 1;
ctx.beginPath();
ctx.moveTo(0, h / 2);
ctx.lineTo(w, h / 2);
ctx.stroke();

ctx.strokeStyle = colorCss;
ctx.lineWidth = 1.4 * dpr;
ctx.beginPath();
const mid = h / 2;
const amp = (h / 2) - 3 * dpr;
for (let x = 0; x < w; x++) {
  const t = x / Math.max(1, w - 1);
  const v = Math.max(-1, Math.min(1, sampleFn(t)));
  const y = mid - v * amp;
  if (x === 0) ctx.moveTo(x, y);
  else ctx.lineTo(x, y);
}
ctx.stroke();
}

function drawPercPreview(activity = 0) {
const state = getState();
const engine = state.percEngine || 'rimshot';
const pitch = clampVal(state.percPitch ?? 600, 100, 3000);
const decay = clampVal(state.percDecay ?? 0.12, 0.02, 0.8);
const filter = clampVal(state.percFilter ?? 5000, 200, 12000);
const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#f59e0b';
drawMiniWave('wavePerc', color, t => {
  const envelope = Math.exp(-t * clampVal(0.7 / decay, 1, 10));
  const phase = t * Math.PI * 2 * (2 + pitch / 250);
  let wave = Math.sin(phase);
  if (engine === 'shaker' || engine === 'noise_click' || engine === 'noise_crackle') {
    wave = Math.sin(t * (120 + filter / 45)) * Math.sin(t * (260 + pitch / 8));
    if (engine === 'noise_crackle') wave *= Math.sin(t * 37) * Math.sin(t * 19);
  }
  return wave * envelope * (0.3 + 0.7 * activity);
});
}

function queuePercPreview(when, decay, velocity) {
percPreviewEvents.push({ when, decay: Math.max(decay, 0.12), velocity });
if (percPreviewEvents.length > 32) percPreviewEvents.shift();
}

function clearPercPreview() {
percPreviewEvents = [];
percPreviewActive = false;
drawPercPreview();
}

function drawPercActivity() {
if (!percPreviewEvents.length && !percPreviewActive) return;
const audioCtx = getBridge().getAudioContext?.();
if (!audioCtx) return;
const now = audioCtx.currentTime;
let activity = 0;
percPreviewEvents = percPreviewEvents.filter(event => {
  const elapsed = now - event.when;
  if (elapsed >= event.decay) return false;
  if (elapsed >= 0) activity = Math.max(activity, event.velocity * Math.exp(-3 * elapsed / event.decay));
  return true;
});
if (activity > 0 || percPreviewActive) drawPercPreview(activity);
percPreviewActive = activity > 0;
}

function drawFilterCurve(canvasId, colorCss, type, cutoff, res, minF, maxF, peakCutoff = null) {
const sized = ensureSizedCanvas(canvasId, 2, true);
if (!sized) return;
const { ctx, w, h, dpr } = sized;
ctx.clearRect(0, 0, w, h);

const resBoost = Math.min(0.45, ((res - 0.5) / 15.5) * 0.45);
const plotCurve = (freqHz, dashed, alpha) => {
  const cutNorm = clampVal(Math.log(clampVal(freqHz, minF, maxF) / minF) / Math.log(maxF / minF), 0.03, 0.97);
  ctx.save();
  ctx.strokeStyle = colorCss;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = (dashed ? 1.15 : 1.5) * dpr;
  if (dashed) ctx.setLineDash([3 * dpr, 2 * dpr]);
  ctx.beginPath();
  for (let x = 0; x < w; x++) {
	const t = x / Math.max(1, w - 1);
	const dist = t - cutNorm;
	let mag = 0.72;
	if (type === 'lowpass') {
	  mag = t < cutNorm ? 0.68 : 0.68 * Math.exp(-dist * 10.5);
	  mag += resBoost * Math.exp(-Math.pow(dist * 14, 2));
	} else if (type === 'highpass') {
	  mag = t > cutNorm ? 0.68 : 0.68 * Math.exp(dist * 10.5);
	  mag += resBoost * Math.exp(-Math.pow(dist * 14, 2));
	} else {
	  mag = (0.1 + 0.62 * Math.exp(-Math.pow(dist * (4.5 + res * 0.5), 2))) + resBoost * 0.25 * Math.exp(-Math.pow(dist * 12, 2));
	}
	const y = h - clampVal(mag, 0.06, 0.94) * (h - 4 * dpr) - 2 * dpr;
	if (x === 0) ctx.moveTo(x, y);
	else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
};

if (peakCutoff !== null && Number.isFinite(peakCutoff) && Math.abs(peakCutoff - cutoff) > 5) {
  plotCurve(peakCutoff, true, 0.42);
}
plotCurve(cutoff, false, 1.0);
}

function drawDualEnv(canvasId, colorCss, a1, d1, r1, a2, d2, envDepth = 1) {
const sized = ensureSizedCanvas(canvasId, 2, true);
if (!sized) return;
const { ctx, w, h, dpr } = sized;
ctx.clearRect(0, 0, w, h);
const maxT = Math.max(0.25, a1 + d1 + r1, a2 + d2);
const depth = clampVal(envDepth, 0, 1);
const plot = (atk, dec, rel, dashed, alpha, scaleY = 1) => {
  ctx.save();
  ctx.strokeStyle = colorCss;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = (dashed ? 1.15 : 1.5) * dpr;
  if (dashed) ctx.setLineDash([3 * dpr, 2 * dpr]);
  ctx.beginPath();
  for (let x = 0; x < w; x++) {
	const t = (x / Math.max(1, w - 1)) * maxT;
	let v = 0;
	if (t < atk) v = atk > 0 ? t / atk : 1;
	else if (t < atk + dec) v = Math.exp(-((t - atk) / Math.max(0.02, dec)) * 3.0);
	else v = Math.exp(-3.0) * Math.exp(-((t - atk - dec) / Math.max(0.04, rel)) * 3.0);
	const y = h - clampVal(v * scaleY, 0, 1) * (h - 6 * dpr) - 3 * dpr;
	if (x === 0) ctx.moveTo(x, y);
	else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
};
if (a2 !== null) {
  const filtScale = 0.12 + depth * 0.88;
  plot(a2, d2, 0.05, true, 0.25 + depth * 0.55, filtScale);
}
plot(a1, d1, r1, false, 1.0, 1);
}

function updateFxMiniViz() {
const state = getState();
const cs = getComputedStyle(document.documentElement);
const amber = cs.getPropertyValue('--accent').trim() || '#e09f3e';
const cool = cs.getPropertyValue('--reverb').trim() || '#38bdf8';
const noiseCol = cs.getPropertyValue('--noise').trim() || '#67e8f9';

// 1. Delay Taps Canvas
const sizedTaps = ensureSizedCanvas('vizDelayTaps', 2, true);
if (sizedTaps) {
  const { ctx, w, h, dpr } = sizedTaps;
  ctx.clearRect(0, 0, w, h);
  const fb = clampVal(state.delayFeedback ?? 0.62, 0, 0.88);
  const isPP = state.delayMode !== 'mono';
  const timeNorm = clampVal((state.delayTimeBeats ?? 0.75) / 1.5, 0.16, 1.0);
  const taps = 8;
  const mid = h * 0.52;
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();

  for (let i = 0; i < taps; i++) {
	const amp = Math.pow(Math.max(0.05, fb), i);
	const x = (10 * dpr) + i * ((w - 20 * dpr) / (taps - 1)) * (0.45 + 0.55 * timeNorm);
	if (x > w - 3 * dpr) break;
	const barH = amp * (h * 0.42);
	const isLeft = !isPP || i % 2 === 0;
	ctx.strokeStyle = isPP ? (isLeft ? amber : cool) : amber;
	ctx.globalAlpha = 0.25 + amp * 0.75;
	ctx.lineWidth = 2.2 * dpr;
	ctx.beginPath();
	if (isPP) {
	  ctx.moveTo(x, mid);
	  ctx.lineTo(x, isLeft ? mid - barH : mid + barH);
	} else {
	  ctx.moveTo(x, h - 4 * dpr);
	  ctx.lineTo(x, h - 4 * dpr - barH * 1.85);
	}
	ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// 2. Delay HP/LP Filter Curve
const sizedDlyF = ensureSizedCanvas('vizDelayFilter', 2, true);
if (sizedDlyF) {
  const { ctx, w, h, dpr } = sizedDlyF;
  ctx.clearRect(0, 0, w, h);
  const minF = 40, maxF = 8000;
  const hp = clampVal(Math.log(Math.max(40, state.delayHighpass ?? 160) / minF) / Math.log(maxF / minF), 0.02, 0.9);
  const lp = clampVal(Math.log(Math.max(400, state.delayLowpass ?? 1900) / minF) / Math.log(maxF / minF), 0.1, 0.98);
  ctx.strokeStyle = amber;
  ctx.fillStyle = 'rgba(224,159,62,0.12)';
  ctx.lineWidth = 1.6 * dpr;
  ctx.beginPath();
  ctx.moveTo(0, h - 2 * dpr);
  for (let x = 0; x < w; x++) {
	const t = x / Math.max(1, w - 1);
	let mag = 0.72;
	if (t < hp) mag *= Math.exp(-(hp - t) * 14);
	if (t > lp) mag *= Math.exp(-(t - lp) * 12);
	const y = h - clampVal(mag, 0.04, 0.9) * (h - 6 * dpr) - 2 * dpr;
	ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.lineTo(w, h - 2 * dpr);
  ctx.closePath();
  ctx.fill();
}

// 3. Reverb Decay Envelope Char
const sizedRev = ensureSizedCanvas('vizReverbDecay', 2, true);
if (sizedRev) {
  const { ctx, w, h, dpr } = sizedRev;
  ctx.clearRect(0, 0, w, h);

  const revChar = normalizeReverbCharSafe(state.reverbChar);
  const size = clampVal(state.reverbSize ?? 2.6, 0.25, 4.5);
  const damp = clampVal((state.reverbDamp ?? 3200) / 8000, 0.12, 1.0);
  const sizeNorm = (size - 0.25) / 4.25;

  ctx.fillStyle = revChar === 'tape_plate'
	? 'rgba(45,212,191,0.14)'
	: (revChar === 'dark_hall' ? 'rgba(129,140,248,0.14)' : 'rgba(56,189,248,0.14)');
  ctx.strokeStyle = revChar === 'tape_plate'
	? '#2dd4bf'
	: (revChar === 'dark_hall' ? '#818cf8' : cool);
  ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath();
  ctx.moveTo(0, h - 3 * dpr);
  for (let x = 0; x < w; x++) {
	const t = x / Math.max(1, w - 1);
	const charK =
	  revChar === 'dub_room' ? 2.6 :
	  revChar === 'dark_hall' ? -0.9 :
	  revChar === 'tape_plate' ? 0.5 : 0;
	const k = Math.max(0.7, 1.4 + (1 - sizeNorm) * 4.2 + (1 - damp) * 1.6 + charK);
	const ripple = revChar === 'tape_plate' ? (0.92 + 0.08 * Math.sin(t * 36)) : 1;
	const env = Math.exp(-t * k) * ripple;
	const y = h - 3 * dpr - clampVal(env, 0, 1) * (h - 10 * dpr);
	ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.lineTo(w, h - 3 * dpr);
  ctx.closePath();
  ctx.fill();

  const erPositions = revChar === 'dub_room' ? [0.06, 0.13, 0.22] : (revChar === 'dark_hall' ? [0.12, 0.26] : []);
  ctx.save();
  ctx.strokeStyle = 'rgba(230,237,243,0.28)';
  ctx.lineWidth = 1 * dpr;
  erPositions.forEach((p, idx) => {
	const x = p * w;
	const topY = h - 3 * dpr - (0.68 - idx * 0.16) * (h - 10 * dpr);
	ctx.beginPath();
	ctx.moveTo(x, h - 3 * dpr);
	ctx.lineTo(x, topY);
	ctx.stroke();
  });
  ctx.fillStyle = 'rgba(221,226,232,0.55)';
  ctx.font = `${Math.round(9 * dpr)}px "JetBrains Mono", monospace`;
  ctx.textAlign = 'right';
  ctx.fillText(revChar.toUpperCase(), w - 5 * dpr, 11 * dpr);
  ctx.restore();
}

// 4. Noise Spectrum / Filter Mini Preview
const sizedNoise = ensureSizedCanvas('vizNoiseSpec', 2, true);
if (sizedNoise) {
  const { ctx, w, h, dpr } = sizedNoise;
  ctx.clearRect(0, 0, w, h);
  const muted = Boolean(state.noiseMute);
  const lvl = muted ? 0 : clampVal((state.noiseLevel ?? 0.08) / 0.5, 0.05, 1.0);
  const fType = state.noiseFilterType || 'bandpass';
  const minF = 100, maxF = 10000;
  const cutNorm = clampVal(Math.log(Math.max(100, state.noiseCutoff ?? 2400) / minF) / Math.log(maxF / minF), 0.05, 0.95);
  const res = clampVal(state.noiseRes ?? 0.8, 0.3, 12);
  const type = state.noiseType || 'pink';
  const bars = 26;
  const bw = w / bars;
  ctx.fillStyle = noiseCol;
  for (let i = 0; i < bars; i++) {
	const t = i / (bars - 1);
	let base = 0.55;
	if (type === 'brown') base = 0.9 - t * 0.65;
	else if (type === 'pink') base = 0.78 - t * 0.38;
	else if (type === 'vinyl') base = (i % 7 === 0 ? 0.95 : 0.48 - t * 0.2);
	const dist = t - cutNorm;
	let filt = 1;
	if (fType === 'lowpass') filt = t < cutNorm ? 1 : Math.exp(-dist * 9);
	else if (fType === 'highpass') filt = t > cutNorm ? 1 : Math.exp(dist * 9);
	else filt = Math.exp(-Math.pow(dist * (3.2 + res * 0.35), 2));
	const bh = Math.max(1.5 * dpr, clampVal(base * filt * (0.35 + lvl * 0.85), 0.05, 0.96) * (h - 4 * dpr));
	ctx.globalAlpha = muted ? 0.2 : 0.35 + lvl * 0.6;
	ctx.fillRect(i * bw + 0.5 * dpr, h - bh - 2 * dpr, Math.max(1, bw - 1.5 * dpr), bh);
  }
  ctx.globalAlpha = 1;
}
}

function updateSoundWaveforms() {
const state = getState();
const cs = getComputedStyle(document.documentElement);
const cChord = cs.getPropertyValue('--chord').trim() || '#38bdf8';
const cSub = cs.getPropertyValue('--sub').trim() || '#4ade80';
const cKick = cs.getPropertyValue('--kick').trim() || '#f59e0b';
const cSnare = cs.getPropertyValue('--snare').trim() || '#e879f9';

const chEng = state.synthEngine || 'basic_channel';
const chDrive = clampVal(state.timbreAmount ?? 0.35, 0, 1);
drawMiniWave('waveChord', cChord, (t) => {
  const ph = t * Math.PI * 2 * 3;
  let s = Math.sin(ph) * 0.55 + Math.sin(ph * 1.5) * 0.25;
  if (chEng === 'init') s = Math.sin(ph);
  else if (chEng === 'glass_organ') s = Math.sin(ph) * 0.55 + Math.sin(ph * 2) * 0.28 + Math.sin(ph * 3) * (0.14 + chDrive * 0.35) + Math.sin(ph * 4.5) * (0.06 + chDrive * 0.22);
  else if (chEng === 'sub_organ') s = Math.sin(ph) * 0.65 + Math.sin(ph * 2) * 0.32 + Math.sin(ph * 3) * (0.08 + chDrive * 0.16);
  else if (chEng === 'fm_rhodes') s = Math.sin(ph + Math.sin(ph * 2) * (0.4 + chDrive * 1.8));
  else if (chEng === 'acid_pluck' || chEng === 'analog_brass') s = Math.tanh((s * 0.4 + (((t * 3) % 1) * 2 - 1) * 0.6) * (1.2 + chDrive * 2.5));
  else if (chEng === 'basic_channel') s = Math.tanh((Math.sin(ph) * 0.5 + Math.sin(ph * 1.01) * 0.4 + Math.sin(ph * 2) * 0.25) * (1.1 + chDrive * 1.8));
  const driveGain = 1 + chDrive * 3.2;
  return (Math.tanh(s * driveGain) / Math.tanh(driveGain)) * Math.exp(-t * 1.4);
});
const chCut = state.chordCutoff || 680;
const chEnvAmt = clampVal(state.chordFiltEnvAmt ?? 1100, 0, 4500);
drawFilterCurve('vizChordFilter', cChord, state.chordFilterType || 'lowpass', chCut, state.chordRes || 4.2, 120, 5000, chCut + chEnvAmt);
drawDualEnv('vizChordEnv', cChord, state.chordAttack || 0.01, state.chordDecay || 0.55, state.chordRelease || 0.35, state.chordFiltAttack || 0.012, state.chordFiltDecay || 0.38);

const sEng = state.subEngine || 'triangle';
const sDrive = clampVal(state.subDrive ?? 0.2, 0, 1);
drawMiniWave('waveSub', cSub, (t) => {
  const cyc = (t * 2.5) % 1;
  let s = Math.sin(cyc * Math.PI * 2);
  if (sEng === 'triangle') s = 1 - 4 * Math.abs(Math.round(cyc - 0.25) - (cyc - 0.25));
  else if (sEng === 'init') s = Math.sin(cyc * Math.PI * 2);
  else if (sEng === 'sawtooth' || sEng === 'analog_pluck') s = 2 * cyc - 1;
  else if (sEng === 'square_dub') s = cyc < 0.5 ? 0.78 : -0.78;
  else if (sEng === 'fm_punch') s = Math.sin(cyc * Math.PI * 2 + Math.sin(cyc * Math.PI * 4) * (0.8 + sDrive) * Math.exp(-t * 3));
  else if (sEng === 'reese_sub') s = 0.5 * Math.sin(t * Math.PI * 2 * 2.4) + 0.5 * Math.sin(t * Math.PI * 2 * 2.62);
  return Math.tanh(s * (1 + sDrive * 2.2));
});
const subCut = state.subCutoff || 220;
const subEnvAmt = clampVal(state.subFiltEnvAmt ?? 140, 0, 1200);
drawFilterCurve('vizSubFilter', cSub, 'lowpass', subCut, state.subRes || 1.5, 80, 950, subCut + subEnvAmt);
drawDualEnv('vizSubEnv', cSub, 0.018, state.subDecay || 0.48, 0.05, 0.005, Math.min((state.subDecay || 0.48) * 0.7, 0.32));

const kEng = state.kickEngine || 'deep_sine';
const kDrive = clampVal(state.kickDrive ?? 0.15, 0, 1);
const kDec = clampVal(state.kickDecay ?? 0.38, 0.18, 0.85);
drawMiniWave('waveKick', cKick, (t) => {
  const env = Math.exp(-t * (1.6 / kDec) * 1.4);
  const sweep = kEng === 'init' ? 2 : (kEng === 'punch_909' ? 14 : (kEng === 'sub_boom' ? 7 : 10));
  const ph = Math.PI * 2 * (sweep * (1 - Math.exp(-t * 5)) + t * 2);
  return Math.tanh(Math.sin(ph) * (1 + kDrive * 2.2)) * env;
});

const snEng = state.snareEngine || 'dub_rim';
const snDrive = clampVal(state.snareDrive ?? 0.2, 0, 1);
drawMiniWave('waveSnare', cSnare, (t) => {
  const env = Math.exp(-t * (snEng === 'dub_rim' ? 6.5 : 4.2));
  const noise = Math.sin(t * 217) * Math.sin(t * 541);
  const body = Math.sin(t * Math.PI * 2 * 14) * 0.55;
  let s = snEng === 'init'
	? noise * env
	: (snEng === 'tape_clap'
	  ? noise * (Math.exp(-Math.pow((t - 0.08) * 28, 2)) + Math.exp(-Math.pow((t - 0.18) * 22, 2)) + env * 0.6)
	  : (body + noise * 0.65) * env);
  return Math.tanh(s * (1 + snDrive * 1.6));
});
drawPercPreview();
}

window.DubUiViz = {
SCOPE_MODES,
getScopeMode: () => scopeMode,
setScopeMode,
bindScopeControls,
startScopeLoop,
drawMiniWave,
drawFilterCurve,
drawDualEnv,
updateFxMiniViz,
updateSoundWaveforms,
queuePercPreview,
clearPercPreview
};

if (document.readyState === 'loading') {
document.addEventListener('DOMContentLoaded', bindScopeControls, { once: true });
} else {
bindScopeControls();
}