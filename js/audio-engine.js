(function(global) {
  'use strict';

  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
  function safeFreq(v) { return Math.max(20, Math.min(20000, Number.isFinite(v) ? v : 440)); }
  function safeGain(v) { return Math.max(0.0001, Number.isFinite(v) ? v : 0.0001); }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function() {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashRandom(seed) {
    const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  const DELAY_RETURN_GAIN = 1.2;
  const REVERB_RETURN_GAIN = 1.15;

  let audioCtx = null;
  let liveNodes = null;
  let analyserNode = null;
  let isPlaying = false;
  let noisePreviewing = false;
  let schedulerTimer = null;
  let nextNoteTime = 0;
  let liveStep = 0;
  let liveTotalSteps = 0;
  let lastSubMidiLive = null;
  let uiStepQueue = [];
  let lastIrSize = 0;
  let lastIrDamp = 0;
  let lastIrChar = '';
  let reverbSwapTimer = null;
  let lastNoiseKey = '';
  const kickBufferCache = new WeakMap();
  const KICK_CACHE_MAX = 24;
  let lastKickDiagWhen = null;
  let masterBusStages = { revDly: true, sat: true, comp: true, gain: true, limit: true, clip: true };

  let getStateFn = () => ({});
  let hooks = {
    onPlayhead: null,
    onClearPlayhead: null,
    onTransportChange: null,
    onAutoLiveUpdate: null,
    onExportProgress: null,
    onExportDone: null,
    onExportError: null,
    onScopeStart: null,
    onKickDiag: null,
    onPercTrigger: null
  };

  function presets() {
    return global.DubPresets || {};
  }

  function getState() {
    return getStateFn();
  }

  function clearReverbSwapTimer() {
    if (reverbSwapTimer) {
      clearTimeout(reverbSwapTimer);
      reverbSwapTimer = null;
    }
  }

  function makeDistortionCurve(amount) {
    const drive = Math.max(0, amount);
    const n = 257;
    const curve = new Float32Array(n);
    if (drive <= 0.0001) {
      for (let i = 0; i < n; i++) curve[i] = (i * 2) / (n - 1) - 1;
      return curve;
    }
    const k = drive * 5.0;
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = Math.tanh(k * x) / norm;
    }
    return curve;
  }

  function makeTapeSatCurve(drive = 1.0) {
    const n = 257;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = Math.tanh(x * drive);
    }
    return curve;
  }

  function makeSafetyClipCurve() {
    const n = 257;
    const knee = 0.80;
    const head = 0.98 - knee;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      const ax = Math.abs(x);
      if (ax <= knee) {
        curve[i] = x;
      } else {
        const s = x < 0 ? -1 : 1;
        curve[i] = s * (knee + head * Math.tanh((ax - knee) / head));
      }
    }
    return curve;
  }

  function createNoiseBuffer(ctx, durationSec = 2.0) {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    const rng = mulberry32(2026);
    for (let i = 0; i < length; i++) data[i] = rng() * 2 - 1;
    return buffer;
  }

  function createNoiseTextureBuffer(ctx, type = 'pink', crackleAmt = 0.35, durationSec = 4.0) {
    const sr = ctx.sampleRate;
    const length = Math.max(1, Math.floor(sr * durationSec));
    const buffer = ctx.createBuffer(2, length, sr);
    const cAmt = clamp(Number(crackleAmt ?? 0.35), 0, 1);

    for (let ch = 0; ch < 2; ch++) {
      const out = buffer.getChannelData(ch);
      const rng = mulberry32(4200 + ch * 971 + type.length * 37);

      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      let lastBrown = 0;
      let popEnv = 0;
      let popSign = 1;
      let thumpEnv = 0;

      const bed = new Float32Array(length);
      let sumSq = 0;

      for (let i = 0; i < length; i++) {
        const w = rng() * 2 - 1;
        let sample = w;

        if (type === 'pink' || type === 'vinyl') {
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.96900 * b2 + w * 0.1538520;
          b3 = 0.86650 * b3 + w * 0.3104856;
          b4 = 0.55000 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.0168980;
          const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.055;
          b6 = w * 0.115926;

          if (type === 'pink') {
            sample = pink;
          } else {
            lastBrown = (lastBrown + 0.02 * w) / 1.02;
            sample = pink * 0.72 + lastBrown * 1.45;
          }
        } else if (type === 'brown') {
          lastBrown = (lastBrown + 0.025 * w) / 1.025;
          sample = lastBrown * 3.2;
        } else {
          sample = w;
        }

        bed[i] = sample;
        sumSq += sample * sample;
      }

      const rms = Math.sqrt(sumSq / length) || 1;
      const targetRms = type === 'vinyl' ? 0.14 : 0.20;
      const gainScale = targetRms / rms;

      for (let i = 0; i < length; i++) {
        let s = bed[i] * gainScale;

        if (type === 'vinyl') {
          const popProb = (0.00018 + cAmt * 0.0014);
          const thumpProb = (0.000015 + cAmt * 0.00006);
          if (rng() < popProb) {
            popEnv = 0.16 + rng() * (0.22 + cAmt * 0.24);
            popSign = rng() < 0.5 ? -1 : 1;
          }
          if (rng() < thumpProb) {
            thumpEnv = 0.07 + rng() * 0.11;
          }
          if (popEnv > 0.001) {
            s += popSign * popEnv * (0.75 + 0.25 * (rng() * 2 - 1));
            popEnv *= 0.80;
          }
          if (thumpEnv > 0.001) {
            s += thumpEnv;
            thumpEnv *= 0.992;
          }
        }

        out[i] = clamp(s, -0.95, 0.95);
      }
    }
    return buffer;
  }

  function createReverbIR(ctx, sizeSec, dampHz, charMode = 'clean') {
    const mode = presets().normalizeReverbChar ? presets().normalizeReverbChar(charMode) : (charMode || 'clean');
    const clampedSize = clamp(Number(sizeSec) || 1.5, 0.2, 5.0);
    const len = Math.max(1, Math.floor(ctx.sampleRate * clampedSize));
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);

    const dampScale =
      mode === 'dark_hall' ? 0.52 :
      mode === 'dub_room' ? 0.72 :
      mode === 'tape_plate' ? 1.15 : 1.0;

    const alpha = clamp((dampHz * dampScale) / (ctx.sampleRate * 0.5), 0.03, 0.96);
    const preDelaySamples = mode === 'dark_hall'
      ? Math.min(len - 1, Math.floor(ctx.sampleRate * 0.024))
      : (mode === 'dub_room' ? Math.min(len - 1, Math.floor(ctx.sampleRate * 0.006)) : 0);

    for (let ch = 0; ch < 2; ch++) {
      const out = ir.getChannelData(ch);
      const rng = mulberry32(9001 + ch * 331 + mode.length * 97);
      let lp = 0;
      let prev = 0;

      for (let i = 0; i < len; i++) {
        if (i < preDelaySamples) {
          out[i] = 0;
          continue;
        }
        const t = (i - preDelaySamples) / Math.max(1, len - preDelaySamples);
        let env;
        if (mode === 'dub_room') {
          const early = i < preDelaySamples + Math.floor(ctx.sampleRate * 0.035) ? 0.45 : 0;
          env = Math.pow(1 - t, 3.3) + early * (rng() > 0.7 ? 0.5 : 0);
        } else if (mode === 'dark_hall') {
          env = Math.pow(1 - t, 1.85);
        } else if (mode === 'tape_plate') {
          env = Math.pow(1 - t, 2.65) * (0.85 + 0.15 * Math.sin(t * Math.PI * 18 + ch));
        } else {
          env = Math.pow(1 - t, 2.4);
        }

        const raw = (rng() * 2 - 1) * env;
        lp = lp + alpha * (raw - lp);

        let sample = lp;
        if (mode === 'tape_plate') {
          sample = Math.tanh((lp * 0.78 + prev * 0.22) * 1.35);
        } else if (mode === 'dark_hall') {
          sample = lp * 0.84 + prev * 0.16;
        }
        prev = lp;
        out[i] = sample;
      }
    }
    return ir;
  }

  function getShapeValue(phase, shape) {
    if (shape === 'triangle') return 1 - 4 * Math.abs(Math.round(phase - 0.25) - (phase - 0.25));
    if (shape === 'swell_end') return phase < 0.65 ? -0.35 : ((phase - 0.65) / 0.35) * 1.35 - 0.35;
    if (shape === 'step_ramp') return (Math.floor(phase * 4) / 3) * 2 - 1;
    return Math.sin(phase * Math.PI * 2);
  }

  function getEffectiveParam(snap, key, totalSteps) {
    const base = Number(snap[key]);
    const cfg = snap.automation && snap.automation[key];
    const autoParams = presets().AUTO_PARAMS || [];
    const meta = autoParams.find(p => p.key === key);
    if (!cfg || !cfg.enabled || !meta) return base;
    const cycleSteps = Math.max(16, (Number(cfg.cycleBars) || 4) * 16);
    const phase = (totalSteps % cycleSteps) / cycleSteps;
    const offset = getShapeValue(phase, cfg.shape) * (Number(cfg.range) || 0);
    return clamp(base + offset, meta.min, meta.max);
  }

  function computeNoiseGain(snap, level) {
    if (snap.noiseMute) return 0;
    return clamp(level, 0, 0.5) * 0.30;
  }

  function buildAudioGraph(ctx, snap, options = {}) {
    const stemMode = options.stemMode || 'master';
    const noiseBuf = createNoiseBuffer(ctx, 2.0);
    const noiseTextureBuf = createNoiseTextureBuffer(ctx, snap.noiseType || 'pink', snap.noiseCrackle ?? 0.35, 4.0);

    const masterInput = ctx.createGain();
    masterInput.gain.value = 1;

    const masterShaper = ctx.createWaveShaper();
    masterShaper.curve = makeDistortionCurve(snap.masterDrive || 0);
    const satWetGain = ctx.createGain();
    const satDryGain = ctx.createGain();
    const satMix = ctx.createGain();
    satWetGain.gain.value = masterBusStages.sat ? 1 : 0;
    satDryGain.gain.value = masterBusStages.sat ? 0 : 1;
    masterInput.connect(masterShaper);
    masterShaper.connect(satWetGain);
    masterInput.connect(satDryGain);
    satWetGain.connect(satMix);
    satDryGain.connect(satMix);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 14;
    compressor.ratio.value = 2.5;
    compressor.attack.value = 0.015;
    compressor.release.value = 0.18;
    const compWetGain = ctx.createGain();
    const compDryGain = ctx.createGain();
    const compMix = ctx.createGain();
    compWetGain.gain.value = masterBusStages.comp ? 1 : 0;
    compDryGain.gain.value = masterBusStages.comp ? 0 : 1;
    satMix.connect(compressor);
    satMix.connect(compDryGain);
    compressor.connect(compWetGain);
    compWetGain.connect(compMix);
    compDryGain.connect(compMix);

    const masterGain = ctx.createGain();
    masterGain.gain.value = masterBusStages.gain ? clamp(snap.masterVol ?? 0.78, 0, 1.5) : 1;
    compMix.connect(masterGain);

    const masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.value = -1.5;
    masterLimiter.knee.value = 3;
    masterLimiter.ratio.value = 20;
    masterLimiter.attack.value = 0.002;
    masterLimiter.release.value = 0.08;
    const limitWetGain = ctx.createGain();
    const limitDryGain = ctx.createGain();
    const limitMix = ctx.createGain();
    limitWetGain.gain.value = masterBusStages.limit ? 1 : 0;
    limitDryGain.gain.value = masterBusStages.limit ? 0 : 1;
    masterGain.connect(masterLimiter);
    masterGain.connect(limitDryGain);
    masterLimiter.connect(limitWetGain);
    limitWetGain.connect(limitMix);
    limitDryGain.connect(limitMix);

    const safetyClip = ctx.createWaveShaper();
    safetyClip.curve = makeSafetyClipCurve();
    const clipWetGain = ctx.createGain();
    const clipDryGain = ctx.createGain();
    const clipMix = ctx.createGain();
    clipWetGain.gain.value = masterBusStages.clip ? 1 : 0;
    clipDryGain.gain.value = masterBusStages.clip ? 0 : 1;
    limitMix.connect(safetyClip);
    limitMix.connect(clipDryGain);
    safetyClip.connect(clipWetGain);
    clipWetGain.connect(clipMix);
    clipDryGain.connect(clipMix);

    const outputGain = ctx.createGain();
    outputGain.gain.value = options.outputGain ?? 1;
    clipMix.connect(outputGain);
    let analyser = null;
    if (!options.offline) {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      outputGain.connect(analyser);
      analyser.connect(ctx.destination);
    } else {
      outputGain.connect(ctx.destination);
    }

    const kickBus = ctx.createGain();
    const subDuck = ctx.createGain();
    const subBus = ctx.createGain();
    subBus.connect(subDuck);

    const chordDuck = ctx.createGain();
    const chordBus = ctx.createGain();
    chordBus.connect(chordDuck);

    const snareBus = ctx.createGain();
    const hatsBus = ctx.createGain();
    const percBus = ctx.createGain();

    const dryDest = masterInput;

    const routeKickDry = stemMode === 'master' || stemMode === 'kick';
    const routeSubDry = stemMode === 'master' || stemMode === 'sub';
    const routeChordDry = stemMode === 'master' || stemMode === 'chord_dry';
    const routeSnareDry = stemMode === 'master' || stemMode === 'snare_dry';
    const routeHatsDry = stemMode === 'master' || stemMode === 'hats';
    const routePercDry = stemMode === 'master' || stemMode === 'perc';
    const routeFx = stemMode === 'master' || stemMode === 'fx_wet';
    const routeNoiseDry = stemMode === 'master' || stemMode === 'noise_hiss';

    if (routeKickDry) kickBus.connect(dryDest);
    if (routeSubDry) subDuck.connect(dryDest);
    if (routeChordDry) chordDuck.connect(dryDest);
    if (routeSnareDry) snareBus.connect(dryDest);
    if (routeHatsDry) hatsBus.connect(dryDest);
    if (routePercDry) percBus.connect(dryDest);

    const delaySend = ctx.createGain();
    const delayLP = ctx.createBiquadFilter();
    delayLP.type = 'lowpass';
    delayLP.frequency.value = safeFreq(snap.delayLowpass ?? 1900);
    const delayHP = ctx.createBiquadFilter();
    delayHP.type = 'highpass';
    delayHP.frequency.value = safeFreq(snap.delayHighpass ?? 160);

    const delayL = ctx.createDelay(2.0);
    const delayR = ctx.createDelay(2.0);
    const fbL = ctx.createGain();
    const fbR = ctx.createGain();
    const panL = ctx.createStereoPanner();
    const panR = ctx.createStereoPanner();
    panL.pan.value = snap.delayMode === 'mono' ? 0 : -0.68;
    panR.pan.value = snap.delayMode === 'mono' ? 0 : 0.68;

    const delayWetGain = ctx.createGain();
    delayWetGain.gain.value = masterBusStages.revDly ? (snap.delayMix ?? 0.48) * DELAY_RETURN_GAIN : 0;
    const delayDuck = ctx.createGain();
    delayDuck.gain.value = 1.0;

    const delaySat = ctx.createWaveShaper();
    const delayChar = snap.delayChar || 'clean';
    const dSatDrive = delayChar === 'tape_dub' ? 1.65 : (delayChar === 'dark_bbd' ? 1.35 : 1.0);
    delaySat.curve = makeTapeSatCurve(dSatDrive);

    delaySend.connect(delayHP);
    delayHP.connect(delayLP);
    delayLP.connect(delaySat);

    delaySat.connect(delayL);
    delayL.connect(fbL);
    fbL.connect(delayR);
    delayR.connect(fbR);
    fbR.connect(delayL);

    delayL.connect(panL);
    delayR.connect(panR);
    panL.connect(delayWetGain);
    panR.connect(delayWetGain);
    delayWetGain.connect(delayDuck);
    if (routeFx) delayDuck.connect(dryDest);

    const beatSec = 60 / snap.bpm;
    const dTime = clamp(beatSec * (snap.delayTimeBeats ?? 0.75), 0.05, 1.9);
    delayL.delayTime.value = dTime;
    delayR.delayTime.value = dTime;
    fbL.gain.value = clamp(snap.delayFeedback ?? 0.62, 0, 0.88);
    fbR.gain.value = clamp((snap.delayFeedback ?? 0.62) * (snap.delayMode === 'mono' ? 0.5 : 1), 0, 0.88);

    const reverbSend = ctx.createGain();
    const convolver = ctx.createConvolver();
    convolver.buffer = options.reverbBuffer ?? createReverbIR(ctx, snap.reverbSize ?? 2.6, snap.reverbDamp ?? 3200, snap.reverbChar ?? 'clean');
    const reverbWetGain = ctx.createGain();
    reverbWetGain.gain.value = masterBusStages.revDly ? (snap.reverbMix ?? 0.30) * REVERB_RETURN_GAIN : 0;
    reverbSend.connect(convolver);
    convolver.connect(reverbWetGain);
    if (routeFx) reverbWetGain.connect(dryDest);

    const hatSends = {};
    for (const trackId of ['ch', 'oh']) {
      const delay = ctx.createGain();
      const reverb = ctx.createGain();
      const dlyAmt = clamp(snap.mixer?.[trackId]?.delaySend ?? 0, 0, 1);
      const revAmt = clamp(snap.mixer?.[trackId]?.reverbSend ?? 0, 0, 1);
      delay.gain.value = dlyAmt > 0.01 ? dlyAmt * 0.5 : 0;
      reverb.gain.value = revAmt > 0.01 ? revAmt * 0.4 : 0;
      delay.connect(delaySend);
      reverb.connect(reverbSend);
      hatSends[trackId] = { delay, reverb };
    }
    const percDelaySend = ctx.createGain();
    const percReverbSend = ctx.createGain();
    percDelaySend.gain.value = clamp(snap.mixer?.perc?.delaySend ?? 0, 0, 1) * 0.5;
    percReverbSend.gain.value = clamp(snap.mixer?.perc?.reverbSend ?? 0, 0, 1) * 0.4;
    percDelaySend.connect(delaySend);
    percReverbSend.connect(reverbSend);

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseTextureBuf;
    noiseSrc.loop = true;

    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = snap.noiseFilterType || 'bandpass';
    noiseFilter.frequency.value = safeFreq(snap.noiseCutoff ?? 2400);
    noiseFilter.Q.value = clamp(snap.noiseRes ?? 0.8, 0.3, 12);

    const noiseMidDip = ctx.createBiquadFilter();
    noiseMidDip.type = 'peaking';
    noiseMidDip.frequency.value = 2100;
    noiseMidDip.Q.value = 0.75;
    noiseMidDip.gain.value = -4.0;

    const noiseHiCut = ctx.createBiquadFilter();
    noiseHiCut.type = 'lowpass';
    noiseHiCut.frequency.value = 5800;
    noiseHiCut.Q.value = 0.65;

    const noiseGain = ctx.createGain();
    noiseGain.gain.value = options.offline
      ? ((routeNoiseDry || routeFx) ? computeNoiseGain(snap, snap.noiseLevel ?? 0.08) : 0)
      : 0;

    const noiseDuck = ctx.createGain();
    noiseDuck.gain.value = 1.0;

    const noiseDelaySendGain = ctx.createGain();
    noiseDelaySendGain.gain.value = clamp(snap.noiseDelaySend ?? 0.18, 0, 1) * 0.35;

    const noiseReverbSendGain = ctx.createGain();
    noiseReverbSendGain.gain.value = clamp(snap.noiseReverbSend ?? 0.28, 0, 1) * 0.35;

    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseMidDip);
    noiseMidDip.connect(noiseHiCut);
    noiseHiCut.connect(noiseGain);
    noiseGain.connect(noiseDuck);

    if (routeNoiseDry) noiseDuck.connect(dryDest);
    if (routeFx) {
      noiseDuck.connect(noiseDelaySendGain);
      noiseDelaySendGain.connect(delaySend);
      noiseDuck.connect(noiseReverbSendGain);
      noiseReverbSendGain.connect(reverbSend);
    }

    noiseSrc.start(0);

    return {
      ctx, noiseBuf, masterShaper, compressor, masterGain, analyser, outputGain,
      masterInput, satWetGain, satDryGain, satMix,
      compWetGain, compDryGain, compMix,
      limitWetGain, limitDryGain, limitMix,
      clipWetGain, clipDryGain, clipMix,
      kickBus, subBus, subDuck, chordBus, chordDuck, snareBus, hatsBus, hatSends,
      percBus, percDelaySend, percReverbSend,
      delaySend, delayL, delayR, fbL, fbR, panL, panR, delayLP, delayHP, delayWetGain, delayDuck, delaySat,
      reverbSend, convolver, reverbWetGain,
      noiseSrc, noiseFilter, noiseGain, noiseDuck, noiseDelaySendGain, noiseReverbSendGain,
      masterLimiter, safetyClip, noiseMidDip, noiseHiCut
    };
  }

  function scheduleSidechain(nodes, snap, when) {
    const subDepth = clamp(snap.subSidechain ?? 0.65, 0, 1);
    if (subDepth > 0.01) {
      const g = nodes.subDuck.gain;
      g.cancelScheduledValues(when);
      g.setValueAtTime(1.0, when);
      g.linearRampToValueAtTime(Math.max(0.05, 1.0 - subDepth * 0.9), when + 0.012);
      g.exponentialRampToValueAtTime(1.0, when + 0.26);
    }
    const chDepth = clamp(snap.chordSidechain ?? 0.35, 0, 1);
    if (chDepth > 0.01) {
      const g = nodes.chordDuck.gain;
      g.cancelScheduledValues(when);
      g.setValueAtTime(1.0, when);
      g.linearRampToValueAtTime(Math.max(0.1, 1.0 - chDepth * 0.85), when + 0.012);
      g.exponentialRampToValueAtTime(1.0, when + 0.30);
    }
    const nDepth = clamp(snap.noiseSidechain ?? 0.35, 0, 1);
    if (nDepth > 0.01 && nodes.noiseDuck) {
      const g = nodes.noiseDuck.gain;
      g.cancelScheduledValues(when);
      g.setValueAtTime(1.0, when);
      g.linearRampToValueAtTime(Math.max(0.06, 1.0 - nDepth * 0.88), when + 0.014);
      g.exponentialRampToValueAtTime(1.0, when + 0.28);
    }
    if ((snap.delayChar || 'clean') === 'space_duck' && nodes.delayDuck) {
      const g = nodes.delayDuck.gain;
      g.cancelScheduledValues(when);
      g.setValueAtTime(1.0, when);
      g.linearRampToValueAtTime(0.32, when + 0.015);
      g.exponentialRampToValueAtTime(1.0, when + 0.34);
    }
  }

  function getKickBufferCache(ctx) {
    let cache = kickBufferCache.get(ctx);
    if (!cache) {
      cache = new Map();
      kickBufferCache.set(ctx, cache);
    }
    return cache;
  }

  function createKickBuffer(ctx, engine, rootHz, decay, drive) {
    const totalDur = engine === 'sub_boom' ? decay * 1.35 : decay;
    const clickDur = engine === 'punch_909' ? 0.03 : 0;
    const length = Math.max(1, Math.ceil(ctx.sampleRate * (Math.max(totalDur, clickDur) + 0.04)));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    const k = drive * 0.7 * 5;
    const norm = Math.tanh(k);
    let phase = 0;
    let clickPhase = 0;

    for (let i = 0; i < length; i++) {
      const t = i / ctx.sampleRate;
      let freq = rootHz;
      if (engine === 'punch_909') {
        if (t < 0.04) freq = rootHz * 4.2 * Math.pow((1.4 / 4.2), t / 0.04);
        else if (t < 0.14) freq = rootHz * 1.4 * Math.pow((1 / 1.4), (t - 0.04) / 0.10);
      } else if (engine === 'sub_boom') {
        if (t < 0.18) freq = rootHz * 2.2 * Math.pow((1 / 2.2), t / 0.18);
      } else if (engine !== 'init' && t < 0.13) {
        freq = rootHz * 2.9 * Math.pow((1 / 2.9), t / 0.13);
      }

      phase += 2 * Math.PI * freq / ctx.sampleRate;
      let body = Math.sin(phase);
      const envelope = t >= totalDur
        ? 0.0001 / 0.92
        : Math.pow(0.0001 / 0.92, t / totalDur);
      body *= envelope;
      if (k > 0.0001) body = Math.tanh(k * body) / norm;

      let sample = body;
      if (engine === 'punch_909' && t < 0.022) {
        const clickFreq = 1900 * Math.pow((180 / 1900), t / 0.018);
        clickPhase += 2 * Math.PI * clickFreq / ctx.sampleRate;
        const triangle = 2 / Math.PI * Math.asin(Math.sin(clickPhase));
        sample += triangle * Math.pow(0.0001, t / 0.022) * (0.28 / 0.92);
      }
      data[i] = sample;
    }

    const fadeInSamples = Math.min(length, Math.round(ctx.sampleRate * 0.002));
    for (let i = 0; i < fadeInSamples; i++) {
      data[i] *= i / fadeInSamples;
    }
    return buffer;
  }

  function synthKick(ctx, nodes, snap, when, opts = {}) {
    const vel = clamp(opts.vel ?? 1, 0.05, 1);
    const vol = clamp(snap.mixer?.kick?.vol ?? 0.9, 0, 1) * vel;
    if (vol <= 0.001) return;

    const engine = snap.kickEngine || 'deep_sine';
    const pitchRatio = Math.pow(2, (opts.transpose || 0) / 12);
    const rootHz = safeFreq((snap.kickPitch ?? 45) * pitchRatio);
    const decay = clamp(snap.kickDecay ?? 0.38, 0.14, 1.0);
    const drive = clamp(snap.kickDrive ?? 0.15, 0, 1);

    const totalDur = engine === 'sub_boom' ? decay * 1.35 : decay;
    let buffer = null;
    const cacheKey = `${ctx.sampleRate}|${engine}|${rootHz.toFixed(3)}|${decay.toFixed(3)}|${drive.toFixed(3)}`;
    try {
      const cache = getKickBufferCache(ctx);
      buffer = cache.get(cacheKey) || null;
      if (!buffer) {
        buffer = createKickBuffer(ctx, engine, rootHz, decay, drive);
        cache.set(cacheKey, buffer);
        if (cache.size > KICK_CACHE_MAX) cache.delete(cache.keys().next().value);
      }
    } catch (_) {
      buffer = null;
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(safeGain(vol * 0.92), when);
    if (buffer) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(nodes.kickBus);
      source.start(when);
      source.stop(when + totalDur + 0.04);
    } else {
      const osc = ctx.createOscillator();
      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDistortionCurve(drive * 0.7);
      osc.type = 'sine';
      if (engine === 'punch_909') {
        osc.frequency.setValueAtTime(safeFreq(rootHz * 4.2), when);
        osc.frequency.exponentialRampToValueAtTime(safeFreq(rootHz * 1.4), when + 0.04);
        osc.frequency.exponentialRampToValueAtTime(rootHz, when + 0.14);
        const click = ctx.createOscillator();
        const cg = ctx.createGain();
        click.type = 'triangle';
        click.frequency.setValueAtTime(1900, when);
        click.frequency.exponentialRampToValueAtTime(180, when + 0.018);
        cg.gain.setValueAtTime(vol * 0.28, when);
        cg.gain.exponentialRampToValueAtTime(0.0001, when + 0.022);
        click.connect(cg);
        cg.connect(nodes.kickBus);
        click.start(when);
        click.stop(when + 0.03);
      } else if (engine === 'sub_boom') {
        osc.frequency.setValueAtTime(safeFreq(rootHz * 2.2), when);
        osc.frequency.exponentialRampToValueAtTime(rootHz, when + 0.18);
      } else if (engine === 'init') {
        osc.frequency.setValueAtTime(rootHz, when);
      } else {
        osc.frequency.setValueAtTime(safeFreq(rootHz * 2.9), when);
        osc.frequency.exponentialRampToValueAtTime(rootHz, when + 0.13);
      }
      gain.gain.exponentialRampToValueAtTime(0.0001, when + totalDur);
      osc.connect(shaper);
      shaper.connect(gain);
      gain.connect(nodes.kickBus);
      osc.start(when);
      osc.stop(when + totalDur + 0.04);
    }

    const dlySendAmt = clamp(opts.delaySendOverride ?? snap.mixer?.kick?.delaySend ?? 0, 0, 1);
    if (dlySendAmt > 0.01) {
      const sg = ctx.createGain();
      sg.gain.value = dlySendAmt * 0.45;
      gain.connect(sg);
      sg.connect(nodes.delaySend);
    }
    const revSendAmt = clamp(snap.mixer?.kick?.reverbSend ?? 0, 0, 1);
    if (revSendAmt > 0.01) {
      const sg = ctx.createGain();
      sg.gain.value = revSendAmt * 0.4;
      gain.connect(sg);
      sg.connect(nodes.reverbSend);
    }
    if (opts.diagSrc && typeof hooks.onKickDiag === 'function') {
      const dtMs = lastKickDiagWhen == null ? 0 : (when - lastKickDiagWhen) * 1000;
      lastKickDiagWhen = when;
      hooks.onKickDiag({
        src: opts.diagSrc,
        step: opts.diagStep ?? null,
        lagMs: (when - ctx.currentTime) * 1000,
        dtMs,
        vel,
        tr: opts.transpose || 0,
        swing: opts.diagSwingMs || 0,
        decay,
        drive,
        compRed: nodes.compressor ? nodes.compressor.reduction : null,
        ctxState: ctx.state,
        baseLatency: typeof ctx.baseLatency === 'number' ? ctx.baseLatency : null
      });
    }
  }

  function synthSub(ctx, nodes, snap, when, midi, prevMidi, totalSteps, opts = {}) {
    const vel = clamp(opts.vel ?? 1, 0.05, 1);
    const vol = clamp(snap.mixer?.sub?.vol ?? 0.85, 0, 1) * vel;
    if (vol <= 0.001) return;

    const engine = snap.subEngine || snap.subWave || 'triangle';
    const targetFreq = safeFreq(midiToFreq(midi));
    const startFreq = (prevMidi !== null && (snap.subGlide || 0) > 0.002)
      ? safeFreq(midiToFreq(prevMidi))
      : targetFreq;
    const glide = clamp(snap.subGlide ?? 0.04, 0, 0.25);

    const baseCut = getEffectiveParam(snap, 'subCutoff', totalSteps);
    const filtMult = Math.pow(2, (opts.filterOffset || 0) * 1.4);
    const cutoff = safeFreq(baseCut * filtMult);
    const res = clamp(snap.subRes ?? 1.5, 0.5, 10);
    const decay = clamp(snap.subDecay ?? 0.48, 0.12, 1.3);
    const drive = clamp(snap.subDrive ?? 0.2, 0, 1);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = res;
    const subEnv = clamp(snap.subFiltEnvAmt ?? 140, 0, 1200);
    if (engine === 'analog_pluck') {
      filter.frequency.setValueAtTime(safeFreq(cutoff * 3.1 + subEnv * 0.4), when);
      filter.frequency.exponentialRampToValueAtTime(safeFreq(cutoff * 0.7), when + Math.min(decay * 0.75, 0.35));
    } else if (subEnv > 1) {
      filter.frequency.setValueAtTime(safeFreq(cutoff + subEnv), when);
      filter.frequency.exponentialRampToValueAtTime(cutoff, when + Math.min(decay * 0.7, 0.32));
    } else {
      filter.frequency.setValueAtTime(cutoff, when);
    }

    const shaper = ctx.createWaveShaper();
    shaper.curve = makeDistortionCurve(drive * 0.65);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vol * 0.54, when + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + decay);

    filter.connect(shaper);
    shaper.connect(gain);
    gain.connect(nodes.subBus);

    const dlySendAmt = clamp(opts.delaySendOverride ?? snap.mixer?.sub?.delaySend ?? 0, 0, 1);
    if (dlySendAmt > 0.01) {
      const sg = ctx.createGain();
      sg.gain.value = dlySendAmt * 0.4;
      gain.connect(sg);
      sg.connect(nodes.delaySend);
    }
    const revSendAmt = clamp(snap.mixer?.sub?.reverbSend ?? 0, 0, 1);
    if (revSendAmt > 0.01) {
      const sg = ctx.createGain();
      sg.gain.value = revSendAmt * 0.4;
      gain.connect(sg);
      sg.connect(nodes.reverbSend);
    }

    const attachGlide = (osc, mult = 1, det = 0) => {
      osc.frequency.setValueAtTime(safeFreq(startFreq * mult), when);
      if (glide > 0.002 && startFreq !== targetFreq) {
        osc.frequency.exponentialRampToValueAtTime(safeFreq(targetFreq * mult), when + glide);
      }
      if (det) osc.detune.value = det;
    };

    if (engine === 'fm_punch') {
      const car = ctx.createOscillator();
      car.type = 'sine';
      attachGlide(car);
      const mod = ctx.createOscillator();
      const modG = ctx.createGain();
      mod.type = 'sine';
      attachGlide(mod, 2);
      modG.gain.setValueAtTime(targetFreq * (1.2 + drive * 2.4), when);
      modG.gain.exponentialRampToValueAtTime(0.5, when + 0.14);
      mod.connect(modG);
      modG.connect(car.frequency);
      car.connect(filter);
      car.start(when); mod.start(when);
      car.stop(when + decay + 0.05); mod.stop(when + decay + 0.05);
    } else if (engine === 'reese_sub') {
      [-9, 9].forEach((det, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? 'sawtooth' : 'triangle';
        attachGlide(osc, 1, det);
        osc.connect(filter);
        osc.start(when);
        osc.stop(when + decay + 0.05);
      });
    } else if (engine === 'analog_pluck') {
      const saw = ctx.createOscillator();
      saw.type = 'sawtooth';
      attachGlide(saw, 1);
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      attachGlide(sub, 0.5);
      const sg = ctx.createGain();
      sg.gain.value = 0.55;
      saw.connect(filter);
      sub.connect(sg);
      sg.connect(filter);
      saw.start(when); sub.start(when);
      saw.stop(when + decay + 0.05); sub.stop(when + decay + 0.05);
    } else {
      const osc = ctx.createOscillator();
      osc.type = engine === 'init' ? 'sine' : (engine === 'square_dub' ? 'square' : (engine === 'sine' || engine === 'sawtooth' ? engine : 'triangle'));
      attachGlide(osc, 1);
      osc.connect(filter);
      osc.start(when);
      osc.stop(when + decay + 0.05);
    }
  }

  function synthChord(ctx, nodes, snap, when, midiRoot, totalSteps, opts = {}) {
    const vel = clamp(opts.vel ?? 1, 0.05, 1);
    const vol = clamp(snap.mixer?.chord?.vol ?? 0.8, 0, 1) * vel;
    if (vol <= 0.001) return;

    const engine = snap.synthEngine || 'basic_channel';
    const amt = getEffectiveParam(snap, 'timbreAmount', totalSteps);
    const rawCut = getEffectiveParam(snap, 'chordCutoff', totalSteps);
    const filtMult = Math.pow(2, (opts.filterOffset || 0) * 1.8);
    const cutoff = safeFreq((opts.quiet ? rawCut * 0.68 : rawCut) * filtMult);
    const res = getEffectiveParam(snap, 'chordRes', totalSteps);
    const envAmt = getEffectiveParam(snap, 'chordFiltEnvAmt', totalSteps);
    const fAtk = clamp(snap.chordFiltAttack ?? 0.012, 0.002, 0.5);
    const fDec = clamp(snap.chordFiltDecay ?? 0.38, 0.04, 1.9);
    const atk = clamp(snap.chordAttack ?? 0.01, 0.003, 0.5);
    const rel = clamp(snap.chordRelease ?? 0.35, 0.05, 2.5);
    const dur = clamp((snap.chordDecay ?? 0.55) * (opts.decayScale || 1) + rel * 0.35, 0.08, 3.4);
    const spread = clamp(snap.chordSpread ?? 0.65, 0, 1);

    const SCALES = presets().SCALES || { dorian: [0, 2, 3, 5, 7, 9, 10] };
    const VOICINGS = presets().VOICINGS || { minor9: [0, 3, 7, 10, 14] };
    const voicingKey = snap.chordVoicing || 'minor9';
    const intervals = voicingKey === 'scale'
      ? (SCALES[snap.scale] || SCALES.dorian)
      : (VOICINGS[voicingKey] || VOICINGS.minor9);

    const oscPerNote =
      engine === 'fm_rhodes' ? 6 :
      engine === 'basic_channel' ? 3 :
      engine === 'sub_organ' ? 3 :
      engine === 'wavetable_shimmer' ? 3 :
      engine === 'analog_brass' ? 2 :
      engine === 'glass_organ' ? 4 : 1;
    const totalOscs = Math.max(1, intervals.length * oscPerNote);

    const polyDenom =
      engine === 'fm_rhodes' ? Math.sqrt(Math.max(1, intervals.length * 2.4)) :
      engine === 'init' ? Math.sqrt(Math.max(1, intervals.length * 1.15)) :
      Math.sqrt(totalOscs);
    const compGain = clamp((opts.polyComp ?? 0.85) / polyDenom, 0.16, 1);

    const enginePeakScale =
      engine === 'fm_rhodes' ? 0.92 :
      engine === 'init' ? 0.88 :
      engine === 'wavetable_shimmer' ? 0.85 : 1;
    const peakGain = vol * (opts.quiet ? 0.20 : 0.34) * enginePeakScale;

    const filter = ctx.createBiquadFilter();
    filter.type = snap.chordFilterType || (engine === 'init' ? 'lowpass' : (engine === 'glass_organ' ? 'highpass' : 'lowpass'));
    filter.Q.value = engine === 'init' ? Math.min(res, 1.2) : res;
    filter.frequency.setValueAtTime(cutoff, when);
    const peakFreq = safeFreq(cutoff + envAmt * (opts.quiet ? 0.6 : 1));
    filter.frequency.linearRampToValueAtTime(peakFreq, when + fAtk);
    filter.frequency.exponentialRampToValueAtTime(safeFreq(Math.max(cutoff, 80)), when + fAtk + fDec);

    const shaper = ctx.createWaveShaper();
    const driveScale = engine === 'init' ? amt * 0.12 : (engine === 'basic_channel' || engine === 'acid_pluck' || engine === 'analog_brass')
      ? amt * 0.75
      : (engine === 'glass_organ' ? (0.14 + amt * 0.45) : amt * 0.35);
    shaper.curve = makeDistortionCurve(driveScale);

    const gain = ctx.createGain();
    const initFadeEnd = when + (engine === 'init' ? 0.012 : atk);
    const endAt = when + atk + dur;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(peakGain, initFadeEnd);
    gain.gain.exponentialRampToValueAtTime(0.0008, endAt);
    gain.gain.setTargetAtTime(0.00001, endAt, 0.018);

    const subCutHp = ctx.createBiquadFilter();
    subCutHp.type = 'highpass';
    subCutHp.frequency.setValueAtTime(opts.subCutHz ?? 150, when);
    subCutHp.Q.setValueAtTime(0.707, when);

    const voiceSum = ctx.createGain();
    voiceSum.gain.setValueAtTime(compGain, when);

    voiceSum.connect(subCutHp);
    subCutHp.connect(filter);
    if (engine === 'init') {
      filter.connect(gain);
    } else {
      filter.connect(shaper);
      shaper.connect(gain);
    }
    gain.connect(nodes.chordBus);

    const dlySendAmt = clamp(opts.delaySendOverride ?? snap.mixer?.chord?.delaySend ?? snap.chordDelaySend ?? 0.65, 0, 1);
    if (dlySendAmt > 0.01) {
      const dg = ctx.createGain();
      dg.gain.value = dlySendAmt * 0.9;
      gain.connect(dg);
      dg.connect(nodes.delaySend);
    }
    const revSendAmt = clamp(snap.mixer?.chord?.reverbSend ?? snap.chordReverbSend ?? 0.32, 0, 1);
    if (revSendAmt > 0.01) {
      const rg = ctx.createGain();
      rg.gain.value = revSendAmt * 0.8;
      gain.connect(rg);
      rg.connect(nodes.reverbSend);
    }

    if (engine === 'basic_channel' && nodes.noiseBuf) {
      const ns = ctx.createBufferSource();
      ns.buffer = nodes.noiseBuf;
      const nbp = ctx.createBiquadFilter();
      nbp.type = 'bandpass';
      nbp.frequency.value = 1800;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.06, when);
      ng.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
      ns.connect(nbp); nbp.connect(ng); ng.connect(voiceSum);
      ns.start(when); ns.stop(when + 0.08);
    }

    const totalVoices = intervals.length;
    const stopAt = when + atk + dur + 0.14;

    intervals.forEach((semi, idx) => {
      const baseFreq = safeFreq(midiToFreq(midiRoot + 12 + semi));
      const panVal = totalVoices > 1 ? (((idx / (totalVoices - 1)) * 2 - 1) * spread) : 0;
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(panVal, -1, 1);
      panner.connect(voiceSum);

      if (engine === 'fm_rhodes') {
        const bellEnd = when + Math.min(dur, 0.09);
        const warmEnd = when + Math.min(dur * 0.85, 1.4);
        [-4, 4].forEach((det, ci) => {
          const osc = ctx.createOscillator();
          const og = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(safeFreq(baseFreq), when);
          osc.detune.value = det * (0.4 + amt * 0.6);
          og.gain.value = ci === 0 ? 0.58 : 0.42;
          const mod = ctx.createOscillator();
          const mg = ctx.createGain();
          mod.type = 'sine';
          mod.frequency.setValueAtTime(safeFreq(baseFreq * 2), when);
          mg.gain.setValueAtTime(baseFreq * (0.45 + amt * 2.1), when);
          mg.gain.exponentialRampToValueAtTime(Math.max(1.5, baseFreq * 0.08), warmEnd);
          mod.connect(mg); mg.connect(osc.frequency);
          const bellMod = ctx.createOscillator();
          const bmg = ctx.createGain();
          bellMod.type = 'sine';
          bellMod.frequency.setValueAtTime(safeFreq(baseFreq * 7), when);
          bmg.gain.setValueAtTime(baseFreq * (0.24 + amt * 0.95), when);
          bmg.gain.exponentialRampToValueAtTime(0.01, bellEnd);
          bellMod.connect(bmg); bmg.connect(osc.frequency);
          osc.connect(og); og.connect(panner);
          osc.start(when); mod.start(when); bellMod.start(when);
          osc.stop(stopAt); mod.stop(stopAt); bellMod.stop(stopAt);
        });
      } else if (engine === 'basic_channel') {
        [-7, 0, 7].forEach((det, li) => {
          const osc = ctx.createOscillator();
          osc.type = li === 1 ? 'triangle' : 'sawtooth';
          osc.frequency.setValueAtTime(baseFreq, when);
          osc.detune.value = det * (0.5 + amt * 0.9);
          osc.connect(panner);
          osc.start(when); osc.stop(stopAt);
        });
      } else if (engine === 'sub_organ') {
        [1, 2, 3].forEach((mult, li) => {
          const osc = ctx.createOscillator();
          const og = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(safeFreq(baseFreq * mult), when);
          og.gain.value = li === 0 ? 0.65 : (li === 1 ? 0.35 : 0.18 + amt * 0.25);
          osc.connect(og); og.connect(panner);
          osc.start(when); osc.stop(stopAt);
        });
      } else if (engine === 'wavetable_shimmer') {
        [0.5, 1, 2].forEach((mult, li) => {
          const osc = ctx.createOscillator();
          osc.type = li === 0 ? 'sine' : 'triangle';
          osc.frequency.setValueAtTime(safeFreq(baseFreq * mult), when);
          osc.detune.value = (idx - 1.5) * (4 + amt * 10);
          const og = ctx.createGain();
          og.gain.value = li === 2 ? 0.22 + amt * 0.25 : 0.45;
          osc.connect(og); og.connect(panner);
          osc.start(when); osc.stop(stopAt);
        });
      } else if (engine === 'analog_brass') {
        [-5, 5].forEach(det => {
          const osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(baseFreq, when);
          osc.detune.value = det * (0.6 + amt * 1.1);
          osc.connect(panner);
          osc.start(when); osc.stop(stopAt);
        });
      } else if (engine === 'warm_pad') {
        const osc = ctx.createOscillator();
        osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(baseFreq, when);
        osc.detune.value = (idx - 1.5) * (4 + amt * 12);
        osc.connect(panner);
        osc.start(when); osc.stop(stopAt);
      } else if (engine === 'acid_pluck') {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(baseFreq, when);
        osc.detune.value = (idx - 2) * 3;
        osc.connect(panner);
        osc.start(when); osc.stop(stopAt);
      } else if (engine === 'init') {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseFreq, when);
        osc.connect(panner);
        osc.start(when); osc.stop(stopAt);
      } else if (engine === 'glass_organ') {
        const partials = [
          { mult: 1.0, gain: 0.55 },
          { mult: 2.0, gain: 0.30 },
          { mult: 3.0, gain: 0.14 + amt * 0.35 },
          { mult: 4.5, gain: 0.05 + amt * 0.25 }
        ];
        partials.forEach(({ mult, gain: pGain }) => {
          const osc = ctx.createOscillator();
          const og = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(safeFreq(baseFreq * mult), when);
          og.gain.value = pGain;
          osc.connect(og); og.connect(panner);
          osc.start(when); osc.stop(stopAt);
        });
      } else {
        const osc = ctx.createOscillator();
        osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(baseFreq, when);
        osc.detune.value = (idx - 2) * (3 + amt * 7);
        osc.connect(panner);
        osc.start(when); osc.stop(stopAt);
      }
    });
  }

  function synthSnare(ctx, nodes, snap, when, totalSteps, opts = {}) {
    const vel = clamp(opts.vel ?? 1, 0.05, 1);
    const vol = clamp(snap.mixer?.snare?.vol ?? 0.45, 0, 1) * vel;
    if (vol <= 0.001) return;

    const engine = snap.snareEngine || 'dub_rim';
    const pitchRatio = Math.pow(2, (opts.transpose || 0) / 12);
    const tone = safeFreq((snap.snareTone ?? 420) * pitchRatio);
    const filtMult = Math.pow(2, (opts.filterOffset || 0) * 1.6);
    const filtFreq = safeFreq((snap.snareFilter ?? 2400) * filtMult);
    const decay = clamp(snap.snareDecay ?? 0.12, 0.03, 0.45);
    const drive = clamp(snap.snareDrive ?? 0.2, 0, 1);

    const outGain = ctx.createGain();
    outGain.gain.value = vol * 1.20;
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeDistortionCurve(drive * 0.6);
    shaper.connect(outGain);
    outGain.connect(nodes.snareBus);

    const dlyBase = getEffectiveParam(snap, 'snareDelaySend', totalSteps);
    const dlySendAmt = clamp(opts.delaySendOverride ?? dlyBase, 0, 1);
    if (dlySendAmt > 0.01) {
      const dg = ctx.createGain();
      dg.gain.value = dlySendAmt * 0.95;
      outGain.connect(dg);
      dg.connect(nodes.delaySend);
    }
    const revSendAmt = clamp(snap.mixer?.snare?.reverbSend ?? snap.snareReverbSend ?? 0.42, 0, 1);
    if (revSendAmt > 0.01) {
      const rg = ctx.createGain();
      rg.gain.value = revSendAmt * 0.85;
      outGain.connect(rg);
      rg.connect(nodes.reverbSend);
    }

    if (engine === 'dub_rim') {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(safeFreq(tone * 2.1), when);
      osc.frequency.exponentialRampToValueAtTime(tone, when + 0.025);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.65, when);
      og.gain.exponentialRampToValueAtTime(0.0001, when + Math.min(decay, 0.09));
      osc.connect(og); og.connect(shaper);
      osc.start(when); osc.stop(when + 0.12);

      const ns = ctx.createBufferSource();
      ns.buffer = nodes.noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = filtFreq; bp.Q.value = 3.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.32, when);
      ng.gain.exponentialRampToValueAtTime(0.0001, when + decay * 0.65);
      ns.connect(bp); bp.connect(ng); ng.connect(shaper);
      ns.start(when); ns.stop(when + decay + 0.04);
    } else if (engine === 'tape_clap') {
      [0, 0.011, 0.023].forEach((offset, idx) => {
        const ns = ctx.createBufferSource();
        ns.buffer = nodes.noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass'; bp.frequency.value = filtFreq; bp.Q.value = 1.6;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(idx === 2 ? 0.55 : 0.35, when + offset);
        ng.gain.exponentialRampToValueAtTime(0.0001, when + offset + (idx === 2 ? decay : 0.028));
        ns.connect(bp); bp.connect(ng); ng.connect(shaper);
        ns.start(when + offset); ns.stop(when + offset + decay + 0.04);
      });
    } else if (engine === 'metal_hit') {
      const car = ctx.createOscillator();
      car.type = 'square';
      car.frequency.setValueAtTime(tone, when);
      const mod = ctx.createOscillator();
      const mg = ctx.createGain();
      mod.type = 'sine';
      mod.frequency.setValueAtTime(safeFreq(tone * 2.41), when);
      mg.gain.setValueAtTime(tone * 2.5, when);
      mg.gain.exponentialRampToValueAtTime(1, when + decay);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = filtFreq; bp.Q.value = 2.0;
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.45, when);
      og.gain.exponentialRampToValueAtTime(0.0001, when + decay);
      mod.connect(mg); mg.connect(car.frequency);
      car.connect(bp); bp.connect(og); og.connect(shaper);
      car.start(when); mod.start(when);
      car.stop(when + decay + 0.04); mod.stop(when + decay + 0.04);
    } else if (engine === 'init') {
      const ns = ctx.createBufferSource();
      ns.buffer = nodes.noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = filtFreq;
      bp.Q.value = 0.8;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.45, when);
      ng.gain.exponentialRampToValueAtTime(0.0001, when + decay);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(shaper);
      ns.start(when);
      ns.stop(when + decay + 0.04);
    } else {
      const body = ctx.createOscillator();
      body.type = 'sine';
      body.frequency.setValueAtTime(safeFreq(tone * 0.65), when);
      body.frequency.exponentialRampToValueAtTime(safeFreq(tone * 0.38), when + 0.07);
      const bg = ctx.createGain();
      bg.gain.setValueAtTime(0.32, when);
      bg.gain.exponentialRampToValueAtTime(0.0001, when + 0.09);
      body.connect(bg);
      bg.connect(shaper);
      body.start(when);
      body.stop(when + 0.12);

      const ns = ctx.createBufferSource();
      ns.buffer = nodes.noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = filtFreq;
      bp.Q.value = 1.1;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.48, when);
      ng.gain.exponentialRampToValueAtTime(0.0001, when + decay);
      ns.connect(bp);
      bp.connect(ng);
      ng.connect(shaper);
      ns.start(when);
      ns.stop(when + decay + 0.04);
    }
  }

  function synthHat(ctx, nodes, snap, trackId, when, opts = {}) {
    const vel = clamp(opts.vel ?? 1, 0.05, 1);
    const mix = snap.mixer?.[trackId] || {};
    const vol = clamp(mix.vol ?? 0.45, 0, 1) * vel;
    if (vol <= 0.001) return;

    const isOpen = trackId === 'oh';
    const pitchRatio = Math.pow(2, (opts.transpose || 0) / 12);
    const hpFreq = safeFreq((snap.hatTone ?? 7600) * pitchRatio * (isOpen ? 0.85 : 1));
    const dur = isOpen ? clamp(snap.ohDecay ?? 0.16, 0.06, 0.60) : clamp(snap.chDecay ?? 0.042, 0.015, 0.14);

    const ns = ctx.createBufferSource();
    ns.buffer = nodes.noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = hpFreq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol * (isOpen ? 0.28 : 0.22), when);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    ns.connect(hp); hp.connect(g); g.connect(nodes.hatsBus);

    if (opts.delaySendOverride != null) {
      const dlyAmt = clamp(opts.delaySendOverride, 0, 1);
      if (dlyAmt > 0.01) {
        const dg = ctx.createGain(); dg.gain.value = dlyAmt * 0.5;
        g.connect(dg); dg.connect(nodes.delaySend);
      }
    } else {
      g.connect(nodes.hatSends[trackId].delay);
    }
    g.connect(nodes.hatSends[trackId].reverb);
    ns.start(when); ns.stop(when + dur + 0.02);
  }

  function synthPerc(ctx, nodes, snap, when, opts = {}) {
    const vol = clamp(snap.mixer?.perc?.vol ?? 0.5, 0, 1) * clamp(opts.vel ?? 1, 0.05, 1);
    if (vol <= 0.001) return;
    const engine = snap.percEngine ?? 'rimshot';
    const isCrackle = engine === 'noise_crackle';
    const decay = clamp(snap.percDecay ?? 0.12, 0.02, 0.8);
    const pitch = safeFreq((snap.percPitch ?? 600) * Math.pow(2, (opts.transpose || 0) / 12));
    const filter = ctx.createBiquadFilter();
    filter.type = isCrackle ? 'bandpass' : (engine === 'shaker' ? 'highpass' : 'lowpass');
    const filterHz = (snap.percFilter ?? 5000) * Math.pow(2, (opts.filterOffset || 0) * 1.4);
    filter.frequency.value = safeFreq(isCrackle ? filterHz * 0.7 + pitch * 1.2 : filterHz);
    const gain = ctx.createGain();
    if (isCrackle) {
      const attack = Math.min(0.006, decay / 3);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(vol * 0.18, when + attack);
      for (let t = attack + 0.006; t < decay - 0.005; t += 0.006 + Math.random() * 0.009) {
        const level = vol * 0.3 * Math.exp(-4 * t / decay) * (0.25 + Math.random() * 0.75);
        gain.gain.linearRampToValueAtTime(level, when + t);
      }
      gain.gain.linearRampToValueAtTime(0, when + decay);
    } else {
      gain.gain.setValueAtTime(vol * 0.3, when);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    }
    const source = engine === 'shaker' || engine === 'noise_click' || isCrackle
      ? ctx.createBufferSource() : ctx.createOscillator();
    if (engine === 'shaker' || engine === 'noise_click' || isCrackle) {
      source.buffer = nodes.noiseBuf;
      source.loop = true;
      source.playbackRate.value = clamp(pitch / 600, 0.25, 4);
    } else {
      source.type = engine === 'woodblock' ? 'sine' : 'triangle';
      source.frequency.setValueAtTime(pitch, when);
      source.frequency.exponentialRampToValueAtTime(safeFreq(pitch * (engine === 'woodblock' ? 0.6 : 0.8)), when + Math.min(decay, 0.08));
    }
    source.connect(filter);
    filter.connect(gain);
    gain.connect(nodes.percBus);
    if (opts.delaySendOverride != null) {
      const delay = ctx.createGain();
      delay.gain.value = clamp(opts.delaySendOverride, 0, 1) * 0.5;
      gain.connect(delay);
      delay.connect(nodes.delaySend);
    } else {
      gain.connect(nodes.percDelaySend);
    }
    gain.connect(nodes.percReverbSend);
    if (isCrackle) source.start(when, Math.random() * Math.min(1, nodes.noiseBuf.duration));
    else source.start(when);
    source.stop(when + decay + 0.02);
    if (ctx === audioCtx && nodes === liveNodes && typeof hooks.onPercTrigger === 'function') {
      hooks.onPercTrigger(when, decay, clamp(opts.vel ?? 1, 0.05, 1));
    }
  }

  function isTrackAudible(snap, trackId) {
    const trackMeta = presets().TRACK_META || [];
    const anySolo = trackMeta.some(t => snap.mixer?.[t.id]?.solo);
    if (anySolo) return Boolean(snap.mixer?.[trackId]?.solo);
    return !snap.mixer?.[trackId]?.mute;
  }

  function getLastActiveStep(steps, len) {
    for (let i = len - 1; i >= 0; i--) {
      if (steps[i] && steps[i].active) return i;
    }
    return -1;
  }

  function getFirstActiveStep(steps, len) {
    for (let i = 0; i < len; i++) {
      if (steps[i] && steps[i].active) return i;
    }
    return -1;
  }

  function scheduleStep(ctx, nodes, snap, stepIdx, totalSteps, when, randFn, lastSubRef, opts = {}) {
    const bank = snap.banks[snap.activeBank] || snap.banks.A;
    const len = snap.loopLength === 32 ? 32 : 16;
    const loopIndex = Math.floor(totalSteps / len);

    const kickStep = bank.kick[stepIdx];
    if (kickStep && kickStep.active && (kickStep.chance >= 100 || randFn(totalSteps * 7 + 1) * 100 < kickStep.chance)) {
      scheduleSidechain(nodes, snap, when);
      if (isTrackAudible(snap, 'kick')) {
        synthKick(ctx, nodes, snap, when, {
          vel: kickStep.vel,
          transpose: kickStep.transpose,
          delaySendOverride: kickStep.delaySendLock,
          diagSrc: opts.diagSrc,
          diagStep: opts.diagStep,
          diagSwingMs: opts.diagSwingMs
        });
      }
    }

    const subStep = bank.sub[stepIdx];
    if (subStep && subStep.active && isTrackAudible(snap, 'sub')) {
      if (subStep.chance >= 100 || randFn(totalSteps * 7 + 2) * 100 < subStep.chance) {
        const lastSub = getLastActiveStep(bank.sub, len);
        const isLast = stepIdx === lastSub;
        const skipEvery = Number(snap.subLastSkipEvery) || 0;
        const skipThis = isLast && skipEvery > 0 && ((loopIndex + 1) % skipEvery === 0);
        if (!skipThis) {
          const turnOffset = isLast ? (Number(snap.subStepSemitone) || 0) : 0;
          const midi = snap.rootMidi + turnOffset + (subStep.transpose || 0);
          synthSub(ctx, nodes, snap, when, midi, lastSubRef.val, totalSteps, {
            vel: subStep.vel,
            filterOffset: subStep.filterOffset,
            delaySendOverride: subStep.delaySendLock
          });
          lastSubRef.val = midi;
        }
      }
    }

    const chStep = bank.chord[stepIdx];
    if (chStep && chStep.active && isTrackAudible(snap, 'chord')) {
      if (chStep.chance >= 100 || randFn(totalSteps * 7 + 3) * 100 < chStep.chance) {
        const firstCh = getFirstActiveStep(bank.chord, len);
        const lastCh = getLastActiveStep(bank.chord, len);
        const isFirst = stepIdx === firstCh;
        const isLast = stepIdx === lastCh && lastCh !== firstCh;
        let offset = 0;
        if (isLast && (Number(snap.chordLastSemitone) || 0) !== 0) offset = Number(snap.chordLastSemitone);
        else if (!isFirst) offset = Number(snap.chordAltSemitone) || 0;
        const quiet = Boolean(snap.chordAltQuiet) && !isFirst;
        const decayScale = snap.chordAltDecay ? (loopIndex % 2 === 1 ? 0.75 : 1.18) : 1;
        synthChord(ctx, nodes, snap, when, snap.rootMidi + offset + (chStep.transpose || 0), totalSteps, {
          vel: chStep.vel,
          quiet,
          decayScale,
          filterOffset: chStep.filterOffset,
          delaySendOverride: chStep.delaySendLock
        });
      }
    }

    const snStep = bank.snare[stepIdx];
    if (snStep && snStep.active && isTrackAudible(snap, 'snare')) {
      if (snStep.chance >= 100 || randFn(totalSteps * 7 + 4) * 100 < snStep.chance) {
        synthSnare(ctx, nodes, snap, when, totalSteps, {
          vel: snStep.vel,
          transpose: snStep.transpose,
          filterOffset: snStep.filterOffset,
          delaySendOverride: snStep.delaySendLock
        });
      }
    }

    ['ch', 'oh'].forEach((tid, ti) => {
      const st = bank[tid][stepIdx];
      if (st && st.active && isTrackAudible(snap, tid)) {
        if (st.chance >= 100 || randFn(totalSteps * 7 + 5 + ti) * 100 < st.chance) {
          synthHat(ctx, nodes, snap, tid, when, {
            vel: st.vel,
            transpose: st.transpose,
            delaySendOverride: st.delaySendLock
          });
        }
      }
    });
    const percStep = bank.perc?.[stepIdx];
    if (percStep && percStep.active && isTrackAudible(snap, 'perc') &&
        (percStep.chance >= 100 || randFn(totalSteps * 7 + 7) * 100 < percStep.chance)) {
      synthPerc(ctx, nodes, snap, when, {
        vel: percStep.vel,
        transpose: percStep.transpose,
        filterOffset: percStep.filterOffset,
        delaySendOverride: percStep.delaySendLock
      });
    }
  }

  function initLiveAudio() {
    const state = getState();
    clearReverbSwapTimer();
    if (!audioCtx) {
      const AC = global.AudioContext || global.webkitAudioContext;
      audioCtx = new AC();
      liveNodes = buildAudioGraph(audioCtx, state, { offline: false, stemMode: 'master' });
      analyserNode = liveNodes.analyser;
      lastIrSize = state.reverbSize;
      lastIrDamp = state.reverbDamp;
      lastIrChar = presets().normalizeReverbChar ? presets().normalizeReverbChar(state.reverbChar) : (state.reverbChar || 'clean');
      lastNoiseKey = `${state.noiseType}|${Number(state.noiseCrackle).toFixed(2)}`;
      if (typeof hooks.onScopeStart === 'function') {
        hooks.onScopeStart();
      } else if (global.DubUiViz && typeof global.DubUiViz.startScopeLoop === 'function') {
        global.DubUiViz.startScopeLoop();
      }
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    updateLiveAudioParams();
  }

  function rebuildLiveNoiseSource() {
    if (!audioCtx || !liveNodes) return;
    const state = getState();
    const newKey = `${state.noiseType}|${Number(state.noiseCrackle).toFixed(2)}`;
    if (newKey === lastNoiseKey) return;
    lastNoiseKey = newKey;
    const oldSrc = liveNodes.noiseSrc;
    const newSrc = audioCtx.createBufferSource();
    newSrc.buffer = createNoiseTextureBuffer(audioCtx, state.noiseType, state.noiseCrackle, 4.0);
    newSrc.loop = true;
    newSrc.connect(liveNodes.noiseFilter);
    newSrc.start(0);
    liveNodes.noiseSrc = newSrc;
    if (oldSrc) {
      try { oldSrc.stop(); } catch (_) {}
      try { oldSrc.disconnect(); } catch (_) {}
    }
  }

  function swapReverbIRClickFree(ctx, nodes, targetWetGain) {
    const state = getState();
    const now = ctx.currentTime;
    const charMode = presets().normalizeReverbChar ? presets().normalizeReverbChar(state.reverbChar) : (state.reverbChar || 'clean');
    const newBuf = createReverbIR(ctx, state.reverbSize, state.reverbDamp, charMode);

    clearReverbSwapTimer();

    const g = nodes.reverbWetGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(Math.max(0.0001, g.value), now);
    g.linearRampToValueAtTime(0.0001, now + 0.015);

    reverbSwapTimer = setTimeout(() => {
      reverbSwapTimer = null;
      if (!audioCtx || !liveNodes) return;
      liveNodes.convolver.buffer = newBuf;
      const t = audioCtx.currentTime;
      const rg = liveNodes.reverbWetGain.gain;
      rg.cancelScheduledValues(t);
      rg.setValueAtTime(0.0001, t);
      rg.linearRampToValueAtTime(Math.max(0.0001, targetWetGain), t + 0.024);
    }, 18);
  }

  function rampGain(gainParam, target, now = audioCtx ? audioCtx.currentTime : 0) {
    gainParam.cancelScheduledValues(now);
    gainParam.setTargetAtTime(target, now, 0.012);
  }

  function setMasterBusStage(stage, enabled) {
    if (!Object.prototype.hasOwnProperty.call(masterBusStages, stage)) return;
    masterBusStages[stage] = Boolean(enabled);
    if (!audioCtx || !liveNodes) return;
    const now = audioCtx.currentTime;

    if (stage === 'revDly') {
      const state = getState();
      const reverbTarget = masterBusStages.revDly ? (clamp(state.reverbMix ?? 0.3, 0, 1) * REVERB_RETURN_GAIN) : 0;
      const delayTarget = masterBusStages.revDly ? (getEffectiveParam(state, 'delayMix', liveTotalSteps) * DELAY_RETURN_GAIN) : 0;
      rampGain(liveNodes.reverbWetGain.gain, reverbTarget, now);
      rampGain(liveNodes.delayWetGain.gain, delayTarget, now);
    } else if (stage === 'sat') {
      rampGain(liveNodes.satWetGain.gain, masterBusStages.sat ? 1 : 0, now);
      rampGain(liveNodes.satDryGain.gain, masterBusStages.sat ? 0 : 1, now);
    } else if (stage === 'comp') {
      rampGain(liveNodes.compWetGain.gain, masterBusStages.comp ? 1 : 0, now);
      rampGain(liveNodes.compDryGain.gain, masterBusStages.comp ? 0 : 1, now);
    } else if (stage === 'gain') {
      const state = getState();
      const target = masterBusStages.gain ? clamp(state.masterVol ?? 0.78, 0, 1.5) : 1;
      rampGain(liveNodes.masterGain.gain, target, now);
    } else if (stage === 'limit') {
      rampGain(liveNodes.limitWetGain.gain, masterBusStages.limit ? 1 : 0, now);
      rampGain(liveNodes.limitDryGain.gain, masterBusStages.limit ? 0 : 1, now);
    } else if (stage === 'clip') {
      rampGain(liveNodes.clipWetGain.gain, masterBusStages.clip ? 1 : 0, now);
      rampGain(liveNodes.clipDryGain.gain, masterBusStages.clip ? 0 : 1, now);
    }
  }

  function getMasterBusStages() {
    return { ...masterBusStages };
  }

  function updateLiveAudioParams() {
    if (!audioCtx || !liveNodes) return;
    const state = getState();
    const now = audioCtx.currentTime;
    for (const trackId of ['ch', 'oh']) {
      const dlyAmt = clamp(state.mixer?.[trackId]?.delaySend ?? 0, 0, 1);
      const revAmt = clamp(state.mixer?.[trackId]?.reverbSend ?? 0, 0, 1);
      liveNodes.hatSends[trackId].delay.gain.setTargetAtTime(dlyAmt > 0.01 ? dlyAmt * 0.5 : 0, now, 0.015);
      liveNodes.hatSends[trackId].reverb.gain.setTargetAtTime(revAmt > 0.01 ? revAmt * 0.4 : 0, now, 0.015);
    }
    liveNodes.percDelaySend.gain.setTargetAtTime(clamp(state.mixer?.perc?.delaySend ?? 0, 0, 1) * 0.5, now, 0.015);
    liveNodes.percReverbSend.gain.setTargetAtTime(clamp(state.mixer?.perc?.reverbSend ?? 0, 0, 1) * 0.4, now, 0.015);
    const beatSec = 60 / state.bpm;
    const dTime = clamp(beatSec * (state.delayTimeBeats ?? 0.75), 0.05, 1.9);
    liveNodes.delayL.delayTime.setTargetAtTime(dTime, now, 0.04);
    liveNodes.delayR.delayTime.setTargetAtTime(dTime, now, 0.04);

    const fb = getEffectiveParam(state, 'delayFeedback', liveTotalSteps);
    liveNodes.fbL.gain.setTargetAtTime(clamp(fb, 0, 0.88), now, 0.04);
    liveNodes.fbR.gain.setTargetAtTime(clamp(state.delayMode === 'mono' ? fb * 0.5 : fb, 0, 0.88), now, 0.04);
    liveNodes.panL.pan.setTargetAtTime(state.delayMode === 'mono' ? 0 : -0.68, now, 0.04);
    liveNodes.panR.pan.setTargetAtTime(state.delayMode === 'mono' ? 0 : 0.68, now, 0.04);

    const dChar = state.delayChar || 'clean';
    const dLpScale = dChar === 'dark_bbd' ? 0.62 : (dChar === 'tape_dub' ? 0.82 : 1.0);
    const dHpScale = dChar === 'dark_bbd' ? 1.55 : 1.0;
    const dFbScale = dChar === 'dark_bbd' ? 0.82 : 1.0;
    liveNodes.fbL.gain.setTargetAtTime(clamp(fb * dFbScale, 0, 0.88), now, 0.04);
    liveNodes.fbR.gain.setTargetAtTime(clamp((state.delayMode === 'mono' ? fb * 0.5 : fb) * dFbScale, 0, 0.88), now, 0.04);
    liveNodes.delaySat.curve = makeTapeSatCurve(dChar === 'tape_dub' ? 1.65 : (dChar === 'dark_bbd' ? 1.35 : 1.0));
    liveNodes.delayLP.frequency.setTargetAtTime(safeFreq((state.delayLowpass ?? 1900) * dLpScale), now, 0.04);
    liveNodes.delayHP.frequency.setTargetAtTime(safeFreq((state.delayHighpass ?? 160) * dHpScale), now, 0.04);
    liveNodes.delayWetGain.gain.setTargetAtTime(
      masterBusStages.revDly ? (getEffectiveParam(state, 'delayMix', liveTotalSteps) * DELAY_RETURN_GAIN) : 0,
      now,
      0.04
    );

    const nextRevChar = presets().normalizeReverbChar ? presets().normalizeReverbChar(state.reverbChar) : (state.reverbChar || 'clean');
    const revWetTarget = masterBusStages.revDly ? (clamp(state.reverbMix ?? 0.3, 0, 1) * REVERB_RETURN_GAIN) : 0;
    if (
      nextRevChar !== lastIrChar ||
      Math.abs(lastIrSize - state.reverbSize) > 0.06 ||
      Math.abs(lastIrDamp - state.reverbDamp) > 200
    ) {
      swapReverbIRClickFree(audioCtx, liveNodes, revWetTarget);
      lastIrSize = state.reverbSize;
      lastIrDamp = state.reverbDamp;
      lastIrChar = nextRevChar;
    } else if (!reverbSwapTimer) {
      liveNodes.reverbWetGain.gain.setTargetAtTime(revWetTarget, now, 0.04);
    }

    rebuildLiveNoiseSource();
    liveNodes.noiseFilter.type = state.noiseFilterType || 'bandpass';
    liveNodes.noiseFilter.frequency.setTargetAtTime(safeFreq(getEffectiveParam(state, 'noiseCutoff', liveTotalSteps)), now, 0.04);
    liveNodes.noiseFilter.Q.setTargetAtTime(clamp(state.noiseRes ?? 0.8, 0.3, 12), now, 0.04);
    liveNodes.noiseDelaySendGain.gain.setTargetAtTime(clamp(state.noiseDelaySend ?? 0.18, 0, 1) * 0.35, now, 0.04);
    liveNodes.noiseReverbSendGain.gain.setTargetAtTime(clamp(state.noiseReverbSend ?? 0.28, 0, 1) * 0.35, now, 0.04);
    const effNoiseLvl = getEffectiveParam(state, 'noiseLevel', liveTotalSteps);
    const activeNoiseGain = (isPlaying || noisePreviewing) ? computeNoiseGain(state, effNoiseLvl) : 0;
    liveNodes.noiseGain.gain.setTargetAtTime(activeNoiseGain, now, 0.06);

    liveNodes.masterShaper.curve = makeDistortionCurve(state.masterDrive || 0);
    liveNodes.masterGain.gain.setTargetAtTime(
      masterBusStages.gain ? clamp(state.masterVol ?? 0.78, 0, 1.5) : 1,
      now,
      0.04
    );
  }

  const scheduleAheadTime = 0.12;
  const lookaheadMs = 25;

  function schedulerTick() {
    if (!isPlaying || !audioCtx) return;
    const state = getState();
    const stepDur = (60 / state.bpm) / 4;
    const swingSec = stepDur * ((state.swing || 0) / 100) * 0.66;
    const len = state.loopLength === 32 ? 32 : 16;

    while (nextNoteTime < audioCtx.currentTime + scheduleAheadTime) {
      if (state.chainEnabled && Array.isArray(state.chainSlots) && state.chainSlots.length === 4) {
        const slotIdx = Math.floor(liveTotalSteps / len) % 4;
        const slotBank = state.chainSlots[slotIdx];
        if (slotBank && state.activeBank !== slotBank) {
          state.activeBank = slotBank;
        }
      }
      const swingOffset = (liveStep % 2 === 1) ? swingSec : 0;
      const when = nextNoteTime + swingOffset;
      const lastSubRef = { val: lastSubMidiLive };
      scheduleStep(audioCtx, liveNodes, state, liveStep, liveTotalSteps, when, Math.random, lastSubRef, {
        diagSrc: 'seq',
        diagStep: liveStep,
        diagSwingMs: swingOffset * 1000
      });
      lastSubMidiLive = lastSubRef.val;

      uiStepQueue.push({ step: liveStep, total: liveTotalSteps, time: when });
      nextNoteTime += stepDur;
      liveStep = (liveStep + 1) % len;
      liveTotalSteps += 1;
    }
  }

  function updatePlayheadLoop() {
    if (isPlaying && audioCtx) {
      const now = audioCtx.currentTime;
      while (uiStepQueue.length && uiStepQueue[0].time <= now) {
        const ev = uiStepQueue.shift();
        if (typeof hooks.onPlayhead === 'function') hooks.onPlayhead(ev.step, ev.total);
        if (typeof hooks.onAutoLiveUpdate === 'function') hooks.onAutoLiveUpdate(ev.total);
        updateLiveAudioParams();
      }
    }
    requestAnimationFrame(updatePlayheadLoop);
  }

  function togglePlay() {
    initLiveAudio();
    isPlaying = !isPlaying;
    if (isPlaying) {
      liveStep = 0;
      liveTotalSteps = 0;
      lastSubMidiLive = null;
      uiStepQueue = [];
      nextNoteTime = audioCtx.currentTime + 0.05;
      if (typeof hooks.onTransportChange === 'function') hooks.onTransportChange(true);
      updateLiveAudioParams();
      schedulerTimer = setInterval(schedulerTick, lookaheadMs);
    } else {
      clearInterval(schedulerTimer);
      schedulerTimer = null;
      clearReverbSwapTimer();
      uiStepQueue = [];
      if (typeof hooks.onTransportChange === 'function') hooks.onTransportChange(false);
      if (typeof hooks.onClearPlayhead === 'function') hooks.onClearPlayhead();
      updateLiveAudioParams();
    }
    return isPlaying;
  }

  function panic() {
    const reverbPending = Boolean(reverbSwapTimer);
    if (isPlaying) togglePlay();
    noisePreviewing = false;
    clearReverbSwapTimer();
    if (!audioCtx || !liveNodes) return;

    const oldNodes = liveNodes;
    const now = audioCtx.currentTime;
    const fadeEnd = now + 0.01;
    oldNodes.outputGain.gain.cancelScheduledValues(now);
    oldNodes.outputGain.gain.setValueAtTime(oldNodes.outputGain.gain.value, now);
    oldNodes.outputGain.gain.linearRampToValueAtTime(0, fadeEnd);

    let cleanNodes;
    try {
      const state = getState();
      let reverbBuffer = oldNodes.convolver.buffer;
      if (reverbPending) {
        try {
          reverbBuffer = createReverbIR(audioCtx, state.reverbSize ?? 2.6, state.reverbDamp ?? 3200, state.reverbChar ?? 'clean');
        } catch (err) {
          console.warn('PANIC: could not refresh reverb IR; using previous IR:', err);
        }
      }
      cleanNodes = buildAudioGraph(audioCtx, state, {
        offline: false,
        stemMode: 'master',
        outputGain: 0,
        reverbBuffer
      });
    } catch (err) {
      const recoveryTime = audioCtx.currentTime;
      oldNodes.outputGain.gain.cancelScheduledValues(recoveryTime);
      oldNodes.outputGain.gain.setTargetAtTime(1, recoveryTime, 0.01);
      updateLiveAudioParams();
      throw err;
    }

    liveNodes = cleanNodes;
    analyserNode = cleanNodes.analyser;
    const resumeAt = audioCtx.currentTime;
    cleanNodes.outputGain.gain.setValueAtTime(0, resumeAt);
    cleanNodes.outputGain.gain.linearRampToValueAtTime(1, resumeAt + 0.01);
    oldNodes.fbL.gain.setValueAtTime(0, Math.max(fadeEnd, resumeAt));
    oldNodes.fbR.gain.setValueAtTime(0, Math.max(fadeEnd, resumeAt));
    oldNodes.noiseSrc.stop(Math.max(fadeEnd, resumeAt));
    setTimeout(() => {
      oldNodes.fbL.disconnect();
      oldNodes.fbR.disconnect();
      oldNodes.outputGain.disconnect();
      oldNodes.analyser.disconnect();
    }, Math.max(0, (fadeEnd - audioCtx.currentTime) * 1000) + 20);
    updateLiveAudioParams();
  }

  function audioBufferToWav(buffer) {
    const numCh = buffer.numberOfChannels;
    const sr = buffer.sampleRate;
    const len = buffer.length;
    const blockAlign = numCh * 2;
    const byteRate = sr * blockAlign;
    const dataSize = len * blockAlign;
    const ab = new ArrayBuffer(44 + dataSize);
    const view = new DataView(ab);

    const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
    writeStr(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); writeStr(8, 'WAVE');
    writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, numCh, true); view.setUint32(24, sr, true); view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true); view.setUint16(34, 16, true);
    writeStr(36, 'data'); view.setUint32(40, dataSize, true);

    const channels = [];
    for (let ch = 0; ch < numCh; ch++) channels.push(buffer.getChannelData(ch));
    let offset = 44;
    for (let i = 0; i < len; i++) {
      for (let ch = 0; ch < numCh; ch++) {
        const sample = clamp(channels[ch][i], -1, 1);
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
        offset += 2;
      }
    }
    return new Blob([ab], { type: 'audio/wav' });
  }

  async function renderStemOffline(stemId, bars, sampleRate, tailMode, useChain = false) {
    const deepClone = presets().deepClone || (x => JSON.parse(JSON.stringify(x)));
    const snap = deepClone(getState());
    const stepDur = (60 / snap.bpm) / 4;
    const swingSec = stepDur * ((snap.swing || 0) / 100) * 0.66;
    const totalSteps = bars * 16;
    const loopSec = totalSteps * stepDur;
    const len = snap.loopLength === 32 ? 32 : 16;

    const isFx = stemId === 'master' || stemId === 'fx_wet' || stemId === 'chord_dry' || stemId === 'snare_dry';
    const tailSec = (tailMode === 'tail' && isFx)
      ? Math.max(4.0, (snap.reverbSize || 2.6) + 2.0)
      : (tailMode === 'tail' && stemId === 'perc' ? clamp(snap.percDecay ?? 0.12, 0.02, 0.8) + 0.02 : 0.08);
    const prerollBars = (tailMode === 'seamless') ? Math.min(bars, 2) : 0;
    const prerollSteps = prerollBars * 16;
    const renderSec = prerollSteps * stepDur + loopSec + tailSec;

    const offCtx = new OfflineAudioContext(2, Math.ceil(renderSec * sampleRate), sampleRate);
    const nodes = buildAudioGraph(offCtx, snap, { offline: true, stemMode: stemId });

    const lastSubRef = { val: null };
    const totalSchedSteps = prerollSteps + totalSteps;
    for (let s = 0; s < totalSchedSteps; s++) {
      if (useChain && Array.isArray(snap.chainSlots) && snap.chainSlots.length === 4) {
        const slotIdx = Math.floor(s / len) % 4;
        snap.activeBank = snap.chainSlots[slotIdx] || snap.activeBank;
      }
      const stepIdx = s % len;
      const swingOff = (stepIdx % 2 === 1) ? swingSec : 0;
      const when = s * stepDur + swingOff;
      scheduleStep(offCtx, nodes, snap, stepIdx, s, when, hashRandom, lastSubRef);
    }

    const rendered = await offCtx.startRendering();
    if (tailMode === 'seamless' && prerollBars > 0) {
      const startSample = Math.floor(prerollSteps * stepDur * sampleRate);
      const loopSamples = Math.floor(loopSec * sampleRate);
      const out = offCtx.createBuffer(2, loopSamples, sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const src = rendered.getChannelData(ch);
        const dst = out.getChannelData(ch);
        for (let i = 0; i < loopSamples; i++) {
          dst[i] = src[startSample + i] || 0;
        }
      }
      return out;
    }
    return rendered;
  }

  async function exportSingleStem(stem, opts = {}) {
    const bars = opts.bars || 8;
    const sampleRate = opts.sampleRate || 48000;
    const tailMode = opts.tailMode || 'tail';
    const useChain = Boolean(opts.useChain);
    const prefixRaw = (opts.prefix || '').trim();
    const prefix = prefixRaw ? `${prefixRaw.replace(/[^a-zA-Z0-9_-]+/g, '_')}_` : '';
    const fileName = `${prefix}${stem.file}`;

    if (typeof hooks.onExportProgress === 'function') {
      hooks.onExportProgress(`Rendering: ${stem.title}...`, 35, 'single');
    }
    try {
      const buf = await renderStemOffline(stem.id, bars, sampleRate, tailMode, useChain);
      const blob = audioBufferToWav(buf);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = fileName; a.click();
      URL.revokeObjectURL(url);
      if (typeof hooks.onExportProgress === 'function') {
        hooks.onExportProgress(`Done: ${fileName}`, 100, 'single');
      }
      if (typeof hooks.onExportDone === 'function') {
        hooks.onExportDone(fileName, blob);
      }
      return fileName;
    } catch (err) {
      if (typeof hooks.onExportError === 'function') {
        hooks.onExportError(err, stem);
      }
      throw err;
    }
  }

  function configure(cfg = {}) {
    if (typeof cfg.getState === 'function') getStateFn = cfg.getState;
    if (cfg.hooks && typeof cfg.hooks === 'object') {
      hooks = Object.assign({}, hooks, cfg.hooks);
    }
  }

  function setNoisePreviewing(val) {
    noisePreviewing = Boolean(val);
    updateLiveAudioParams();
    return noisePreviewing;
  }

  function isNoisePreviewing() {
    return noisePreviewing;
  }

  function resetLiveSubMidi() {
    lastSubMidiLive = null;
  }

  function getAudioContext() { return audioCtx; }
  function getLiveNodes() { return liveNodes; }
  function getAnalyser() { return analyserNode; }
  function getIsPlaying() { return isPlaying; }
  function getLiveTotalSteps() { return liveTotalSteps; }

  const api = {
    configure,
    initLiveAudio,
    togglePlay,
    panic,
    schedulerTick,
    updatePlayheadLoop,
    buildAudioGraph,
    createNoiseBuffer,
    createNoiseTextureBuffer,
    createReverbIR,
    rebuildLiveNoiseSource,
    swapReverbIRClickFree,
    updateLiveAudioParams,
    makeDistortionCurve,
    makeTapeSatCurve,
    makeSafetyClipCurve,
    scheduleSidechain,
    synthKick,
    synthSub,
    synthChord,
    synthSnare,
    synthHat,
    synthPerc,
    scheduleStep,
    isTrackAudible,
    getShapeValue,
    getEffectiveParam,
    computeNoiseGain,
    renderStemOffline,
    audioBufferToWav,
    exportSingleStem,
    setNoisePreviewing,
    isNoisePreviewing,
    resetLiveSubMidi,
    setMasterBusStage,
    getMasterBusStages,
    getAudioContext,
    getLiveNodes,
    getAnalyser,
    getIsPlaying,
    getLiveTotalSteps,
    clearReverbSwapTimer
  };

  global.DubAudioEngine = api;
})(window);