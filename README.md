# SIGNS AND LOCATIONS

*An interactive typographic & spatial-audio world map of 12 global writing systems.*  
Created by **Zorka Lednárová** & **Jan Hreno**.

---

## Features 

- **12 Global Writing Systems**: Arabic, Armenian, Brahmic, Chinese, Cyrillic, Ethiopian (Ge'ez), Georgian, Greek, Hebrew, Japanese, Korean (Hangul), and Latin — rendered live at HiDPI/Retina resolution with smart glyph filtering and full-globe cursive shaping.
- **Interactive World Map**: Click any region on the SVG world map to bloom its script from your click point, or hover to inspect its cultural color symbolism, native phrase (*"Signs and Locations"*), script family, and tuned musical note.
- **Text Modes (`W`)**:
  - Random verified characters
  - Native *"Signs and Locations"* in every script
  - Native *"Peace · Light · Love"* in every script
  - Custom user word or short phrase
- **Visual & Gallery Controls**:
  - 3 paper themes (`T`): White Paper, Warm Parchment, and Night Mode
  - 3 color palettes (`L`): Cultural Colors, Random Vibrant, and Blue Ink
  - Gradual layer aging / fading (`U`), pulsing historical origin markers (`H`), region borders (`B`), and regional overview (`G`)
  - Gallery Fullscreen mode (`V`) that automatically hides the cursor and menu trigger when idle
  - High-resolution PNG poster export (`D`)
- **Spatial Harmonic Audio & 7 Melodies (`J`)**:
  - Stereo panning by longitude, dynamics compression, reverb, and live volume control
  - 4 synthesized instruments (`N`): Ethereal, Kalimba Chime, Crystal Harp, and Warm Pad
  - 3 musical scales (`Q`): C Major, Pentatonic, and A Minor
  - 7 built-in melodies: *Ode to Joy*, *Harmonic Drift*, *New World Largo*, *Prelude in C Major*, *Canon in C*, *Scarborough Fair*, and *Eastern Pentatonic*
- **Trilingual UI (`K`)**: Slovak (`SK`), English (`EN`), and German (`DE`).
- **Installable PWA**: Works offline via `manifest.json` and `sw.js`, and runs directly with zero build step.

---

## Running Locally

Open `index.html` directly in a browser, or run a local static server (recommended for PNG export and PWA service worker):

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

Then open [http://127.0.0.1:8765/](http://127.0.0.1:8765/).

---

## Project Structure

```text
├── index.html          # Semantic HTML layout & clickable SVG world map
├── styles.css          # Light / Cream / Dark themes & floating transparent HUD
├── manifest.json       # PWA manifest
├── sw.js               # Lightweight offline cache service worker
├── js/
│   ├── config.js       # 12 scripts, poetic phrases, scales, 7 melodies & SK/EN/DE i18n
│   ├── audio.js        # Multi-timbre spatial Web Audio synthesizer
│   ├── renderer.js     # HiDPI Canvas renderer, text generator, origins & PNG export
│   └── app.js          # Unified state machine, shortcuts & UI controller
└── img/
    ├── icon.svg        # App icon & favicon
    ├── borders.svg     # 3px region boundaries
    ├── regions.png     # World landmass mask
    └── mask_*.png      # Individual script region masks
```

## License

See [LICENSE](LICENSE).
