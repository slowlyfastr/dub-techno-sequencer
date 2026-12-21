# Plan podziału `css/styles.css` (1:1, bez zmian wizualnych)

Źródło: `css/styles.css` (2808 linii, 56 KB, stan v6.0.3).

## 1. Kolejność ładowania `<link>` w `index.html`

Zastępuje `<link rel="stylesheet" href="css/styles.css" />` w `index.html:10`:

```html
<link rel="stylesheet" href="css/01-tokens.css" />
<link rel="stylesheet" href="css/02-base.css" />
<link rel="stylesheet" href="css/03-layout.css" />
<link rel="stylesheet" href="css/04-controls.css" />
<link rel="stylesheet" href="css/05-modules.css" />
<link rel="stylesheet" href="css/06-states-responsive.css" />
```

## 2. Przypisane bloki i zakresy linii

| Plik docelowy | Zakresy linii w `css/styles.css` | Bloki / główne selektory |
| --- | --- | --- |
| `css/01-tokens.css` | `1–30`, `2496–2499` | `:root` (kolory powierzchni, stany, `--scope-*`, kolory śladów `--kick`…`--noise`, `--reverb`, `--ui-zoom: 1.5`). |
| `css/02-base.css` | `32–49`, `333–346`, `1046–1059`, `1690–1695`, `1703` | Reset `*, *::before, *::after`, `html, body`, `.mono`, `.group-label`, `.sep`, `.hint`, `.check-inline`, `select/option { color-scheme: dark }`, `.lbl-short`. |
| `css/03-layout.css` | `51–192`, `316–331`, `348–442`, `479–489`, `1038–1044`, `1089–1128`, `1130–1155`, `1454–1460`, `1877–1940`, `2037–2075` | `.app-wrap`, `.transport-bar`/`.transport-top`/`.transport-bottom`, `.brand*`, `.scope-*`, `.bank-group`, `.seg-group*`, `#pageBtns`, `.chain-*`, `.bpm-stepper*`, `.tabs-nav`/`.tab-btn`/`.tab-panel`, `.card*`, `.grid-2`/`.grid-3`/`.mini-grid`, `.actions-row`, `.sounds-stack`, `.chord-rack-grid`, `.sub-rack-grid`, `.rack-col*`. |
| `css/04-controls.css` | `194–314`, `444–477`, `1303–1364`, `1366–1452`, `1697–1701`, `1790–1818`, `2076–2095`, `2108–2118`, `2291–2336`, `2338–2423`, `2612–2680` | `.ctrl-pill`, `button` (`.primary`, `.playing`, `.ok-btn`, `.btn-sm`, `.btn-active`, `.mute-on`, `.chain-locked`, `:disabled`), `select`, `input[type="number"]`, `textarea`, `input[type="range"]` (baza + `ETAP 3D` + retro fadery `v5.5` w oryginalnej kolejności), `input[type="checkbox"]`, `.ctrl-block`, `.ctrl-row`, `.pair-*`, `#exportFileName`, `#exportAllBtn.ok-btn`, custom checkbox/radio (`.wav-opt-*`, `#tab-seq select`, `#tab-seq .check-inline`, `#pl_dly_on`), style przycisków JSON/stemów (`1803–1818`). |
| `css/05-modules.css` | `491–1036`, `1061–1087`, `1264–1293`, `1462–1615`, `1705–1714`, `1740–1755`, `1763–1788`, `1996–2035`, `2098–2100`, `2273–2289`, `2425–2485`, `2511–2610`, `2682–2774` | **Sequencer (`#tab-seq`)**: `.seq-toolbar`, `.seq-scroll`, `.seq-inner`, `.seq-header-row`, `.track-row`, `.step-head`, `.beat-gap`, `.track-meta`, `.track-name`, `.track-btn`, `.mini-slider-wrap`, `.pad*`, `.plock-*`, `.turnaround-*`, `.noise-strip*`. **FX / LFO (`#tab-fx`)**: `.fx-viz-*`, `.fx-preset-row`, `.auto-*`. **Viz (`#tab-sounds`/global)**: `.wave-mini`, `.viz-strip`, `.viz-mini*`. **Performance (`#tab-perf`)**: `.perf-*`, `.mobile-more-btn`, `.mobile-live-exit-btn`. **Export WAV & JSON**: `.stem-grid`, `.stem-card`, `.progress-*`, `.cheatsheet`, `#flCheatSheet`, `#wavStatus`, `textarea.json-box`. **Feedback**: `.toast*`. |
| `css/06-states-responsive.css` | `1157–1262`, `1295–1301`, `1617–1687`, `1716–1738`, `1757–1761`, `1820–1875`, `1942–1994`, `2102–2106`, `2120–2271`, `2487–2494`, `2501–2509`, `2776–2808` | Warstwa skin/glow zachowana na końcu dla kaskady 1:1 (`body` radial-gradient, nadpisania `border-radius`/`box-shadow` `1164–1228`, `ETAP 3B` `1230–1262`, `.pad.active` `1295–1301`, `1757–1761`, `mute-on`/`solo-on`/`perf-mode-btn.active` `1716–1738`). Tryby: `body.perf-focus` (`1820–1875`), `body.mobile-live` (`2120–2211`). Breakpointy i zoom: `<=820px`, `>=821px`, `>=1600px`, `<=640px`, `<=1120px`, `<=680px`, `zoom: var(--ui-zoom)`, fix wysokości `textarea.json-box`. |

> Rozrzucone `@media` w środku plików źródłowych (`438`, `485`, `923`, `1124`, `1146`, `2003`, `2053`, `2602`) podczas przeniesienia 1:1 zostają tuż przy swoich modułach albo w `06-states-responsive.css` w tej samej kolejności.

## 3. Duplikaty, `!important` i martwe reguły (do kroku #2)

### Duplikaty i wielokrotne nadpisania
- `input[type="range"]` + thumb + `.mini-slider-wrap`: `287–307`, `597–600`, `1281–1293`, `1304–1364`, `1367–1452`, `2765–2774` (starsze warstwy nadpisane przez `v5.5`).
- `border-radius` paneli i kontrolek: `60–405`, `535–545`, `685–695` nadpisane masowo w `1164–1208`.
- `.pad.active` i `.pad.playhead`: `620–622`, `634–636`, `675–678`, `1212–1219`, `1247–1262`, `1295–1301`, `1757–1761`.
- `.track-btn.mute-on` / `.solo-on`: `571–581` → `1235–1241` → `1716–1734`.
- `button.ok-btn`: `260–265` → `1790–1801` → `#exportAllBtn.ok-btn` (`2318–2336`).
- `.perf-slider-row` / `.perf-track-card` / `.perf-track-head`: `1543–1615` nadpisane w `1705–1708` i `1763–1788`.
- `.seq-toolbar` i `.plock-*`: `491–498`, `685–741` nadpisane w `2512–2517`, `2704–2757`.
- Custom checkboxy (3× zbliżony blok): `.wav-opt-row` (`2366–2412`), `.seq-toolbar .check-inline` (`2542–2589`), `#tab-seq .check-inline, #pl_dly_on` (`2640–2680`).
- Powtarzający się kolor wartości `#b7a892`: `216`, `471`, `739`, `902`, `1343–1348`, `1533`, `1610`, `1780`, `2095` (kandydat na token `--val-muted`).

### Wystąpienia `!important` (18 szt.)
- `#pageBtns`: `1131`, `1148`, `1963` (walka z inline `margin-left:4px;` w `index.html:81`).
- `#v_noiseQuickLevel`: `1351` (walka z inline `color:var(--noise);` w `index.html:186`).
- `.transport-controls[style*="flex-wrap:nowrap"]`: `1649` (walka z inline `style="flex-wrap:nowrap;"` w `index.html:40`).
- `body.perf-focus`: `1828`, `1850`, `1857` (martwy tryb).
- `.tab-btn[data-tab="perf"]`: `2104` (ukrywanie zakładki na desktopie).
- `body.mobile-live`: `2127`, `2135`, `2139`, `2143`, `2163`, `2169`, `2180`, `2181`, `2187` (mobile header live).

### Martwe reguły (brak użycia w HTML/JS)
- `body.perf-focus` i `#perfFocusBtn` (`1821–1875`; w `js/ui-seq.js:965,990` zostało tylko `classList.remove('perf-focus')`).
- `.stem-card button[data-stem]` (`1803`, `1812`, `2454`).
- `.bpm-stepper-pill input[type="range"]` (`1987–1989`).
- `.seq-help`, `.seq-plock-toggle` (`2520–2609`).
- `.ui-scale-off`, `.ui-scale-lg` (`2215`, `2502`, `2507`, `2799`, `2805`).
