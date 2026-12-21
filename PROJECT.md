# PROJECT.md

Wspólny kontekst produktowy dla `dub-techno-sequencer` (**v6.0.4**). Aplikacja działająca w całości w przeglądarce (offline-first dla audio, Google Fonts z CDN).

## Co aplikacja robi obecnie

### 1. Transport, banki i Chain
- Odtwarzanie/stop (`Space` lub `▶ PLAY`; zatrzymanie resetuje playhead do kroku 1).
- 9 presetów: `Kit_01_Chord_Dub` – `Kit_08_Midnight_Pad` + `Blank_Session`.
- BPM stepper `95–145` (z przyśpieszeniem przy przytrzymaniu), Swing `0–65%`, Master Gain `0–1.5`, Root (`E1`/`28`–`G3`/`55`), skala (`Dorian`/`Minor`/`Phrygian`).
- 4 banki patternów (`A`–`D`), Copy/Paste między bankami, długość `16` lub `32` kroki (strony `A: 1–16` / `B: 17–32`).
- Tryb `Chain` (4 sloty `A`–`D`, automatyczne przełączanie banku co pętlę; blokuje ręczny wybór banku).
- Oscyloskop live w nagłówku (4 tryby: `WAV`, `BAR`, `SPC`, `GLW`).

### 2. Sekwencer krokowy i Parameter Locks (`tab-seq`)
- 6 ścieżek: `KICK`, `SUB`, `CHORD`, `SNARE / RIM`, `CH`, `OH`.
- Na każdej ścieżce: Mute (`M`), exclusive Solo (`S`), suwaki `Vol` i `Dly` send, Randomize (`🎲`), Clear (`×`).
- Toolbar: `Step Edit (P-Lock)` (LMB wybiera krok do locka; bez trybu: Shift+LMB lub RMB), `Clear M/S`, `Clear` banku z 1-poziomowym `Undo Clear`, szybki pasek `NOISE` (Mute + Level).
- Parameter Lock dla wybranego kroku: `Velocity`, `Chance` (10–100%), `Transpose` (-12..+12 st), `Filter Offset`, `Delay Send` override (`auto`/on), `Reset lock`.
- Sekcja `Turnarounds`: `Last Sub Jump`, `Skip Last Sub` (never / co 2. / co 4. pętla), `Alt Chord`, `Last Chord`, `Quiet ghost chord`, `Alt decay (2nd loop)`.

### 3. Silniki brzmieniowe (`tab-sounds`)
- **Chord / Synth** (10 silników: `init`, `dub_stab`, `fm_rhodes`, `warm_pad`, `acid_pluck`, `glass_organ`, `basic_channel`, `sub_organ`, `wavetable_shimmer`, `analog_brass`), 6 voicingów (`scale`, `minor7`, `minor9`, `minor11`, `sus2`, `fifth_stack`), filtr LP/BP/HP + obwiednia filtra + obwiednia amp + `Timbre/Drive/FM`, `Stereo Spread`, `Sidechain`, `Rev/Dly Send` + 3 podglądy (`WAVE`, `FILT`, `ENV`).
- **Sub-Bass** (8 silników: `init`, `triangle`, `sine`, `sawtooth`, `fm_punch`, `reese_sub`, `square_dub`, `analog_pluck`), Drive, LP Cutoff/Res/Env Amt, Glide, Decay, Sidechain + 3 podglądy (`WAVE`, `FILT`, `ENV`).
- **Kick** (4 silniki: `init`, `deep_sine`, `punch_909`, `sub_boom`), Pitch (z przyciskiem `Tune to Root`), Decay, Drive + podgląd fali.
- **Snare / Rimshot** (5 silników: `init`, `dub_rim`, `ghost_snare`, `tape_clap`, `metal_hit`), Tone, Filter, Decay, Drive, Reverb/Delay Send + podgląd fali.
- **Hi-Hats (CH / OH)**: wspólny HP `Hat Tone`, osobne `CH Decay` i `OH Decay`.
- Przyciski odsłuchu `▶ Test ...` dla wszystkich instrumentów.

### 4. Przestrzeń, Noise i LFO (`tab-fx`)
- **Tape Delay**: `delayChar` (`clean`, `tape_dub`, `dark_bbd`, `space_duck`), tryb `pingpong`/`mono`, czas w beatach (`0.25–1.5` + szybkie `1/8`, `3/16`, `1/4`, `3/8`), Feedback, Mix, LP/HP + wizualizacje `TAPS` i `HP/LP`.
- **Algorithmic Reverb**: `reverbChar` (`clean`, `dub_room`, `dark_hall`, `tape_plate`), Size (`0.25–4.5 s`), Damp, Mix + wizualizacja `DECAY`.
- **Master Bus**: Drive, Volume.
- **Noise / Tape Hiss**: źródło (`pink`, `white`, `brown`, `vinyl`), Level, Crackle, filtr BP/LP/HP + Cutoff/Res, Delay/Reverb Send, Sidechain, Mute, Preview + mini-spektrum.
- **LFO Mod Matrix**: 10 celów modulacji z filtrowaniem po grupie (`All`/`Chord`/`Delay`/`Noise / Other`), `Only Active`, `Enable All`, `Clear`, `Sync to Bar` (4 takty), podgląd SVG przebiegu i fazowej linii live.

### 5. Widok Performance (`tab-perf`, tylko mobile `<=820px`)
- Kompaktowy tryb live (`body.mobile-live` z przyciskiem `← Exit`): banki `A`–`D`, `Clear M/S`, 3 suwaki FX (`Delay Mix`, `Feedback`, `Chord Cut`), siatka 2×3 kart torów z dużymi M/S i przełącznikiem suwaka `VOL`/`DLY`.

### 6. Eksport WAV i JSON (`tab-export`, `tab-json`)
- **WAV Export** (stereo 16-bit PCM, `44.1`/`48 kHz`): długość `4/8/16/32/64` taktów, `Include FX tail` lub `Seamless loop`, opcja `Use 4-slot Chain`, własny prefix nazwy pliku, pobieranie pojedynczych stemów lub wszystkich 8 naraz + pasek postępu i cheatsheet dla FL Studio (BPM, Key, Length, Bank/Chain).
- **JSON Preset**: podgląd/edycja tylko brzmień i FX (tryb zgrupowany) albo pełnego stanu z sekwencerem (`Include sequencer`), `Expand`, `Copy`, `Apply` (`Ctrl+Enter`), `Download .json`, `Load .json`.

---

## Wymagania UX / funkcjonalne (źródło prawdy)

### Wizja i priorytety
- **Główny cel / kierunek produktu:** Minimalistyczny, prosty i szybki **szkicownik dub techno online**.
- **Docelowy workflow:** Równowaga między graniem/szkicowaniem w przeglądarce a eksportem loopów i stemów WAV do DAW (np. FL Studio).
- **Czego pilnować:** Minimalizm, prostota i szybkość działania; brak sztywnych elementów „nie do ruszenia” — wszystko można upraszczać, jeśli poprawia workflow.

### UX i interfejs (UI)
- **Docelowe ekrany:** Głównie **laptop FHD** i **monitor 2K** (priorytet desktop). Telefon z trybem `Performance` to miły dodatek do zabawy — nie powinien się psuć, ale nie ma priorytetu nad desktopem.
- **Obecny stan:** Blisko ideału — potrzebne głównie drobne poprawki wygody (workflow), bez rewolucji.
- **Styl wizualny:** Minimalistyczny, czytelny, bez zbędnego ciężaru.

### Funkcjonalność i audio
- **Brzmienie / eksport WAV:** Do weryfikacji/naprawy rozbieżność live vs offline dla `delayChar` (`dark_bbd`, `tape_dub`) oraz błąd prerollu `chainSlots` w trybie `seamless` opisane w `ARCHITECTURE.md`.
- **Planowana lista zmian:** pełny backlog (dark mode, BPM w topbarze, FHD/2K bez rozmytych canvasów, separacja `LENGTH`/`Page A/B`, blokady `seq`/`sound`/`fx`, 1-bankowe kity + demo, 7. ścieżka `PERC`, integracja `Chance`+`Transpose`, WAV `chainSlots`, PWA) znajduje się w `docs/roadmap.md`.

### Ograniczenia i kryteria akceptacji
- **Ograniczenia techniczne:** **Czysty HTML/CSS/JS** — aplikacja ma się otwierać bezpośrednio przez `index.html`, bez build stepu, bundlera, frameworków i dodatkowych narzędzi do instalowania.
- **Priorytet #1 (najbliższy etap):** Po udanym podziale 1:1 `css/styles.css` na `css/01-tokens.css`–`css/06-states-responsive.css` (mapa w `docs/css-plan.md`): czyszczenie CSS (duplikaty, `!important`, martwe reguły, ochrona dark mode `<meta name="color-scheme" content="dark">`).
- **Kryterium „gotowe” dla najbliższego etapu:** Czystsze, krótsze i przewidywalne pliki `css/01–06*.css` bez regresji wizualnych i funkcjonalnych na FHD, 2K i mobile.
- **Dalsze znane problemy z `ARCHITECTURE.md`:** naprawa rozbieżności live vs offline WAV (`dark_bbd`/`tape_dub`), błąd prerollu `chainSlots` w `seamless`, odchudzenie `js/ui-seq.js` i optymalizacja renderowania/pętli `requestAnimationFrame`.
