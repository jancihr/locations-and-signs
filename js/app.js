/* ==========================================================================
   SIGNS AND LOCATIONS — Unified State Machine, UI Controller & Interaction
   ========================================================================== */

(function (global) {
  const SAL = (global.SAL = global.SAL || {});

  function isTouchDevice() {
    return Boolean(
      window.matchMedia &&
        window.matchMedia("(hover: none), (pointer: coarse)").matches,
    );
  }

  function isPortraitScreen() {
    return window.innerHeight > window.innerWidth * 1.1;
  }

  function stripShortcutTag(text) {
    return (text || "").replace(/\s*\[[^\]]+\]\s*$/, "");
  }

  function shortOptionLabel(text) {
    const clean = stripShortcutTag(text);
    const idx = clean.indexOf(": ");
    return idx >= 0 ? clean.slice(idx + 2) : clean;
  }

  function applyTouchDeviceClass() {
    document.body.classList.toggle("touch-device", isTouchDevice());
  }

  function detectInitialLang() {
    try {
      const saved = localStorage.getItem("sal_lang");
      if (saved === "sk" || saved === "en" || saved === "de") return saved;
    } catch (_) {}
    const navLang = (navigator.language || "en").toLowerCase();
    if (navLang.startsWith("sk") || navLang.startsWith("cs")) return "sk";
    if (navLang.startsWith("de")) return "de";
    return "en";
  }

  const defaultPresetKey =
    SAL.PRESETS && SAL.PRESETS.ink_scroll ? "ink_scroll" : null;
  const defaultPreset = defaultPresetKey ? SAL.PRESETS[defaultPresetKey] : null;

  const state = {
    lang: detectInitialLang(),
    theme: (defaultPreset && defaultPreset.theme) || "cream",
    colorMode: (defaultPreset && defaultPreset.colorMode) || "blue", // "predefined" | "random" | "blue" | "matrix" | "christmas" | "fire" | "white"
    originMode: (defaultPreset && defaultPreset.originMode) || "random", // "center" | "predefined" | "random"
    textMode: (defaultPreset && defaultPreset.textMode) || "random", // "random" | "title" | "peace" | "custom"
    customText: (defaultPreset && defaultPreset.customText) || "",
    fontFamily: (defaultPreset && defaultPreset.fontFamily) || "serif",
    fontSize: (defaultPreset && defaultPreset.fontSize) || 30,
    speedSlider:
      defaultPreset && typeof defaultPreset.speedSlider === "number"
        ? defaultPreset.speedSlider
        : 28,
    volume: 80, // 0..100
    instrument: (defaultPreset && defaultPreset.instrument) || "ethereal",
    scale: (defaultPreset && defaultPreset.scale) || "major",
    fadeSeconds:
      defaultPreset && typeof defaultPreset.fadeSeconds === "number"
        ? defaultPreset.fadeSeconds
        : 15, // 1..20 seconds, 21 = off (value past 20)
    lastFadeSeconds:
      defaultPreset &&
      typeof defaultPreset.fadeSeconds === "number" &&
      defaultPreset.fadeSeconds <= 20
        ? defaultPreset.fadeSeconds
        : 15,
    galleryMode: false,
    is3DMode: false,
    isMenuVisible: false,
    activeMenuTab: "sliders", // "sliders" | "audio" | "visuals" | "scripts" (mobile tabbed drawer)
    isAutoPlaying: false,
    isMelodyPlaying: false,
    openDropdown: null, // "preset" | "melody" | "instrument" | "scale" | "text" | "font" | "color" | "theme" | "origin" | "record" | null
    activePresetKey: defaultPresetKey,
    activeMelodyKey: "joy",
    recordDurationSec: 5,
    recordSecondsLeft: 0,
    helpVisible: false,
    activeColors: SAL.REGIONS.map((r) => r.color),
    regions: [],
  };

  // Initialize unified region state array (0-11 scripts, 12 borders, 13 regions)
  for (let i = 0; i < 14; i++) {
    state.regions.push({
      id: i,
      phase: "hidden", // "hidden" | "revealing" | "shown" | "hiding"
      frozen: false,
      radius: 0,
      maxRadius: 0,
      clickX: 0,
      clickY: 0,
      waves: [], // Simultaneous click-origin waves: [{ x, y, radius, maxRadius }]
      customDurationSec: null,
      zIndex: i < 12 ? 10 + i : i === 12 ? 32 : 31,
      opacity: 1,
      overrideFreq: null,
    });
  }

  // Runtime handles
  let animLoopRunning = false;
  let lastFrameTime = 0;
  let autoPlayTimer = null;
  let initialAutoPlayTimer = null;
  let melodyTimer = null;
  let melodyToneTimer = null;
  let melodyIndex = 0;
  let toastTimer = null;
  let resizeTimer = null;
  let fontDebounceTimer = null;
  let hoverHideTimer = null;
  let lastHoveredRegion = null;
  let idleTimer = null;
  let idleCollapseTimer = null;
  let pendingIdleMenuCollapse = false;
  let customTextTimer = null;
  let isRegenerating = false;
  let pendingRegenerateArgs = null;
  let lastGeneratedIs3D = false;
  let isSwitching3D = false;

  // Origin dots automatic per-region visibility:
  // Shown only in "Home" origin mode (predefined) and individually per hidden script.
  const originAlphas = new Array(12).fill(1);

  // Cached DOM references
  const dom = {};

  function t(key) {
    const dict = SAL.I18N[state.lang] || SAL.I18N.en;
    return dict[key] !== undefined ? dict[key] : SAL.I18N.en[key] || key;
  }

  // Convert speed slider (0..100) to reveal duration in seconds:
  // 0% -> 40s (ultra slow), 50% -> 3.35s (1.0x), 100% -> 0.28s (12x fast)
  function getRevealDurationSec() {
    const norm = Math.max(0, Math.min(1, state.speedSlider / 100));
    return 40 * Math.pow(0.007, norm);
  }

  function getSpeedMultiplierLabel() {
    const baseSec = 40 * Math.pow(0.007, 0.5); // ~3.35s at 50%
    const mult = baseSec / getRevealDurationSec();
    if (mult < 1) return `${mult.toFixed(2)}×`;
    if (mult < 10) return `${mult.toFixed(1)}×`;
    return `${Math.round(mult)}×`;
  }

  // Fade slider (1..20 = seconds to fade out, 21 = off)
  function isFadeEnabled() {
    return state.fadeSeconds >= 1 && state.fadeSeconds <= 20;
  }

  function getFadeDurationSec() {
    return isFadeEnabled() ? state.fadeSeconds : Infinity;
  }

  function formatFadeSliderValue(val) {
    return val > 20 ? t("fadeOffShort") : `${val}s`;
  }

  // Cylindrical globe max radius: horizontal distance wraps around zoomedDims.w,
  // so the farthest longitude is always wrapW / 2 away (+ soft-edge fuzz padding)
  function computeMaxRadius(x, y) {
    const { viewW, viewH, zoomedDims } = SAL.Renderer.getDimensions();
    const wrapW = zoomedDims.w > 0 ? zoomedDims.w : viewW;
    const maxDx = wrapW / 2;
    const topEdge = zoomedDims.y;
    const bottomEdge = zoomedDims.y + (zoomedDims.h || viewH);
    const maxDy = Math.max(Math.abs(y - topEdge), Math.abs(bottomEdge - y));
    return Math.hypot(maxDx, maxDy) + 84;
  }

  function getContrastTextColor(hex) {
    if (!hex || hex[0] !== "#") return "#111827";
    const clean =
      hex.length === 4
        ? hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3]
        : hex.slice(1, 7);
    const r = parseInt(clean.slice(0, 2), 16) || 0;
    const g = parseInt(clean.slice(2, 4), 16) || 0;
    const b = parseInt(clean.slice(4, 6), 16) || 0;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return lum < 138 ? "#ffffff" : "#111827";
  }

  function getRegionDisplayColor(index) {
    if (index >= 12) {
      return SAL.OVERLAY_LAYERS[index - 12].color;
    }
    return state.activeColors[index];
  }

  function getButtonOffHex() {
    if (state.theme === "dark") return "#1c2332";
    if (state.theme === "cream") return "#fcf9f3";
    return "#ffffff";
  }

  function hexToRgbObj(hex) {
    if (!hex || hex[0] !== "#") return { r: 255, g: 255, b: 255 };
    const clean =
      hex.length === 4
        ? hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3]
        : hex.slice(1, 7);
    return {
      r: parseInt(clean.slice(0, 2), 16) || 0,
      g: parseInt(clean.slice(2, 4), 16) || 0,
      b: parseInt(clean.slice(4, 6), 16) || 0,
    };
  }

  function blendHex(fgHex, bgHex, alpha) {
    const a = Math.max(0, Math.min(1, alpha));
    const fg = hexToRgbObj(fgHex);
    const bg = hexToRgbObj(bgHex);
    const mix = (c1, c2) =>
      Math.round(c1 * a + c2 * (1 - a))
        .toString(16)
        .padStart(2, "0");
    return `#${mix(fg.r, bg.r)}${mix(fg.g, bg.g)}${mix(fg.b, bg.b)}`;
  }

  function getButtonOffBg() {
    if (state.theme === "dark") return "rgba(28, 35, 50, 0.9)";
    if (state.theme === "cream") return "rgba(252, 249, 243, 0.92)";
    return "rgba(255, 255, 255, 0.92)";
  }

  function getButtonOffText() {
    return state.theme === "dark" ? "#f3f4f6" : "#111827";
  }

  function describeHueName(hex) {
    const { r, g, b } = hexToRgbObj(hex);
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    if (d > 0.0001) {
      if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      else if (max === gn) h = ((bn - rn) / d + 2) * 60;
      else h = ((rn - gn) / d + 4) * 60;
    }
    const names = t("hueNames");
    if (!Array.isArray(names) || names.length === 0) return hex.toUpperCase();
    const bucket = Math.floor(((h + 15) % 360) / 30) % names.length;
    return names[bucket];
  }

  function updateRegionColorsPalette(forceRandomize = true) {
    if (state.colorMode === "predefined") {
      for (let i = 0; i < 12; i++) {
        state.activeColors[i] =
          state.theme === "dark"
            ? SAL.REGIONS[i].darkColor
            : SAL.REGIONS[i].color;
      }
    } else if (state.colorMode === "random" && forceRandomize) {
      for (let i = 0; i < 12; i++) {
        const h = (i * 30 + Math.random() * 24) % 360;
        const s = 0.72 + Math.random() * 0.24;
        const l =
          state.theme === "dark"
            ? 0.58 + Math.random() * 0.16
            : 0.34 + Math.random() * 0.18;
        state.activeColors[i] = hslToHex(h, s, l);
      }
    } else if (state.colorMode === "blue") {
      for (let i = 0; i < 12; i++) {
        if (state.theme === "dark") {
          const h = 212 + ((i * 7) % 24);
          const s = 0.8 + ((i % 3) * 0.06);
          const l = 0.62 + ((i % 4) * 0.05);
          state.activeColors[i] = hslToHex(h, s, l);
        } else {
          const h = 232 + ((i * 5) % 14);
          const s = 0.76 + ((i % 3) * 0.08);
          const l = 0.28 + ((i % 4) * 0.05);
          state.activeColors[i] = hslToHex(h, s, l);
        }
      }
    } else if (state.colorMode === "matrix") {
      for (let i = 0; i < 12; i++) {
        if (state.theme === "dark") {
          const h = 128 + ((i * 5) % 18);
          const s = 0.86 + ((i % 3) * 0.05);
          const l = 0.42 + ((i % 5) * 0.065);
          state.activeColors[i] = hslToHex(h, s, l);
        } else {
          const h = 132 + ((i * 5) % 16);
          const s = 0.72 + ((i % 3) * 0.06);
          const l = 0.22 + ((i % 4) * 0.05);
          state.activeColors[i] = hslToHex(h, s, l);
        }
      }
    } else if (state.colorMode === "christmas") {
      for (let i = 0; i < 12; i++) {
        const isRed = i % 2 === 0;
        const k = Math.floor(i / 2);
        if (state.theme === "dark") {
          if (isRed) {
            const h = (352 + k * 3) % 360;
            const s = 0.82 + ((k % 3) * 0.05);
            const l = 0.5 + ((k % 3) * 0.06);
            state.activeColors[i] = hslToHex(h, s, l);
          } else {
            const h = 132 + k * 4;
            const s = 0.68 + ((k % 3) * 0.06);
            const l = 0.42 + ((k % 3) * 0.06);
            state.activeColors[i] = hslToHex(h, s, l);
          }
        } else {
          if (isRed) {
            const h = (350 + k * 3) % 360;
            const s = 0.76 + ((k % 3) * 0.05);
            const l = 0.36 + ((k % 3) * 0.05);
            state.activeColors[i] = hslToHex(h, s, l);
          } else {
            const h = 134 + k * 4;
            const s = 0.66 + ((k % 3) * 0.06);
            const l = 0.24 + ((k % 3) * 0.05);
            state.activeColors[i] = hslToHex(h, s, l);
          }
        }
      }
    } else if (state.colorMode === "fire") {
      const fireHues = [2, 16, 30, 44, 6, 20, 34, 48, 10, 24, 38, 50];
      for (let i = 0; i < 12; i++) {
        const h = fireHues[i % fireHues.length];
        if (state.theme === "dark") {
          const s = 0.9 + ((i % 3) * 0.04);
          const l = 0.54 + ((i % 4) * 0.032);
          state.activeColors[i] = hslToHex(h, s, l);
        } else {
          const s = 0.86 + ((i % 3) * 0.04);
          const l = h >= 40 ? 0.44 : 0.43 + ((i % 3) * 0.025);
          state.activeColors[i] = hslToHex(h, s, l);
        }
      }
    } else if (state.colorMode === "white") {
      for (let i = 0; i < 12; i++) {
        state.activeColors[i] = state.theme === "dark" ? "#ffffff" : "#18181b";
      }
    }

    if (SAL.Renderer && typeof SAL.Renderer.setOriginsColors === "function") {
      SAL.Renderer.setOriginsColors(state.activeColors);
    }
  }

  function hslToHex(h, s, l) {
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) =>
      l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    const toHex = (x) =>
      Math.round(x * 255)
        .toString(16)
        .padStart(2, "0");
    return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
  }

  function calculateDefaultOrigin(index) {
    const { viewW, viewH, zoomedDims } = SAL.Renderer.getDimensions();
    if (index >= 12) {
      return { x: Math.round(viewW / 2), y: Math.round(viewH / 2) };
    }
    if (state.originMode === "random") {
      return {
        x: Math.round(zoomedDims.x + Math.random() * zoomedDims.w),
        y: Math.round(zoomedDims.y + Math.random() * zoomedDims.h),
      };
    }
    if (state.originMode === "center") {
      return {
        x: Math.round(zoomedDims.x + zoomedDims.w / 2),
        y: Math.round(zoomedDims.y + zoomedDims.h / 2),
      };
    }
    // "predefined" (historical home)
    const reg = SAL.REGIONS[index];
    const scale = zoomedDims.w / SAL.MAP_WIDTH;
    return {
      x: Math.round(reg.originX * scale + zoomedDims.x),
      y: Math.round(reg.originY * scale + zoomedDims.y),
    };
  }

  function bringRegionToFront(index) {
    if (index >= 12) return;
    const order = state.regions
      .slice(0, 12)
      .sort((a, b) => a.zIndex - b.zIndex)
      .map((r) => r.id)
      .filter((id) => id !== index);
    order.push(index);

    order.forEach((id, pos) => {
      const z = 10 + pos;
      state.regions[id].zIndex = z;
      SAL.Renderer.setCanvasZIndex(id, z);
    });
  }

  // --- UI Synchronization ---
  function showToast(msg, duration = 1400) {
    if (!dom.toast) return;
    dom.toast.textContent = msg;
    dom.toast.classList.add("visible");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.classList.remove("visible");
      toastTimer = null;
    }, duration);
  }

  function updateRegionPillStyle(index) {
    const btn = dom.regionButtons[index];
    if (!btn) return;
    const r = state.regions[index];

    // Overlay buttons (Borders & Regions) use standard menu button styling
    if (index >= 12) {
      btn.style.background = "";
      btn.style.color = "";
      btn.style.borderColor = "";
      btn.classList.toggle(
        "is-active",
        r.phase === "shown" || r.phase === "revealing",
      );
      return;
    }

    const baseColor = getRegionDisplayColor(index);
    const offBg = getButtonOffBg();
    const offHex = getButtonOffHex();
    const opacity = r.opacity !== undefined ? r.opacity : 1;
    const fadedFill =
      opacity < 0.995 ? blendHex(baseColor, offHex, opacity) : baseColor;
    const fadedBorder =
      opacity < 0.995
        ? blendHex(baseColor, offHex, 0.35 + opacity * 0.65)
        : baseColor;

    btn.style.borderColor = fadedBorder;
    btn.classList.toggle("is-frozen", r.frozen);

    if (r.phase === "hidden" || r.radius <= 0) {
      btn.style.background = offBg;
      btn.style.color = getButtonOffText();
      btn.style.borderColor = baseColor;
    } else if (r.phase === "shown") {
      btn.style.background = fadedFill;
      btn.style.color = getContrastTextColor(fadedFill);
    } else {
      const pct =
        r.maxRadius > 0
          ? Math.max(0, Math.min(100, (r.radius / r.maxRadius) * 100))
          : 0;
      btn.style.background = `linear-gradient(to right, ${fadedFill} ${pct.toFixed(1)}%, ${offBg} ${pct.toFixed(1)}%)`;
      btn.style.color =
        pct > 50 ? getContrastTextColor(fadedFill) : getButtonOffText();
    }
  }

  function updateAllRegionPillStyles() {
    for (let i = 0; i < 14; i++) {
      updateRegionPillStyle(i);
    }
  }

  function syncToolbarStates() {
    dom.menuToggleBtn.classList.toggle("is-active", state.isMenuVisible);
    if (dom.menuPanel) {
      dom.menuPanel.classList.toggle("hidden", !state.isMenuVisible);
    }
    const tabRows = [
      ["sliders", dom.slidersRow],
      ["audio", dom.controlsRow],
      ["visuals", dom.visualsRow],
      ["scripts", dom.regionsRow],
    ];
    for (const [tabKey, rowEl] of tabRows) {
      if (rowEl) {
        rowEl.classList.toggle("is-tab-active", state.activeMenuTab === tabKey);
      }
    }
    if (dom.menuTabButtons) {
      for (const btn of dom.menuTabButtons) {
        const active = btn.dataset.menuTab === state.activeMenuTab;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", String(active));
      }
    }

    dom.autoplayBtn.classList.toggle("is-active", state.isAutoPlaying);
    syncAllDropdowns();
    dom.soundBtn.classList.toggle("is-active", SAL.Audio.isEnabled());
    dom.infoBtn.classList.toggle("is-active", state.helpVisible);
    dom.fullscreenBtn.classList.toggle("is-active", state.galleryMode);
    if (dom.mode3dBtn) {
      dom.mode3dBtn.classList.toggle("is-active", state.is3DMode);
      dom.mode3dBtn.setAttribute("aria-pressed", String(state.is3DMode));
    }

    // Pause button shows Resume if any region is frozen and none are actively moving
    const anyMoving = state.regions
      .slice(0, 12)
      .some((r) => (r.phase === "revealing" || r.phase === "hiding") && !r.frozen);
    const anyFrozen = state.regions.slice(0, 12).some((r) => r.frozen);
    dom.pauseBtn.classList.toggle("is-active", anyFrozen && !anyMoving);
    const pauseLabel = dom.pauseBtn.querySelector(".btn-label");
    if (pauseLabel) {
      pauseLabel.textContent = anyFrozen && !anyMoving ? t("resume") : t("pause");
    }

    dom.customTextInput.classList.toggle("hidden", state.textMode !== "custom");
    if (document.activeElement !== dom.speedSlider) {
      dom.speedSlider.value = String(state.speedSlider);
    }
    if (document.activeElement !== dom.fontSlider) {
      dom.fontSlider.value = String(state.fontSize);
    }
    if (document.activeElement !== dom.volumeSlider) {
      dom.volumeSlider.value = String(state.volume);
    }
    if (dom.fadeSlider && document.activeElement !== dom.fadeSlider) {
      dom.fadeSlider.value = String(state.fadeSeconds);
    }
    dom.fontVal.textContent = `${state.fontSize}px`;
    dom.speedVal.textContent = getSpeedMultiplierLabel();
    dom.volumeVal.textContent = `${state.volume}%`;
    if (dom.fadeVal) dom.fadeVal.textContent = formatFadeSliderValue(state.fadeSeconds);
  }

  function applyTheme() {
    document.body.dataset.theme = state.theme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const map = { light: "#ffffff", cream: "#f5efe3", dark: "#0c1018" };
      metaTheme.setAttribute("content", map[state.theme] || "#f5efe3");
    }
  }

  function applyTranslations() {
    document.title = t("appTitle").toUpperCase();
    document.documentElement.lang = state.lang;

    // Button labels
    const mapLabels = {
      menu: dom.menuToggleBtn,
      mode3d: dom.mode3dBtn,
      info: dom.infoBtn,
      autorun: dom.autoplayBtn,
      sound: dom.soundBtn,
      clear: dom.clearBtn,
      replant: dom.replantBtn,
      pause: dom.pauseBtn,
      save: dom.saveBtn,
      fullscreen: dom.fullscreenBtn,
    };
    for (const [key, btn] of Object.entries(mapLabels)) {
      if (!btn) continue;
      const span = btn.querySelector(".btn-label");
      if (span) span.textContent = t(key);
    }

    const langLabel = dom.langBtn.querySelector(".btn-label");
    if (langLabel) {
      langLabel.textContent = state.lang.toUpperCase();
    } else {
      dom.langBtn.textContent = state.lang.toUpperCase();
    }
    dom.speedLabel.textContent = t("slow");
    dom.fontLabel.textContent = t("small");
    dom.volumeLabel.textContent = t("volume");
    if (dom.fadeLabel) dom.fadeLabel.textContent = t("fade");
    dom.customTextInput.placeholder = t("customPlaceholder");
    if (dom.globeLoaderText) {
      dom.globeLoaderText.textContent = t("toast3dLoading");
    }

    if (dom.menuTabButtons) {
      const tabLabelMap = {
        sliders: t("tabSliders"),
        audio: t("tabAudio"),
        visuals: t("tabVisuals"),
        scripts: t("tabScripts"),
      };
      for (const btn of dom.menuTabButtons) {
        const key = btn.dataset.menuTab;
        if (tabLabelMap[key]) btn.textContent = tabLabelMap[key];
      }
    }

    // Re-render all 8 unified upward custom dropdowns
    renderAllDropdownMenus();

    // Overlay buttons
    dom.regionButtons[12].querySelector(".btn-label").textContent = t("borders");
    dom.regionButtons[13].querySelector(".btn-label").textContent = t("regions");

    // Script pills
    for (let i = 0; i < SAL.REGIONS.length; i++) {
      const btn = dom.regionButtons[i];
      if (!btn) continue;
      const lbl = btn.querySelector(".btn-label");
      if (lbl) lbl.textContent = SAL.REGIONS[i].name[state.lang];
    }

    // Full descriptive tooltips (replacing shortcut-only hints)
    const tips = t("tooltips");
    if (tips) {
      dom.menuToggleBtn.title = tips.menu;
      if (dom.mode3dBtn) dom.mode3dBtn.title = tips.mode3d;
      dom.infoBtn.title = tips.info;
      dom.autoplayBtn.title = tips.autorun;
      if (dom.presetBtn) dom.presetBtn.title = tips.presetSelect;
      if (dom.melodyBtn) dom.melodyBtn.title = tips.melodySelect;
      dom.soundBtn.title = tips.sound;
      dom.pauseBtn.title = tips.pause;
      dom.clearBtn.title = tips.clear;
      dom.replantBtn.title = tips.replant;
      dom.saveBtn.title = tips.save;
      dom.recordBtn.title = tips.record;
      dom.fullscreenBtn.title = tips.fullscreen;
      dom.langBtn.title = tips.lang;

      dom.textModeBtn.title = tips.textModeSelect;
      dom.customTextInput.title = tips.customTextInput;
      dom.instrumentBtn.title = tips.instrumentSelect;
      dom.scaleBtn.title = tips.scaleSelect;
      dom.colorBtn.title = tips.colorSelect;
      dom.originBtn.title = tips.originSelect;
      dom.fontBtn.title = tips.fontSelect;
      dom.themeBtn.title = tips.themeSelect;

      if (dom.volumeGroup) dom.volumeGroup.title = tips.volumeSlider;
      dom.volumeSlider.title = tips.volumeSlider;
      if (dom.speedGroup) dom.speedGroup.title = tips.speedSlider;
      dom.speedSlider.title = tips.speedSlider;
      if (dom.fontGroup) dom.fontGroup.title = tips.fontSlider;
      dom.fontSlider.title = tips.fontSlider;
      if (dom.fadeGroup) dom.fadeGroup.title = tips.fade;
      if (dom.fadeSlider) dom.fadeSlider.title = tips.fade;

      dom.regionButtons[12].title = tips.borders;
      dom.regionButtons[13].title = tips.regions;
      for (let i = 0; i < SAL.REGIONS.length; i++) {
        const btn = dom.regionButtons[i];
        if (btn) {
          btn.title = `${tips.regionPill}${SAL.REGIONS[i].name[state.lang]}.`;
        }
      }
    }

    // Help modal content
    renderHelpModalContent();
    if (lastHoveredRegion !== null && dom.scriptCard.classList.contains("visible")) {
      showScriptCard(lastHoveredRegion);
    }
    syncToolbarStates();
  }

  // --- Unified Custom Upward Dropdowns (10 controls) ---
  function getDropdownSpecs() {
    return [
      {
        id: "preset",
        wrap: dom.presetDropdown,
        btn: dom.presetBtn,
        menu: dom.presetMenu,
        value: state.activePresetKey || "",
        isActive: Boolean(state.activePresetKey && state.isAutoPlaying),
        buttonLabel:
          state.activePresetKey && SAL.PRESETS && SAL.PRESETS[state.activePresetKey]
            ? `✦ ${SAL.PRESETS[state.activePresetKey].name[state.lang]}`
            : t("presetPrefix"),
        items: (SAL.PRESET_KEYS || []).map((key) => ({
          value: key,
          label: SAL.PRESETS[key].name[state.lang],
          badge: "✦",
        })),
        onSelect: (val) => applyPreset(val),
      },
      {
        id: "melody",
        wrap: dom.melodyDropdown,
        btn: dom.melodyBtn,
        menu: dom.melodyMenu,
        value: state.isMelodyPlaying ? state.activeMelodyKey : "",
        isActive: state.isMelodyPlaying,
        buttonLabel:
          state.isMelodyPlaying && SAL.MELODIES[state.activeMelodyKey]
            ? `♪ ${SAL.MELODIES[state.activeMelodyKey].name[state.lang]}`
            : `${t("melodyPrefix")}: ${t("melodyOff")}`,
        items: [
          { value: "", label: t("melodyOff") },
          ...SAL.MELODY_KEYS.map((key) => ({
            value: key,
            label: SAL.MELODIES[key].name[state.lang],
            badge: "♪",
          })),
        ],
        onSelect: (val) => selectMelody(val),
      },
      {
        id: "instrument",
        wrap: dom.instrumentDropdown,
        btn: dom.instrumentBtn,
        menu: dom.instrumentMenu,
        value: state.instrument,
        isActive: false,
        buttonLabel: stripShortcutTag(
          t(
            {
              ethereal: "instEthereal",
              kalimba: "instKalimba",
              harp: "instHarp",
              pad: "instPad",
            }[state.instrument] || "instEthereal",
          ),
        ),
        items: [
          { value: "ethereal", label: shortOptionLabel(t("instEthereal")) },
          { value: "kalimba", label: shortOptionLabel(t("instKalimba")) },
          { value: "harp", label: shortOptionLabel(t("instHarp")) },
          { value: "pad", label: shortOptionLabel(t("instPad")) },
        ],
        onSelect: (val) => setInstrument(val),
      },
      {
        id: "scale",
        wrap: dom.scaleDropdown,
        btn: dom.scaleBtn,
        menu: dom.scaleMenu,
        value: state.scale,
        isActive: false,
        buttonLabel: stripShortcutTag(
          t(
            {
              major: "scaleMajor",
              pentatonic: "scalePentatonic",
              minor: "scaleMinor",
            }[state.scale] || "scaleMajor",
          ),
        ),
        items: [
          { value: "major", label: shortOptionLabel(t("scaleMajor")) },
          { value: "pentatonic", label: shortOptionLabel(t("scalePentatonic")) },
          { value: "minor", label: shortOptionLabel(t("scaleMinor")) },
        ],
        onSelect: (val) => setScale(val),
      },
      {
        id: "text",
        wrap: dom.textModeDropdown,
        btn: dom.textModeBtn,
        menu: dom.textModeMenu,
        value: state.textMode,
        isActive: false,
        buttonLabel: stripShortcutTag(
          t(
            {
              random: "textRandom",
              title: "textTitle",
              peace: "textPeace",
              custom: "textCustom",
            }[state.textMode] || "textRandom",
          ),
        ),
        items: [
          { value: "random", label: shortOptionLabel(t("textRandom")) },
          { value: "title", label: shortOptionLabel(t("textTitle")) },
          { value: "peace", label: shortOptionLabel(t("textPeace")) },
          { value: "custom", label: shortOptionLabel(t("textCustom")) },
        ],
        onSelect: (val) => setTextMode(val),
      },
      {
        id: "font",
        wrap: dom.fontDropdown,
        btn: dom.fontBtn,
        menu: dom.fontMenu,
        value: state.fontFamily,
        isActive: false,
        buttonLabel: stripShortcutTag(
          t(
            {
              "sans-serif": "fontSans",
              serif: "fontSerif",
              monospace: "fontMono",
              cursive: "fontCursive",
              fantasy: "fontFantasy",
            }[state.fontFamily] || "fontSans",
          ),
        ),
        items: [
          {
            value: "sans-serif",
            label: shortOptionLabel(t("fontSans")),
            fontFamily: '"Noto Sans", Arial, sans-serif',
          },
          {
            value: "serif",
            label: shortOptionLabel(t("fontSerif")),
            fontFamily: '"Noto Serif", Georgia, serif',
          },
          {
            value: "monospace",
            label: shortOptionLabel(t("fontMono")),
            fontFamily: "Menlo, Consolas, monospace",
          },
          {
            value: "cursive",
            label: shortOptionLabel(t("fontCursive")),
            fontFamily: "cursive",
          },
          {
            value: "fantasy",
            label: shortOptionLabel(t("fontFantasy")),
            fontFamily: "fantasy",
          },
        ],
        onSelect: (val) => setFontFamily(val),
      },
      {
        id: "color",
        wrap: dom.colorDropdown,
        btn: dom.colorBtn,
        menu: dom.colorMenu,
        value: state.colorMode,
        isActive: false,
        buttonLabel: stripShortcutTag(
          t(
            {
              predefined: "colorPredefined",
              random: "colorRandom",
              blue: "colorBlue",
              matrix: "colorMatrix",
              christmas: "colorChristmas",
              fire: "colorFire",
              white: "colorWhite",
            }[state.colorMode] || "colorPredefined",
          ),
        ),
        items: [
          { value: "predefined", label: shortOptionLabel(t("colorPredefined")) },
          { value: "random", label: shortOptionLabel(t("colorRandom")) },
          { value: "blue", label: shortOptionLabel(t("colorBlue")) },
          { value: "matrix", label: shortOptionLabel(t("colorMatrix")) },
          { value: "christmas", label: shortOptionLabel(t("colorChristmas")) },
          { value: "fire", label: shortOptionLabel(t("colorFire")) },
          { value: "white", label: shortOptionLabel(t("colorWhite")) },
        ],
        onSelect: (val) => setColorMode(val),
      },
      {
        id: "theme",
        wrap: dom.themeDropdown,
        btn: dom.themeBtn,
        menu: dom.themeMenu,
        value: state.theme,
        isActive: false,
        buttonLabel: stripShortcutTag(
          t(
            {
              light: "themeLight",
              cream: "themeCream",
              dark: "themeDark",
            }[state.theme] || "themeDark",
          ),
        ),
        items: [
          { value: "light", label: shortOptionLabel(t("themeLight")) },
          { value: "cream", label: shortOptionLabel(t("themeCream")) },
          { value: "dark", label: shortOptionLabel(t("themeDark")) },
        ],
        onSelect: (val) => setTheme(val),
      },
      {
        id: "origin",
        wrap: dom.originDropdown,
        btn: dom.originBtn,
        menu: dom.originMenu,
        value: state.originMode,
        isActive: false,
        buttonLabel: stripShortcutTag(
          t(
            {
              center: "originCenter",
              predefined: "originPredefined",
              random: "originRandom",
            }[state.originMode] || "originPredefined",
          ),
        ),
        items: [
          { value: "center", label: shortOptionLabel(t("originCenter")) },
          { value: "predefined", label: shortOptionLabel(t("originPredefined")) },
          { value: "random", label: shortOptionLabel(t("originRandom")) },
        ],
        onSelect: (val) => setOriginMode(val),
      },
      {
        id: "record",
        wrap: dom.recordDropdown,
        btn: dom.recordBtn,
        menu: dom.recordMenu,
        value: String(state.recordDurationSec),
        isActive: false,
        buttonLabel:
          SAL.Renderer && SAL.Renderer.isRecordingVideo()
            ? `● ${state.recordSecondsLeft}s`
            : `${t("record")}: ${state.recordDurationSec}s`,
        items: [5, 10, 20, 30, 60].map((sec) => ({
          value: String(sec),
          label: `${sec} s (MP4)`,
        })),
        onSelect: (val) => {
          const sec = parseInt(val, 10) || 5;
          state.recordDurationSec = sec;
          handleRecordVideo(sec);
        },
      },
    ];
  }

  function clampDropdownMenu(menu) {
    if (!menu) return;
    menu.style.marginLeft = "0px";
    const rect = menu.getBoundingClientRect();
    const pad = 8;
    if (rect.left < pad) {
      menu.style.marginLeft = `${Math.ceil(pad - rect.left)}px`;
    } else if (rect.right > window.innerWidth - pad) {
      menu.style.marginLeft = `${Math.floor(window.innerWidth - pad - rect.right)}px`;
    }
  }

  function renderAllDropdownMenus() {
    for (const spec of getDropdownSpecs()) {
      if (!spec.menu) continue;
      spec.menu.innerHTML = "";
      for (const item of spec.items) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ui-dropdown-item";
        btn.setAttribute("role", "option");
        btn.dataset.value = item.value;
        if (item.fontFamily) btn.style.fontFamily = item.fontFamily;

        const isSelected = item.value === spec.value;
        btn.classList.toggle("is-selected", isSelected);
        btn.setAttribute("aria-selected", String(isSelected));

        const nameSpan = document.createElement("span");
        nameSpan.textContent = item.label;
        btn.appendChild(nameSpan);

        if (isSelected) {
          const checkSpan = document.createElement("span");
          checkSpan.textContent = item.badge || "✓";
          btn.appendChild(checkSpan);
        }

        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          closeAllDropdowns();
          spec.onSelect(item.value);
        });
        spec.menu.appendChild(btn);
      }
    }
  }

  function syncAllDropdowns() {
    for (const spec of getDropdownSpecs()) {
      const isOpen = state.openDropdown === spec.id;
      if (spec.btn) {
        spec.btn.classList.toggle("is-active", spec.isActive || isOpen);
        spec.btn.setAttribute("aria-expanded", String(isOpen));
        const lbl = spec.btn.querySelector(".btn-label");
        if (lbl) lbl.textContent = spec.buttonLabel;
      }
      if (spec.menu) {
        spec.menu.classList.toggle("hidden", !isOpen);
        if (isOpen) {
          clampDropdownMenu(spec.menu);
        }
        spec.menu.querySelectorAll(".ui-dropdown-item").forEach((el) => {
          const selected = el.dataset.value === spec.value;
          el.classList.toggle("is-selected", selected);
          el.setAttribute("aria-selected", String(selected));
        });
      }
    }
  }

  function toggleDropdown(id) {
    state.openDropdown = state.openDropdown === id ? null : id;
    if (state.openDropdown) {
      renderAllDropdownMenus();
    }
    syncToolbarStates();
    resetIdleTimer();
  }

  function closeAllDropdowns() {
    if (!state.openDropdown) return;
    state.openDropdown = null;
    syncToolbarStates();
    resetIdleTimer();
  }

  function renderHelpModalContent() {
    dom.helpTitle.textContent = t("helpTitle");
    dom.helpSubtitle.textContent = t("helpSubtitle");
    dom.helpIntro.textContent = t("helpIntro");
    dom.helpControlsHeading.textContent = t("helpControlsHeading");
    dom.helpShortcutsHeading.textContent = t("helpShortcutsHeading");
    dom.helpCloseBtn.textContent = t("close");

    dom.helpControlsList.innerHTML = "";
    for (const [label, desc] of t("helpControls")) {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = `${label}: `;
      li.appendChild(strong);
      li.appendChild(document.createTextNode(desc));
      dom.helpControlsList.appendChild(li);
    }

    dom.helpShortcutsList.innerHTML = "";
    for (const [kbd, desc] of t("helpShortcuts")) {
      const li = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = kbd;
      li.appendChild(code);
      li.appendChild(document.createTextNode(desc));
      dom.helpShortcutsList.appendChild(li);
    }
  }

  // --- Cultural Script Hover Card ---
  function updateScriptCardSide(clientX) {
    if (!dom.topHud || typeof clientX !== "number") return;
    dom.topHud.classList.toggle("card-right", clientX < window.innerWidth * 0.5);
  }

  function showScriptCard(regionIndex, autoHideMs = null, pointerX = null) {
    if (isTouchDevice() || state.originMode === "random") return;
    if (regionIndex < 0 || regionIndex >= SAL.REGIONS.length) return;
    if (typeof pointerX === "number") {
      updateScriptCardSide(pointerX);
    }
    if (hoverHideTimer) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
    lastHoveredRegion = regionIndex;
    const reg = SAL.REGIONS[regionIndex];
    const color = getRegionDisplayColor(regionIndex);
    const sampleText =
      typeof reg.sample === "string"
        ? reg.sample
        : reg.sample[state.lang] || reg.sample.en;

    dom.cardSwatch.style.backgroundColor = color;
    dom.cardTitle.textContent = reg.name[state.lang];
    dom.cardType.textContent = reg.scriptType[state.lang];
    if (dom.cardNote) {
      const note = SAL.Audio.getNoteName(regionIndex);
      dom.cardNote.textContent = note ? `♪ ${note}` : "";
    }
    dom.cardSample.textContent = sampleText;
    dom.cardSample.style.color = color;

    if (state.colorMode === "blue") {
      dom.cardColorName.textContent = `${t("blueInkName")} (${color.toUpperCase()}) — `;
      dom.cardStory.textContent = t("blueInkStory");
    } else if (state.colorMode === "matrix") {
      dom.cardColorName.textContent = `${t("matrixName")} (${color.toUpperCase()}) — `;
      dom.cardStory.textContent = t("matrixStory");
    } else if (state.colorMode === "christmas") {
      dom.cardColorName.textContent = `${t("christmasName")} (${color.toUpperCase()}) — `;
      dom.cardStory.textContent = t("christmasStory");
    } else if (state.colorMode === "fire") {
      dom.cardColorName.textContent = `${t("fireName")} (${color.toUpperCase()}) — `;
      dom.cardStory.textContent = t("fireStory");
    } else if (state.colorMode === "white") {
      dom.cardColorName.textContent = `${t("whitePaletteName")} (${color.toUpperCase()}) — `;
      dom.cardStory.textContent = t("whitePaletteStory");
    } else if (state.colorMode === "random") {
      dom.cardColorName.textContent = `${describeHueName(color)} (${color.toUpperCase()}) — `;
      dom.cardStory.textContent = t("randomColorStory");
    } else {
      dom.cardColorName.textContent = `${reg.colorName[state.lang]} — `;
      dom.cardStory.textContent = reg.story[state.lang];
    }
    dom.scriptCard.classList.add("visible");

    if (typeof autoHideMs === "number" && autoHideMs > 0) {
      scheduleHideScriptCard(autoHideMs);
    }
  }

  function scheduleHideScriptCard(delayMs = 150) {
    if (hoverHideTimer) clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      dom.scriptCard.classList.remove("visible");
      hoverHideTimer = null;
    }, delayMs);
  }

  // --- Texture Regeneration ---
  async function regenerateTexturesAndRepaint(
    forceRandomizeColors = true,
    silent = false,
    yieldBetweenRegions = false,
  ) {
    if (isRegenerating) {
      pendingRegenerateArgs = [
        forceRandomizeColors,
        silent,
        yieldBetweenRegions,
      ];
      return;
    }
    isRegenerating = true;

    if (!silent) showToast(t("planting"), 15000);
    updateRegionColorsPalette(forceRandomizeColors);

    // Yield one frame so toast paints before canvas generation
    await new Promise((r) => requestAnimationFrame(r));

    try {
      const targetIs3D = state.is3DMode;
      await SAL.Renderer.regenerateTextures({
        colorMode: state.colorMode,
        theme: state.theme,
        fontSize: state.fontSize,
        fontFamily: state.fontFamily,
        textMode: state.textMode,
        customText: state.customText,
        lang: state.lang,
        activeColors: state.activeColors,
        is3DMode: targetIs3D,
        yieldBetweenRegions,
      });
      lastGeneratedIs3D = targetIs3D;

      SAL.Renderer.setOriginsColors(state.activeColors);

      for (let i = 0; i < 14; i++) {
        SAL.Renderer.drawLayer(i, state.regions[i]);
      }
      updateAllRegionPillStyles();
      if (lastHoveredRegion !== null && dom.scriptCard.classList.contains("visible")) {
        showScriptCard(lastHoveredRegion);
      }
      if (!silent) showToast(t("ready"), 1300);
    } finally {
      isRegenerating = false;
      if (pendingRegenerateArgs) {
        const nextArgs = pendingRegenerateArgs;
        pendingRegenerateArgs = null;
        regenerateTexturesAndRepaint(...nextArgs);
      } else if (lastGeneratedIs3D !== state.is3DMode) {
        regenerateTexturesAndRepaint(false, true);
      }
    }
  }

  // --- Animation Loop (60 FPS Delta-Time) ---
  function ensureAnimationLoop() {
    if (!animLoopRunning) {
      animLoopRunning = true;
      lastFrameTime = performance.now();
      requestAnimationFrame(tick);
    }
  }

  // Check whether the cylindrical union of active reveal waves covers the entire map
  function wavesCoverFullMap(waves) {
    if (!waves || waves.length === 0) return false;
    for (let i = 0; i < waves.length; i++) {
      if (waves[i].radius >= waves[i].maxRadius) return true;
    }
    if (waves.length < 2) return false;

    const { viewW, viewH, zoomedDims } = SAL.Renderer.getDimensions();
    const mapX = zoomedDims.w > 0 ? zoomedDims.x : 0;
    const mapY = zoomedDims.h > 0 ? zoomedDims.y : 0;
    const mapW = zoomedDims.w > 0 ? zoomedDims.w : viewW;
    const mapH = zoomedDims.h > 0 ? zoomedDims.h : viewH;

    // Precompute solid inner radius squared for each wave
    const solidR2 = waves.map((w) => {
      const fuzz = Math.min(84, w.radius * 0.45 + 18);
      const solid = Math.max(0, w.radius - fuzz * 0.75);
      return solid * solid;
    });

    const cols = 14;
    const rows = 9;
    for (let gy = 0; gy <= rows; gy++) {
      const py = mapY + (gy / rows) * mapH;
      for (let gx = 0; gx <= cols; gx++) {
        const px = mapX + (gx / cols) * mapW;
        let covered = false;
        for (let i = 0; i < waves.length; i++) {
          const w = waves[i];
          const rawDx = Math.abs(px - w.x);
          const dx = Math.min(rawDx, Math.abs(mapW - rawDx));
          const dy = py - w.y;
          if (dx * dx + dy * dy <= solidR2[i]) {
            covered = true;
            break;
          }
        }
        if (!covered) return false;
      }
    }
    return true;
  }

  function isScriptActive(i) {
    const r = state.regions[i];
    return Boolean(r && (r.phase !== "hidden" || r.radius > 0));
  }

  function anyScriptActive() {
    for (let i = 0; i < 12; i++) {
      if (isScriptActive(i)) return true;
    }
    return false;
  }

  function getOriginTargetAlpha(i) {
    if (state.originMode !== "predefined") return 0;
    return isScriptActive(i) ? 0 : 1;
  }

  function tick(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    const { viewW } = SAL.Renderer.getDimensions();
    let anyActive = false;

    for (let i = 0; i < 14; i++) {
      const r = state.regions[i];
      let needsRedraw = false;

      // Gradual fading to full disappearance (opacity 1 -> 0) governed by fadeSeconds slider (1..20s, 21 = off)
      if (
        isFadeEnabled() &&
        i < 12 &&
        r.radius > 0 &&
        (r.phase === "shown" || (r.phase !== "hiding" && (r.zIndex < 21 || r.opacity < 1)))
      ) {
        r.opacity = Math.max(0, r.opacity - dt / getFadeDurationSec());
        needsRedraw = true;
        if (r.opacity <= 0) {
          r.phase = "hidden";
          r.radius = 0;
          r.waves = [];
          r.frozen = false;
          r.opacity = 1;
          SAL.Audio.stopTone(i);
        } else {
          anyActive = true;
        }
        updateRegionPillStyle(i);
      }

      if ((r.phase === "revealing" || r.phase === "hiding") && !r.frozen) {
        const effectiveDuration =
          r.customDurationSec !== null
            ? r.customDurationSec
            : getRevealDurationSec();
        const pan = viewW > 0 ? (r.clickX / viewW) * 1.5 - 0.75 : 0;

        if (r.phase === "revealing") {
          if (r.waves && r.waves.length > 0) {
            let maxRatio = 0;
            let bestR = 0;
            let bestMax = r.maxRadius || 1;
            for (let wIdx = 0; wIdx < r.waves.length; wIdx++) {
              const w = r.waves[wIdx];
              const wStep = (w.maxRadius / Math.max(0.12, effectiveDuration)) * dt;
              w.radius = Math.min(w.maxRadius, w.radius + wStep);
              const ratio = w.maxRadius > 0 ? w.radius / w.maxRadius : 1;
              if (ratio > maxRatio) {
                maxRatio = ratio;
                bestR = w.radius;
                bestMax = w.maxRadius;
              }
            }
            r.radius = bestR;
            r.maxRadius = bestMax;

            if (wavesCoverFullMap(r.waves)) {
              r.radius = r.maxRadius;
              r.waves = [];
              r.phase = "shown";
              SAL.Audio.stopTone(i);
              if (isFadeEnabled() && i < 12) {
                anyActive = true;
              }
            } else {
              SAL.Audio.updateTone(i, maxRatio, true, pan, {
                exactPitch: state.isMelodyPlaying,
                frequency: r.overrideFreq,
              });
              anyActive = true;
            }
          } else {
            const step = (r.maxRadius / Math.max(0.12, effectiveDuration)) * dt;
            r.radius += step;
            if (r.radius >= r.maxRadius) {
              r.radius = r.maxRadius;
              r.phase = "shown";
              SAL.Audio.stopTone(i);
              if (isFadeEnabled() && i < 12) {
                anyActive = true;
              }
            } else {
              const progress = r.maxRadius > 0 ? r.radius / r.maxRadius : 0;
              SAL.Audio.updateTone(i, progress, true, pan, {
                exactPitch: state.isMelodyPlaying,
                frequency: r.overrideFreq,
              });
              anyActive = true;
            }
          }
        } else if (r.phase === "hiding") {
          if (r.waves && r.waves.length > 0) {
            let maxR = 0;
            let maxRatio = 0;
            for (let wIdx = r.waves.length - 1; wIdx >= 0; wIdx--) {
              const w = r.waves[wIdx];
              const wStep = (w.maxRadius / Math.max(0.12, effectiveDuration)) * dt;
              w.radius = Math.max(0, w.radius - wStep);
              if (w.radius <= 0) {
                r.waves.splice(wIdx, 1);
              } else {
                if (w.radius > maxR) maxR = w.radius;
                const ratio = w.maxRadius > 0 ? w.radius / w.maxRadius : 0;
                if (ratio > maxRatio) maxRatio = ratio;
              }
            }
            r.radius = maxR;
            if (r.waves.length === 0 || r.radius <= 0) {
              r.radius = 0;
              r.waves = [];
              r.phase = "hidden";
              r.opacity = 1;
              SAL.Audio.stopTone(i);
            } else {
              SAL.Audio.updateTone(i, maxRatio, false, pan, {
                exactPitch: state.isMelodyPlaying,
                frequency: r.overrideFreq,
              });
              anyActive = true;
            }
          } else {
            const step = (r.maxRadius / Math.max(0.12, effectiveDuration)) * dt;
            r.radius -= step;
            if (r.radius <= 0) {
              r.radius = 0;
              r.phase = "hidden";
              r.opacity = 1;
              SAL.Audio.stopTone(i);
            } else {
              const progress = r.maxRadius > 0 ? r.radius / r.maxRadius : 0;
              SAL.Audio.updateTone(i, progress, false, pan, {
                exactPitch: state.isMelodyPlaying,
                frequency: r.overrideFreq,
              });
              anyActive = true;
            }
          }
        }
        needsRedraw = true;
        updateRegionPillStyle(i);
      }

      if (needsRedraw) {
        SAL.Renderer.drawLayer(i, r);
      }
    }

    // Smoothly update each script's origin dot individually:
    // visible only in "Home" origin mode and only while that script is hidden
    let originsChanged = false;
    for (let i = 0; i < 12; i++) {
      const target = getOriginTargetAlpha(i);
      const cur = originAlphas[i];
      if (Math.abs(cur - target) > 0.001) {
        const fadeDurationSec = target > cur ? 2.0 : 0.9;
        const delta = dt / fadeDurationSec;
        originAlphas[i] =
          target > cur
            ? Math.min(target, cur + delta)
            : Math.max(target, cur - delta);
        originsChanged = true;

        if (Math.abs(originAlphas[i] - target) > 0.001) {
          anyActive = true;
        }
      }
    }

    if (originsChanged) {
      SAL.Renderer.setOriginsOpacities(originAlphas);
    }

    if (anyActive) {
      requestAnimationFrame(tick);
    } else {
      animLoopRunning = false;
      syncToolbarStates();
    }
  }

  // --- Core Region Trigger Logic ---
  function pickRandomRegionForMapClick() {
    const hidden = state.regions.slice(0, 12).filter((r) => r.phase === "hidden");
    if (hidden.length > 0) {
      return hidden[Math.floor(Math.random() * hidden.length)].id;
    }
    const frozen = state.regions
      .slice(0, 12)
      .filter((r) => r.frozen && r.phase !== "hiding");
    if (frozen.length > 0) {
      return frozen[Math.floor(Math.random() * frozen.length)].id;
    }
    return Math.floor(Math.random() * 12);
  }

  function triggerRegion(index, options = {}) {
    const {
      fromMapClick = false,
      clientX = null,
      clientY = null,
      screenClientX = null,
      durationSec = null,
      reverseOnToggle = false,
      overrideFreq = null,
    } = options;

    // If user clicks map in "Anywhere" origin mode, pick a fresh random script at click point
    let targetIndex = index;
    if (fromMapClick && targetIndex < 12 && state.originMode === "random") {
      targetIndex = pickRandomRegionForMapClick();
    }

    const r = state.regions[targetIndex];
    if (!r) return;

    r.overrideFreq = overrideFreq;

    if (fromMapClick && clientX !== null && clientY !== null) {
      const clickMaxRadius = computeMaxRadius(clientX, clientY);
      const prevClickX = r.clickX;
      const prevClickY = r.clickY;
      r.clickX = clientX;
      r.clickY = clientY;
      r.frozen = false;

      if (r.phase === "shown") {
        // Region is already fully revealed: quickly collapse it into the clicked point
        r.waves = [];
        r.maxRadius = clickMaxRadius;
        r.radius = clickMaxRadius;
        r.customDurationSec = durationSec !== null ? durationSec : 0.55;
        r.phase = "hiding";
        SAL.Renderer.createRipple(clientX, clientY, {
          startRadius: Math.min(140, clickMaxRadius * 0.25),
          speed: 280,
          growing: false,
          color: getRegionDisplayColor(targetIndex),
        });
      } else if (r.phase === "revealing") {
        // Already revealing: add another simultaneous click-origin wave until fully revealed
        if (!r.waves || r.waves.length === 0) {
          r.waves = [
            {
              x: prevClickX,
              y: prevClickY,
              radius: r.radius,
              maxRadius: r.maxRadius || clickMaxRadius,
            },
          ];
        }
        if (r.waves.length >= 16) {
          r.waves.shift();
        }
        r.waves.push({
          x: clientX,
          y: clientY,
          radius: 0,
          maxRadius: clickMaxRadius,
        });
        r.customDurationSec = durationSec !== null ? durationSec : null;
        SAL.Renderer.createRipple(clientX, clientY, {
          startRadius: 6,
          speed: Math.max(240, clickMaxRadius * 0.45),
          growing: true,
          color: getRegionDisplayColor(targetIndex),
        });
      } else {
        // Hidden or currently hiding: start a fresh reveal wave from exact click point
        const wasHidden = r.phase === "hidden";
        r.maxRadius = clickMaxRadius;
        r.radius = 0;
        r.waves = [
          {
            x: clientX,
            y: clientY,
            radius: 0,
            maxRadius: clickMaxRadius,
          },
        ];
        r.opacity = 1;
        r.customDurationSec = durationSec !== null ? durationSec : null;
        r.phase = "revealing";
        if (wasHidden) {
          bringRegionToFront(targetIndex);
        }
        SAL.Renderer.createRipple(clientX, clientY, {
          startRadius: 6,
          speed: Math.max(240, clickMaxRadius * 0.45),
          growing: true,
          color: getRegionDisplayColor(targetIndex),
        });
      }
      showScriptCard(
        targetIndex,
        null,
        typeof screenClientX === "number" ? screenClientX : clientX,
      );
    } else {
      // Triggered from menu button, keyboard shortcut, autorun, or melody
      const isOverlay = targetIndex >= 12;
      r.customDurationSec =
        durationSec !== null ? durationSec : isOverlay ? 0.55 : null;

      if (r.phase === "hidden") {
        const origin = calculateDefaultOrigin(targetIndex);
        r.clickX = origin.x;
        r.clickY = origin.y;
        r.maxRadius = computeMaxRadius(r.clickX, r.clickY);
        r.radius = 0;
        r.waves = [
          {
            x: r.clickX,
            y: r.clickY,
            radius: 0,
            maxRadius: r.maxRadius,
          },
        ];
        r.opacity = 1;
        r.phase = "revealing";
        r.frozen = false;
        bringRegionToFront(targetIndex);
      } else if (r.phase === "shown") {
        r.waves = [];
        r.maxRadius = computeMaxRadius(r.clickX, r.clickY);
        r.phase = "hiding";
        r.frozen = false;
      } else if (r.phase === "revealing") {
        if (r.frozen) {
          r.frozen = false;
        } else if (reverseOnToggle) {
          r.phase = "hiding";
        } else {
          r.frozen = true;
          SAL.Audio.stopTone(targetIndex);
        }
      } else if (r.phase === "hiding") {
        if (r.frozen) {
          r.frozen = false;
        } else if (reverseOnToggle) {
          r.phase = "revealing";
        } else {
          r.frozen = true;
          SAL.Audio.stopTone(targetIndex);
        }
      }
    }

    updateRegionPillStyle(targetIndex);
    syncToolbarStates();
    ensureAnimationLoop();
  }

  // --- Controls & Modes ---
  function toggleMenu() {
    if (idleCollapseTimer) {
      clearTimeout(idleCollapseTimer);
      idleCollapseTimer = null;
    }
    if (pendingIdleMenuCollapse) {
      pendingIdleMenuCollapse = false;
      state.isMenuVisible = true;
    } else {
      state.isMenuVisible = !state.isMenuVisible;
    }
    if (!state.isMenuVisible) state.openDropdown = null;
    document.body.classList.remove("ui-idle", "kiosk-idle");
    resetIdleTimer();
    syncToolbarStates();
  }

  function setGlobeLoaderVisible(visible, text = null) {
    if (!dom.globeLoader) return;
    if (text && dom.globeLoaderText) {
      dom.globeLoaderText.textContent = text;
    }
    dom.globeLoader.classList.toggle("visible", Boolean(visible));
  }

  async function toggle3DMode(forceState = null) {
    if (isSwitching3D) return;
    const next = forceState !== null ? Boolean(forceState) : !state.is3DMode;
    if (next === state.is3DMode) return;

    if (next) {
      if (!SAL.Globe3D) {
        showToast(t("toast3dUnsupported"), 3200);
        return;
      }

      isSwitching3D = true;
      if (dom.mode3dBtn) dom.mode3dBtn.disabled = true;
      setGlobeLoaderVisible(true, t("toast3dLoading"));

      // Guarantee the loading overlay paints on screen before WebGL init & texture generation
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );

      try {
        // Reveal canvas before initializing WebGL so iOS Safari creates a valid backing layer
        document.body.classList.add("mode-3d");
        const ok = SAL.Globe3D.setActive(true);
        if (!ok) {
          document.body.classList.remove("mode-3d");
          showToast(t("toast3dUnsupported"), 3200);
          return;
        }
        state.is3DMode = true;
        const prevDims = SAL.Renderer.getDimensions();
        if (SAL.Renderer.setHighResMode(true)) {
          remapRegionsToNewDimensions(prevDims, SAL.Renderer.getDimensions());
        }
        syncToolbarStates();
        await regenerateTexturesAndRepaint(false, true, true);
        if (SAL.Globe3D.isActive()) {
          SAL.Globe3D.renderFrame();
        }
        showToast(t("toast3dOn"), 2400);
      } finally {
        setGlobeLoaderVisible(false);
        isSwitching3D = false;
        if (dom.mode3dBtn) dom.mode3dBtn.disabled = false;
      }
    } else {
      state.is3DMode = false;
      document.body.classList.remove("mode-3d");
      if (SAL.Globe3D) SAL.Globe3D.setActive(false);
      const prevDims = SAL.Renderer.getDimensions();
      if (SAL.Renderer.setHighResMode(false)) {
        remapRegionsToNewDimensions(prevDims, SAL.Renderer.getDimensions());
      }
      showToast(t("toast3dOff"), 1600);
      regenerateTexturesAndRepaint(false, true, true);
    }
    syncToolbarStates();
    resetIdleTimer();
  }

  function resetIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (idleCollapseTimer) {
      clearTimeout(idleCollapseTimer);
      idleCollapseTimer = null;
    }
    if (pendingIdleMenuCollapse) {
      pendingIdleMenuCollapse = false;
      if (state.isMenuVisible) {
        state.isMenuVisible = false;
        state.openDropdown = null;
        syncToolbarStates();
      }
    }
    document.body.classList.remove("ui-idle", "kiosk-idle");
    if (!state.helpVisible && !state.openDropdown) {
      idleTimer = setTimeout(() => {
        if (
          state.helpVisible ||
          state.openDropdown ||
          document.activeElement === dom.customTextInput
        ) {
          return;
        }
        document.body.classList.add("ui-idle");
        if (dom.scriptCard) {
          dom.scriptCard.classList.remove("visible");
        }
        if (state.galleryMode) {
          document.body.classList.add("kiosk-idle");
        }
        if (state.isMenuVisible) {
          pendingIdleMenuCollapse = true;
          idleCollapseTimer = setTimeout(() => {
            idleCollapseTimer = null;
            pendingIdleMenuCollapse = false;
            if (state.isMenuVisible) {
              state.isMenuVisible = false;
              state.openDropdown = null;
              syncToolbarStates();
            }
          }, 660);
        }
      }, 15000);
    }
  }

  function toggleFullscreen() {
    const isFs = Boolean(document.fullscreenElement);
    if (!state.galleryMode) {
      state.galleryMode = true;
      state.isMenuVisible = false;
      if (!isFs && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
      showToast(t("toastGalleryOn"), 2000);
    } else {
      state.galleryMode = false;
      document.body.classList.remove("kiosk-idle");
      if (isFs && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      showToast(t("toastGalleryOff"));
    }
    syncToolbarStates();
    resetIdleTimer();
  }

  function updateFadeSpeedFromSlider(rawVal) {
    const parsed = parseInt(rawVal, 10);
    if (Number.isNaN(parsed)) return;
    const clamped = Math.max(1, Math.min(21, parsed));
    state.fadeSeconds = clamped;
    if (clamped <= 20) {
      state.lastFadeSeconds = clamped;
      ensureAnimationLoop();
    }
    if (dom.fadeVal) dom.fadeVal.textContent = formatFadeSliderValue(state.fadeSeconds);
  }

  function toggleFadeOlder() {
    if (isFadeEnabled()) {
      state.lastFadeSeconds = state.fadeSeconds;
      state.fadeSeconds = 21;
    } else {
      state.fadeSeconds =
        state.lastFadeSeconds >= 1 && state.lastFadeSeconds <= 20
          ? state.lastFadeSeconds
          : 15;
      ensureAnimationLoop();
    }
    syncToolbarStates();
    showToast(
      isFadeEnabled()
        ? `${t("fade")}: ${state.fadeSeconds}s`
        : t("toastFadeOff"),
    );
  }

  function setTextMode(mode) {
    state.textMode = mode;
    if (mode === "custom") {
      state.activeMenuTab = "visuals";
    }
    syncToolbarStates();
    if (mode === "custom") {
      dom.customTextInput.focus();
      if (state.customText.trim()) {
        regenerateTexturesAndRepaint(false, false);
      }
      return;
    }
    regenerateTexturesAndRepaint(false, false);
  }

  function cycleTextMode() {
    const modes = ["random", "title", "peace", "custom"];
    const next = modes[(modes.indexOf(state.textMode) + 1) % modes.length];
    setTextMode(next);
  }

  function setInstrument(inst) {
    state.instrument = inst;
    SAL.Audio.setInstrument(inst);
    syncToolbarStates();
    const labelMap = {
      ethereal: t("instEthereal"),
      kalimba: t("instKalimba"),
      harp: t("instHarp"),
      pad: t("instPad"),
    };
    showToast((labelMap[inst] || inst).replace(/\s*\[.\]$/, ""));
  }

  function cycleInstrument() {
    const next =
      SAL.INSTRUMENTS[
        (SAL.INSTRUMENTS.indexOf(state.instrument) + 1) % SAL.INSTRUMENTS.length
      ];
    setInstrument(next);
  }

  function setScale(scaleKey) {
    state.scale = scaleKey;
    SAL.Audio.setScale(scaleKey);
    syncToolbarStates();
    if (lastHoveredRegion !== null && dom.scriptCard.classList.contains("visible")) {
      showScriptCard(lastHoveredRegion);
    }
    const labelMap = {
      major: t("scaleMajor"),
      pentatonic: t("scalePentatonic"),
      minor: t("scaleMinor"),
    };
    showToast((labelMap[scaleKey] || scaleKey).replace(/\s*\[.\]$/, ""));
  }

  function cycleScale() {
    const next =
      SAL.SCALE_KEYS[
        (SAL.SCALE_KEYS.indexOf(state.scale) + 1) % SAL.SCALE_KEYS.length
      ];
    setScale(next);
  }

  function updateVolumeFromSlider(rawVal) {
    const parsed = parseInt(rawVal, 10);
    if (Number.isNaN(parsed)) return;
    state.volume = Math.max(0, Math.min(100, parsed));
    SAL.Audio.setVolume(state.volume / 100);
    dom.volumeVal.textContent = `${state.volume}%`;
  }

  function toggleSound(fromUserGesture = true) {
    const next = !SAL.Audio.isEnabled();
    SAL.Audio.setEnabled(next, fromUserGesture);
    syncToolbarStates();
    if (fromUserGesture) {
      if (next && !SAL.Audio.isRunning()) {
        showToast(t("toastSoundWaiting"), 1600);
      } else {
        showToast(next ? t("toastSoundOn") : t("toastSoundOff"));
      }
    }
  }

  function toggleAutoplay(stopFromMelody = false) {
    if (state.isMelodyPlaying && !stopFromMelody) {
      stopMelody();
    }
    if (initialAutoPlayTimer) {
      clearTimeout(initialAutoPlayTimer);
      initialAutoPlayTimer = null;
    }
    if (autoPlayTimer) {
      clearTimeout(autoPlayTimer);
      autoPlayTimer = null;
    }
    state.isAutoPlaying = !state.isAutoPlaying;

    if (state.isAutoPlaying) {
      scheduleAutoPlayStep();
    }
    syncToolbarStates();
  }

  async function applyPreset(presetKey) {
    const preset = SAL.PRESETS && SAL.PRESETS[presetKey];
    if (!preset) return;

    if (state.isMelodyPlaying) stopMelody();
    if (initialAutoPlayTimer) {
      clearTimeout(initialAutoPlayTimer);
      initialAutoPlayTimer = null;
    }
    if (autoPlayTimer) {
      clearTimeout(autoPlayTimer);
      autoPlayTimer = null;
    }

    state.activePresetKey = presetKey;
    state.theme = preset.theme;
    state.colorMode = preset.colorMode;
    state.textMode = preset.textMode;
    if (preset.textMode === "custom") {
      state.customText = preset.customText || "";
      if (dom.customTextInput) dom.customTextInput.value = state.customText;
    }
    state.fontFamily = preset.fontFamily;
    state.fontSize = preset.fontSize;
    state.speedSlider = preset.speedSlider;
    state.fadeSeconds = preset.fadeSeconds;
    if (preset.fadeSeconds <= 20) {
      state.lastFadeSeconds = preset.fadeSeconds;
    }
    state.originMode = preset.originMode;
    if (state.originMode === "random" && dom.scriptCard) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      dom.scriptCard.classList.remove("visible");
    }

    if (preset.instrument) {
      state.instrument = preset.instrument;
      SAL.Audio.setInstrument(state.instrument);
    }
    if (preset.scale) {
      state.scale = preset.scale;
      SAL.Audio.setScale(state.scale);
    }

    applyTheme();
    updateRegionColorsPalette(preset.colorMode === "random");

    // Reset script layers so the new scene unfolds cleanly
    for (let i = 0; i < 12; i++) {
      const r = state.regions[i];
      r.phase = "hidden";
      r.frozen = false;
      r.radius = 0;
      r.waves = [];
      r.opacity = 1;
      r.customDurationSec = null;
      r.overrideFreq = null;
      SAL.Audio.stopTone(i);
    }

    // Apply preset borders state
    const borders = state.regions[12];
    const bOrigin = calculateDefaultOrigin(12);
    borders.clickX = bOrigin.x;
    borders.clickY = bOrigin.y;
    borders.maxRadius = computeMaxRadius(bOrigin.x, bOrigin.y);
    borders.waves = [];
    borders.frozen = false;
    if (preset.borders) {
      borders.radius = borders.maxRadius;
      borders.phase = "shown";
    } else {
      borders.radius = 0;
      borders.phase = "hidden";
    }

    // Clear full-regions overview overlay
    state.regions[13].phase = "hidden";
    state.regions[13].radius = 0;
    state.regions[13].waves = [];

    if (state.originMode === "predefined") {
      originAlphas.fill(1);
    } else {
      originAlphas.fill(0);
    }
    SAL.Renderer.setOriginsOpacities(originAlphas, state.activeColors);

    state.isAutoPlaying = true;
    syncToolbarStates();
    showToast(`${t("presetToastPrefix")}${preset.name[state.lang]}`, 2400);

    await regenerateTexturesAndRepaint(false, true);

    if (state.is3DMode && SAL.Globe3D && SAL.Globe3D.isActive()) {
      SAL.Globe3D.renderFrame();
    }

    if (state.isAutoPlaying && state.activePresetKey === presetKey) {
      scheduleAutoPlayStep();
    }
  }

  function cyclePreset() {
    if (!SAL.PRESET_KEYS || !SAL.PRESET_KEYS.length) return;
    const idx = state.activePresetKey
      ? SAL.PRESET_KEYS.indexOf(state.activePresetKey)
      : -1;
    const nextKey = SAL.PRESET_KEYS[(idx + 1) % SAL.PRESET_KEYS.length];
    applyPreset(nextKey);
  }

  function scheduleAutoPlayStep() {
    if (!state.isAutoPlaying) return;

    // Always trigger strictly one settled region per step, at a slightly livelier cadence
    let totalWeight = 0;
    const weights = [];
    for (let i = 0; i < 12; i++) {
      const phase = state.regions[i].phase;
      // Never interrupt a region mid-reveal or mid-collapse; only pick fully settled regions
      if (phase === "revealing" || phase === "hiding") {
        weights[i] = 0;
      } else {
        weights[i] = phase === "hidden" ? 5 : 4;
      }
      totalWeight += weights[i];
    }

    if (totalWeight > 0) {
      let roll = Math.random() * totalWeight;
      for (let i = 0; i < 12; i++) {
        roll -= weights[i];
        if (roll < 0) {
          triggerRegion(i, { fromMapClick: false, reverseOnToggle: false });
          break;
        }
      }
    }

    const baseInterval = Math.max(
      350,
      Math.min(2600, getRevealDurationSec() * 240),
    );
    autoPlayTimer = setTimeout(
      scheduleAutoPlayStep,
      Math.floor(Math.random() * baseInterval * 0.7) +
        Math.round(baseInterval * 0.45),
    );
  }

  function selectMelody(melodyKey) {
    if (!melodyKey) {
      if (state.isMelodyPlaying) {
        stopMelody();
        showToast(t("toastMelodyOff"));
      }
      return;
    }
    startMelody(melodyKey);
  }

  function cycleMelody() {
    const order = ["", ...SAL.MELODY_KEYS];
    const current = state.isMelodyPlaying ? state.activeMelodyKey : "";
    const next = order[(order.indexOf(current) + 1) % order.length];
    selectMelody(next);
  }

  function startMelody(melodyKey) {
    const melody = SAL.MELODIES[melodyKey];
    if (!melody) return;

    if (state.isMelodyPlaying && state.activeMelodyKey === melodyKey) {
      stopMelody();
      showToast(t("toastMelodyOff"));
      return;
    }

    stopMelody();
    if (initialAutoPlayTimer) {
      clearTimeout(initialAutoPlayTimer);
      initialAutoPlayTimer = null;
    }
    if (state.isAutoPlaying) {
      toggleAutoplay(true);
    }
    if (!SAL.Audio.isEnabled()) {
      SAL.Audio.setEnabled(true, true);
    } else {
      SAL.Audio.unlock();
    }

    state.isMelodyPlaying = true;
    state.activeMelodyKey = melodyKey;
    melodyIndex = 0;
    syncToolbarStates();
    showToast(`${t("toastMelodyOn")}${melody.name[state.lang]}`);
    playNextMelodyNote();
  }

  function playNextMelodyNote() {
    if (!state.isMelodyPlaying) return;
    const melody = SAL.MELODIES[state.activeMelodyKey];
    if (!melody || !melody.notes.length) return;

    const note = melody.notes[melodyIndex];
    const durationSec = Math.max(0.25, note.duration / 1000);

    note.regions.forEach((idx) => {
      const r = state.regions[idx];
      if (!r) return;
      if (r.phase === "revealing" || r.phase === "hiding") {
        SAL.Audio.stopTone(idx);
        r.phase = "hidden";
        r.radius = 0;
        r.frozen = false;
      }
      triggerRegion(idx, {
        fromMapClick: false,
        durationSec,
        overrideFreq: note.frequency || null,
      });
    });

    if (melodyToneTimer) clearTimeout(melodyToneTimer);
    melodyToneTimer = setTimeout(() => {
      note.regions.forEach((idx) => SAL.Audio.stopTone(idx));
    }, note.duration + 180);

    melodyIndex = (melodyIndex + 1) % melody.notes.length;
    melodyTimer = setTimeout(playNextMelodyNote, note.delay);
  }

  function stopMelody() {
    state.isMelodyPlaying = false;
    if (melodyTimer) {
      clearTimeout(melodyTimer);
      melodyTimer = null;
    }
    if (melodyToneTimer) {
      clearTimeout(melodyToneTimer);
      melodyToneTimer = null;
    }
    for (let i = 0; i < 14; i++) {
      state.regions[i].overrideFreq = null;
      if (i < 12) state.regions[i].customDurationSec = null;
    }
    SAL.Audio.stopAll();
    syncToolbarStates();
  }

  function clearAllRegions() {
    if (state.isMelodyPlaying) stopMelody();
    for (let i = 0; i < 12; i++) {
      const r = state.regions[i];
      if (r.phase !== "hidden") {
        r.frozen = false;
        r.phase = "hiding";
        r.customDurationSec = 0.65;
      }
    }
    syncToolbarStates();
    ensureAnimationLoop();
  }

  function togglePauseAll() {
    if (state.isMelodyPlaying) stopMelody();
    if (state.isAutoPlaying) {
      toggleAutoplay(false);
    }

    const anyMoving = state.regions
      .slice(0, 12)
      .some((r) => (r.phase === "revealing" || r.phase === "hiding") && !r.frozen);

    if (anyMoving) {
      for (let i = 0; i < 12; i++) {
        if (
          state.regions[i].phase === "revealing" ||
          state.regions[i].phase === "hiding"
        ) {
          state.regions[i].frozen = true;
          SAL.Audio.stopTone(i);
          updateRegionPillStyle(i);
        }
      }
      showToast(t("toastPaused"));
    } else {
      let resumedAny = false;
      for (let i = 0; i < 12; i++) {
        const r = state.regions[i];
        if (r.frozen) {
          r.frozen = false;
          r.customDurationSec = null;
          resumedAny = true;
          updateRegionPillStyle(i);
        }
      }
      if (!resumedAny) {
        // If nothing was frozen, animate all shown/hidden scripts gently
        for (let i = 0; i < 12; i++) {
          triggerRegion(i, { fromMapClick: false });
        }
      }
      showToast(t("toastResumed"));
      ensureAnimationLoop();
    }
    syncToolbarStates();
  }

  function setColorMode(mode) {
    state.colorMode = mode;
    syncToolbarStates();
    regenerateTexturesAndRepaint(true, false);
  }

  function cycleColorMode() {
    const modes = [
      "predefined",
      "random",
      "blue",
      "matrix",
      "christmas",
      "fire",
      "white",
    ];
    const next = modes[(modes.indexOf(state.colorMode) + 1) % modes.length];
    setColorMode(next);
  }

  function setOriginMode(mode) {
    state.originMode = mode;
    if (mode === "random" && dom.scriptCard) {
      if (hoverHideTimer) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      dom.scriptCard.classList.remove("visible");
    }
    syncToolbarStates();
    ensureAnimationLoop();
    const labelMap = {
      center: t("originCenter"),
      predefined: t("originPredefined"),
      random: t("originRandom"),
    };
    showToast(labelMap[mode] || mode);
  }

  function cycleOriginMode() {
    const modes = ["center", "predefined", "random"];
    const next = modes[(modes.indexOf(state.originMode) + 1) % modes.length];
    setOriginMode(next);
  }

  function setFontFamily(family) {
    state.fontFamily = family;
    syncToolbarStates();
    regenerateTexturesAndRepaint(false, false);
  }

  function cycleFontFamily() {
    const families = ["sans-serif", "serif", "monospace", "cursive", "fantasy"];
    const next =
      families[(families.indexOf(state.fontFamily) + 1) % families.length];
    setFontFamily(next);
  }

  function setTheme(theme) {
    state.theme = theme;
    applyTheme();
    syncToolbarStates();
    // Refresh colors for dark/light readability without changing random palette unless needed
    regenerateTexturesAndRepaint(state.colorMode === "random", true);
    const labelMap = {
      light: t("themeLight"),
      cream: t("themeCream"),
      dark: t("themeDark"),
    };
    showToast(labelMap[theme] || theme);
  }

  function cycleTheme() {
    const themes = ["light", "cream", "dark"];
    const next = themes[(themes.indexOf(state.theme) + 1) % themes.length];
    setTheme(next);
  }

  function toggleLang() {
    const langs = ["sk", "en", "de"];
    state.lang = langs[(langs.indexOf(state.lang) + 1) % langs.length];
    try {
      localStorage.setItem("sal_lang", state.lang);
    } catch (_) {}
    applyTranslations();
    if (state.textMode === "title" || state.textMode === "peace") {
      regenerateTexturesAndRepaint(false, true);
    }
    const labels = {
      sk: "Jazyk: Slovenčina",
      en: "Language: English",
      de: "Sprache: Deutsch",
    };
    showToast(labels[state.lang] || state.lang.toUpperCase());
  }

  function toggleHelp(forceState = null) {
    state.helpVisible =
      forceState !== null ? Boolean(forceState) : !state.helpVisible;
    dom.helpBackdrop.classList.toggle("open", state.helpVisible);
    syncToolbarStates();
    resetIdleTimer();
  }

  function handleSavePoster() {
    const ok = SAL.Renderer.exportPoster(state.regions, {
      theme: state.theme,
    });
    showToast(ok ? t("toastSaved") : t("toastSaveBlocked"), ok ? 1800 : 3800);
  }

  function handleRecordVideo(durationSec = null) {
    if (SAL.Renderer.isRecordingVideo()) {
      SAL.Renderer.stopVideoRecording();
      return;
    }

    const sec = durationSec || state.recordDurationSec || 5;
    state.recordDurationSec = sec;
    state.recordSecondsLeft = sec;

    const audioStream = SAL.Audio.isRunning()
      ? SAL.Audio.getMediaStream()
      : null;

    const started = SAL.Renderer.recordVideo({
      durationMs: sec * 1000,
      getRegionStates: () => state.regions,
      getTheme: () => state.theme,
      audioStream,
      onTick: (secLeft) => {
        state.recordSecondsLeft = secLeft;
        dom.recordBtn.classList.add("is-recording");
        const labelEl = dom.recordBtn.querySelector(".btn-label");
        if (labelEl) labelEl.textContent = `● ${secLeft}s`;
      },
      onFinish: (ext) => {
        state.recordSecondsLeft = 0;
        dom.recordBtn.classList.remove("is-recording");
        syncToolbarStates();
        showToast(`${t("toastRecordDone")} (.${ext})`, 2200);
      },
      onError: (reason) => {
        state.recordSecondsLeft = 0;
        dom.recordBtn.classList.remove("is-recording");
        syncToolbarStates();
        showToast(
          reason === "blocked"
            ? t("toastRecordBlocked")
            : t("toastRecordUnsupported"),
          3800,
        );
      },
    });

    if (started) {
      showToast(t("toastRecordStart").replace("{s}", String(sec)), 2000);
    }
  }

  function updateSpeedFromSlider(rawVal) {
    const parsed = parseInt(rawVal, 10);
    if (Number.isNaN(parsed)) return;
    state.speedSlider = Math.max(0, Math.min(100, parsed));
    // Clear any fixed override on active non-melody revealing regions so speed takes effect immediately
    if (!state.isMelodyPlaying) {
      for (let i = 0; i < 12; i++) {
        if (state.regions[i].phase === "revealing") {
          state.regions[i].customDurationSec = null;
        }
      }
    }
    dom.speedVal.textContent = getSpeedMultiplierLabel();
  }

  function updateFontSizeFromSlider(rawVal, commitImmediately = false) {
    const parsed = parseInt(rawVal, 10);
    if (Number.isNaN(parsed)) return;
    state.fontSize = Math.max(8, Math.min(44, parsed));
    syncToolbarStates();

    if (commitImmediately) {
      if (fontDebounceTimer) clearTimeout(fontDebounceTimer);
      regenerateTexturesAndRepaint(false, false);
    }
  }

  // --- Window Resize (preserves colors and proportional origins) ---
  function remapRegionsToNewDimensions(prevDims, nextDims) {
    const prevZ = prevDims.zoomedDims || {
      x: 0,
      y: 0,
      w: prevDims.viewW || 1,
      h: prevDims.viewH || 1,
    };
    const nextZ = nextDims.zoomedDims || {
      x: 0,
      y: 0,
      w: nextDims.viewW || 1,
      h: nextDims.viewH || 1,
    };
    const pw = prevZ.w || 1;
    const ph = prevZ.h || 1;
    const nw = nextZ.w || 1;
    const nh = nextZ.h || 1;

    for (let i = 0; i < 14; i++) {
      const r = state.regions[i];
      r.clickX = Math.round(((r.clickX - prevZ.x) / pw) * nw + nextZ.x);
      r.clickY = Math.round(((r.clickY - prevZ.y) / ph) * nh + nextZ.y);
      const oldMax = r.maxRadius || 1;
      r.maxRadius = computeMaxRadius(r.clickX, r.clickY);
      if (r.phase === "shown") {
        r.radius = r.maxRadius;
      } else if (r.phase === "revealing" || r.phase === "hiding") {
        r.radius = (r.radius / oldMax) * r.maxRadius;
      }
      if (r.waves && r.waves.length > 0) {
        for (let wIdx = 0; wIdx < r.waves.length; wIdx++) {
          const w = r.waves[wIdx];
          const wOldMax = w.maxRadius || 1;
          w.x = Math.round(((w.x - prevZ.x) / pw) * nw + nextZ.x);
          w.y = Math.round(((w.y - prevZ.y) / ph) * nh + nextZ.y);
          w.maxRadius = computeMaxRadius(w.x, w.y);
          w.radius = (w.radius / wOldMax) * w.maxRadius;
        }
      }
    }
  }

  function handleResize() {
    applyTouchDeviceClass();
    if (isTouchDevice() && dom.scriptCard) {
      dom.scriptCard.classList.remove("visible");
    }
    const prevDims = SAL.Renderer.getDimensions();
    SAL.Renderer.resizeCanvases();
    const nextDims = SAL.Renderer.getDimensions();
    remapRegionsToNewDimensions(prevDims, nextDims);

    // Regenerate textures at new viewport size WITHOUT wiping random colors!
    regenerateTexturesAndRepaint(false, true);
    if (SAL.Globe3D && state.is3DMode) {
      SAL.Globe3D.resize();
    }
  }

  // --- Event Binding ---
  function bindEvents() {
    // Unlock audio on user gesture — iOS Safari specifically requires touchend / click
    const unlockAudioOnGesture = () => {
      if (SAL.Audio.isEnabled()) SAL.Audio.unlock();
    };
    window.addEventListener("touchstart", unlockAudioOnGesture, { passive: true, capture: true });
    window.addEventListener("touchend", unlockAudioOnGesture, { passive: true, capture: true });
    window.addEventListener("pointerdown", unlockAudioOnGesture, { passive: true, capture: true });
    window.addEventListener("click", unlockAudioOnGesture, { passive: true, capture: true });
    window.addEventListener("keydown", unlockAudioOnGesture, { passive: true });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && SAL.Audio.isEnabled()) {
        SAL.Audio.unlock();
      }
    });

    // SVG map regions (delegated click + hover card)
    dom.mapSvg.addEventListener("click", (e) => {
      const path = e.target.closest("path[data-region]");
      if (!path) return;
      const idx = parseInt(path.dataset.region, 10);
      if (Number.isNaN(idx)) return;
      e.stopPropagation();
      triggerRegion(idx, {
        fromMapClick: true,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    });

    dom.mapSvg.addEventListener("pointerover", (e) => {
      const path = e.target.closest("path[data-region]");
      if (!path) return;
      const idx = parseInt(path.dataset.region, 10);
      if (!Number.isNaN(idx)) showScriptCard(idx, null, e.clientX);
    });

    dom.mapSvg.addEventListener("pointermove", (e) => {
      const path = e.target.closest("path[data-region]");
      if (!path) return;
      updateScriptCardSide(e.clientX);
    });

    dom.mapSvg.addEventListener("pointerout", (e) => {
      const path = e.target.closest("path[data-region]");
      if (path) scheduleHideScriptCard();
    });

    // Subtle background click ripple outside UI controls (2D mode only)
    window.addEventListener("click", (e) => {
      if (state.is3DMode) return;
      if (
        e.target.closest("#menu-bar") ||
        e.target.closest("#top-hud") ||
        e.target.closest("#help-backdrop") ||
        e.target.closest("path[data-region]")
      ) {
        return;
      }
      SAL.Renderer.createRipple(e.clientX, e.clientY, {
        startRadius: 5,
        speed: 260,
        growing: true,
        color: state.theme === "dark" ? "#94a3b8" : "#64748b",
      });
    });

    // Toolbar buttons
    dom.menuToggleBtn.addEventListener("click", () => {
      toggleMenu();
      showToast(state.isMenuVisible ? t("toastMenuOn") : t("toastMenuOff"));
    });
    if (dom.mode3dBtn) {
      dom.mode3dBtn.addEventListener("click", () => toggle3DMode());
    }
    dom.infoBtn.addEventListener("click", () => toggleHelp());
    dom.helpCloseBtn.addEventListener("click", () => toggleHelp(false));
    dom.helpBackdrop.addEventListener("click", (e) => {
      if (e.target === dom.helpBackdrop) toggleHelp(false);
    });

    dom.autoplayBtn.addEventListener("click", () => {
      toggleAutoplay(false);
      showToast(state.isAutoPlaying ? t("toastAutoOn") : t("toastAutoOff"));
    });

    // Unified upward custom dropdown triggers
    const dropdownTriggerMap = [
      ["preset", dom.presetBtn],
      ["melody", dom.melodyBtn],
      ["instrument", dom.instrumentBtn],
      ["scale", dom.scaleBtn],
      ["text", dom.textModeBtn],
      ["font", dom.fontBtn],
      ["color", dom.colorBtn],
      ["theme", dom.themeBtn],
      ["origin", dom.originBtn],
    ];
    dropdownTriggerMap.forEach(([id, btn]) => {
      if (!btn) return;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleDropdown(id);
      });
    });

    document.addEventListener("click", (e) => {
      if (state.openDropdown && !e.target.closest(".ui-dropdown")) {
        closeAllDropdowns();
      }
    });
    dom.soundBtn.addEventListener("click", () => toggleSound(true));
    dom.clearBtn.addEventListener("click", () => {
      clearAllRegions();
      showToast(t("toastCleared"));
    });
    dom.replantBtn.addEventListener("click", () =>
      regenerateTexturesAndRepaint(true, false),
    );
    dom.pauseBtn.addEventListener("click", () => togglePauseAll());
    dom.saveBtn.addEventListener("click", () => handleSavePoster());
    if (dom.recordBtn) {
      dom.recordBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (SAL.Renderer.isRecordingVideo()) {
          SAL.Renderer.stopVideoRecording();
        } else {
          toggleDropdown("record");
        }
      });
    }
    dom.fullscreenBtn.addEventListener("click", () => toggleFullscreen());
    dom.langBtn.addEventListener("click", () => toggleLang());

    // Auto-hide menu & script info after 15 seconds of mouse/pointer inactivity
    window.addEventListener("pointermove", resetIdleTimer, { passive: true });
    window.addEventListener("pointerdown", resetIdleTimer, { passive: true });
    window.addEventListener("keydown", resetIdleTimer, { passive: true });
    window.addEventListener("wheel", resetIdleTimer, { passive: true });
    window.addEventListener("touchstart", resetIdleTimer, { passive: true });
    document.addEventListener("fullscreenchange", () => {
      if (!document.fullscreenElement && state.galleryMode) {
        state.galleryMode = false;
        document.body.classList.remove("kiosk-idle");
        syncToolbarStates();
      }
    });

    // Custom text input
    dom.customTextInput.addEventListener("input", (e) => {
      state.customText = e.target.value;
      if (customTextTimer) clearTimeout(customTextTimer);
      customTextTimer = setTimeout(() => {
        if (state.textMode === "custom") {
          regenerateTexturesAndRepaint(false, true);
        }
      }, 450);
    });
    dom.customTextInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (customTextTimer) clearTimeout(customTextTimer);
        state.customText = dom.customTextInput.value;
        regenerateTexturesAndRepaint(false, false);
        dom.customTextInput.blur();
      } else if (e.key === "Escape") {
        dom.customTextInput.blur();
      }
    });

    // Mobile / narrow-screen menu category tabs
    if (dom.menuTabButtons) {
      dom.menuTabButtons.forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const tab = btn.dataset.menuTab;
          if (!tab) return;
          state.activeMenuTab = tab;
          closeAllDropdowns();
          syncToolbarStates();
          resetIdleTimer();
        });
      });
    }

    // Sliders (fixed base-10 parsing + live input & change listeners)
    dom.volumeSlider.addEventListener("input", (e) => {
      updateVolumeFromSlider(e.target.value);
      resetIdleTimer();
    });
    dom.volumeSlider.addEventListener("change", (e) =>
      updateVolumeFromSlider(e.target.value),
    );
    dom.speedSlider.addEventListener("input", (e) => {
      updateSpeedFromSlider(e.target.value);
      resetIdleTimer();
    });
    dom.speedSlider.addEventListener("change", (e) =>
      updateSpeedFromSlider(e.target.value),
    );
    dom.fontSlider.addEventListener("input", (e) => {
      updateFontSizeFromSlider(e.target.value, false);
      resetIdleTimer();
    });
    dom.fontSlider.addEventListener("change", (e) =>
      updateFontSizeFromSlider(e.target.value, true),
    );
    if (dom.fadeSlider) {
      dom.fadeSlider.addEventListener("input", (e) => {
        updateFadeSpeedFromSlider(e.target.value);
        resetIdleTimer();
      });
      dom.fadeSlider.addEventListener("change", (e) =>
        updateFadeSpeedFromSlider(e.target.value),
      );
    }

    // Region & Overlay pills
    dom.regionButtons.forEach((btn, idx) => {
      if (!btn) return;
      btn.addEventListener("click", () => {
        triggerRegion(idx, {
          fromMapClick: false,
          reverseOnToggle: idx < 12,
        });
      });
      if (idx < 12) {
        btn.addEventListener("pointerenter", () => showScriptCard(idx));
        btn.addEventListener("pointerleave", () => scheduleHideScriptCard());
      }
    });

    // Global Keyboard Shortcuts (case-insensitive)
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (state.openDropdown) {
          closeAllDropdowns();
          e.preventDefault();
          return;
        }
        if (state.helpVisible) {
          toggleHelp(false);
          e.preventDefault();
          return;
        }
      }
      if (e.repeat) return;

      const active = document.activeElement;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable)
      ) {
        return;
      }

      const k = e.key.toLowerCase();

      if (k in SAL.KEY_TO_REGION) {
        const idx = SAL.KEY_TO_REGION[k];
        triggerRegion(idx, { fromMapClick: false, reverseOnToggle: true });
        showScriptCard(idx, 5000);
        showToast(SAL.REGIONS[idx].name[state.lang]);
        e.preventDefault();
        return;
      }

      switch (k) {
        case "m":
          toggleMenu();
          showToast(state.isMenuVisible ? t("toastMenuOn") : t("toastMenuOff"));
          e.preventDefault();
          break;
        case "d":
          toggle3DMode();
          e.preventDefault();
          break;
        case "i":
        case "?":
          toggleHelp();
          showToast(state.helpVisible ? t("toastInfoOpen") : t("toastInfoClosed"));
          e.preventDefault();
          break;
        case "a":
          toggleAutoplay(false);
          showToast(state.isAutoPlaying ? t("toastAutoOn") : t("toastAutoOff"));
          e.preventDefault();
          break;
        case "q":
          cyclePreset();
          e.preventDefault();
          break;
        case " ":
          togglePauseAll();
          e.preventDefault();
          break;
        case "c":
          clearAllRegions();
          showToast(t("toastCleared"));
          e.preventDefault();
          break;
        case "y":
          cycleMelody();
          e.preventDefault();
          break;
        case "s":
          toggleSound(true);
          e.preventDefault();
          break;
        case "n":
          cycleInstrument();
          e.preventDefault();
          break;
        case "k":
          cycleScale();
          e.preventDefault();
          break;
        case "-":
        case "_":
        case "+":
        case "=": {
          const delta = k === "+" || k === "=" ? 10 : -10;
          const nextVol = Math.max(0, Math.min(100, state.volume + delta));
          if (nextVol !== state.volume) {
            updateVolumeFromSlider(nextVol);
            dom.volumeSlider.value = String(state.volume);
            showToast(`${t("volume")}: ${state.volume}%`);
          }
          e.preventDefault();
          break;
        }
        case "t":
          cycleTextMode();
          e.preventDefault();
          break;
        case "r":
          regenerateTexturesAndRepaint(true, false);
          e.preventDefault();
          break;
        case "f":
          cycleFontFamily();
          e.preventDefault();
          break;
        case "u":
          cycleColorMode();
          e.preventDefault();
          break;
        case "w":
          cycleTheme();
          e.preventDefault();
          break;
        case "h":
          cycleOriginMode();
          e.preventDefault();
          break;
        case "e":
          toggleFadeOlder();
          e.preventDefault();
          break;
        case "x":
          handleSavePoster();
          e.preventDefault();
          break;
        case "v":
          handleRecordVideo();
          e.preventDefault();
          break;
        case "z":
          toggleFullscreen();
          e.preventDefault();
          break;
        case "l":
          toggleLang();
          e.preventDefault();
          break;
        case "b":
          triggerRegion(12, { fromMapClick: false });
          showToast(
            state.regions[12].phase === "hiding"
              ? t("toastBordersHide")
              : t("toastBordersShow"),
          );
          e.preventDefault();
          break;
        case "g":
          triggerRegion(13, { fromMapClick: false });
          showToast(
            state.regions[13].phase === "hiding"
              ? t("toastRegionsHide")
              : t("toastRegionsShow"),
          );
          e.preventDefault();
          break;
        case "arrowup":
        case "arrowdown": {
          const delta = k === "arrowup" ? 4 : -4;
          const nextSize = Math.max(8, Math.min(44, state.fontSize + delta));
          if (nextSize !== state.fontSize) {
            state.fontSize = nextSize;
            syncToolbarStates();
            showToast(`${t("small")}: ${nextSize}px`);
            if (fontDebounceTimer) clearTimeout(fontDebounceTimer);
            fontDebounceTimer = setTimeout(
              () => regenerateTexturesAndRepaint(false, false),
              450,
            );
          }
          e.preventDefault();
          break;
        }
        case "arrowleft":
        case "arrowright": {
          const delta = k === "arrowright" ? 10 : -10;
          const nextSpeed = Math.max(0, Math.min(100, state.speedSlider + delta));
          if (nextSpeed !== state.speedSlider) {
            updateSpeedFromSlider(nextSpeed);
            dom.speedSlider.value = String(state.speedSlider);
            showToast(`${t("slow")}: ${getSpeedMultiplierLabel()}`);
          }
          e.preventDefault();
          break;
        }
        default:
          break;
      }
    });

    // Touch pinch-to-zoom for font size (2D mode only; 3D uses pinch for globe zoom)
    let initialPinchDist = null;
    let initialFontSize = null;

    window.addEventListener(
      "touchstart",
      (e) => {
        if (state.is3DMode) return;
        if (e.touches.length === 2) {
          initialPinchDist = Math.hypot(
            e.touches[0].pageX - e.touches[1].pageX,
            e.touches[0].pageY - e.touches[1].pageY,
          );
          initialFontSize = state.fontSize;
        }
      },
      { passive: true },
    );

    window.addEventListener(
      "touchmove",
      (e) => {
        if (e.touches.length === 2 && initialPinchDist !== null) {
          e.preventDefault();
          const dist = Math.hypot(
            e.touches[0].pageX - e.touches[1].pageX,
            e.touches[0].pageY - e.touches[1].pageY,
          );
          const nextSize = Math.round(
            Math.max(8, Math.min(44, initialFontSize + (dist - initialPinchDist) * 0.06)),
          );
          if (nextSize !== state.fontSize) {
            state.fontSize = nextSize;
            syncToolbarStates();
          }
        }
      },
      { passive: false },
    );

    window.addEventListener("touchend", (e) => {
      if (initialPinchDist !== null && e.touches.length < 2) {
        initialPinchDist = null;
        regenerateTexturesAndRepaint(false, false);
      }
    });

    // Responsive window resize & mobile orientation change (debounced 320ms)
    const scheduleResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(handleResize, 320);
    };
    window.addEventListener("resize", scheduleResize);
    window.addEventListener("orientationchange", scheduleResize);
  }

  function cacheDom() {
    dom.mapSvg = document.getElementById("map-svg");
    dom.menuPanel = document.getElementById("menu-panel");
    dom.menuToggleBtn = document.getElementById("menu-toggle-btn");
    dom.mode3dBtn = document.getElementById("mode-3d-btn");
    dom.slidersRow = document.getElementById("sliders-container");
    dom.controlsRow = document.getElementById("controls-container");
    dom.visualsRow = document.getElementById("visuals-container");
    dom.regionsRow = document.getElementById("regions-container");
    dom.menuTabButtons = Array.from(document.querySelectorAll("[data-menu-tab]"));

    dom.infoBtn = document.getElementById("help-btn");
    dom.autoplayBtn = document.getElementById("autoplay-btn");
    dom.presetDropdown = document.getElementById("preset-dropdown");
    dom.presetBtn = document.getElementById("preset-btn");
    dom.presetMenu = document.getElementById("preset-menu");
    dom.melodyDropdown = document.getElementById("melody-dropdown");
    dom.melodyBtn = document.getElementById("melody-btn");
    dom.melodyMenu = document.getElementById("melody-menu");
    dom.soundBtn = document.getElementById("sound-btn");
    dom.clearBtn = document.getElementById("reset-btn");
    dom.replantBtn = document.getElementById("replant-btn");
    dom.pauseBtn = document.getElementById("pause-btn");
    dom.saveBtn = document.getElementById("save-btn");
    dom.recordDropdown = document.getElementById("record-dropdown");
    dom.recordBtn = document.getElementById("record-btn");
    dom.recordMenu = document.getElementById("record-menu");
    dom.fullscreenBtn = document.getElementById("fullscreen-btn");
    dom.langBtn = document.getElementById("lang-btn");

    dom.textModeDropdown = document.getElementById("text-mode-dropdown");
    dom.textModeBtn = document.getElementById("text-mode-btn");
    dom.textModeMenu = document.getElementById("text-mode-menu");
    dom.customTextInput = document.getElementById("custom-text-input");

    dom.instrumentDropdown = document.getElementById("instrument-dropdown");
    dom.instrumentBtn = document.getElementById("instrument-btn");
    dom.instrumentMenu = document.getElementById("instrument-menu");

    dom.scaleDropdown = document.getElementById("scale-dropdown");
    dom.scaleBtn = document.getElementById("scale-btn");
    dom.scaleMenu = document.getElementById("scale-menu");

    dom.colorDropdown = document.getElementById("color-mode-dropdown");
    dom.colorBtn = document.getElementById("color-mode-btn");
    dom.colorMenu = document.getElementById("color-mode-menu");

    dom.originDropdown = document.getElementById("origin-mode-dropdown");
    dom.originBtn = document.getElementById("origin-mode-btn");
    dom.originMenu = document.getElementById("origin-mode-menu");

    dom.fontDropdown = document.getElementById("font-family-dropdown");
    dom.fontBtn = document.getElementById("font-family-btn");
    dom.fontMenu = document.getElementById("font-family-menu");

    dom.themeDropdown = document.getElementById("theme-dropdown");
    dom.themeBtn = document.getElementById("theme-btn");
    dom.themeMenu = document.getElementById("theme-menu");

    dom.volumeGroup = document.getElementById("volume-group");
    dom.volumeSlider = document.getElementById("volume-slider");
    dom.volumeLabel = document.getElementById("volume-title-label");
    dom.volumeVal = document.getElementById("volume-val");

    dom.speedGroup = document.getElementById("speed-group");
    dom.speedSlider = document.getElementById("speed-slider");
    dom.speedLabel = document.getElementById("speed-title-label");
    dom.speedVal = document.getElementById("speed-val");

    dom.fontGroup = document.getElementById("font-group");
    dom.fontSlider = document.getElementById("font-slider");
    dom.fontLabel = document.getElementById("font-title-label");
    dom.fontVal = document.getElementById("font-val");

    dom.fadeGroup = document.getElementById("fade-group");
    dom.fadeSlider = document.getElementById("fade-slider");
    dom.fadeLabel = document.getElementById("fade-title-label");
    dom.fadeVal = document.getElementById("fade-val");

    dom.topHud = document.getElementById("top-hud");
    dom.scriptCard = document.getElementById("script-card");
    dom.cardSwatch = document.getElementById("card-swatch");
    dom.cardTitle = document.getElementById("card-title");
    dom.cardType = document.getElementById("card-type");
    dom.cardNote = document.getElementById("card-note");
    dom.cardSample = document.getElementById("card-sample");
    dom.cardColorName = document.getElementById("card-color-name");
    dom.cardStory = document.getElementById("card-story");

    dom.helpBackdrop = document.getElementById("help-backdrop");
    dom.helpTitle = document.getElementById("help-title");
    dom.helpSubtitle = document.getElementById("help-subtitle");
    dom.helpIntro = document.getElementById("help-intro");
    dom.helpControlsHeading = document.getElementById("help-controls-heading");
    dom.helpControlsList = document.getElementById("help-controls-list");
    dom.helpShortcutsHeading = document.getElementById("help-shortcuts-heading");
    dom.helpShortcutsList = document.getElementById("help-shortcuts-list");
    dom.helpCloseBtn = document.getElementById("help-close-btn");

    dom.globeLoader = document.getElementById("globe-loader");
    dom.globeLoaderText = document.getElementById("globe-loader-text");
    dom.toast = document.getElementById("toast");

    // Region buttons indexed 0..13
    dom.regionButtons = new Array(14).fill(null);
    for (let i = 0; i < SAL.REGIONS.length; i++) {
      dom.regionButtons[i] = document.getElementById(SAL.REGIONS[i].linkId);
    }
    dom.regionButtons[12] = document.getElementById("borders-link");
    dom.regionButtons[13] = document.getElementById("regions-link");
  }

  async function init() {
    cacheDom();
    applyTouchDeviceClass();
    applyTheme();
    updateRegionColorsPalette(true);
    SAL.Renderer.initCanvases();
    if (SAL.Globe3D) {
      SAL.Globe3D.configure({
        getTheme: () => state.theme,
        getRegionStates: () => state.regions,
        isAutoPlaying: () => state.isAutoPlaying,
        onRegionClick: (idx, mapScreenX, mapScreenY, screenClientX) => {
          triggerRegion(idx, {
            fromMapClick: true,
            clientX: mapScreenX,
            clientY: mapScreenY,
            screenClientX,
          });
        },
        onRegionHover: (idx, screenClientX) =>
          showScriptCard(idx, null, screenClientX),
        onRegionMove: (screenClientX) => updateScriptCardSide(screenClientX),
        onRegionLeave: () => scheduleHideScriptCard(),
        onUserActivity: () => resetIdleTimer(),
      });
    }
    // On portrait screens, launch directly into the zoomed-in 3D globe so vertical space is filled
    if (isPortraitScreen() && SAL.Globe3D) {
      document.body.classList.add("mode-3d");
      if (SAL.Globe3D.setActive(true)) {
        state.is3DMode = true;
        SAL.Renderer.setHighResMode(true);
      } else {
        document.body.classList.remove("mode-3d");
      }
    }

    // Show region borders immediately on startup if enabled by default scene
    const bordersOrigin = calculateDefaultOrigin(12);
    state.regions[12].clickX = bordersOrigin.x;
    state.regions[12].clickY = bordersOrigin.y;
    state.regions[12].maxRadius = computeMaxRadius(
      bordersOrigin.x,
      bordersOrigin.y,
    );
    if (!defaultPreset || defaultPreset.borders !== false) {
      state.regions[12].radius = state.regions[12].maxRadius;
      state.regions[12].phase = "shown";
    }

    if (state.originMode === "predefined") {
      originAlphas.fill(1);
      SAL.Renderer.setOriginsOpacities(originAlphas, state.activeColors);
    } else {
      originAlphas.fill(0);
      SAL.Renderer.setOriginsOpacities(originAlphas, state.activeColors);
    }
    applyTranslations();
    bindEvents();

    // Single clean initial generation (eliminates previous double startup generation)
    await regenerateTexturesAndRepaint(false, false);
    if (state.is3DMode && SAL.Globe3D && SAL.Globe3D.isActive()) {
      SAL.Globe3D.renderFrame();
    }

    // Arm sound (unlocks smoothly on first user interaction)
    SAL.Audio.setVolume(state.volume / 100);
    SAL.Audio.setInstrument(state.instrument);
    SAL.Audio.setScale(state.scale);
    SAL.Audio.setEnabled(true, false);
    syncToolbarStates();
    resetIdleTimer();

    // Start the default "Atramentový zvitok" scene immediately on load
    if (!state.isAutoPlaying && !state.isMelodyPlaying) {
      toggleAutoplay(false);
    }

    // Register PWA Service Worker only on production HTTPS (never on localhost / 127.0.0.1)
    if ("serviceWorker" in navigator) {
      const isLocalhost =
        location.hostname === "localhost" ||
        location.hostname === "127.0.0.1" ||
        location.hostname === "::1";
      if (location.protocol === "https:" && !isLocalhost) {
        navigator.serviceWorker.register("sw.js").catch(() => {});
      } else if (isLocalhost) {
        // Automatically clean up any previously registered local SW & cache
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => regs.forEach((reg) => reg.unregister()))
          .catch(() => {});
        if ("caches" in window) {
          caches
            .keys()
            .then((keys) =>
              keys
                .filter((k) => k.startsWith("signs-and-locations-"))
                .forEach((k) => caches.delete(k)),
            )
            .catch(() => {});
        }
      }
    }
  }

  window.addEventListener("DOMContentLoaded", init);
})(window);
