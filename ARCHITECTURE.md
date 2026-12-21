# ARCHITECTURE.md

Wspólne źródło prawdy technicznej dla `dub-techno-sequencer` (**v6.0.4**). Vanilla HTML/CSS/JS + Web Audio API, bez bundlera, frameworków, testów i `package.json`.

## Mapa plików

| Plik | Linie | Rozmiar | Rola |
| --- | ---: | ---: | --- |
| `index.html` | 910 | 49,1 KB | Struktura DOM (header/transport + 6 zakładek + toast), ładowanie Google Fonts (`Space Grotesk`, `JetBrains Mono`), 6 plików CSS i skryptów JS w stałej kolejności |
| `css/01-tokens.css` | 33 | 0,7 KB | Zmienne `:root` (paleta, stany, `--scope-*`, kolory śladów, `--ui-zoom: 1.5`) |
| `css/02-base.css` | 58 | 1,0 KB | Reset, `html, body`, `.mono`, utility (`.group-label`, `.sep`, `.hint`, `.check-inline`, `.lbl-short`), `color-scheme: dark` dla `select` |
| `css/03-layout.css` | 457 | 8,1 KB | Szkielet: `.app-wrap`, `.transport-*`, `.brand*`, `.scope-*`, `#pageBtns`, `.chain-*`, `.bpm-stepper*`, `.tabs-*`, `.card*`, siatki i rack |
| `css/04-controls.css` | 579 | 13,0 KB | Kontrolki DAW: `button*`, `select`, `input`/`textarea`, retro fadery `input[type="range"]`, custom checkbox/radio (`.wav-opt-*`, `#tab-seq`), `.ctrl-*`, `.pair-*` |
| `css/05-modules.css` | 1121 | 21,1 KB | Moduły: sekwencer (`#tab-seq`), P-Lock, FX/LFO (`#tab-fx`), wizualizacje (`.viz-*`, `.wave-mini`), Performance (`#tab-perf`), Export WAV/JSON, `.toast` |
| `css/06-states-responsive.css` | 471 | 8,8 KB | Warstwa nadpisań skin/glow (zachowana dla kaskady 1:1), tryby `body.mobile-live` / martwy `body.perf-focus`, breakpointy RWD, `zoom: var(--ui-zoom)` i fix `textarea.json-box` |
| `js/presets.js` | 819 | 25,6 KB | Stałe domenowe, fabryki stanu/banków/kroków i 9 presetów (`Kit_01`–`Kit_08` + `Blank_Session`) → `window.DubPresets` |
| `js/audio-engine.js` | 1563 | 59,2 KB | Graf Web Audio, synteza 6 śladów, FX, noise, LFO/automation, scheduler live i offline WAV renderer → `window.DubAudioEngine` |
| `js/ui-viz.js` | 559 | 19,7 KB | Canvas: oscyloskop (`wav`/`bar`/`spc`/`glw`), mini-waveformy, krzywe filtrów, obwiednie, wizualizacje FX/Noise → `window.DubUiViz` |
| `js/ui-seq.js` | 1662 | 73,1 KB | Monolityczny kontroler UI + `state`: bindowanie DOM, siatka sekwencera, P-Lock, Chain, LFO Matrix, JSON, eksport WAV, widok Performance |
| `docs/css-plan.md` | 57 | 6,3 KB | Mapa podziału 1:1 dawnego `css/styles.css` oraz lista duplikatów, `!important` i martwych reguł |
| `docs/roadmap.md` | 57 | 4,9 KB | Planowana lista zmian i sugerowana kolejność wdrożenia |

## Kolejność ładowania i zależności

```text
presets.js (window.DubPresets)
  └─> audio-engine.js (window.DubAudioEngine; czyta window.DubPresets, opcjonalnie DubUiViz.startScopeLoop)
        └─> ui-viz.js (window.DubUiViz; czyta window.DubUiVizBridge i fallback window.DubPresets)
              └─> ui-seq.js (trzyma `state`, wystawia window.DubUiVizBridge, konfiguruje DubAudioEngine.configure({ getState, hooks }))
```

Kolejność ładowania arkuszy CSS (istotna dla kaskady 1:1): `01-tokens.css` → `02-base.css` → `03-layout.css` → `04-controls.css` → `05-modules.css` → `06-states-responsive.css`.

Brak ES modules — komunikacja wyłącznie przez obiekty globalne `window.*` i hooki callbackowe (`onPlayhead`, `onClearPlayhead`, `onTransportChange`, `onAutoLiveUpdate`, `onExportProgress`, `onExportDone`, `onExportError`, `onScopeStart`).

## Jak działa aplikacja obecnie

### Stan (`js/ui-seq.js`, `js/presets.js`)
- Jedyne źródło prawdy w pamięci: `let state = deepClone(PRESETS.Kit_01_Chord_Dub)`. Brak `localStorage`/persistence — reload resetuje sesję.
- 4 banki (`A`–`D`), każdy zawiera 6 ścieżek (`kick`, `sub`, `chord`, `snare`, `ch`, `oh`) po 32 kroki (`loopLength`: `16` albo `32`, strony A: 1–16 / B: 17–32).
- Krok: `{ active, vel, chance, transpose, filterOffset, delaySendLock }`.
- `mixer[trackId]`: `{ vol, mute, solo, delaySend, reverbSend }`. `solo` jest exclusive (`toggleExclusiveSolo`).
- `automation`: 10 parametrów LFO (`AUTO_PARAMS`), każdy `{ enabled, range, cycleBars, shape }` (`sine`/`triangle`/`swell_end`/`step_ramp`).
- `chainEnabled` + `chainSlots` (4 sloty `A`–`D`, domyślnie `['A','A','B','D']`).

### Tor audio (`js/audio-engine.js`)
- `buildAudioGraph(ctx, snap, { offline, stemMode })` obsługuje 8 trybów stemów (`master`, `kick`, `sub`, `chord_dry`, `snare_dry`, `hats`, `fx_wet`, `noise_hiss`).
- Master chain: `masterShaper` (drive) → `compressor` (bus) → `masterGain` → `masterLimiter` (-1.5 dB, 20:1) → `safetyClip` (tanh soft-clip) → (`analyser` w live) → `destination`.
- Sidechain (ducking triggerowany przez `kick` przed sprawdzeniem mute/solo): `subDuck`, `chordDuck`, `noiseDuck`, oraz `delayDuck` gdy `delayChar === 'space_duck'`.
- Delay: `delaySend` → `delayHP` → `delayLP` → `delaySat` → stereo cross-feedback (`delayL`/`delayR`, `fbL`/`fbR`) → `panL`/`panR` (`pingpong` ±0.68 / `mono` 0) → `delayWetGain` → `delayDuck`.
- Reverb: `reverbSend` → `ConvolverNode` (syntetyczny stereo IR z `createReverbIR`: `clean`/`dub_room`/`dark_hall`/`tape_plate`) → `reverbWetGain`. W live podmiana IR przez `swapReverbIRClickFree` (fade-out 15 ms, `setTimeout` 18 ms, fade-in 24 ms).
- Noise: `noiseTextureBuf` (stereo 4 s: `pink`/`white`/`brown`/`vinyl`) w pętli → `noiseFilter` → `noiseMidDip` (peaking 2.1 kHz -4 dB) → `noiseHiCut` (LP 5.8 kHz) → `noiseGain` → `noiseDuck` → dry + sendy delay/reverb. Osobny `noiseBuf` (mono 2 s white noise) dla transjentów snare/hat/`basic_channel`.
- Scheduler live: `setInterval(25ms)` z `scheduleAheadTime = 0.12s`, kolejkuje zdarzenia do `uiStepQueue`, które konsumuje pętla `requestAnimationFrame(updatePlayheadLoop)`. `togglePlay()` zawsze zeruje `liveStep` i `liveTotalSteps` (brak pause/resume).
- Eksport WAV: `renderStemOffline()` używa `OfflineAudioContext` (2 ch, 16-bit PCM, 44.1/48 kHz) i deterministycznego `hashRandom`. Tryb `tail`: dodaje ogon `max(4, reverbSize + 2)s` dla stemów z FX; tryb `seamless`: preroll `min(bars, 2)` taktów i wycięcie dokładnej pętli.

### UI i wizualizacje (`js/ui-seq.js`, `js/ui-viz.js`)
- Breakpoint mobile: `MOBILE_BREAKPOINT = 820`. Zakładka `Performance` jest ukryta na desktopie (`>=821px`) i wymusza powrót do `seq`; na mobile włącza `body.mobile-live`.
- `ui-viz.js` cache'uje konteksty `2d` w `canvasCache` (`Map`), skaluje po `devicePixelRatio` i rysuje z `CSS custom properties`.

## Główne problemy techniczne / dług techniczny

### 1. Pozostały dług w CSS po podziale 1:1 (`css/01-tokens.css`–`06-states-responsive.css`, 2719 linii)
- Podział 1:1 z dawnego `css/styles.css` jest ukończony, ale zachowane zostały warstwy historycznych nadpisań (`ETAP 3B`–`3D`, `v5.5`–`v5.12`, harmonizacje WAV/SEQ, UI Zoom) — szczegóły i numery linii sprzed podziału w `docs/css-plan.md`.
- Wielokrotne nadpisywanie tych samych selektorów: `input[type="range"]` i thumbów (4+ razy), `.pad.active`, `.pad.playhead`, `.track-btn.mute-on/.solo-on`, `.ok-btn`, `.seq-toolbar`, `.plock-bar`/`.plock-controls`, `border-radius`.
- Martwe reguły (brak użycia w DOM/JS):
  - `body.perf-focus` i `#perfFocusBtn` (w `ui-seq.js:965,990` zostało tylko `classList.remove('perf-focus')`).
  - `.stem-card button[data-stem]` — `buildStemButtons()` nie ustawia `data-stem`.
  - `.bpm-stepper-pill input[type="range"]` — BPM używa przycisków `−/+`.
  - `.seq-help`, `.seq-plock-toggle` oraz klasy `.ui-scale-off` / `.ui-scale-lg`.
- 18 wystąpień `!important` (m.in. nadpisanie inline `style="flex-wrap:nowrap;"` w `index.html:40`, `margin-left:4px` na `#pageBtns` i koloru `#v_noiseQuickLevel`).
- Brak `<meta name="color-scheme" content="dark">` w `<head>` (`index.html`).
- Zduplikowane customowe checkboxy w `.wav-opt-row`, `.seq-toolbar .check-inline` i `#tab-seq .check-inline`/`#pl_dly_on`.
- Niestandardowe `zoom: var(--ui-zoom)` (`1.5`) od `1600px` wymusza hacki wysokości (np. `textarea.json-box` w `06-states-responsive.css`) i może rozmywać bitmapy `<canvas>`.

### 2. Rozbieżności audio live vs offline WAV i `chainSlots` (błędy)
- W `updateLiveAudioParams()` (`js/audio-engine.js:1274-1282`) `delayChar` (`dark_bbd`, `tape_dub`) skaluje `delayLP`, `delayHP` oraz feedback (`dFbScale`).
- W `buildAudioGraph()` (`js/audio-engine.js:382-408`) dla eksportu offline stosowany jest tylko `dSatDrive`, **bez** `dLpScale`, `dHpScale` i `dFbScale`. Offline WAV brzmi inaczej niż live dla `dark_bbd` i `tape_dub`.
- Dodatkowo w `updateLiveAudioParams()` linie `1269-1270` ustawiają `fbL`/`fbR`, po czym linie `1278-1279` natychmiast je nadpisują.
- W `renderStemOffline()` (`js/audio-engine.js:1412-1458`) przy `tailMode === 'seamless'` i `len === 32` (`2 takty` na slot) `prerollBars = Math.min(bars, 2)` oraz `slotIdx = Math.floor(s / len) % 4` powodują, że wycinana pętla po prerollu startuje na **slocie 1 zamiast slocie 0** (brak wyrównania fazy prerollu do cyklu chaina i długości `bars`).

### 3. Monolityczny `js/ui-seq.js` i wydajność UI
- Każda zmiana kroku, suwaka P-Lock, Mute/Solo czy filtra LFO robi pełne `innerHTML = ''` i przebudowuje całe sekcje DOM (`renderSequencerGrid`, `renderPerfTab`, `buildAutomationUI`).
- `syncJsonBox()` wykonuje `JSON.stringify` całego stanu na każdy event `input` suwaka — nawet gdy zakładka JSON jest niewidoczna.
- Dwie pętle `requestAnimationFrame` (`ui-viz.js:startScopeLoop` i `ui-seq.js:updatePlayheadLoop`) działają non-stop 60 FPS również po zatrzymaniu odtwarzania; `startScopeLoop()` wywołuje `getComputedStyle(document.documentElement)` w każdej klatce.
- `exportAllBtn` w `ui-seq.js:1378-1407` duplikuje logikę renderowania/pobierania z `audio-engine.js:exportSingleStem`.
- Martwy warunek `if (b.id === 'bpm')` w `ui-seq.js:845`.

### 4. Spójność stanu i architektury
- Zduplikowane pola sendów: `chordDelaySend` ↔ `mixer.chord.delaySend`, `chordReverbSend` ↔ `mixer.chord.reverbSend`, `snareDelaySend` ↔ `mixer.snare.delaySend`, `snareReverbSend` ↔ `mixer.snare.reverbSend`, `subEngine` ↔ `subWave`. Pełny import JSON nie gwarantuje ich synchronizacji.
- `schedulerTick()` w `audio-engine.js:1328-1330` bezpośrednio mutuje `state.activeBank`, gdy `chainEnabled === true`, a `highlightPlayhead()` synchronizuje przyciski banków przez porównanie `btn.textContent`.
- LFO modulujące parametry ciągłe (`delayMix`, `delayFeedback`, `noiseCutoff`, `noiseLevel`) aktualizowane są tylko raz na krok w `updatePlayheadLoop()` (nie płynną rampą audio-rate; część LFO jest czytana dopiero przy wyzwoleniu nuty).
- W `index.html`: rozproszone inline `style="..."`, `<html lang="en">` z mieszanymi polsko-angielskimi komentarzami, dryf wersji w komentarzach (`v5.5`–`v5.12` vs `v6.0.4`).
- `hasLock()` (`ui-seq.js:197`) sygnalizuje kropką wyłącznie `delaySendLock` (nie sygnalizuje zmian `transpose`/`filterOffset`).
