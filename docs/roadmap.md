# Roadmap i lista zmian — Dub Techno Sequencer

Punkt zaczepienia dla Developera (uzupełnienie do `PROJECT.md`, `ARCHITECTURE.md` i `docs/css-plan.md`).
Ograniczenie bazowe: czysty HTML/CSS/JS bez bundlera i build stepu; aplikacja ma nadal działać lokalnie przez `index.html` (`file://`), z wyjątkiem opcjonalnych funkcji przeglądarkowych wymagających HTTPS (PWA).

---

## 1. Audyt i refaktor CSS + ochrona dark mode / czytelność
- [x] **Krok 0 + podział 1:1:** `css/styles.css` rozbity na `css/01-tokens.css` – `css/06-states-responsive.css` (mapa i dług techniczny w `docs/css-plan.md`).
- [ ] **Czyszczenie CSS (krok #2):** usunięcie duplikatów (`input[type="range"]`, `border-radius`, `.pad.*`, `.track-btn.*`, `button.ok-btn`, custom checkboxy), redukcja `!important`, usunięcie martwych selektorów (`body.perf-focus`, `[data-stem]`, `.bpm-stepper-pill input[type="range"]`, `.seq-help`, `.seq-plock-toggle`, nieużywane `.ui-scale-*`).
- [ ] **Zmienne CSS:** oparcie kolorów (w tym powtarzanego `#b7a892` jako `--val-muted`) na tokenach w `01-tokens.css`, weryfikacja braku `invert`.
- [ ] **Ochrona przed inwersją przeglądarki:** dodać `<meta name="color-scheme" content="dark">` w `<head>` (`index.html`) obok istniejącego `color-scheme: dark` w CSS.
- [ ] **Czytelność dark mode:** bez rozjaśniania głównego tła (`--bg`) — subtelnie jaśniejsze obwódki kart i wyraźniejsza typografia o średniej grubości (`font-weight: 500–600`).

## 2. Ergonomia FHD/2K, skalowanie i topbar
- [ ] **Przeniesienie BPM:** moduł BPM (`−` / wartość / `+`) do `.transport-top` obok `MASTER`, z zachowaniem istniejących ID i listenerów.
- [ ] **Pasek na 1920×1080:** `flex-wrap` i `min-width: 0`, żeby `#barStepReadout` (`Bar / Step`) nie wychodził poza ekran.
- [ ] **Skalowanie na duże monitory (`>=1600px`):** uprościć zoom UI bez rozciągania i rozmywania canvasów (`vizReverbDecay`, `#scopeCanvas`).

## 3. Separacja `LENGTH`, stron `A/B` i bezstratne `16 ↔ 32`
- [ ] **Rozdzielenie kontenerów:** osobne grupy i wyraźny separator dla `LENGTH [16] [32]` oraz nawigacji stron `A: 1–16` / `B: 17–32`.
- [ ] **Estetyka przycisków:** `white-space: nowrap`, równa wysokość, wyraźne rozróżnienie stanu aktywnego.
- [ ] **Bezstratny bufor:** przełączenie `16 → 32 → 16` nie kasuje kroków `17–32` z pamięci i nie pobiera nut z Banku B.
- [ ] **Układ patternów:** zostawić 4 banki (`A–D`) jako podręczny szkicownik pod eksport stemów (np. do FL Studio).

## 4. Ochrona kitów i demo przy przełączaniu (blokady grup)
- [ ] **Lock / Protect kitów:** ochrona przed przypadkowym nadpisaniem lub wyczyszczeniem aktywnego brzmienia.
- [ ] **Blokady grup (`seq`, `sound`, `fx`):** czysty merge na `state` przy ładowaniu presetów/demo, aby nie psuć ogona pogłosu ani bieżącego groove'u.

## 5. Kity i presety (1-bankowa baza + osobne demo)
- [ ] Startowe kity oparte na jednym czystym banku (`A`) bez ukrytych wzorów w Banku `B`.
- [ ] Łańcuchy `chainSlots` przeniesione do wyraźnie oznaczonych presetów-wizytówek.

## 6. Siódma ścieżka: perkusjonalia (`PERC`)
- [ ] Dodanie 7. kanału na końcu listy instrumentów (domknięcie góry pasma bez kolejnego syntezatora melodycznego).
- [ ] Presety: `Dub Rimshot` (krótki, sterylny transjent pod delay), `Micro Shaker`, `Analog Noise Burst / Click`, opcjonalnie `Tuned Woodblock` / niski `Tom`.
- [ ] Edycja (4 suwaki): `Pitch`, `Decay`, `Filter (LPF)`, `Reverb / Delay Send`.

## 7. Integracja pola `Chance` z transpozycją
- [ ] Prawdopodobieństwo dla alternatywnego akordu / transpozycji (np. `+12` / `-12` lub inne interwały) pod mikrowariacje.
- [ ] UI: połączenie wartości transpozycji i szansy w jeden spójny moduł bez mnożenia rzędów.

## 8. Niezawodny eksport WAV
- [ ] Naprawa rozbieżności live vs offline dla `delayChar` (`dark_bbd`, `tape_dub`) w `js/audio-engine.js`.
- [ ] Obsługa `chainSlots` z uwzględnieniem realnej długości projektu (pętli chaina) i ogonów efektów.

## 9. Pakiet PWA
- [ ] `manifest.webmanifest`, ikony oraz ostrożny Service Worker pod HTTPS / instalację na Androidzie (z zachowaniem działania bez SW pod `file://`).
- [ ] Decyzja o ewentualnej wersji `6.0.0` (lub `6.1.0` / `7.0.0`, patrz obecny nagłówek `v6.0.3`) po domknięciu całości.

---

## Sugerowana kolejność wdrożenia

1. **Szybkie poprawki bez ryzyka:** `#1` (meta `color-scheme`, czytelność i czyszczenie CSS), `#8` (fix `delayChar` offline vs live), `#3` (separacja `LENGTH` / `Page A/B` + usunięcie inline style konfliktujących z CSS).
2. **Ergonomia i presety:** `#2` (BPM w topbarze + FHD/canvas sharpness), `#5` (1-bankowe kity + demo), `#8` (fix `chainSlots` w `renderStemOffline`).
3. **Decyzje projektowe przed kodowaniem (wymagają ustaleń z Architektem):** `#4` (taksonomia pól `seq`/`sound`/`fx` + deduplikacja sendów), `#7` (semantyka `chance` vs `altChance`/`transpose`), `#6` (7. ścieżka `PERC` i wpływ na stemy/mobile `Performance`), `#9` (PWA pod HTTPS vs `file://`).
