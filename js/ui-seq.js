(() => {
      'use strict';

      function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
      function midiToName(m) { return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`; }
      function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
      function fmtSigned(n) { return n > 0 ? `+${n}` : String(n); }

      const {
        NOTE_NAMES,
        SCALES,
        VOICINGS,
        TRACK_META,
        AUTO_PARAMS,
        STEMS,
        makeStep,
        buildStepsFromArray,
        defaultAutomation,
        makeBank,
        cloneBank,
        makePresetData,
        deepClone,
        normalizeReverbChar,
        PRESETS
      } = window.DubPresets;

      let state = deepClone(PRESETS.Kit_01_Chord_Dub);
      const dspDiagEnabled = new URLSearchParams(window.location.search).get('diag') === '1';
      const dspDiagRing = [];
      let dspDiagTimer = null;

      if (dspDiagEnabled) {
        const panel = document.createElement('aside');
        panel.style.cssText = 'position:fixed;right:12px;bottom:12px;width:min(420px,calc(100vw - 24px));z-index:9999;background:#111;color:#ddd;border:1px solid #555;padding:8px;';
        panel.innerHTML = '<div style="display:flex;gap:6px;margin-bottom:6px;"><button id="dsp-diag-copy" type="button">Copy</button><button id="dsp-diag-clear" type="button">Clear</button></div><pre id="dsp-diag-out" style="height:220px;margin:0;overflow:auto;font-size:11px;"></pre>';
        document.body.appendChild(panel);

        const refresh = () => {
          document.getElementById('dsp-diag-out').textContent = JSON.stringify(dspDiagRing, null, 2);
        };
        refresh();

        document.getElementById('dsp-diag-clear').addEventListener('click', () => {
          dspDiagRing.length = 0;
          refresh();
        });
        document.getElementById('dsp-diag-copy').addEventListener('click', async () => {
          const text = JSON.stringify(dspDiagRing, null, 2);
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
        });

        dspDiagTimer = window.setInterval(refresh, 200);
      }
      function normalizeBpm(val, fallback = 122) {
        const num = Number(val);
        if (!Number.isFinite(num) || num <= 0) return fallback;
        return clamp(Math.round(num), 95, 145);
      }
      state.bpm = normalizeBpm(state.bpm, 122);
      let currentPage = 0;
      let clipboardPattern = null;
      let selectedLock = null;
      let wavBars = 8;
      let kitKeep = { seq: false, sounds: false, fx: false };

      let lfoFilterGroup = 'all';
      let lfoOnlyActive = false;

      const {
        configure: configureAudio,
        initLiveAudio,
        togglePlay,
        panic,
        updatePlayheadLoop,
        updateLiveAudioParams,
        getShapeValue,
        getEffectiveParam,
        synthKick,
        synthSub,
        synthChord,
        synthSnare,
        synthHat,
        synthPerc,
        renderStemOffline,
        audioBufferToWav,
        exportSingleStem: audioExportSingleStem,
        setNoisePreviewing,
        isNoisePreviewing,
        resetLiveSubMidi,
        setMasterBusStage,
        getMasterBusStages,
        getAudioContext,
        getLiveNodes,
        getAnalyser,
        getIsPlaying,
        getLiveTotalSteps
      } = window.DubAudioEngine;

      window.DubUiVizBridge = {
        getState: () => state,
        getAnalyser: () => getAnalyser(),
        getIsPlaying,
        getAudioContext,
        clamp,
        normalizeReverbChar
      };

      let toastTimer = null;
      function showToast(msg, isErr = false) {
        const el = document.getElementById('toast');
        el.textContent = msg;
        el.className = 'toast show' + (isErr ? ' err' : '');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.className = 'toast'; }, 2800);
      }

      const hatSendTracks = ['ch', 'oh'];
      const hatSendKeys = ['delaySend', 'reverbSend'];
      try {
        const saved = JSON.parse(localStorage.getItem('dubHatSends') || 'null');
        if (saved && typeof saved === 'object') {
          hatSendTracks.forEach(track => hatSendKeys.forEach(key => {
            const value = saved[track]?.[key];
            if (typeof value === 'number' && Number.isFinite(value)) {
              state.mixer[track][key] = clamp(value, 0, 1);
            }
          }));
        }
      } catch (err) {
        console.warn('Could not restore hi-hat sends:', err);
      }

      function saveHatSends() {
        const sends = {};
        hatSendTracks.forEach(track => {
          sends[track] = {
            delaySend: state.mixer[track].delaySend ?? 0,
            reverbSend: state.mixer[track].reverbSend ?? 0
          };
        });
        try {
          localStorage.setItem('dubHatSends', JSON.stringify(sends));
        } catch (err) {
          console.warn('Could not save hi-hat sends:', err);
        }
      }

      const percEngines = ['rimshot', 'shaker', 'noise_click', 'noise_crackle', 'woodblock'];
      const percRanges = { percPitch: [100, 3000], percDecay: [0.02, 0.8], percFilter: [200, 12000] };
      let savedPercJson = null;
      try {
        const saved = JSON.parse(localStorage.getItem('dubPerc') || 'null');
        if (saved && typeof saved === 'object') {
          if (percEngines.includes(saved.percEngine)) state.percEngine = saved.percEngine;
          Object.keys(percRanges).forEach(key => {
            if (typeof saved[key] === 'number' && Number.isFinite(saved[key])) {
              state[key] = clamp(saved[key], ...percRanges[key]);
            }
          });
          ['vol', 'delaySend', 'reverbSend'].forEach(key => {
            const value = saved.mixer?.[key];
            if (typeof value === 'number' && Number.isFinite(value)) state.mixer.perc[key] = clamp(value, 0, 1);
          });
          ['mute', 'solo'].forEach(key => {
            if (typeof saved.mixer?.[key] === 'boolean') state.mixer.perc[key] = saved.mixer[key];
          });
          ['A', 'B', 'C', 'D'].forEach(bank => {
            if (Array.isArray(saved.banks?.[bank]) && saved.banks[bank].length) {
              state.banks[bank].perc = buildStepsFromArray(saved.banks[bank]);
            }
          });
        }
      } catch (err) {
        console.warn('Could not restore percussion:', err);
      }

      function savePercState() {
        const banks = {};
        ['A', 'B', 'C', 'D'].forEach(bank => { banks[bank] = state.banks[bank].perc; });
        const json = JSON.stringify({
          percEngine: state.percEngine, percPitch: state.percPitch,
          percDecay: state.percDecay, percFilter: state.percFilter,
          mixer: state.mixer.perc, banks
        });
        if (json === savedPercJson) return;
        try {
          localStorage.setItem('dubPerc', json);
          savedPercJson = json;
        } catch (err) {
          console.warn('Could not save percussion:', err);
        }
      }

      const keepPills = Array.from(document.querySelectorAll('.keep-pill'));
      const masterBusPills = Array.from(document.querySelectorAll('[data-master-bus-stage]'));
      const masterBusDefaults = { revDly: true, sat: true, comp: true, gain: true, limit: true, clip: true };
      try {
        const savedBus = JSON.parse(localStorage.getItem('dubMasterBusStages') || 'null');
        if (savedBus && typeof savedBus === 'object') {
          Object.keys(masterBusDefaults).forEach(key => {
            if (typeof savedBus[key] === 'boolean') setMasterBusStage(key, savedBus[key]);
          });
        }
      } catch (_) {}

      function syncMasterBusPills(stage) {
        const actual = getMasterBusStages();
        masterBusPills.forEach(btn => {
          const key = btn.dataset.masterBusStage;
          if (stage && key !== stage) return;
          const enabled = actual[key] !== false;
          btn.classList.toggle('is-active', enabled);
          btn.setAttribute('aria-pressed', String(enabled));
        });
      }

      syncMasterBusPills();
      Object.keys(masterBusDefaults).forEach(key => {
        setMasterBusStage(key, getMasterBusStages()[key]);
      });
      masterBusPills.forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.masterBusStage;
          const actual = getMasterBusStages();
          const enabled = actual[key] === false;
          setMasterBusStage(key, enabled);
          try {
            localStorage.setItem('dubMasterBusStages', JSON.stringify(getMasterBusStages()));
          } catch (_) {}
          syncMasterBusPills(key);
        });
      });
      try {
        const saved = JSON.parse(localStorage.getItem('dubKitKeep') || 'null');
        if (saved && typeof saved === 'object') {
          kitKeep = {
            seq: Boolean(saved.seq),
            sounds: Boolean(saved.sounds),
            fx: Boolean(saved.fx)
          };
        }
      } catch (_) {}

      function syncKitKeepUI() {
        keepPills.forEach(btn => {
          const key = btn.dataset.lock;
          const locked = Boolean(kitKeep[key]);
          btn.classList.toggle('is-locked', locked);
          btn.setAttribute('aria-pressed', String(locked));
        });
      }

      keepPills.forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.lock;
          kitKeep[key] = !kitKeep[key];
          localStorage.setItem('dubKitKeep', JSON.stringify(kitKeep));
          syncKitKeepUI();
        });
      });
      syncKitKeepUI();

      const soundKeepKeys = [
        'synthEngine', 'chordVoicing', 'chordFilterType', 'chordCutoff', 'chordRes',
        'chordFiltEnvAmt', 'chordFiltAttack', 'chordFiltDecay', 'chordAttack', 'chordDecay',
        'chordRelease', 'chordSidechain', 'timbreAmount', 'chordSpread', 'subEngine',
        'subWave', 'subCutoff', 'subRes', 'subFiltEnvAmt', 'subFiltAttack', 'subFiltDecay',
        'subGlide', 'subDecay', 'subDrive', 'subSidechain', 'kickEngine', 'kickPitch',
        'kickDecay', 'kickDrive', 'snareEngine', 'snareTone', 'snareFilter', 'snareDecay',
        'snareDrive', 'hatTone', 'chDecay', 'ohDecay',
        'percEngine', 'percPitch', 'percDecay', 'percFilter'
      ];

      function applyKitKeep(nextState, snapshot = state) {
        if (kitKeep.seq) {
          nextState.banks = deepClone(snapshot.banks);
          nextState.activeBank = snapshot.activeBank;
        }
        if (kitKeep.sounds) {
          soundKeepKeys.forEach(key => {
            if (key in snapshot) nextState[key] = deepClone(snapshot[key]);
          });
        }
        if (kitKeep.fx) {
          Object.keys(snapshot).forEach(key => {
            if (/^(delay|reverb|master|noise)/.test(key) || key === 'automation' || key === 'reverbChar') {
              nextState[key] = deepClone(snapshot[key]);
            }
          });
          if (snapshot.mixer?.perc && nextState.mixer?.perc) {
            nextState.mixer.perc.delaySend = snapshot.mixer.perc.delaySend ?? 0;
            nextState.mixer.perc.reverbSend = snapshot.mixer.perc.reverbSend ?? 0;
          }
        }
        return nextState;
      }

      function flashKitKeep() {
        const keepBar = document.querySelector('.kit-keep-bar');
        if (!keepBar) return;
        keepBar.classList.remove('keep-flash');
        void keepBar.offsetWidth;
        keepBar.classList.add('keep-flash');
        setTimeout(() => keepBar.classList.remove('keep-flash'), 700);
      }

      const rootSelect = document.getElementById('rootMidi');
      for (let m = 28; m <= 55; m++) {
        const opt = document.createElement('option');
        opt.value = String(m);
        opt.textContent = `${midiToName(m)}`;
        rootSelect.appendChild(opt);
      }

      if (window.DubUiViz && typeof window.DubUiViz.bindScopeControls === 'function') {
        window.DubUiViz.bindScopeControls();
      }

      const BANK_ORDER = ['A', 'B', 'C', 'D'];
      function renderChainUI() {
        const toggleBtn = document.getElementById('chainToggleBtn');
        if (toggleBtn) {
          const on = Boolean(state.chainEnabled);
          toggleBtn.textContent = on ? 'ON' : 'OFF';
          toggleBtn.setAttribute('aria-pressed', String(on));
          toggleBtn.classList.toggle('btn-active', on);
        }
        const wrap = document.getElementById('chainSlots');
        if (!wrap) return;
        if (!Array.isArray(state.chainSlots) || state.chainSlots.length !== 4) {
          state.chainSlots = ['A', 'A', 'B', 'D'];
        }
        wrap.innerHTML = '';
        state.chainSlots.forEach((b, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'chain-slot-btn' + (state.chainEnabled && idx === 0 && !getIsPlaying() ? ' chain-active' : '');
          btn.textContent = b;
          btn.title = `Slot ${idx + 1} (click to cycle A/B/C/D)`;
          btn.addEventListener('click', () => {
            const next = BANK_ORDER[(BANK_ORDER.indexOf(b) + 1) % BANK_ORDER.length];
            state.chainSlots[idx] = next;
            renderChainUI();
            syncJsonBox();
          });
          wrap.appendChild(btn);
        });
      }

      document.getElementById('chainToggleBtn').addEventListener('click', () => {
        state.chainEnabled = !state.chainEnabled;
        buildBanks();
        renderChainUI();
        renderPerfTab();
        syncJsonBox();
      });

      function buildBanks() {
        const wrap = document.getElementById('bankBtns');
        wrap.innerHTML = '';
        ['A', 'B', 'C', 'D'].forEach(b => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn-sm' + (state.activeBank === b ? ' btn-active' : '');
          btn.textContent = b;
          const locked = Boolean(state.chainEnabled);
          btn.disabled = locked;
          btn.classList.toggle('chain-locked', locked);
          if (locked) btn.title = 'Chain is ON — turn Chain OFF to select pattern manually';
          btn.addEventListener('click', () => {
            if (state.chainEnabled) return;
            state.activeBank = b;
            buildBanks();
            renderSequencerGrid();
            renderPerfTab();
            syncJsonBox();
          });
          wrap.appendChild(btn);
        });
      }

      function randomizeTrack(trackId) {
        const bank = state.banks[state.activeBank];
        const len = state.loopLength === 32 ? 32 : 16;
        for (let i = 0; i < len; i++) {
          let active = false;
          let vel = 0.8;
          let chance = 100;
          let trans = 0;
          if (trackId === 'kick') {
            active = (i % 4 === 0) || (i % 16 === 14 && Math.random() < 0.25);
            vel = i % 4 === 0 ? 0.92 : 0.65;
          } else if (trackId === 'sub') {
            active = (i % 4 !== 0) && Math.random() < 0.28;
            vel = 0.72 + Math.random() * 0.24;
            trans = Math.random() < 0.2 ? [3, 5, 7, -2][Math.floor(Math.random() * 4)] : 0;
          } else if (trackId === 'chord') {
            active = Math.random() < 0.22;
            vel = 0.62 + Math.random() * 0.32;
            chance = Math.random() < 0.25 ? 65 : 100;
          } else if (trackId === 'snare') {
            active = (i % 8 === 4 && Math.random() < 0.75) || (Math.random() < 0.14);
            vel = 0.28 + Math.random() * 0.28;
            chance = 40 + Math.floor(Math.random() * 4) * 15;
          } else if (trackId === 'ch') {
            active = (i % 2 === 0 && Math.random() < 0.55) || Math.random() < 0.18;
            vel = 0.45 + Math.random() * 0.4;
          } else if (trackId === 'oh') {
            active = (i % 4 === 2 && Math.random() < 0.45) || Math.random() < 0.12;
            vel = 0.55 + Math.random() * 0.3;
          } else if (trackId === 'perc') {
            active = Math.random() < 0.2;
            vel = 0.4 + Math.random() * 0.4;
          }
          bank[trackId][i] = makeStep(active, Number(vel.toFixed(2)), chance, trans, 0, null);
        }
        renderSequencerGrid();
        syncJsonBox();
        showToast(`Randomized ${trackId.toUpperCase()}`);
      }

      function clearTrack(trackId) {
        const bank = state.banks[state.activeBank];
        for (let i = 0; i < 32; i++) bank[trackId][i] = makeStep(false, 0.85, 100, 0, 0, null);
        renderSequencerGrid();
        syncJsonBox();
      }

      function hasLock(st) {
        return st.delaySendLock !== null && st.delaySendLock !== undefined;
      }

      function renderSequencerGrid() {
        const grid = document.getElementById('sequencerGrid');
        grid.innerHTML = '';
        const bank = state.banks[state.activeBank];
        const offset = currentPage === 1 && state.loopLength === 32 ? 16 : 0;

        const head = document.createElement('div');
        head.className = 'seq-header-row';
        const empty = document.createElement('div');
        empty.style.fontSize = '0.68rem';
        empty.style.color = 'var(--muted)';
        empty.textContent = 'TRACK · M / S · VOL / DLY · RND / ×';
        head.appendChild(empty);

        for (let i = 0; i < 16; i++) {
          const sh = document.createElement('div');
          sh.className = 'step-head mono' + (i % 4 === 0 ? ' beat' : '') + (i > 0 && i % 4 === 0 ? ' beat-gap' : '');
          sh.textContent = String(offset + i + 1);
          head.appendChild(sh);
        }
        grid.appendChild(head);

        TRACK_META.forEach(t => {
          const row = document.createElement('div');
          row.className = 'track-row';
          row.dataset.track = t.id;

          const mix = state.mixer[t.id];
          const meta = document.createElement('div');
          meta.className = 'track-meta';

          const nameEl = document.createElement('div');
          nameEl.className = 'track-name';
          nameEl.innerHTML = `<span class="dot" style="background:var(${t.colorVar});"></span><span>${t.name}</span>`;
          meta.appendChild(nameEl);

          const muteBtn = document.createElement('button');
          muteBtn.type = 'button';
          muteBtn.className = 'track-btn' + (mix.mute ? ' mute-on' : '');
          muteBtn.textContent = 'M';
          muteBtn.title = 'Mute';
          muteBtn.addEventListener('click', () => { mix.mute = !mix.mute; renderSequencerGrid(); renderPerfTab(); syncJsonBox(); });
          meta.appendChild(muteBtn);

          const soloBtn = document.createElement('button');
          soloBtn.type = 'button';
          soloBtn.className = 'track-btn' + (mix.solo ? ' solo-on' : '');
          soloBtn.textContent = 'S';
          soloBtn.title = 'Solo';
          soloBtn.addEventListener('click', () => { toggleExclusiveSolo(t.id); });
          meta.appendChild(soloBtn);

          const volWrap = document.createElement('div');
          volWrap.className = 'mini-slider-wrap';
          volWrap.innerHTML = `<span>Vol</span>`;
          const volSlider = document.createElement('input');
          volSlider.type = 'range'; volSlider.min = '0'; volSlider.max = '1'; volSlider.step = '0.01';
          volSlider.value = mix.vol;
          volSlider.addEventListener('input', () => { mix.vol = parseFloat(volSlider.value); syncJsonBox(); });
          volWrap.appendChild(volSlider);
          meta.appendChild(volWrap);

          const dlyWrap = document.createElement('div');
          dlyWrap.className = 'mini-slider-wrap';
          dlyWrap.innerHTML = `<span>Dly</span>`;
          const dlySlider = document.createElement('input');
          dlySlider.type = 'range'; dlySlider.min = '0'; dlySlider.max = '1'; dlySlider.step = '0.01';
          dlySlider.value = mix.delaySend;
          dlySlider.addEventListener('input', () => {
            mix.delaySend = parseFloat(dlySlider.value);
            if (t.id === 'chord') state.chordDelaySend = mix.delaySend;
            if (t.id === 'snare') state.snareDelaySend = mix.delaySend;
            if (hatSendTracks.includes(t.id) || t.id === 'perc') {
              updateLiveAudioParams();
              if (t.id !== 'perc') saveHatSends();
            }
            syncSoundSliders();
            syncJsonBox();
          });
          dlyWrap.appendChild(dlySlider);
          meta.appendChild(dlyWrap);

          const randBtn = document.createElement('button');
          randBtn.type = 'button'; randBtn.className = 'track-btn'; randBtn.textContent = '🎲'; randBtn.title = 'Randomize track';
          randBtn.addEventListener('click', () => randomizeTrack(t.id));
          meta.appendChild(randBtn);

          const clrBtn = document.createElement('button');
          clrBtn.type = 'button'; clrBtn.className = 'track-btn'; clrBtn.textContent = '×'; clrBtn.title = 'Clear track';
          clrBtn.addEventListener('click', () => clearTrack(t.id));
          meta.appendChild(clrBtn);

          row.appendChild(meta);

          for (let i = 0; i < 16; i++) {
            const absIdx = offset + i;
            const st = bank[t.id][absIdx];
            const pad = document.createElement('button');
            pad.type = 'button';
            pad.dataset.step = String(absIdx);
            pad.dataset.track = t.id;
            pad.style.setProperty('--track-color', `var(${t.colorVar})`);
            pad.className = 'pad'
              + (i % 4 === 0 ? ' beat-start' : '')
              + (i > 0 && i % 4 === 0 ? ' beat-gap' : '')
              + (st.active ? ' active' : '')
              + (selectedLock && selectedLock.trackId === t.id && selectedLock.stepIdx === absIdx ? ' selected' : '');

            const fill = document.createElement('div');
            fill.className = 'vel-fill';
            fill.style.height = st.active ? `${Math.round(st.vel * 100)}%` : '0%';
            pad.appendChild(fill);

            if (st.active && hasLock(st)) {
              const ld = document.createElement('span');
              ld.className = 'lock-dot';
              ld.title = `Delay Send override: ${Number(st.delaySendLock).toFixed(2)}`;
              pad.appendChild(ld);
            }
            if (st.active && st.chance < 100) {
              const cb = document.createElement('span');
              cb.className = 'chance-badge mono';
              cb.textContent = `${st.chance}%`;
              pad.appendChild(cb);
            }

            const num = document.createElement('span');
            num.className = 'pad-num mono';
            num.textContent = String(absIdx + 1);
            pad.appendChild(num);

            pad.addEventListener('click', (e) => {
              const editMode = document.getElementById('editModeToggle').checked;
              if (editMode || e.shiftKey) {
                if (!st.active) st.active = true;
                selectedLock = { trackId: t.id, stepIdx: absIdx };
                renderSequencerGrid();
                updatePLockBar();
              } else {
                st.active = !st.active;
                if (!st.active && selectedLock && selectedLock.trackId === t.id && selectedLock.stepIdx === absIdx) {
                  selectedLock = null;
                  updatePLockBar();
                }
                renderSequencerGrid();
              }
              syncJsonBox();
            });

            pad.addEventListener('contextmenu', (e) => {
              e.preventDefault();
              if (!st.active) st.active = true;
              selectedLock = { trackId: t.id, stepIdx: absIdx };
              renderSequencerGrid();
              updatePLockBar();
              syncJsonBox();
            });

            row.appendChild(pad);
          }

          grid.appendChild(row);
        });
      }

      function clearPlayhead() {
        document.querySelectorAll('.pad.playhead').forEach(p => p.classList.remove('playhead'));
      }

      function highlightPlayhead(stepIdx, totalSteps) {
        clearPlayhead();
        const len = state.loopLength === 32 ? 32 : 16;
        const bar = Math.floor(totalSteps / 16) + 1;
        document.getElementById('barStepReadout').innerHTML = `Bar: <strong style="color:var(--text);">${bar}</strong> · Step: <strong style="color:var(--accent);">${String(stepIdx + 1).padStart(2, '0')}/${len}</strong>`;
        if (state.chainEnabled && Array.isArray(state.chainSlots) && state.chainSlots.length === 4) {
          const activeSlot = Math.floor(totalSteps / len) % 4;
          document.querySelectorAll('.chain-slot-btn').forEach((el, idx) => {
            el.classList.toggle('chain-active', idx === activeSlot);
          });
          const curBank = state.chainSlots[activeSlot];
          if (curBank) {
            document.querySelectorAll('#bankBtns .btn-sm, #perfBankBtns .btn-sm').forEach(btn => {
              btn.classList.toggle('btn-active', btn.textContent === curBank);
            });
          }
        }
        document.querySelectorAll(`.pad[data-step="${stepIdx}"]`).forEach(p => p.classList.add('playhead'));
      }

      const pulseGrid = document.getElementById('sequencerGrid');
      let pulseData = null;
      let audioPulse = 0;
      let lastPulseTime = null;
      let displayedPulse = '';
      function updateAudioPulse(time) {
        const elapsed = lastPulseTime === null ? 0 : Math.min(time - lastPulseTime, 100);
        lastPulseTime = time;
        const analyser = getIsPlaying() ? getAnalyser() : null;
        let target = 0;
        if (analyser) {
          if (!pulseData || pulseData.length !== analyser.frequencyBinCount) {
            pulseData = new Uint8Array(analyser.frequencyBinCount);
          }
          analyser.getByteFrequencyData(pulseData);
          const binHz = analyser.context.sampleRate / analyser.fftSize;
          const first = Math.max(1, Math.floor(45 / binHz));
          const end = Math.min(pulseData.length, Math.max(first + 1, Math.ceil(180 / binHz)));
          for (let i = first; i < end; i++) {
            const db = analyser.minDecibels + (pulseData[i] / 255) * (analyser.maxDecibels - analyser.minDecibels);
            target += Math.pow(10, db / 20);
          }
          if (end > first) target /= end - first;
          target = Math.sqrt(clamp((target - 0.002) / 0.028, 0, 1));
          audioPulse += (target - audioPulse) * (1 - Math.exp(-elapsed / (target > audioPulse ? 25 : 110)));
        } else {
          audioPulse = 0;
        }
        if (audioPulse < 0.001 && target === 0) audioPulse = 0;
        const value = audioPulse.toFixed(3);
        if (value !== displayedPulse) {
          pulseGrid.style.setProperty('--audio-pulse', value);
          displayedPulse = value;
        }
        requestAnimationFrame(updateAudioPulse);
      }

      function updatePLockBar() {
        const ctrlWrap = document.getElementById('pLockControls');
        const titleEl = document.getElementById('pLockTitle');
        const colorBar = document.getElementById('pLockColorBar');
        if (!selectedLock) {
          ctrlWrap.classList.add('disabled');
          titleEl.textContent = 'Select a step (RMB or Edit mode)';
          colorBar.style.background = 'var(--accent)';
          return;
        }
        const meta = TRACK_META.find(t => t.id === selectedLock.trackId);
        const st = state.banks[state.activeBank][selectedLock.trackId][selectedLock.stepIdx];
        ctrlWrap.classList.remove('disabled');
        colorBar.style.background = `var(${meta.colorVar})`;
        titleEl.textContent = `${meta.name} · Step ${selectedLock.stepIdx + 1} (${state.activeBank})`;

        document.getElementById('pl_vel').value = st.vel;
        document.getElementById('pl_vel_v').textContent = st.vel.toFixed(2);
        document.getElementById('pl_chance').value = st.chance;
        document.getElementById('pl_chance_v').textContent = `${st.chance}%`;
        document.getElementById('pl_trans').value = st.transpose;
        document.getElementById('pl_trans_v').textContent = `${fmtSigned(st.transpose)} st`;
        document.getElementById('pl_filt').value = st.filterOffset;
        document.getElementById('pl_filt_v').textContent = st.filterOffset.toFixed(2);
        const dlyOn = st.delaySendLock !== null && st.delaySendLock !== undefined;
        document.getElementById('pl_dly_on').checked = dlyOn;
        document.getElementById('pl_dly').disabled = !dlyOn;
        document.getElementById('pl_dly').value = dlyOn ? st.delaySendLock : state.mixer[selectedLock.trackId].delaySend;
        document.getElementById('pl_dly_v').textContent = dlyOn ? st.delaySendLock.toFixed(2) : 'auto';
      }

      ['pl_vel', 'pl_chance', 'pl_trans', 'pl_filt', 'pl_dly'].forEach(id => {
        document.getElementById(id).addEventListener('input', (e) => {
          if (!selectedLock) return;
          const st = state.banks[state.activeBank][selectedLock.trackId][selectedLock.stepIdx];
          const v = parseFloat(e.target.value);
          if (id === 'pl_vel') st.vel = v;
          if (id === 'pl_chance') st.chance = Math.round(v);
          if (id === 'pl_trans') st.transpose = Math.round(v);
          if (id === 'pl_filt') st.filterOffset = v;
          if (id === 'pl_dly') st.delaySendLock = v;
          updatePLockBar();
          renderSequencerGrid();
          syncJsonBox();
        });
      });

      document.getElementById('pl_dly_on').addEventListener('change', (e) => {
        if (!selectedLock) return;
        const st = state.banks[state.activeBank][selectedLock.trackId][selectedLock.stepIdx];
        st.delaySendLock = e.target.checked ? state.mixer[selectedLock.trackId].delaySend : null;
        updatePLockBar();
        renderSequencerGrid();
        syncJsonBox();
      });

      document.getElementById('pl_reset').addEventListener('click', () => {
        if (!selectedLock) return;
        const st = state.banks[state.activeBank][selectedLock.trackId][selectedLock.stepIdx];
        state.banks[state.activeBank][selectedLock.trackId][selectedLock.stepIdx] = makeStep(st.active, 0.85, 100, 0, 0, null);
        updatePLockBar();
        renderSequencerGrid();
        syncJsonBox();
      });

      // === v5.11.0: COMPACT LFO MOD MATRIX WITH MINI-SVG ===
      function buildLfoSvgPath(shape, w = 68, h = 22) {
        const padX = 2, padY = 3;
        const iw = w - padX * 2, ih = h - padY * 2;
        const samples = 24;
        let d = '';
        for (let i = 0; i <= samples; i++) {
          const ph = i / samples;
          const val = getShapeValue(ph, shape);
          const x = (padX + ph * iw).toFixed(1);
          const y = (padY + (1 - (val + 1) * 0.5) * ih).toFixed(1);
          d += (i === 0 ? 'M' : 'L') + x + ',' + y + ' ';
        }
        return d.trim();
      }

      function updateAutoCountBadge() {
        const activeCount = AUTO_PARAMS.filter(p => state.automation?.[p.key]?.enabled).length;
        const el = document.getElementById('autoActiveCount');
        if (el) el.textContent = `${activeCount} / ${AUTO_PARAMS.length} active`;
      }

      function buildAutomationUI() {
        const wrap = document.getElementById('autoList');
        wrap.innerHTML = '';
        AUTO_PARAMS.forEach(p => {
          const cfg = state.automation[p.key] || { enabled: false, range: p.maxRange * 0.25, cycleBars: 8, shape: 'sine' };
          state.automation[p.key] = cfg;

          const row = document.createElement('div');
          const matchesGroup = (lfoFilterGroup === 'all') || (p.group === lfoFilterGroup);
          const matchesActive = !lfoOnlyActive || Boolean(cfg.enabled);
          row.className = 'auto-row'
            + (cfg.enabled ? ' is-active' : ' is-inactive')
            + ((!matchesGroup || !matchesActive) ? ' is-hidden' : '');
          row.dataset.autoKey = p.key;

          const toggleLbl = document.createElement('label');
          toggleLbl.className = 'auto-toggle';
          const chk = document.createElement('input');
          chk.type = 'checkbox';
          chk.checked = Boolean(cfg.enabled);
          chk.addEventListener('change', () => {
            cfg.enabled = chk.checked;
            row.classList.toggle('is-active', cfg.enabled);
            row.classList.toggle('is-inactive', !cfg.enabled);
            if (lfoOnlyActive && !cfg.enabled) row.classList.add('is-hidden');
            updateAutoCountBadge();
            updateAutoLiveBadges(getLiveTotalSteps());
            syncJsonBox();
          });
          const lblSpan = document.createElement('span');
          lblSpan.textContent = p.label;
          toggleLbl.appendChild(chk);
          toggleLbl.appendChild(lblSpan);
          row.appendChild(toggleLbl);

          const svgWrap = document.createElement('div');
          svgWrap.className = 'auto-svg-wrap';
          const svgPath = buildLfoSvgPath(cfg.shape);
          svgWrap.innerHTML = `<svg viewBox="0 0 68 22" preserveAspectRatio="none">
            <line x1="0" y1="11" x2="68" y2="11" stroke="#1e2631" stroke-width="1"/>
            <path class="lfo-wave-path" d="${svgPath}" fill="none" stroke="${cfg.enabled ? '#e09f3e' : '#5c6573'}" stroke-width="1.5"/>
            <line class="lfo-phase-line" x1="2" y1="0" x2="2" y2="22" stroke="#e09f3e" stroke-width="1" opacity="${cfg.enabled ? '0.85' : '0'}"/>
          </svg>`;
          row.appendChild(svgWrap);

          const inactiveHint = document.createElement('div');
          inactiveHint.className = 'auto-inactive-hint mono';
          inactiveHint.textContent = 'inactive · check to expand';
          row.appendChild(inactiveHint);

          const rangeWrap = document.createElement('div');
          rangeWrap.className = 'auto-col-range';
          const rSlider = document.createElement('input');
          rSlider.type = 'range'; rSlider.min = '0'; rSlider.max = String(p.maxRange); rSlider.step = String(p.step); rSlider.value = String(cfg.range);
          const rVal = document.createElement('span');
          rVal.className = 'auto-range-val mono';
          rVal.textContent = `±${Number(cfg.range).toFixed(p.step < 0.01 ? 3 : (p.step < 1 ? 2 : 0))}`;
          rSlider.addEventListener('input', () => {
            cfg.range = parseFloat(rSlider.value);
            rVal.textContent = `±${Number(cfg.range).toFixed(p.step < 0.01 ? 3 : (p.step < 1 ? 2 : 0))}`;
            syncJsonBox();
          });
          rangeWrap.appendChild(rSlider);
          rangeWrap.appendChild(rVal);
          row.appendChild(rangeWrap);

          const barsWrap = document.createElement('div');
          barsWrap.className = 'auto-col-bars';
          const barsIn = document.createElement('input');
          barsIn.type = 'number'; barsIn.min = '1'; barsIn.max = '64'; barsIn.value = String(cfg.cycleBars);
          barsIn.className = 'mono';
          barsIn.title = 'Cycle length (bars)';
          barsIn.addEventListener('change', () => {
            cfg.cycleBars = clamp(parseInt(barsIn.value, 10) || 4, 1, 64);
            barsIn.value = String(cfg.cycleBars);
            syncJsonBox();
          });
          barsWrap.appendChild(barsIn);
          row.appendChild(barsWrap);

          const shapeWrap = document.createElement('div');
          shapeWrap.className = 'auto-col-shape';
          const shapeSel = document.createElement('select');
          [['sine','Sine'],['triangle','Triangle'],['swell_end','Swell'],['step_ramp','Step']].forEach(([v, l]) => {
            const o = document.createElement('option'); o.value = v; o.textContent = l;
            if (cfg.shape === v) o.selected = true;
            shapeSel.appendChild(o);
          });
          shapeSel.addEventListener('change', () => {
            cfg.shape = shapeSel.value;
            const pathEl = row.querySelector('.lfo-wave-path');
            if (pathEl) pathEl.setAttribute('d', buildLfoSvgPath(cfg.shape));
            syncJsonBox();
          });
          shapeWrap.appendChild(shapeSel);
          row.appendChild(shapeWrap);

          const live = document.createElement('div');
          live.className = 'auto-live mono';
          live.id = `autoLive_${p.key}`;
          live.textContent = p.fmt(Number(state[p.key]));
          row.appendChild(live);

          wrap.appendChild(row);
        });
        updateAutoCountBadge();
        updateAutoLiveBadges(getLiveTotalSteps());
      }

      function updateAutoLiveBadges(totalSteps) {
        AUTO_PARAMS.forEach(p => {
          const el = document.getElementById(`autoLive_${p.key}`);
          if (el) el.textContent = p.fmt(getEffectiveParam(state, p.key, totalSteps));
          const row = document.querySelector(`.auto-row[data-auto-key="${p.key}"]`);
          if (row) {
            const cfg = state.automation[p.key];
            const pathEl = row.querySelector('.lfo-wave-path');
            const lineEl = row.querySelector('.lfo-phase-line');
            if (pathEl) pathEl.setAttribute('stroke', cfg && cfg.enabled ? '#e09f3e' : '#5c6573');
            if (lineEl) {
              if (cfg && cfg.enabled) {
                const cycleSteps = Math.max(16, (Number(cfg.cycleBars) || 4) * 16);
                const phase = (totalSteps % cycleSteps) / cycleSteps;
                const x = (2 + phase * 64).toFixed(1);
                lineEl.setAttribute('x1', x);
                lineEl.setAttribute('x2', x);
                lineEl.setAttribute('opacity', '0.9');
              } else {
                lineEl.setAttribute('opacity', '0');
              }
            }
          }
        });
      }

      document.querySelectorAll('.auto-filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          lfoFilterGroup = btn.dataset.lfoGroup || 'all';
          document.querySelectorAll('.auto-filter-btn').forEach(b => b.classList.toggle('active', b === btn));
          buildAutomationUI();
        });
      });

      document.getElementById('autoEnableAllBtn').addEventListener('click', () => {
        AUTO_PARAMS.forEach(p => { if (state.automation[p.key]) state.automation[p.key].enabled = true; });
        buildAutomationUI(); syncJsonBox();
      });

      document.getElementById('autoClearAllBtn').addEventListener('click', () => {
        AUTO_PARAMS.forEach(p => { if (state.automation[p.key]) state.automation[p.key].enabled = false; });
        buildAutomationUI(); syncJsonBox();
      });

      document.getElementById('autoSyncBarBtn').addEventListener('click', () => {
        AUTO_PARAMS.forEach(p => {
          const cfg = state.automation[p.key];
          if (cfg && cfg.enabled) cfg.cycleBars = 4;
        });
        buildAutomationUI(); syncJsonBox();
        showToast('Enabled LFOs synced to 4 bars');
      });

      document.getElementById('autoOnlyActiveBtn').addEventListener('click', (e) => {
        lfoOnlyActive = !lfoOnlyActive;
        e.currentTarget.classList.toggle('btn-active', lfoOnlyActive);
        e.currentTarget.setAttribute('aria-pressed', String(lfoOnlyActive));
        buildAutomationUI();
      });

      const BIND_SLIDERS = [
        { id: 'swing', fmt: v => `${Math.round(v)}%`, live: false },
        { id: 'subStepSemitone', fmt: v => fmtSigned(Math.round(v)), live: false },
        { id: 'chordAltSemitone', fmt: v => fmtSigned(Math.round(v)), live: false },
        { id: 'chordLastSemitone', fmt: v => fmtSigned(Math.round(v)), live: false },
        { id: 'chordCutoff', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'chordRes', fmt: v => Number(v).toFixed(1), live: false },
        { id: 'chordFiltEnvAmt', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'chordFiltAttack', fmt: v => `${Number(v).toFixed(3)} s`, live: false },
        { id: 'chordFiltDecay', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'chordAttack', fmt: v => `${Number(v).toFixed(3)} s`, live: false },
        { id: 'chordDecay', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'chordRelease', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'timbreAmount', fmt: v => Number(v).toFixed(2), live: false },
        { id: 'chordSpread', fmt: v => Number(v).toFixed(2), live: false },
        { id: 'chordSidechain', fmt: v => Number(v).toFixed(2), live: false },
        { id: 'chordReverbSend', fmt: v => Number(v).toFixed(2), live: false, mixerTrack: 'chord', mixerKey: 'reverbSend' },
        { id: 'chordDelaySend', fmt: v => Number(v).toFixed(2), live: false, mixerTrack: 'chord', mixerKey: 'delaySend' },
        { id: 'subCutoff', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'subRes', fmt: v => Number(v).toFixed(1), live: false },
        { id: 'subFiltEnvAmt', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'subDecay', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'subDrive', fmt: v => Number(v).toFixed(2), live: false },
        { id: 'subGlide', fmt: v => `${Number(v).toFixed(3)} s`, live: false },
        { id: 'subSidechain', fmt: v => Number(v).toFixed(2), live: false },
        { id: 'kickPitch', fmt: v => `${Number(v).toFixed(1)} Hz`, live: false },
        { id: 'kickDecay', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'kickDrive', fmt: v => Number(v).toFixed(2), live: false },
        { id: 'snareTone', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'snareFilter', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'snareDecay', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'snareDrive', fmt: v => Number(v).toFixed(2), live: false },
        { id: 'snareReverbSend', fmt: v => Number(v).toFixed(2), live: false, mixerTrack: 'snare', mixerKey: 'reverbSend' },
        { id: 'snareDelaySend', fmt: v => Number(v).toFixed(2), live: false, mixerTrack: 'snare', mixerKey: 'delaySend' },
        { id: 'hatTone', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'chDecay', fmt: v => `${Number(v).toFixed(3)} s`, live: false },
        { id: 'ohDecay', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'chDelaySend', fmt: v => Number(v).toFixed(2), live: true, mixerTrack: 'ch', mixerKey: 'delaySend' },
        { id: 'chReverbSend', fmt: v => Number(v).toFixed(2), live: true, mixerTrack: 'ch', mixerKey: 'reverbSend' },
        { id: 'ohDelaySend', fmt: v => Number(v).toFixed(2), live: true, mixerTrack: 'oh', mixerKey: 'delaySend' },
        { id: 'ohReverbSend', fmt: v => Number(v).toFixed(2), live: true, mixerTrack: 'oh', mixerKey: 'reverbSend' },
        { id: 'percPitch', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'percDecay', fmt: v => `${Number(v).toFixed(2)} s`, live: false },
        { id: 'percFilter', fmt: v => `${Math.round(v)} Hz`, live: false },
        { id: 'percDelaySend', fmt: v => Number(v).toFixed(2), live: true, mixerTrack: 'perc', mixerKey: 'delaySend' },
        { id: 'percReverbSend', fmt: v => Number(v).toFixed(2), live: true, mixerTrack: 'perc', mixerKey: 'reverbSend' },
        { id: 'delayTimeBeats', fmt: v => Number(v).toFixed(3), live: true },
        { id: 'delayFeedback', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'delayMix', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'delayLowpass', fmt: v => String(Math.round(v)), live: true },
        { id: 'delayHighpass', fmt: v => String(Math.round(v)), live: true },
        { id: 'reverbSize', fmt: v => `${Number(v).toFixed(2)} s`, live: true },
        { id: 'reverbDamp', fmt: v => `${Math.round(v)} Hz`, live: true },
        { id: 'reverbMix', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'noiseLevel', fmt: v => Number(v).toFixed(3), live: true },
        { id: 'noiseCrackle', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'noiseCutoff', fmt: v => `${Math.round(v)} Hz`, live: true },
        { id: 'noiseRes', fmt: v => Number(v).toFixed(1), live: true },
        { id: 'noiseDelaySend', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'noiseReverbSend', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'noiseSidechain', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'masterDrive', fmt: v => Number(v).toFixed(2), live: true },
        { id: 'masterVol', fmt: v => Number(v).toFixed(2), live: true }
      ];

      function syncMasterVolInputs(val) {
        const v = clamp(Number(val), 0, 1.5);
        state.masterVol = v;
        const t = document.getElementById('masterVolTop');
        const b = document.getElementById('masterVol');
        if (t) t.value = v;
        if (b) b.value = v;
        const vt = document.getElementById('v_masterVolTop');
        const vb = document.getElementById('v_masterVol');
        if (vt) vt.textContent = v.toFixed(2);
        if (vb) vb.textContent = v.toFixed(2);
        updateLiveAudioParams();
      }

      document.getElementById('masterVolTop').addEventListener('input', (e) => {
        syncMasterVolInputs(e.target.value);
        syncJsonBox();
      });

      const bpmReadoutEl = document.getElementById('v_bpm');
      const bpmDecBtn = document.getElementById('bpmDecBtn');
      const bpmIncBtn = document.getElementById('bpmIncBtn');

      function applyBpm(val) {
        const clamped = normalizeBpm(val, normalizeBpm(state.bpm, 122));
        state.bpm = clamped;
        if (bpmReadoutEl) bpmReadoutEl.textContent = String(clamped);
        updateLiveAudioParams();
        updateWavSummary();
        syncJsonBox();
      }

      function attachBpmStepper(btn, dir) {
        if (!btn) return;
        let holdTimer = null;
        let repeatTimer = null;
        let stepCount = 0;

        const stop = () => {
          clearTimeout(holdTimer);
          clearInterval(repeatTimer);
          holdTimer = null;
          repeatTimer = null;
          stepCount = 0;
        };

        const start = (e) => {
          e.preventDefault();
          applyBpm(state.bpm + dir);
          stepCount = 0;
          holdTimer = setTimeout(() => {
            repeatTimer = setInterval(() => {
              stepCount++;
              const delta = stepCount > 10 ? dir * 2 : dir;
              applyBpm(state.bpm + delta);
            }, 90);
          }, 320);
        };

        btn.addEventListener('pointerdown', start);
        ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btn.addEventListener(ev, stop));
      }

      attachBpmStepper(bpmDecBtn, -1);
      attachBpmStepper(bpmIncBtn, 1);

      function syncNoiseMuteUI() {
        const muted = Boolean(state.noiseMute);
        const qBtn = document.getElementById('noiseQuickMuteBtn');
        const cBtn = document.getElementById('noiseMuteBtn');
        qBtn.className = 'track-btn' + (muted ? ' mute-on' : '');
        cBtn.className = 'btn-sm' + (muted ? ' mute-on' : '');
        cBtn.textContent = muted ? 'Muted' : 'Mute';
      }

      function syncNoiseLevelInputs(val) {
        const v = clamp(Number(val), 0, 0.5);
        state.noiseLevel = v;
        document.getElementById('noiseLevel').value = v;
        document.getElementById('v_noiseLevel').textContent = v.toFixed(3);
        document.getElementById('noiseQuickLevel').value = v;
        document.getElementById('v_noiseQuickLevel').textContent = v.toFixed(2);
        updateLiveAudioParams();
        if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
          window.DubUiViz.updateFxMiniViz();
        }
      }

      document.getElementById('noiseQuickLevel').addEventListener('input', (e) => {
        syncNoiseLevelInputs(e.target.value);
        syncJsonBox();
      });

      document.getElementById('noiseQuickMuteBtn').addEventListener('click', () => {
        state.noiseMute = !state.noiseMute;
        syncNoiseMuteUI();
        updateLiveAudioParams();
        if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
          window.DubUiViz.updateFxMiniViz();
        }
        syncJsonBox();
      });

      document.getElementById('noiseMuteBtn').addEventListener('click', () => {
        state.noiseMute = !state.noiseMute;
        syncNoiseMuteUI();
        updateLiveAudioParams();
        if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
          window.DubUiViz.updateFxMiniViz();
        }
        syncJsonBox();
      });

      function syncSoundSliders() {
        state.bpm = normalizeBpm(state.bpm, 122);
        if (bpmReadoutEl) bpmReadoutEl.textContent = String(state.bpm);
        BIND_SLIDERS.forEach(b => {
          const el = document.getElementById(b.id);
          const vEl = document.getElementById(`v_${b.id}`);
          if (!el || !vEl) return;
          let val = state[b.id];
          if (b.mixerTrack && b.mixerKey) val = state.mixer[b.mixerTrack][b.mixerKey] ?? 0;
          el.value = val;
          vEl.textContent = b.fmt(val);
        });
        syncMasterVolInputs(state.masterVol ?? 0.78);
        syncNoiseLevelInputs(state.noiseLevel ?? 0.08);
        syncNoiseMuteUI();
        if (window.DubUiViz && typeof window.DubUiViz.updateSoundWaveforms === 'function') {
          window.DubUiViz.updateSoundWaveforms();
        }
        if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
          window.DubUiViz.updateFxMiniViz();
        }
      }

      BIND_SLIDERS.forEach(b => {
        const el = document.getElementById(b.id);
        if (!el) return;
        el.addEventListener('input', () => {
          const val = parseFloat(el.value);
          if (!hatSendTracks.includes(b.mixerTrack) && b.mixerTrack !== 'perc') state[b.id] = val;
          if (b.mixerTrack && b.mixerKey) state.mixer[b.mixerTrack][b.mixerKey] = val;
          if (b.id === 'masterVol') syncMasterVolInputs(val);
          else if (b.id === 'noiseLevel') syncNoiseLevelInputs(val);
          else document.getElementById(`v_${b.id}`).textContent = b.fmt(val);
          if (b.id === 'chordDelaySend' || b.id === 'snareDelaySend') renderSequencerGrid();
          if (hatSendTracks.includes(b.mixerTrack)) {
            saveHatSends();
            if (b.mixerKey === 'delaySend') {
              renderSequencerGrid();
              renderPerfTab();
            }
          }
          if (b.mixerTrack === 'perc' && b.mixerKey === 'delaySend') {
            renderSequencerGrid();
            renderPerfTab();
          }
          if (b.live) updateLiveAudioParams();
          if (b.id === 'bpm') updateWavSummary();
          if (window.DubUiViz && typeof window.DubUiViz.updateSoundWaveforms === 'function') {
            window.DubUiViz.updateSoundWaveforms();
          }
          if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
            window.DubUiViz.updateFxMiniViz();
          }
          syncJsonBox();
        });
      });

      ['rootMidi', 'scale', 'subLastSkipEvery', 'synthEngine', 'chordVoicing', 'chordFilterType', 'subEngine', 'kickEngine', 'snareEngine', 'percEngine', 'delayMode', 'delayChar', 'reverbChar', 'noiseType', 'noiseFilterType'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('change', () => {
          const val = (id === 'rootMidi' || id === 'subLastSkipEvery') ? parseInt(el.value, 10) : el.value;
          state[id] = val;
          if (id === 'subEngine') state.subWave = val;
          updateLiveAudioParams();
          updateWavSummary();
          if (window.DubUiViz && typeof window.DubUiViz.updateSoundWaveforms === 'function') {
            window.DubUiViz.updateSoundWaveforms();
          }
          if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
            window.DubUiViz.updateFxMiniViz();
          }
          syncJsonBox();
        });
      });

      ['chordAltQuiet', 'chordAltDecay'].forEach(id => {
        document.getElementById(id).addEventListener('change', (e) => {
          state[id] = e.target.checked;
          syncJsonBox();
        });
      });

      document.querySelectorAll('.dly-quick').forEach(btn => {
        btn.addEventListener('click', () => {
          const beats = parseFloat(btn.dataset.beats);
          state.delayTimeBeats = beats;
          document.getElementById('delayTimeBeats').value = beats;
          document.getElementById('v_delayTimeBeats').textContent = beats.toFixed(3);
          updateLiveAudioParams();
          if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
            window.DubUiViz.updateFxMiniViz();
          }
          syncJsonBox();
        });
      });

      document.getElementById('len16Btn').addEventListener('click', () => {
        state.loopLength = 16; currentPage = 0; syncLengthUI(); renderSequencerGrid(); syncJsonBox();
      });
      document.getElementById('len32Btn').addEventListener('click', () => {
        state.loopLength = 32; syncLengthUI(); renderSequencerGrid(); syncJsonBox();
      });
      document.getElementById('pageABtn').addEventListener('click', () => { currentPage = 0; syncLengthUI(); renderSequencerGrid(); });
      document.getElementById('pageBBtn').addEventListener('click', () => { currentPage = 1; syncLengthUI(); renderSequencerGrid(); });

      function syncLengthUI() {
        const is32 = state.loopLength === 32;
        document.getElementById('len16Btn').classList.toggle('btn-active', !is32);
        document.getElementById('len32Btn').classList.toggle('btn-active', is32);
        document.getElementById('pageBtns').style.display = is32 ? 'flex' : 'none';
        document.getElementById('pageABtn').classList.toggle('btn-active', currentPage === 0);
        document.getElementById('pageBBtn').classList.toggle('btn-active', currentPage === 1);
      }

      document.getElementById('copyPatBtn').addEventListener('click', () => {
        clipboardPattern = cloneBank(state.banks[state.activeBank]);
        showToast(`Copied pattern ${state.activeBank}`);
      });
      document.getElementById('pastePatBtn').addEventListener('click', () => {
        if (!clipboardPattern) { showToast('Clipboard is empty', true); return; }
        if (kitKeep.seq) { showToast('SEQ is kept — unlock it to paste', true); return; }
        state.banks[state.activeBank] = cloneBank(clipboardPattern);
        renderSequencerGrid(); syncJsonBox(); showToast(`Pasted into ${state.activeBank}`);
      });

      document.getElementById('tuneKickBtn').addEventListener('click', () => {
        const hz = clamp(midiToFreq(state.rootMidi), 35, 65);
        state.kickPitch = Number(hz.toFixed(1));
        syncSoundSliders(); syncJsonBox();
        showToast(`Kick tuned to ${state.kickPitch} Hz (${midiToName(state.rootMidi)})`);
      });

      document.getElementById('testKickBtn').addEventListener('click', () => {
        initLiveAudio(); const ctx = getAudioContext(); synthKick(ctx, getLiveNodes(), state, ctx.currentTime + 0.01, { vel: 1, diagSrc: dspDiagEnabled ? 'test' : undefined, diagStep: null, diagSwingMs: 0 });
      });
      document.getElementById('testSubBtn').addEventListener('click', () => {
        initLiveAudio(); const ctx = getAudioContext(); synthSub(ctx, getLiveNodes(), state, ctx.currentTime + 0.01, state.rootMidi, null, getLiveTotalSteps(), { vel: 1 });
      });
      document.getElementById('testChordBtn').addEventListener('click', () => {
        initLiveAudio(); const ctx = getAudioContext(); synthChord(ctx, getLiveNodes(), state, ctx.currentTime + 0.01, state.rootMidi, getLiveTotalSteps(), { vel: 1 });
      });
      document.getElementById('testSnareBtn').addEventListener('click', () => {
        initLiveAudio(); const ctx = getAudioContext(); synthSnare(ctx, getLiveNodes(), state, ctx.currentTime + 0.01, getLiveTotalSteps(), { vel: 1 });
      });
      document.getElementById('testChBtn').addEventListener('click', () => {
        initLiveAudio(); const ctx = getAudioContext(); synthHat(ctx, getLiveNodes(), state, 'ch', ctx.currentTime + 0.01, { vel: 1 });
      });
      document.getElementById('testOhBtn').addEventListener('click', () => {
        initLiveAudio(); const ctx = getAudioContext(); synthHat(ctx, getLiveNodes(), state, 'oh', ctx.currentTime + 0.01, { vel: 1 });
      });
      document.getElementById('testPercBtn').addEventListener('click', () => {
        initLiveAudio(); const ctx = getAudioContext(); synthPerc(ctx, getLiveNodes(), state, ctx.currentTime + 0.01, { vel: 1 });
      });
      document.getElementById('testNoiseBtn').addEventListener('click', (e) => {
        initLiveAudio();
        const next = setNoisePreviewing(!isNoisePreviewing());
        e.target.textContent = next ? '■ Stop Preview' : '▶ Preview';
      });

      const MOBILE_BREAKPOINT = 820;

      function switchTab(target) {
        if (target === 'perf' && window.innerWidth > MOBILE_BREAKPOINT) {
          target = 'seq';
        }
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === target));
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `tab-${target}`));
        const enterMobileLive = (target === 'perf' && window.innerWidth <= MOBILE_BREAKPOINT);
        document.body.classList.toggle('mobile-live', enterMobileLive);
        document.body.classList.remove('perf-focus');
        if (target === 'sounds') {
          requestAnimationFrame(() => {
            if (window.DubUiViz && typeof window.DubUiViz.updateSoundWaveforms === 'function') {
              window.DubUiViz.updateSoundWaveforms();
            }
          });
        }
        if (target === 'fx') {
          requestAnimationFrame(() => {
            if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
              window.DubUiViz.updateFxMiniViz();
            }
          });
        }
        if (target === 'perf') {
          renderPerfTab();
        }
        if (target === 'json') {
          syncJsonBox();
        }
      }

      function enforceDesktopTabFallback() {
        const perfActive = document.getElementById('tab-perf')?.classList.contains('active');
        if (window.innerWidth > MOBILE_BREAKPOINT && (perfActive || document.body.classList.contains('mobile-live') || document.body.classList.contains('perf-focus'))) {
          switchTab('seq');
        }
      }

      document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
      });

      const mobileLiveExitBtn = document.getElementById('mobileLiveExitBtn');
      if (mobileLiveExitBtn) {
        mobileLiveExitBtn.addEventListener('click', () => switchTab('seq'));
      }

      let resizeRaf = null;
      window.addEventListener('resize', () => {
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          enforceDesktopTabFallback();
          if (window.DubUiViz && typeof window.DubUiViz.updateSoundWaveforms === 'function') {
            window.DubUiViz.updateSoundWaveforms();
          }
          if (window.DubUiViz && typeof window.DubUiViz.updateFxMiniViz === 'function') {
            window.DubUiViz.updateFxMiniViz();
          }
          resizeRaf = null;
        });
      });

      document.getElementById('playBtn').addEventListener('click', togglePlay);
      function runPanic() {
        try {
          panic();
          if (window.DubUiViz) window.DubUiViz.clearPercPreview();
          document.getElementById('testNoiseBtn').textContent = '▶ Preview';
        } catch (err) {
          console.error('PANIC failed:', err);
          showToast(`PANIC failed: ${err.message}`, true);
        }
      }
      document.getElementById('panicBtn').addEventListener('click', runPanic);
      document.getElementById('presetSelect').addEventListener('change', (e) => {
        const key = e.target.value;
        if (!PRESETS[key]) return;
        state = applyKitKeep(deepClone(PRESETS[key]));
        saveHatSends();
        currentPage = 0;
        selectedLock = null;
        resetLiveSubMidi();
        syncAllUI();
        if (kitKeep.seq || kitKeep.sounds || kitKeep.fx) flashKitKeep();
        showToast(`Loaded preset: ${key}`);
      });

      function syncAllUI() {
        document.getElementById('rootMidi').value = String(state.rootMidi);
        document.getElementById('scale').value = state.scale;
        document.getElementById('subLastSkipEvery').value = String(state.subLastSkipEvery);
        document.getElementById('chordAltQuiet').checked = Boolean(state.chordAltQuiet);
        document.getElementById('chordAltDecay').checked = Boolean(state.chordAltDecay);
        document.getElementById('synthEngine').value = state.synthEngine;
        document.getElementById('chordVoicing').value = state.chordVoicing;
        document.getElementById('chordFilterType').value = state.chordFilterType;
        document.getElementById('subEngine').value = state.subEngine;
        document.getElementById('kickEngine').value = state.kickEngine;
        document.getElementById('snareEngine').value = state.snareEngine;
        document.getElementById('percEngine').value = state.percEngine ?? 'rimshot';
        document.getElementById('delayMode').value = state.delayMode;
        document.getElementById('delayChar').value = state.delayChar || 'tape_dub';
        document.getElementById('reverbChar').value = normalizeReverbChar(state.reverbChar);
        document.getElementById('noiseType').value = state.noiseType || 'pink';
        document.getElementById('noiseFilterType').value = state.noiseFilterType || 'bandpass';
        const pname = state.presetName || 'Kit_01_Chord_Dub';
        const pni = document.getElementById('presetNameInput');
        if (pni) pni.value = pname;
        const efn = document.getElementById('exportFileName');
        if (efn) efn.value = pname.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');

        syncSoundSliders();
        syncLengthUI();
        buildBanks();
        renderChainUI();
        renderSequencerGrid();
        renderPerfTab();
        updatePLockBar();
        buildAutomationUI();
        updateWavSummary();
        updateLiveAudioParams();
        syncJsonBox();
      }

      document.getElementById('exportFileName').addEventListener('input', () => {
        updateWavSummary();
      });

      document.getElementById('presetNameInput').addEventListener('input', (e) => {
        state.presetName = e.target.value.trim() || 'Dub_Preset';
        syncJsonBox();
      });

      function buildGroupedJson() {
        return {
          presetName: state.presetName || 'Dub_Preset',
          transport: {
            bpm: state.bpm,
            swing: state.swing,
            rootMidi: state.rootMidi,
            scale: state.scale,
            loopLength: state.loopLength
          },
          chord: {
            engine: state.synthEngine,
            voicing: state.chordVoicing,
            filterType: state.chordFilterType,
            cutoff: state.chordCutoff,
            res: state.chordRes,
            filtEnvAmt: state.chordFiltEnvAmt,
            filtAttack: state.chordFiltAttack,
            filtDecay: state.chordFiltDecay,
            attack: state.chordAttack,
            decay: state.chordDecay,
            release: state.chordRelease,
            timbreAmount: state.timbreAmount,
            spread: state.chordSpread,
            sidechain: state.chordSidechain,
            reverbSend: state.chordReverbSend,
            delaySend: state.chordDelaySend
          },
          sub: {
            engine: state.subEngine,
            cutoff: state.subCutoff,
            res: state.subRes,
            filtEnvAmt: state.subFiltEnvAmt,
            decay: state.subDecay,
            drive: state.subDrive,
            glide: state.subGlide,
            sidechain: state.subSidechain
          },
          kick: {
            engine: state.kickEngine,
            pitch: state.kickPitch,
            decay: state.kickDecay,
            drive: state.kickDrive
          },
          snare: {
            engine: state.snareEngine,
            tone: state.snareTone,
            filter: state.snareFilter,
            decay: state.snareDecay,
            drive: state.snareDrive,
            reverbSend: state.snareReverbSend,
            delaySend: state.snareDelaySend
          },
          hats: {
            tone: state.hatTone,
            chDecay: state.chDecay,
            ohDecay: state.ohDecay,
            chDelaySend: state.mixer.ch.delaySend ?? 0,
            chReverbSend: state.mixer.ch.reverbSend ?? 0,
            ohDelaySend: state.mixer.oh.delaySend ?? 0,
            ohReverbSend: state.mixer.oh.reverbSend ?? 0
          },
          perc: {
            engine: state.percEngine, pitch: state.percPitch, decay: state.percDecay,
            filter: state.percFilter, delaySend: state.mixer.perc.delaySend ?? 0,
            reverbSend: state.mixer.perc.reverbSend ?? 0
          },
          fx: {
            delayMode: state.delayMode,
            delayChar: state.delayChar,
            delayTimeBeats: state.delayTimeBeats,
            delayFeedback: state.delayFeedback,
            delayMix: state.delayMix,
            delayLowpass: state.delayLowpass,
            delayHighpass: state.delayHighpass,
            reverbChar: normalizeReverbChar(state.reverbChar),
            reverbSize: state.reverbSize,
            reverbDamp: state.reverbDamp,
            reverbMix: state.reverbMix
          },
          noise: {
            level: state.noiseLevel,
            mute: state.noiseMute,
            type: state.noiseType,
            filterType: state.noiseFilterType,
            cutoff: state.noiseCutoff,
            res: state.noiseRes,
            crackle: state.noiseCrackle,
            delaySend: state.noiseDelaySend,
            reverbSend: state.noiseReverbSend,
            sidechain: state.noiseSidechain
          },
          master: {
            drive: state.masterDrive,
            vol: state.masterVol
          },
          turnarounds: {
            subStepSemitone: state.subStepSemitone,
            subLastSkipEvery: state.subLastSkipEvery,
            chordAltSemitone: state.chordAltSemitone,
            chordLastSemitone: state.chordLastSemitone,
            chordAltQuiet: state.chordAltQuiet,
            chordAltDecay: state.chordAltDecay
          },
          automation: state.automation
        };
      }

      function applyGroupedJson(obj) {
        if (obj.presetName) state.presetName = String(obj.presetName);
        if (obj.transport) {
          const { bpm, ...transportRest } = obj.transport;
          Object.assign(state, transportRest);
          if (bpm !== undefined) state.bpm = normalizeBpm(bpm, normalizeBpm(state.bpm, 122));
        }
        if (obj.chord) {
          const c = obj.chord;
          if (c.engine !== undefined) state.synthEngine = c.engine;
          if (c.voicing !== undefined) state.chordVoicing = c.voicing;
          if (c.filterType !== undefined) state.chordFilterType = c.filterType;
          if (c.cutoff !== undefined) state.chordCutoff = Number(c.cutoff);
          if (c.res !== undefined) state.chordRes = Number(c.res);
          if (c.filtEnvAmt !== undefined) state.chordFiltEnvAmt = Number(c.filtEnvAmt);
          if (c.filtAttack !== undefined) state.chordFiltAttack = Number(c.filtAttack);
          if (c.filtDecay !== undefined) state.chordFiltDecay = Number(c.filtDecay);
          if (c.attack !== undefined) state.chordAttack = Number(c.attack);
          if (c.decay !== undefined) state.chordDecay = Number(c.decay);
          if (c.release !== undefined) state.chordRelease = Number(c.release);
          if (c.timbreAmount !== undefined) state.timbreAmount = Number(c.timbreAmount);
          if (c.spread !== undefined) state.chordSpread = Number(c.spread);
          if (c.sidechain !== undefined) state.chordSidechain = Number(c.sidechain);
          if (c.reverbSend !== undefined) { state.chordReverbSend = Number(c.reverbSend); state.mixer.chord.reverbSend = Number(c.reverbSend); }
          if (c.delaySend !== undefined) { state.chordDelaySend = Number(c.delaySend); state.mixer.chord.delaySend = Number(c.delaySend); }
        }
        if (obj.sub) {
          const s = obj.sub;
          if (s.engine !== undefined) { state.subEngine = s.engine; state.subWave = s.engine; }
          if (s.cutoff !== undefined) state.subCutoff = Number(s.cutoff);
          if (s.res !== undefined) state.subRes = Number(s.res);
          if (s.filtEnvAmt !== undefined) state.subFiltEnvAmt = Number(s.filtEnvAmt);
          if (s.decay !== undefined) state.subDecay = Number(s.decay);
          if (s.drive !== undefined) state.subDrive = Number(s.drive);
          if (s.glide !== undefined) state.subGlide = Number(s.glide);
          if (s.sidechain !== undefined) state.subSidechain = Number(s.sidechain);
        }
        if (obj.kick) {
          const k = obj.kick;
          if (k.engine !== undefined) state.kickEngine = k.engine;
          if (k.pitch !== undefined) state.kickPitch = Number(k.pitch);
          if (k.decay !== undefined) state.kickDecay = Number(k.decay);
          if (k.drive !== undefined) state.kickDrive = Number(k.drive);
        }
        if (obj.snare) {
          const sn = obj.snare;
          if (sn.engine !== undefined) state.snareEngine = sn.engine;
          if (sn.tone !== undefined) state.snareTone = Number(sn.tone);
          if (sn.filter !== undefined) state.snareFilter = Number(sn.filter);
          if (sn.decay !== undefined) state.snareDecay = Number(sn.decay);
          if (sn.drive !== undefined) state.snareDrive = Number(sn.drive);
          if (sn.reverbSend !== undefined) { state.snareReverbSend = Number(sn.reverbSend); state.mixer.snare.reverbSend = Number(sn.reverbSend); }
          if (sn.delaySend !== undefined) { state.snareDelaySend = Number(sn.delaySend); state.mixer.snare.delaySend = Number(sn.delaySend); }
        }
        if (obj.hats) {
          const h = obj.hats;
          if (h.tone !== undefined) state.hatTone = Number(h.tone);
          if (h.chDecay !== undefined) state.chDecay = Number(h.chDecay);
          if (h.ohDecay !== undefined) state.ohDecay = Number(h.ohDecay);
          hatSendTracks.forEach(track => hatSendKeys.forEach(key => {
            const field = track + key[0].toUpperCase() + key.slice(1);
            state.mixer[track][key] = clamp(Number(h[field] ?? 0), 0, 1);
          }));
        }
        if (obj.perc) {
          const perc = obj.perc;
          if (perc.engine !== undefined) state.percEngine = perc.engine;
          if (perc.pitch !== undefined) state.percPitch = Number(perc.pitch);
          if (perc.decay !== undefined) state.percDecay = Number(perc.decay);
          if (perc.filter !== undefined) state.percFilter = Number(perc.filter);
          state.mixer.perc.delaySend = Number(perc.delaySend ?? 0);
          state.mixer.perc.reverbSend = Number(perc.reverbSend ?? 0);
        }
        if (obj.fx) {
          Object.assign(state, obj.fx);
          state.reverbChar = normalizeReverbChar(state.reverbChar ?? obj.fx.reverbChar);
        }
        if (obj.noise) {
          const n = obj.noise;
          if (n.level !== undefined) state.noiseLevel = Number(n.level);
          if (n.mute !== undefined) state.noiseMute = Boolean(n.mute);
          if (n.type !== undefined) state.noiseType = n.type;
          if (n.filterType !== undefined) state.noiseFilterType = n.filterType;
          if (n.cutoff !== undefined) state.noiseCutoff = Number(n.cutoff);
          if (n.res !== undefined) state.noiseRes = Number(n.res);
          if (n.crackle !== undefined) state.noiseCrackle = Number(n.crackle);
          if (n.delaySend !== undefined) state.noiseDelaySend = Number(n.delaySend);
          if (n.reverbSend !== undefined) state.noiseReverbSend = Number(n.reverbSend);
          if (n.sidechain !== undefined) state.noiseSidechain = Number(n.sidechain);
        }
        if (obj.master) {
          if (obj.master.drive !== undefined) state.masterDrive = Number(obj.master.drive);
          if (obj.master.vol !== undefined) state.masterVol = Number(obj.master.vol);
        }
        if (obj.turnarounds) Object.assign(state, obj.turnarounds);
        if (obj.automation) state.automation = { ...defaultAutomation(), ...obj.automation };
      }

      function syncJsonBox() {
        savePercState();
        document.getElementById('jsonArea').value = formatExportJson(buildExportJson());
      }

      function isEmptyBank(bank) {
        if (!bank || typeof bank !== 'object') return true;
        return TRACK_META.every(track => {
          const steps = bank[track.id];
          if (!Array.isArray(steps)) return true;
          return steps.every(step => (
            !step.active &&
            (step.vel === undefined || step.vel === 0.85) &&
            (step.chance === undefined || step.chance === 100) &&
            (step.transpose === undefined || step.transpose === 0) &&
            (step.filterOffset === undefined || step.filterOffset === 0) &&
            (step.delaySendLock === undefined || step.delaySendLock === null)
          ));
        });
      }

      function buildExportJson() {
        const exported = deepClone(state);
        const mixer = exported.mixer;
        delete exported.mixer;
        if (exported.banks) {
          const banks = exported.banks;
          delete exported.banks;
          ['B', 'C', 'D'].forEach(bankId => {
            if (isEmptyBank(banks[bankId])) delete banks[bankId];
          });
          return { ...exported, ...(mixer ? { mixer } : {}), banks };
        }
        return mixer ? { ...exported, mixer } : exported;
      }

      function formatExportJson(value, indent = 0) {
        const pad = ' '.repeat(indent);
        const childPad = ' '.repeat(indent + 2);

        if (Array.isArray(value)) {
          if (!value.length) return '[]';
          if (value.every(item => item === null || ['string', 'number', 'boolean'].includes(typeof item))) {
            return `[${value.map(item => JSON.stringify(item)).join(', ')}]`;
          }
          if (value.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
            const compactItems = value.map(item => JSON.stringify(item));
            if (compactItems.every(item => item.length <= 120)) {
              return '[\n' + compactItems.map(item => childPad + item).join(',\n') + '\n' + pad + ']';
            }
          }
          return '[\n' + value.map(item => childPad + formatExportJson(item, indent + 2)).join(',\n') + '\n' + pad + ']';
        }

        if (value && typeof value === 'object') {
          const entries = Object.entries(value);
          if (!entries.length) return '{}';
          return '{\n' + entries.map(([key, item]) => {
            return childPad + JSON.stringify(key) + ': ' + formatExportJson(item, indent + 2);
          }).join(',\n') + '\n' + pad + '}';
        }

        return JSON.stringify(value);
      }

      function mergeBanksWithFallback(importedBanks) {
        const result = {
          A: cloneBank({}),
          B: cloneBank({}),
          C: cloneBank({}),
          D: cloneBank({})
        };
        if (!importedBanks || typeof importedBanks !== 'object') return result;

        BANK_ORDER.forEach(bankId => {
          const importedBank = importedBanks[bankId];
          if (!importedBank || typeof importedBank !== 'object') return;

          TRACK_META.forEach(track => {
            const importedSteps = importedBank[track.id];
            if (Array.isArray(importedSteps)) {
              result[bankId][track.id] = buildStepsFromArray(importedSteps);
            }
          });
        });
        return result;
      }

      document.getElementById('includeSeqInJson').addEventListener('change', syncJsonBox);

      document.getElementById('toggleJsonExpandBtn').addEventListener('click', (e) => {
        const box = document.getElementById('jsonArea');
        const expanded = box.classList.toggle('expanded');
        e.target.textContent = expanded ? 'Collapse' : 'Expand';
      });

      document.getElementById('jsonArea').addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          document.getElementById('applyJsonBtn').click();
        }
      });

      document.getElementById('copyJsonBtn').addEventListener('click', () => {
        const json = formatExportJson(buildExportJson());
        navigator.clipboard.writeText(json)
          .then(() => showToast('JSON copied to clipboard'))
          .catch(() => showToast('Copy failed', true));
      });

      document.getElementById('applyJsonBtn').addEventListener('click', () => {
        try {
          const parsed = JSON.parse(document.getElementById('jsonArea').value);
          if (parsed && (parsed.chord || parsed.sub || parsed.fx || parsed.noise || parsed.hats || parsed.perc) && !parsed.banks) {
            const before = deepClone(state);
            applyGroupedJson(parsed);
            state = applyKitKeep(deepClone(state), before);
          } else {
            const nextState = Object.assign(deepClone(PRESETS.Kit_01_Chord_Dub), parsed);
            if (!nextState.mixer) nextState.mixer = deepClone(PRESETS.Kit_01_Chord_Dub.mixer);
            nextState.mixer.perc = {
              ...PRESETS.Kit_01_Chord_Dub.mixer.perc,
              ...parsed.mixer?.perc
            };
            hatSendTracks.forEach(track => {
              nextState.mixer[track] = {
                ...PRESETS.Kit_01_Chord_Dub.mixer[track],
                ...parsed.mixer?.[track],
                delaySend: parsed.mixer?.[track]?.delaySend ?? 0,
                reverbSend: parsed.mixer?.[track]?.reverbSend ?? 0
              };
            });
            nextState.automation = { ...defaultAutomation(), ...(parsed.automation || {}) };
            nextState.banks = mergeBanksWithFallback(parsed.banks);
            nextState.reverbChar = normalizeReverbChar(nextState.reverbChar);
            state = applyKitKeep(nextState);
            state.bpm = normalizeBpm(state.bpm, 122);
          }
          selectedLock = null;
          saveHatSends();
          syncAllUI();
          if (kitKeep.seq || kitKeep.sounds || kitKeep.fx) flashKitKeep();
          showToast('JSON preset applied');
        } catch (err) {
          showToast(`JSON Error: ${err.message}`, true);
        }
      });

      document.getElementById('downloadJsonBtn').addEventListener('click', () => {
        const blob = new Blob([formatExportJson(buildExportJson())], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(state.presetName || 'dub_preset').replace(/\s+/g, '_')}.json`;
        a.click();
        URL.revokeObjectURL(url);
      });

      document.getElementById('loadJsonBtn').addEventListener('click', () => {
        document.getElementById('jsonFileInput').click();
      });

      document.getElementById('jsonFileInput').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          document.getElementById('jsonArea').value = String(reader.result);
          document.getElementById('applyJsonBtn').click();
        };
        reader.readAsText(file);
        e.target.value = '';
      });

      // === WAV EXPORT (STEREO 16-BIT PCM) ===
      function updateWavSummary() {
        const sr = parseInt(document.getElementById('wavSampleRate').value, 10) || 48000;
        const sec = ((60 / state.bpm) * 4 * wavBars).toFixed(1);
        document.getElementById('wavSummary').textContent = `${wavBars} bars ≈ ${sec} s @ ${(sr / 1000).toFixed(1)} kHz`;
        const rootName = midiToName(state.rootMidi);
        const useChain = Boolean(document.getElementById('wavUseChain')?.checked);
        const modeTxt = useChain ? `Chain: ${(state.chainSlots || ['A','A','B','D']).join('-')}` : `Bank: ${state.activeBank}`;
        document.getElementById('flCheatSheet').innerHTML =
          `<span><strong>FL Studio:</strong></span><span>BPM: <strong>${state.bpm}</strong></span><span>Key: <strong>${rootName} ${state.scale}</strong></span><span>Length: <strong>${wavBars} bars</strong></span><span>${modeTxt}</span>`;
      }

      document.getElementById('wavUseChain').addEventListener('change', updateWavSummary);

      document.querySelectorAll('.wav-bars-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          wavBars = parseInt(btn.dataset.bars, 10);
          document.querySelectorAll('.wav-bars-btn').forEach(b => b.classList.toggle('btn-active', b === btn));
          updateWavSummary();
        });
      });

      document.getElementById('wavSampleRate').addEventListener('change', updateWavSummary);

      function buildStemButtons() {
        const wrap = document.getElementById('stemButtons');
        wrap.innerHTML = '';
        STEMS.forEach(s => {
          const card = document.createElement('div');
          card.className = 'stem-card';
          card.innerHTML = `<div><div class="title">${s.title}</div><div class="desc mono">${s.file} · ${s.desc}</div></div>`;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn-sm';
          btn.textContent = '⬇ WAV';
          btn.addEventListener('click', () => exportSingleStem(s));
          card.appendChild(btn);
          wrap.appendChild(card);
        });
      }

      async function exportSingleStem(stem) {
        const sr = parseInt(document.getElementById('wavSampleRate').value, 10) || 48000;
        const tailMode = document.querySelector('input[name="tailMode"]:checked').value;
        const useChain = Boolean(document.getElementById('wavUseChain')?.checked);
        const prefix = (document.getElementById('exportFileName')?.value || '').trim();
        try {
          await audioExportSingleStem(stem, { bars: wavBars, sampleRate: sr, tailMode, useChain, prefix });
        } catch (_) {}
      }

      document.getElementById('exportAllBtn').addEventListener('click', async () => {
        const statusEl = document.getElementById('wavStatus');
        const progEl = document.getElementById('wavProgress');
        const sr = parseInt(document.getElementById('wavSampleRate').value, 10) || 48000;
        const tailMode = document.querySelector('input[name="tailMode"]:checked').value;
        const useChain = Boolean(document.getElementById('wavUseChain')?.checked);
        const prefixRaw = (document.getElementById('exportFileName')?.value || '').trim();
        const prefix = prefixRaw ? `${prefixRaw.replace(/[^a-zA-Z0-9_-]+/g, '_')}_` : '';

        for (let i = 0; i < STEMS.length; i++) {
          const s = STEMS[i];
          statusEl.textContent = `Rendering ${i + 1}/${STEMS.length}: ${s.title}`;
          progEl.style.width = `${Math.round(((i) / STEMS.length) * 100)}%`;
          try {
            const buf = await renderStemOffline(s.id, wavBars, sr, tailMode, useChain);
            const blob = audioBufferToWav(buf);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = `${prefix}${s.file}`; a.click();
            URL.revokeObjectURL(url);
            await new Promise(r => setTimeout(r, 220));
          } catch (err) {
            showToast(`Error on ${s.file}: ${err.message}`, true);
          }
        }
        progEl.style.width = '100%';
        statusEl.textContent = `All ${STEMS.length} stems downloaded!`;
        showToast('Finished downloading all stems');
        setTimeout(() => { progEl.style.width = '0%'; }, 1800);
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !e.repeat &&
            !document.activeElement?.isContentEditable &&
            !document.activeElement?.matches('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])') &&
            !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) {
          e.preventDefault();
          runPanic();
          return;
        }
        if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
          e.preventDefault();
          togglePlay();
        }
      });

      // === v5.7: MOBILE HEADER TOGGLE & 2x3 PERFORMANCE TAB ===
      const mobileMoreBtn = document.getElementById('mobileMoreBtn');
      if (mobileMoreBtn) {
        mobileMoreBtn.addEventListener('click', () => {
          const bar = document.querySelector('.transport-bar');
          const expanded = bar.classList.toggle('mobile-expanded');
          mobileMoreBtn.setAttribute('aria-expanded', String(expanded));
          mobileMoreBtn.textContent = expanded ? 'Less' : 'More';
        });
      }

      let perfSliderMode = {};
      function renderPerfTab() {
        const bankWrap = document.getElementById('perfBankBtns');
        if (bankWrap) {
          bankWrap.innerHTML = '';
          ['A', 'B', 'C', 'D'].forEach(b => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn-sm' + (state.activeBank === b ? ' btn-active' : '');
            btn.textContent = b;
            const locked = Boolean(state.chainEnabled);
            btn.disabled = locked;
            btn.classList.toggle('chain-locked', locked);
            if (locked) btn.title = 'Chain is ON — turn Chain OFF to select pattern manually';
            btn.addEventListener('click', () => {
              if (state.chainEnabled) return;
              state.activeBank = b;
              buildBanks();
              renderSequencerGrid();
              renderPerfTab();
              syncJsonBox();
            });
            bankWrap.appendChild(btn);
          });
        }

        const pDly = document.getElementById('p_delayMix');
        const pFb = document.getElementById('p_delayFeedback');
        const pCut = document.getElementById('p_chordCutoff');
        if (pDly) { pDly.value = state.delayMix; document.getElementById('pv_delayMix').textContent = Number(state.delayMix).toFixed(2); }
        if (pFb) { pFb.value = state.delayFeedback; document.getElementById('pv_delayFeedback').textContent = Number(state.delayFeedback).toFixed(2); }
        if (pCut) { pCut.value = state.chordCutoff; document.getElementById('pv_chordCutoff').textContent = `${Math.round(state.chordCutoff)} Hz`; }

        const grid = document.getElementById('perfTrackGrid');
        if (!grid) return;
        grid.innerHTML = '';

        TRACK_META.forEach(t => {
          const mix = state.mixer[t.id];
          const mode = perfSliderMode[t.id] || 'vol';
          const card = document.createElement('div');
          card.className = 'perf-track-card';

          const head = document.createElement('div');
          head.className = 'perf-track-head';
          const name = document.createElement('div');
          name.className = 'track-name';
          name.innerHTML = `<span class="dot" style="background:var(${t.colorVar});color:var(${t.colorVar});"></span><span>${t.name}</span>`;
          head.appendChild(name);

          const sw = document.createElement('div');
          sw.className = 'perf-mode-switch';
          ['vol', 'dly'].forEach(m => {
            const mb = document.createElement('button');
            mb.type = 'button';
            mb.className = 'perf-mode-btn' + (mode === m ? ' active' : '');
            mb.textContent = m.toUpperCase();
            mb.addEventListener('click', () => {
              perfSliderMode[t.id] = m;
              renderPerfTab();
            });
            sw.appendChild(mb);
          });
          head.appendChild(sw);
          card.appendChild(head);

          const msRow = document.createElement('div');
          msRow.className = 'perf-ms-row';
          const mBtn = document.createElement('button');
          mBtn.type = 'button';
          mBtn.className = mix.mute ? 'mute-on' : '';
          mBtn.textContent = 'M';
          mBtn.addEventListener('click', () => {
            mix.mute = !mix.mute;
            renderSequencerGrid();
            renderPerfTab();
            syncJsonBox();
          });
          const sBtn = document.createElement('button');
          sBtn.type = 'button';
          sBtn.className = mix.solo ? 'solo-on' : '';
          sBtn.textContent = 'S';
          sBtn.addEventListener('click', () => {
            toggleExclusiveSolo(t.id);
          });
          msRow.appendChild(mBtn);
          msRow.appendChild(sBtn);
          card.appendChild(msRow);

          const sRow = document.createElement('div');
          sRow.className = 'perf-slider-row';
          const sl = document.createElement('input');
          sl.type = 'range'; sl.min = '0'; sl.max = '1'; sl.step = '0.01';
          sl.value = mode === 'vol' ? mix.vol : mix.delaySend;
          const valSpan = document.createElement('span');
          valSpan.className = 'val mono';
          valSpan.textContent = `${Math.round((mode === 'vol' ? mix.vol : mix.delaySend) * 100)}%`;
          sl.addEventListener('input', () => {
            const v = parseFloat(sl.value);
            if (mode === 'vol') mix.vol = v;
            else {
              mix.delaySend = v;
              if (t.id === 'chord') state.chordDelaySend = v;
              if (t.id === 'snare') state.snareDelaySend = v;
              if (hatSendTracks.includes(t.id) || t.id === 'perc') {
                updateLiveAudioParams();
                if (t.id !== 'perc') saveHatSends();
              }
              syncSoundSliders();
            }
            valSpan.textContent = `${Math.round(v * 100)}%`;
            renderSequencerGrid();
            syncJsonBox();
          });
          sRow.appendChild(sl);
          sRow.appendChild(valSpan);
          card.appendChild(sRow);

          grid.appendChild(card);
        });
      }

      function toggleExclusiveSolo(trackId) {
        const wasSolo = Boolean(state.mixer[trackId].solo);
        TRACK_META.forEach(tr => { state.mixer[tr.id].solo = false; });
        if (!wasSolo) state.mixer[trackId].solo = true;
        renderSequencerGrid();
        renderPerfTab();
        syncJsonBox();
      }

      let lastClearedBankSnapshot = null;

      function clearActiveBankWithUndo() {
        if (kitKeep.seq) {
          showToast('SEQ is kept — unlock it to clear the bank', true);
          return;
        }
        const bankId = state.activeBank;
        lastClearedBankSnapshot = {
          bankId,
          data: cloneBank(state.banks[bankId])
        };
        const bank = state.banks[bankId];
        TRACK_META.forEach(t => {
          for (let i = 0; i < 32; i++) bank[t.id][i] = makeStep(false, 0.85, 100, 0, 0, null);
        });
        selectedLock = null;
        updatePLockBar();
        renderSequencerGrid();
        syncJsonBox();
        const undoBtn = document.getElementById('seqUndoClearBtn');
        if (undoBtn) {
          undoBtn.style.display = 'inline-flex';
          undoBtn.textContent = `Undo Clear (${bankId})`;
        }
        showToast(`Cleared bank ${bankId} — click Undo Clear to restore`);
      }

      function undoClearBank() {
        if (kitKeep.seq) {
          showToast('SEQ is kept — unlock it to restore the bank', true);
          return;
        }
        if (!lastClearedBankSnapshot) return;
        const { bankId, data } = lastClearedBankSnapshot;
        state.banks[bankId] = cloneBank(data);
        lastClearedBankSnapshot = null;
        const undoBtn = document.getElementById('seqUndoClearBtn');
        if (undoBtn) undoBtn.style.display = 'none';
        renderSequencerGrid();
        syncJsonBox();
        showToast(`Restored bank ${bankId}`);
      }

      function clearAllMuteSolo() {
        if (kitKeep.seq) {
          showToast('SEQ is kept — unlock it to clear Mute/Solo', true);
          return;
        }
        TRACK_META.forEach(t => {
          state.mixer[t.id].mute = false;
          state.mixer[t.id].solo = false;
        });
        renderSequencerGrid();
        renderPerfTab();
        syncJsonBox();
      }

      document.getElementById('perfClearSoloBtn').addEventListener('click', clearAllMuteSolo);
      document.getElementById('seqClearSoloBtn').addEventListener('click', clearAllMuteSolo);
      document.getElementById('seqClearPatBtn').addEventListener('click', clearActiveBankWithUndo);
      document.getElementById('seqUndoClearBtn').addEventListener('click', undoClearBank);

      [['p_delayMix', 'delayMix', v => Number(v).toFixed(2)],
       ['p_delayFeedback', 'delayFeedback', v => Number(v).toFixed(2)],
       ['p_chordCutoff', 'chordCutoff', v => `${Math.round(v)} Hz`]
      ].forEach(([id, key, fmt]) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', () => {
          state[key] = parseFloat(el.value);
          document.getElementById(`p${'v_' + key}`).textContent = fmt(state[key]);
          syncSoundSliders();
          updateLiveAudioParams();
          syncJsonBox();
        });
      });

      // Configure DubAudioEngine bridge
      configureAudio({
        getState: () => state,
        hooks: {
          onPlayhead: (step, total) => highlightPlayhead(step, total),
          onClearPlayhead: () => clearPlayhead(),
          onAutoLiveUpdate: (total) => updateAutoLiveBadges(total),
          onTransportChange: (playing) => {
            const btn = document.getElementById('playBtn');
            if (!btn) return;
            btn.textContent = playing ? '■ STOP' : '▶ PLAY';
            btn.classList.toggle('playing', playing);
          },
          onKickDiag: dspDiagEnabled ? (record) => {
            dspDiagRing.push(record);
            if (dspDiagRing.length > 32) dspDiagRing.shift();
          } : null,
          onExportProgress: (msg, pct) => {
            const statusEl = document.getElementById('wavStatus');
            const progEl = document.getElementById('wavProgress');
            if (statusEl) statusEl.textContent = msg;
            if (progEl && typeof pct === 'number') progEl.style.width = `${pct}%`;
          },
          onExportDone: (fileName) => {
            showToast(`Exported ${fileName}`);
            const progEl = document.getElementById('wavProgress');
            if (progEl) setTimeout(() => { progEl.style.width = '0%'; }, 1400);
          },
          onExportError: (err) => {
            const statusEl = document.getElementById('wavStatus');
            if (statusEl) statusEl.textContent = `Error: ${err.message}`;
            showToast(`Render error: ${err.message}`, true);
          },
          onScopeStart: () => {
            if (window.DubUiViz && typeof window.DubUiViz.startScopeLoop === 'function') {
              window.DubUiViz.startScopeLoop();
            }
          },
          onPercTrigger: (when, decay, velocity) => {
            if (window.DubUiViz) window.DubUiViz.queuePercPreview(when, decay, velocity);
          }
        }
      });

      // Init
      buildStemButtons();
      syncAllUI();
      enforceDesktopTabFallback();
      requestAnimationFrame(updatePlayheadLoop);
      requestAnimationFrame(updateAudioPulse);
    })();