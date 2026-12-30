/* ==========================================================================
   SIGNS AND LOCATIONS — HiDPI Canvas Renderer, Text Modes, Origins & PNG Export
   ========================================================================== */

(function (global) {
  const SAL = (global.SAL = global.SAL || {});

  const assetCache = {
    landMask: null,
    borders: null,
    regionMasks: new Array(12).fill(null),
  };

  // Cached verified character pools per `${regionId}|${fontFamily}` to avoid tofu
  const charPoolCache = new Map();

  let displayCanvases = [];
  let displayCtxs = [];
  let originsCanvas = null;
  let originsCtx = null;
  let rippleCanvas = null;
  let rippleCtx = null;
  let maskCanvas = null;
  let maskCtx = null;

  // Source textures (HTMLCanvasElement or HTMLImageElement) for indices 0..13
  const textures = new Array(14).fill(null);

  let screenW = window.innerWidth;
  let screenH = window.innerHeight;
  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let highRes3D = false;
  let drawVersion = 0;
  let zoomedDims = { x: 0, y: 0, w: viewW, h: viewH };

  // Active click ripples
  const ripples = [];
  let rippleLoopActive = false;
  let lastRippleTime = 0;

  // Historical origin markers (static dots with independent per-region opacity fading)
  let originsVisible = false;
  let originsOpacities = new Array(12).fill(0);
  let originsColors = SAL.REGIONS.map((r) => r.color);

  let fileAssetsPromise = null;

  function ensureFileProtocolAssets() {
    if (window.location.protocol !== "file:") return Promise.resolve();
    if (SAL.INLINE_ASSETS) return Promise.resolve();
    if (fileAssetsPromise) return fileAssetsPromise;
    fileAssetsPromise = new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = "js/file-assets.js";
      s.onload = () => resolve();
      s.onerror = () => resolve();
      document.head.appendChild(s);
    });
    return fileAssetsPromise;
  }

  function loadImageCached(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = (SAL.INLINE_ASSETS && SAL.INLINE_ASSETS[src]) || src;
    });
  }

  // Matches SVG preserveAspectRatio="xMidYMin meet"
  function getCoverDimensions(cw, ch, iw, ih) {
    if (!iw || !ih) return { x: 0, y: 0, w: cw, h: ch };
    const rC = cw / ch;
    const rI = iw / ih;
    if (rC > rI) {
      const h = ch;
      const w = ch * rI;
      return { x: (cw - w) / 2, y: 0, w, h };
    }
    const w = cw;
    const h = cw / rI;
    return { x: 0, y: 0, w, h };
  }

  function initCanvases() {
    displayCanvases = [];
    displayCtxs = [];
    for (let i = 0; i < SAL.REGIONS.length; i++) {
      const el = document.getElementById(SAL.REGIONS[i].canvasId);
      displayCanvases.push(el);
      displayCtxs.push(el.getContext("2d"));
    }
    for (let i = 0; i < SAL.OVERLAY_LAYERS.length; i++) {
      const el = document.getElementById(SAL.OVERLAY_LAYERS[i].canvasId);
      displayCanvases.push(el);
      displayCtxs.push(el.getContext("2d"));
    }
    originsCanvas = document.getElementById("origins-canvas");
    originsCtx = originsCanvas ? originsCanvas.getContext("2d") : null;
    rippleCanvas = document.getElementById("ripple-canvas");
    rippleCtx = rippleCanvas.getContext("2d");

    // Reusable 1x offscreen alpha mask for seamless horizontal globe-wrapping
    maskCanvas = document.createElement("canvas");
    maskCtx = maskCanvas.getContext("2d");

    resizeCanvases();
  }

  function computeTargetDpr(w, h) {
    const nativeDpr = window.devicePixelRatio || 1;
    const isTouch = Boolean(
      window.matchMedia &&
        window.matchMedia("(hover: none), (pointer: coarse)").matches,
    );
    if (!highRes3D || isTouch) {
      return Math.min(nativeDpr, 2);
    }
    // Supersample desktop 3D source layers so 4096px globe text stays razor sharp even on 1x displays
    const desired = Math.max(2, Math.min(nativeDpr * 1.25, 2.5));
    const maxScaleW = 3840 / Math.max(1, w);
    const maxScaleH = 2400 / Math.max(1, h);
    return Math.max(1, Math.min(desired, maxScaleW, maxScaleH));
  }

  function setHighResMode(enabled) {
    const next = Boolean(enabled);
    if (next === highRes3D) return false;
    highRes3D = next;
    resizeCanvases();
    return true;
  }

  function resizeCanvases() {
    screenW = window.innerWidth;
    screenH = window.innerHeight;

    // On portrait screens in 3D mode, use a full-map 1440x915 landscape source buffer
    // (same RAM as 780x1688 portrait canvas, 3.4x sharper globe texture & desktop-matched typography)
    const isPortrait3DSource = highRes3D && screenH > screenW;
    if (isPortrait3DSource) {
      viewW = 1440;
      viewH = Math.round(1440 * (SAL.MAP_HEIGHT / SAL.MAP_WIDTH));
      dpr = 1;
      zoomedDims = { x: 0, y: 0, w: viewW, h: viewH };
    } else {
      viewW = screenW;
      viewH = screenH;
      dpr = computeTargetDpr(viewW, viewH);
      zoomedDims = getCoverDimensions(viewW, viewH, SAL.MAP_WIDTH, SAL.MAP_HEIGHT);
    }
    drawVersion++;

    const backingW = Math.max(1, Math.round(viewW * dpr));
    const backingH = Math.max(1, Math.round(viewH * dpr));

    for (let i = 0; i < displayCanvases.length; i++) {
      const c = displayCanvases[i];
      c.width = backingW;
      c.height = backingH;
      displayCtxs[i].setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (originsCanvas && originsCtx) {
      originsCanvas.width = backingW;
      originsCanvas.height = backingH;
      originsCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (rippleCanvas && rippleCtx) {
      rippleCanvas.width = backingW;
      rippleCanvas.height = backingH;
      rippleCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (maskCanvas) {
      maskCanvas.width = Math.max(1, Math.round(viewW));
      maskCanvas.height = Math.max(1, Math.round(viewH));
    }

    if (originsVisible) {
      drawOrigins();
    }
  }

  async function loadCoreAssets() {
    await ensureFileProtocolAssets();
    const tasks = [];
    if (!assetCache.landMask) {
      tasks.push(
        loadImageCached("img/regions.png").then((img) => {
          assetCache.landMask = img;
        }),
      );
    }
    for (let i = 0; i < SAL.REGIONS.length; i++) {
      if (!assetCache.regionMasks[i]) {
        const idx = i;
        tasks.push(
          loadImageCached(SAL.REGIONS[idx].maskSrc).then((img) => {
            assetCache.regionMasks[idx] = img;
          }),
        );
      }
    }
    await Promise.all(tasks);
  }

  function getVerifiedCharPool(region, fontFamily) {
    const cacheKey = `${region.id}|${fontFamily}`;
    if (charPoolCache.has(cacheKey)) {
      return charPoolCache.get(cacheKey);
    }

    const probeSize = 20;
    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = probeSize;
    probeCanvas.height = probeSize;
    const pCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
    const fontCss = `16px ${fontFamily}`;

    function fingerprint(ch) {
      pCtx.clearRect(0, 0, probeSize, probeSize);
      pCtx.fillStyle = "#000";
      pCtx.font = fontCss;
      pCtx.textAlign = "center";
      pCtx.textBaseline = "middle";
      pCtx.fillText(ch, probeSize / 2, probeSize / 2);
      const data = pCtx.getImageData(0, 0, probeSize, probeSize).data;
      let count = 0;
      let hash = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] > 20) {
          count++;
          hash = (hash * 31 + i) | 0;
        }
      }
      return `${count}:${hash}`;
    }

    const tofuSigA = fingerprint("\uFFFD");
    const tofuSigB = fingerprint("\u0378");

    const candidates = [];
    for (const [start, end] of region.charRanges) {
      const span = end - start + 1;
      const step = span > 260 ? Math.floor(span / 220) : 1;
      for (let code = start; code <= end; code += step) {
        candidates.push(String.fromCharCode(code));
      }
    }

    const verified = [];
    for (let i = 0; i < candidates.length; i++) {
      const ch = candidates[i];
      const sig = fingerprint(ch);
      if (sig.startsWith("0:")) continue;
      if (sig === tofuSigA || sig === tofuSigB) continue;
      verified.push(ch);
    }

    const pool = verified.length > 0 ? verified : candidates;
    charPoolCache.set(cacheKey, pool);
    return pool;
  }

  function resolveFontStack(family) {
    switch (family) {
      case "serif":
        return '"Noto Serif", Georgia, "Times New Roman", serif';
      case "monospace":
        return '"SFMono-Regular", Menlo, Consolas, monospace';
      case "cursive":
        return 'cursive, "Apple Chancery", "Brush Script MT", serif';
      case "fantasy":
        return 'fantasy, Papyrus, Impact, serif';
      case "sans-serif":
      default:
        return '"Noto Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
    }
  }

  function resolvePhraseForRegion(region, textMode, customText, lang) {
    if (textMode === "custom") {
      const raw = customText || "";
      if (raw.trim()) return raw;
    }
    if (textMode === "title") {
      const val =
        typeof region.sample === "string"
          ? region.sample
          : region.sample[lang] || region.sample.en;
      return val ? val.toLocaleUpperCase() : null;
    }
    if (textMode === "peace") {
      const val =
        typeof region.poeticWords === "string"
          ? region.poeticWords
          : region.poeticWords[lang] || region.poeticWords.en;
      return val ? val.toLocaleUpperCase() : null;
    }
    return null;
  }

  function formatPhraseForTiling(rawPhrase) {
    if (!rawPhrase) return "";
    let formatted = rawPhrase
      .replace(/\s*·\s*/g, " ")
      .replace(/[_\-\u2013\u2014\u2212]+/g, " ");
    if (!formatted.trim()) return "";
    // Preserve spaces in the text and always append a trailing space between repeats
    formatted = formatted.replace(/^\s+/, "").replace(/\s+$/, "") + " ";
    return formatted;
  }

  // Spherical latitude bounds matching js/globe3d.js (85°N to 58°S)
  const GLOBE_LAT_MAX_RAD = (85 * Math.PI) / 180;
  const GLOBE_LAT_MIN_RAD = (-58 * Math.PI) / 180;
  const GLOBE_LON_PER_LAT_PX =
    (360 / SAL.MAP_WIDTH) / (143 / SAL.MAP_HEIGHT); // ~1.60 at equator

  function getGlobeHorizontalScaleForY(rowCenterY) {
    const mapH = zoomedDims.h > 0 ? zoomedDims.h : viewH;
    const v = Math.max(0, Math.min(1, (rowCenterY - zoomedDims.y) / mapH));
    const lat = GLOBE_LAT_MAX_RAD - v * (GLOBE_LAT_MAX_RAD - GLOBE_LAT_MIN_RAD);
    const sphereStretch = GLOBE_LON_PER_LAT_PX * Math.cos(lat);
    // Compensate horizontal sphere compression/stretch: ~0.625x at equator, 1x at ~51°, wider toward poles
    return Math.min(3.5, 1 / Math.max(0.18, sphereStretch));
  }

  function generateRegionTexture(region, options) {
    const {
      color,
      isBlueMode,
      fontSize,
      fontFamily,
      textMode,
      customText,
      lang,
      is3DMode,
    } = options;

    const offCanvas = document.createElement("canvas");
    offCanvas.width = Math.max(1, Math.round(viewW * dpr));
    offCanvas.height = Math.max(1, Math.round(viewH * dpr));
    offCanvas._isViewportAligned = true;

    const tCtx = offCanvas.getContext("2d");
    tCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    tCtx.clearRect(0, 0, viewW, viewH);

    const fillStyle = color;

    const variation = Math.max(1, Math.round(fontSize * 0.18));
    let minVar = -variation;
    let maxVar = variation;
    if (region.complexity === "complex") {
      minVar = 0;
      maxVar = variation * 2;
    } else if (region.complexity === "simple") {
      minVar = -variation * 2;
      maxVar = 0;
    }
    const sizeOffset =
      fontFamily === "monospace"
        ? 0
        : Math.floor(Math.random() * (maxVar - minVar + 1)) + minVar;
    const actualFontSize = Math.max(8, fontSize + sizeOffset);

    const fontStack = resolveFontStack(fontFamily);
    tCtx.fillStyle = fillStyle;
    tCtx.font = `${actualFontSize}px ${fontStack}`;
    tCtx.direction = "ltr";
    tCtx.textAlign = "left";
    tCtx.textBaseline = "top";

    const stepY = actualFontSize * 1.04;
    const rawPhrase = resolvePhraseForRegion(region, textMode, customText, lang);
    const tileUnit = formatPhraseForTiling(rawPhrase);

    if (tileUnit) {
      // Tile predefined or custom text preserving spaces with a trailing space separator
      const unitWidth = Math.max(actualFontSize, tCtx.measureText(tileUnit).width);
      // Pre-build a string long enough for the narrowest equatorial scaleX (~0.625 -> 1.6x width)
      const maxNeededW = is3DMode ? viewW * 1.75 : viewW;
      const repeats = Math.ceil((maxNeededW + unitWidth * 2) / unitWidth) + 2;
      const fullLine = tileUnit.repeat(repeats);

      let rowIdx = 0;
      for (let y = 0; y < viewH; y += stepY) {
        const stagger = -((rowIdx * unitWidth * 0.37) % unitWidth);
        if (is3DMode) {
          const sx = getGlobeHorizontalScaleForY(y + actualFontSize * 0.5);
          tCtx.save();
          tCtx.translate(0, y);
          tCtx.scale(sx, 1);
          tCtx.fillText(fullLine, stagger, 0);
          tCtx.restore();
        } else {
          tCtx.fillText(fullLine, stagger, y);
        }
        rowIdx++;
      }
    } else {
      const pool = getVerifiedCharPool(region, fontStack);
      const poolLen = pool.length;

      // Measure connected multi-char run so cursive scripts (Arabic) span full globe
      let probeRun = "";
      const probeLen = 40;
      for (let k = 0; k < probeLen; k++) {
        probeRun += pool[Math.floor(Math.random() * poolLen)];
      }
      const avgCharWidth = Math.max(
        actualFontSize * 0.22,
        tCtx.measureText(probeRun).width / probeLen,
      );

      for (let y = 0; y < viewH; y += stepY) {
        const sx = is3DMode
          ? getGlobeHorizontalScaleForY(y + actualFontSize * 0.5)
          : 1;
        const neededW = viewW / sx;
        const charsPerLine = Math.ceil((neededW / avgCharWidth) * 1.15) + 6;

        let line = "";
        for (let x = 0; x < charsPerLine; x++) {
          line += pool[Math.floor(Math.random() * poolLen)];
        }
        let safety = 0;
        while (tCtx.measureText(line).width < neededW && safety < 16) {
          for (let k = 0; k < 16; k++) {
            line += pool[Math.floor(Math.random() * poolLen)];
          }
          safety++;
        }

        if (is3DMode) {
          tCtx.save();
          tCtx.translate(0, y);
          tCtx.scale(sx, 1);
          tCtx.fillText(line, 0, 0);
          tCtx.restore();
        } else {
          tCtx.fillText(line, 0, y);
        }
      }
    }

    // Clip text strictly onto world landmass
    if (assetCache.landMask) {
      tCtx.globalCompositeOperation = "destination-in";
      tCtx.drawImage(
        assetCache.landMask,
        zoomedDims.x,
        zoomedDims.y,
        zoomedDims.w,
        zoomedDims.h,
      );
      tCtx.globalCompositeOperation = "source-over";
    }

    return offCanvas;
  }

  function buildCombinedRegionsTexture() {
    const combined = document.createElement("canvas");
    combined.width = Math.max(1, Math.round(viewW * dpr));
    combined.height = Math.max(1, Math.round(viewH * dpr));
    combined._isViewportAligned = true;
    const cCtx = combined.getContext("2d");
    cCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const scratch = document.createElement("canvas");
    scratch.width = combined.width;
    scratch.height = combined.height;
    const sCtx = scratch.getContext("2d");
    sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (let i = 0; i < SAL.REGIONS.length; i++) {
      const mask = assetCache.regionMasks[i];
      const tex = textures[i];
      if (!mask || !tex) continue;

      sCtx.clearRect(0, 0, viewW, viewH);
      sCtx.globalCompositeOperation = "source-over";
      sCtx.drawImage(mask, zoomedDims.x, zoomedDims.y, zoomedDims.w, zoomedDims.h);

      sCtx.globalCompositeOperation = "source-in";
      sCtx.drawImage(tex, 0, 0, viewW, viewH);

      cCtx.globalCompositeOperation = "source-over";
      cCtx.drawImage(scratch, 0, 0, viewW, viewH);
    }

    return combined;
  }

  function buildColoredBordersTexture(activeColors) {
    const borders = document.createElement("canvas");
    borders.width = Math.max(1, Math.round(viewW * dpr));
    borders.height = Math.max(1, Math.round(viewH * dpr));
    borders._isViewportAligned = true;
    const bCtx = borders.getContext("2d");
    bCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const scratch = document.createElement("canvas");
    scratch.width = borders.width;
    scratch.height = borders.height;
    const sCtx = scratch.getContext("2d");
    sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const offsets = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    for (let i = 0; i < SAL.REGIONS.length; i++) {
      const mask = assetCache.regionMasks[i];
      if (!mask) continue;

      sCtx.clearRect(0, 0, viewW, viewH);
      sCtx.globalCompositeOperation = "source-over";
      const wrapShifts = [0, -zoomedDims.w, zoomedDims.w];
      for (let wIdx = 0; wIdx < wrapShifts.length; wIdx++) {
        const wx = zoomedDims.x + wrapShifts[wIdx];
        for (let k = 0; k < offsets.length; k++) {
          sCtx.drawImage(
            mask,
            wx + offsets[k][0],
            zoomedDims.y + offsets[k][1],
            zoomedDims.w,
            zoomedDims.h,
          );
        }
      }

      // Subtract interior (including horizontally wrapped copies so no vertical seam forms at 180°)
      sCtx.globalCompositeOperation = "destination-out";
      for (let wIdx = 0; wIdx < wrapShifts.length; wIdx++) {
        sCtx.drawImage(
          mask,
          zoomedDims.x + wrapShifts[wIdx],
          zoomedDims.y,
          zoomedDims.w,
          zoomedDims.h,
        );
      }

      // Tint with the region's current active color
      sCtx.globalCompositeOperation = "source-in";
      sCtx.fillStyle = activeColors[i] || SAL.REGIONS[i].color;
      sCtx.fillRect(0, 0, viewW, viewH);

      // Draw onto borders layer at 25% opacity
      bCtx.save();
      bCtx.globalAlpha = 0.25;
      bCtx.globalCompositeOperation = "source-over";
      bCtx.drawImage(scratch, 0, 0, viewW, viewH);
      bCtx.restore();
    }

    return borders;
  }

  async function regenerateTextures(options) {
    await loadCoreAssets();

    originsColors = options.activeColors.slice();

    for (let i = 0; i < SAL.REGIONS.length; i++) {
      textures[i] = generateRegionTexture(SAL.REGIONS[i], {
        color: options.activeColors[i],
        isBlueMode: options.colorMode === "blue",
        fontSize: options.fontSize,
        fontFamily: options.fontFamily,
        theme: options.theme,
        textMode: options.textMode,
        customText: options.customText,
        lang: options.lang,
        is3DMode: Boolean(options.is3DMode),
      });
      if (options.yieldBetweenRegions && (i + 1) % 3 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    textures[12] = buildColoredBordersTexture(options.activeColors);
    textures[13] = buildCombinedRegionsTexture();
    drawVersion++;
  }

  function drawLayer(index, regionState) {
    const ctx = displayCtxs[index];
    if (!ctx) return;

    drawVersion++;
    ctx.clearRect(0, 0, viewW, viewH);

    const radius = Math.max(0, regionState.radius);
    const tex = textures[index];
    if (radius <= 0 || !tex) return;

    const layerOpacity =
      index < 12 && regionState.opacity !== undefined ? regionState.opacity : 1;
    if (layerOpacity <= 0) return;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, layerOpacity));
    if (tex._isViewportAligned) {
      ctx.drawImage(tex, 0, 0, viewW, viewH);
    } else {
      const dim = getCoverDimensions(viewW, viewH, tex.width, tex.height);
      ctx.drawImage(tex, dim.x, dim.y, dim.w, dim.h);
    }
    ctx.restore();

    const hasWaves = Array.isArray(regionState.waves) && regionState.waves.length > 0;

    if (!hasWaves && regionState.phase === "shown" && radius >= regionState.maxRadius) {
      return;
    }

    const wrapW = zoomedDims.w > 0 ? zoomedDims.w : viewW;
    const mapLeft = zoomedDims.x;
    const mapRight = zoomedDims.x + wrapW;

    const wavesToDraw = hasWaves
      ? regionState.waves
      : [{ x: regionState.clickX, y: regionState.clickY, radius }];

    const singleWave = wavesToDraw.length === 1 ? wavesToDraw[0] : null;
    const singleWraps =
      singleWave &&
      (singleWave.x + singleWave.radius > mapRight ||
        singleWave.x - singleWave.radius < mapLeft);

    ctx.globalCompositeOperation = "destination-in";

    if ((!singleWave || singleWraps) && maskCanvas && maskCtx) {
      // Multi-origin union and/or cylindrical world-map horizontal wrap
      maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
      maskCtx.globalCompositeOperation = "source-over";

      for (let wIdx = 0; wIdx < wavesToDraw.length; wIdx++) {
        const w = wavesToDraw[wIdx];
        const r = Math.max(0, w.radius);
        if (r <= 0) continue;
        const fuzz = Math.min(84, r * 0.45 + 18);
        const innerR = Math.max(0, r - fuzz);

        const centers = [w.x];
        if (w.x + r > mapRight) centers.push(w.x - wrapW);
        if (w.x - r < mapLeft) centers.push(w.x + wrapW);

        for (let k = 0; k < centers.length; k++) {
          const x0 = centers[k];
          const grad = maskCtx.createRadialGradient(x0, w.y, innerR, x0, w.y, r);
          grad.addColorStop(0, "rgba(0, 0, 0, 1)");
          grad.addColorStop(1, "rgba(0, 0, 0, 0)");
          maskCtx.fillStyle = grad;
          maskCtx.beginPath();
          maskCtx.arc(x0, w.y, r, 0, Math.PI * 2);
          maskCtx.fill();
        }
      }

      ctx.drawImage(maskCanvas, 0, 0, viewW, viewH);
    } else if (singleWave) {
      const r = Math.max(0, singleWave.radius);
      const fuzz = Math.min(84, r * 0.45 + 18);
      const innerR = Math.max(0, r - fuzz);
      const gradient = ctx.createRadialGradient(
        singleWave.x,
        singleWave.y,
        innerR,
        singleWave.x,
        singleWave.y,
        r,
      );
      gradient.addColorStop(0, "rgba(0, 0, 0, 1)");
      gradient.addColorStop(1, "rgba(0, 0, 0, 0)");

      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, viewW, viewH);
    }

    ctx.globalCompositeOperation = "source-over";
  }

  function clearLayer(index) {
    const ctx = displayCtxs[index];
    if (ctx) {
      ctx.clearRect(0, 0, viewW, viewH);
      drawVersion++;
    }
  }

  function setCanvasZIndex(index, zIndex) {
    if (displayCanvases[index]) {
      displayCanvases[index].style.zIndex = String(zIndex);
      drawVersion++;
    }
  }

  // --- Static Historical Origin Markers ---
  function hexToRgb(hex) {
    if (!hex || hex[0] !== "#") return { r: 30, g: 180, b: 90 };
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

  function drawOrigins() {
    if (!originsCtx) return;
    originsCtx.clearRect(0, 0, viewW, viewH);
    drawVersion++;
    if (!originsVisible) return;

    const scale = zoomedDims.w / SAL.MAP_WIDTH;
    originsCtx.save();
    for (let i = 0; i < SAL.REGIONS.length; i++) {
      const alpha = originsOpacities[i] || 0;
      if (alpha <= 0.001) continue;

      const reg = SAL.REGIONS[i];
      const x = reg.originX * scale + zoomedDims.x;
      const y = reg.originY * scale + zoomedDims.y;
      const rgb = hexToRgb(originsColors[i] || reg.color);

      originsCtx.globalAlpha = Math.max(0, Math.min(1, alpha));

      originsCtx.beginPath();
      originsCtx.arc(x, y, 3.8, 0, Math.PI * 2);
      originsCtx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.94)`;
      originsCtx.fill();

      originsCtx.beginPath();
      originsCtx.arc(x, y, 1.4, 0, Math.PI * 2);
      originsCtx.fillStyle = "rgba(255, 255, 255, 0.9)";
      originsCtx.fill();
    }
    originsCtx.restore();
  }

  function setOriginsColors(colors) {
    if (colors) originsColors = colors.slice();
    if (originsVisible) drawOrigins();
  }

  function setOriginsOpacities(alphas, colors) {
    if (colors) originsColors = colors.slice();
    let changed = Boolean(colors);
    let anyVisible = false;
    for (let i = 0; i < 12; i++) {
      const next = Math.max(0, Math.min(1, Number(alphas[i]) || 0));
      if (Math.abs(next - originsOpacities[i]) >= 0.0005) {
        originsOpacities[i] = next;
        changed = true;
      }
      if (originsOpacities[i] > 0.001) anyVisible = true;
    }
    if (!changed && anyVisible === originsVisible) return;
    originsVisible = anyVisible;
    drawOrigins();
  }

  function setOriginsOpacity(alpha, colors) {
    const val = Math.max(0, Math.min(1, Number(alpha) || 0));
    setOriginsOpacities(new Array(12).fill(val), colors);
  }

  function setOriginsVisible(visible, colors) {
    setOriginsOpacity(visible ? 1 : 0, colors);
  }

  // --- Ripples ---
  function createRipple(x, y, options = {}) {
    const rgb = hexToRgb(options.color || "#111827");
    ripples.push({
      x,
      y,
      radius: options.startRadius !== undefined ? options.startRadius : 6,
      speed: options.speed !== undefined ? options.speed : 340,
      growing: options.growing !== undefined ? options.growing : true,
      opacity: 0.78,
      decay: 0.9,
      rgb,
    });

    if (!rippleLoopActive) {
      rippleLoopActive = true;
      lastRippleTime = performance.now();
      requestAnimationFrame(animateRipples);
    }
  }

  function animateRipples(now) {
    if (!rippleCtx) {
      rippleLoopActive = false;
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - lastRippleTime) / 1000));
    lastRippleTime = now;

    rippleCtx.clearRect(0, 0, viewW, viewH);
    drawVersion++;

    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      r.radius += (r.growing ? 1 : -1) * r.speed * dt;
      r.opacity -= r.decay * dt;

      if (r.opacity <= 0.01 || r.radius <= 0) {
        ripples.splice(i, 1);
        continue;
      }

      const wrapW = zoomedDims.w > 0 ? zoomedDims.w : viewW;
      const mapLeft = zoomedDims.x;
      const mapRight = zoomedDims.x + wrapW;
      const rippleCenters = [r.x];
      if (r.x + r.radius > mapRight) rippleCenters.push(r.x - wrapW);
      if (r.x - r.radius < mapLeft) rippleCenters.push(r.x + wrapW);

      rippleCtx.save();
      rippleCtx.beginPath();
      rippleCtx.rect(mapLeft, 0, wrapW, viewH);
      rippleCtx.clip();

      for (let k = 0; k < rippleCenters.length; k++) {
        const rx = rippleCenters[k];
        rippleCtx.beginPath();
        rippleCtx.arc(rx, r.y, r.radius, 0, Math.PI * 2);
        rippleCtx.strokeStyle = `rgba(${r.rgb.r}, ${r.rgb.g}, ${r.rgb.b}, ${r.opacity.toFixed(3)})`;
        rippleCtx.lineWidth = 1.6;
        rippleCtx.stroke();

        if (r.radius > 16) {
          rippleCtx.beginPath();
          rippleCtx.arc(rx, r.y, r.radius * 0.78, 0, Math.PI * 2);
          rippleCtx.strokeStyle = `rgba(${r.rgb.r}, ${r.rgb.g}, ${r.rgb.b}, ${(r.opacity * 0.35).toFixed(3)})`;
          rippleCtx.lineWidth = 1;
          rippleCtx.stroke();
        }
      }
      rippleCtx.restore();
    }

    if (ripples.length > 0) {
      requestAnimationFrame(animateRipples);
    } else {
      rippleLoopActive = false;
    }
  }

  // --- High-Resolution Gallery Poster PNG Export ---
  function exportPoster(regionStates, options) {
    const is3D = Boolean(SAL.Globe3D && SAL.Globe3D.isActive());
    const outDpr = is3D ? Math.min(window.devicePixelRatio || 1, 2) : dpr;
    const outLogicalW = is3D ? screenW : viewW;
    const outLogicalH = is3D ? screenH : viewH;

    const outCanvas = document.createElement("canvas");
    outCanvas.width = Math.max(1, Math.round(outLogicalW * outDpr));
    outCanvas.height = Math.max(1, Math.round(outLogicalH * outDpr));
    const oCtx = outCanvas.getContext("2d");

    const bgMap = {
      light: "#ffffff",
      cream: "#f5efe3",
      dark: "#0c1018",
    };
    oCtx.fillStyle = bgMap[options.theme] || "#ffffff";
    oCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);

    if (is3D && SAL.Globe3D.getCanvas()) {
      SAL.Globe3D.renderFrame();
      oCtx.drawImage(SAL.Globe3D.getCanvas(), 0, 0, outCanvas.width, outCanvas.height);
    } else {
      const layers = regionStates
        .map((rs, idx) => ({ idx, zIndex: rs.zIndex, visible: rs.radius > 0 }))
        .filter((item) => item.visible)
        .sort((a, b) => a.zIndex - b.zIndex);

      for (const layer of layers) {
        const srcCanvas = displayCanvases[layer.idx];
        if (!srcCanvas) continue;
        oCtx.drawImage(srcCanvas, 0, 0);
      }

      if (originsVisible && originsCanvas) {
        oCtx.drawImage(originsCanvas, 0, 0);
      }
    }

    oCtx.save();
    oCtx.setTransform(outDpr, 0, 0, outDpr, 0, 0);
    oCtx.font = '600 12px "Inter", -apple-system, sans-serif';
    oCtx.fillStyle =
      options.theme === "dark"
        ? "rgba(243, 244, 246, 0.55)"
        : "rgba(17, 24, 39, 0.48)";
    oCtx.textAlign = "right";
    oCtx.textBaseline = "bottom";
    oCtx.fillText(
      "SIGNS AND LOCATIONS  ·  Zorka Lednárová & Jan Hreno",
      outLogicalW - 18,
      outLogicalH - 14,
    );
    oCtx.restore();

    try {
      const dataUrl = outCanvas.toDataURL("image/png");
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `signs-and-locations-${stamp}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return true;
    } catch (_) {
      return false;
    }
  }

  // --- Clean Video Recorder (MP4 preferred, Regions Only — No Menu, Popups, or Cursor) ---
  let activeRecorder = null;
  let recordRafId = null;
  let recordStopTimer = null;
  let recordCountdownTimer = null;

  function getVideoCandidates(hasAudio) {
    if (typeof MediaRecorder === "undefined") return [];
    // Prefer native MP4 (Chrome 126+, Safari, Edge), then WebM (all Chrome/Firefox versions)
    const list = hasAudio
      ? [
          "video/mp4",
          "video/mp4;codecs=avc1,opus",
          "video/mp4;codecs=vp9,opus",
          "video/mp4;codecs=avc1,mp4a.40.2",
          "video/mp4;codecs=avc1.4D4028,mp4a.40.2",
          "video/webm;codecs=vp9,opus",
          "video/webm;codecs=vp8,opus",
          "video/webm",
        ]
      : [
          "video/mp4",
          "video/mp4;codecs=avc1",
          "video/mp4;codecs=vp9",
          "video/mp4;codecs=avc1.4D4028",
          "video/webm;codecs=vp9",
          "video/webm;codecs=vp8",
          "video/webm",
        ];
    const supported = list.filter((mime) => {
      try {
        return MediaRecorder.isTypeSupported(mime);
      } catch (_) {
        return false;
      }
    });
    supported.push(""); // Final browser-default fallback (no explicit mimeType)
    return supported;
  }

  function recordVideo(options = {}) {
    if (activeRecorder) return false;
    if (typeof MediaRecorder === "undefined") {
      if (options.onError) options.onError("unsupported");
      return false;
    }

    const durationMs = options.durationMs || 5000;
    const bgMap = {
      light: "#ffffff",
      cream: "#f5efe3",
      dark: "#0c1018",
    };

    // Cap cleanly within 1280x720 (landscape) or 720x1280 (portrait 3D) & exact multiples of 16
    const is3DRec = Boolean(SAL.Globe3D && SAL.Globe3D.isActive());
    const recDpr = is3DRec ? Math.min(window.devicePixelRatio || 1, 2) : dpr;
    const rawW = Math.max(16, Math.round((is3DRec ? screenW : viewW) * recDpr));
    const rawH = Math.max(16, Math.round((is3DRec ? screenH : viewH) * recDpr));
    const maxW = rawH > rawW ? 720 : 1280;
    const maxH = rawH > rawW ? 1280 : 720;
    const scaleFactor = Math.min(1, maxW / rawW, maxH / rawH);
    const recW = Math.max(16, Math.round((rawW * scaleFactor) / 16) * 16);
    const recH = Math.max(16, Math.round((rawH * scaleFactor) / 16) * 16);

    const recCanvas = document.createElement("canvas");
    recCanvas.width = recW;
    recCanvas.height = recH;
    recCanvas.style.cssText =
      "position:fixed;left:-9999px;top:-9999px;width:2px;height:2px;opacity:0.001;pointer-events:none;";
    document.body.appendChild(recCanvas);
    const rCtx = recCanvas.getContext("2d");

    function detachRecCanvas() {
      if (recCanvas.parentNode) {
        recCanvas.parentNode.removeChild(recCanvas);
      }
    }

    if (typeof recCanvas.captureStream !== "function") {
      detachRecCanvas();
      if (options.onError) options.onError("unsupported");
      return false;
    }

    // Composite ONLY the background + region canvas layers (no menu, popups, ripples, or cursor)
    function renderRecordFrame() {
      const theme =
        typeof options.getTheme === "function" ? options.getTheme() : "dark";
      rCtx.fillStyle = bgMap[theme] || "#0c1018";
      rCtx.fillRect(0, 0, recW, recH);

      const is3D = Boolean(SAL.Globe3D && SAL.Globe3D.isActive());
      if (is3D && SAL.Globe3D.getCanvas()) {
        SAL.Globe3D.renderFrame();
        rCtx.drawImage(SAL.Globe3D.getCanvas(), 0, 0, recW, recH);
        return;
      }

      const states =
        typeof options.getRegionStates === "function"
          ? options.getRegionStates()
          : [];
      const layers = states
        .map((rs, idx) => ({ idx, zIndex: rs.zIndex, visible: rs.radius > 0 }))
        .filter((item) => item.visible)
        .sort((a, b) => a.zIndex - b.zIndex);

      for (const layer of layers) {
        const srcCanvas = displayCanvases[layer.idx];
        if (!srcCanvas) continue;
        rCtx.drawImage(srcCanvas, 0, 0, recW, recH);
      }
    }

    // Draw initial frame & verify canvas isn't tainted on file:// origins
    try {
      renderRecordFrame();
      recCanvas.toDataURL("image/png");
    } catch (_) {
      detachRecCanvas();
      if (options.onError) options.onError("blocked");
      return false;
    }

    const canvasStream = recCanvas.captureStream(30);
    const videoTracks = canvasStream.getVideoTracks();
    const primaryVideoTrack = videoTracks[0] || null;
    const audioTracks = options.audioStream
      ? options.audioStream
          .getAudioTracks()
          .filter((tr) => tr.readyState === "live")
      : [];

    // Build ordered attempts: first with audio (if live), then video-only fallback
    const attempts = [];
    if (audioTracks.length > 0) {
      const avStream = new MediaStream([...videoTracks, ...audioTracks]);
      getVideoCandidates(true).forEach((mime) =>
        attempts.push({ stream: avStream, mime }),
      );
    }
    const vOnlyStream = new MediaStream([...videoTracks]);
    getVideoCandidates(false).forEach((mime) =>
      attempts.push({ stream: vOnlyStream, mime }),
    );

    let finished = false;
    let startTime = Date.now();

    function cleanupTimers() {
      if (recordRafId) {
        cancelAnimationFrame(recordRafId);
        recordRafId = null;
      }
      if (recordStopTimer) {
        clearTimeout(recordStopTimer);
        recordStopTimer = null;
      }
      if (recordCountdownTimer) {
        clearInterval(recordCountdownTimer);
        recordCountdownTimer = null;
      }
    }

    function teardownAll() {
      cleanupTimers();
      canvasStream.getTracks().forEach((tr) => tr.stop());
      detachRecCanvas();
      activeRecorder = null;
    }

    function loop() {
      if (!activeRecorder || activeRecorder.state !== "recording") return;
      renderRecordFrame();
      if (
        primaryVideoTrack &&
        typeof primaryVideoTrack.requestFrame === "function"
      ) {
        primaryVideoTrack.requestFrame();
      }
      recordRafId = requestAnimationFrame(loop);
    }

    function startTimers() {
      cleanupTimers();
      startTime = Date.now();
      renderRecordFrame();
      recordRafId = requestAnimationFrame(loop);

      if (options.onTick) options.onTick(Math.ceil(durationMs / 1000));
      recordCountdownTimer = setInterval(() => {
        const remaining = Math.max(
          1,
          Math.ceil((durationMs - (Date.now() - startTime)) / 1000),
        );
        if (options.onTick) options.onTick(remaining);
      }, 250);

      recordStopTimer = setTimeout(() => {
        stopVideoRecording();
      }, durationMs);
    }

    function tryStartAttempt(attemptIdx) {
      if (finished) return false;
      if (attemptIdx >= attempts.length) {
        finished = true;
        teardownAll();
        if (options.onError) options.onError("unsupported");
        return false;
      }

      const { stream, mime } = attempts[attemptIdx];
      let recorder;
      try {
        const opts = mime
          ? { mimeType: mime, videoBitsPerSecond: 4500000 }
          : { videoBitsPerSecond: 4500000 };
        recorder = new MediaRecorder(stream, opts);
      } catch (_) {
        return tryStartAttempt(attemptIdx + 1);
      }

      const chunks = [];
      let failedThisAttempt = false;
      activeRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onerror = () => {
        if (finished || failedThisAttempt) return;
        failedThisAttempt = true;
        try {
          if (recorder.state !== "inactive") recorder.stop();
        } catch (_) {}
        // Seamless runtime failover to next codec/stream if Chrome rejects this encoder
        if (chunks.length === 0) {
          tryStartAttempt(attemptIdx + 1);
        } else {
          finished = true;
          teardownAll();
          if (options.onError) options.onError("unsupported");
        }
      };

      recorder.onstop = () => {
        if (finished || failedThisAttempt) return;
        const finalMime = recorder.mimeType || mime || "video/mp4";
        const blob = new Blob(chunks, { type: finalMime });
        if (blob.size === 0) {
          // If this encoder emitted 0 bytes, fail over to next candidate automatically
          if (attemptIdx + 1 < attempts.length) {
            tryStartAttempt(attemptIdx + 1);
            return;
          }
          finished = true;
          teardownAll();
          if (options.onError) options.onError("unsupported");
          return;
        }

        finished = true;
        teardownAll();

        const ext = finalMime.includes("mp4") ? "mp4" : "webm";
        const url = URL.createObjectURL(blob);

        const now = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
        const a = document.createElement("a");
        a.href = url;
        a.download = `signs-and-locations-${stamp}.${ext}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 4000);

        if (options.onFinish) options.onFinish(ext);
      };

      try {
        recorder.start(1000);
      } catch (_) {
        failedThisAttempt = true;
        return tryStartAttempt(attemptIdx + 1);
      }

      startTimers();
      return true;
    }

    return tryStartAttempt(0);
  }

  function stopVideoRecording() {
    if (activeRecorder && activeRecorder.state === "recording") {
      try {
        activeRecorder.requestData();
      } catch (_) {}
      try {
        activeRecorder.stop();
      } catch (_) {}
    }
  }

  SAL.Renderer = {
    initCanvases,
    resizeCanvases,
    setHighResMode,
    loadCoreAssets,
    regenerateTextures,
    drawLayer,
    clearLayer,
    setCanvasZIndex,
    setOriginsColors,
    setOriginsOpacities,
    setOriginsOpacity,
    setOriginsVisible,
    createRipple,
    exportPoster,
    recordVideo,
    stopVideoRecording,
    isRecordingVideo: () => Boolean(activeRecorder),
    getDrawVersion: () => drawVersion,
    getLandMaskImage: () => assetCache.landMask,
    getCompositeSources: () => ({
      displayCanvases,
      originsCanvas,
      originsVisible,
      rippleCanvas,
    }),
    getDimensions: () => ({ viewW, viewH, dpr, zoomedDims }),
  };
})(window);
