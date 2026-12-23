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

  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let zoomedDims = { x: 0, y: 0, w: viewW, h: viewH };

  // Active click ripples
  const ripples = [];
  let rippleLoopActive = false;
  let lastRippleTime = 0;

  // Pulsing historical origin markers
  let originsVisible = false;
  let originsLoopActive = false;
  let originsColors = SAL.REGIONS.map((r) => r.color);

  function loadImageCached(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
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

  function resizeCanvases() {
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    zoomedDims = getCoverDimensions(viewW, viewH, SAL.MAP_WIDTH, SAL.MAP_HEIGHT);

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
  }

  async function loadCoreAssets() {
    const tasks = [];
    if (!assetCache.landMask) {
      tasks.push(
        loadImageCached("img/regions.png").then((img) => {
          assetCache.landMask = img;
        }),
      );
    }
    if (!assetCache.borders) {
      tasks.push(
        loadImageCached("img/borders.svg").then((img) => {
          assetCache.borders = img;
          textures[12] = img;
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
      const trimmed = (customText || "").trim();
      if (trimmed) return trimmed;
    }
    if (textMode === "title") {
      return typeof region.sample === "string"
        ? region.sample
        : region.sample[lang] || region.sample.en;
    }
    if (textMode === "peace") {
      return typeof region.poeticWords === "string"
        ? region.poeticWords
        : region.poeticWords[lang] || region.poeticWords.en;
    }
    return null;
  }

  function generateRegionTexture(region, options) {
    const { color, isBlueMode, fontSize, fontFamily, textMode, customText, lang } =
      options;

    const offCanvas = document.createElement("canvas");
    offCanvas.width = Math.max(1, Math.round(viewW * dpr));
    offCanvas.height = Math.max(1, Math.round(viewH * dpr));
    offCanvas._isViewportAligned = true;

    const tCtx = offCanvas.getContext("2d");
    tCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    tCtx.clearRect(0, 0, viewW, viewH);

    let fillStyle = color;
    if (isBlueMode) {
      if (options.theme === "dark") {
        fillStyle = `hsl(${215 + Math.random() * 25}, ${80 + Math.random() * 15}%, ${64 + Math.random() * 16}%)`;
      } else {
        fillStyle = `hsl(238, ${72 + Math.random() * 24}%, ${28 + Math.random() * 18}%)`;
      }
    }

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
    const compactUnit = rawPhrase ? rawPhrase.replace(/[\s·]+/g, "") : "";

    if (compactUnit) {
      // Tile poetic phrase or custom text continuously without spaces
      const unitWidth = Math.max(actualFontSize, tCtx.measureText(compactUnit).width);
      const repeats = Math.ceil((viewW + unitWidth * 2) / unitWidth) + 2;
      const fullLine = compactUnit.repeat(repeats);

      let rowIdx = 0;
      for (let y = 0; y < viewH; y += stepY) {
        const stagger = -((rowIdx * unitWidth * 0.37) % unitWidth);
        tCtx.fillText(fullLine, stagger, y);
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
      const charsPerLine = Math.ceil((viewW / avgCharWidth) * 1.15) + 6;

      for (let y = 0; y < viewH; y += stepY) {
        let line = "";
        for (let x = 0; x < charsPerLine; x++) {
          line += pool[Math.floor(Math.random() * poolLen)];
        }
        let safety = 0;
        while (tCtx.measureText(line).width < viewW && safety < 12) {
          for (let k = 0; k < 16; k++) {
            line += pool[Math.floor(Math.random() * poolLen)];
          }
          safety++;
        }
        tCtx.fillText(line, 0, y);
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
      });
    }

    textures[13] = buildCombinedRegionsTexture();
  }

  function drawLayer(index, regionState) {
    const ctx = displayCtxs[index];
    if (!ctx) return;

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

    if (regionState.phase === "shown" && radius >= regionState.maxRadius) {
      return;
    }

    const fuzziness = Math.min(84, radius * 0.45 + 18);
    const innerRadius = Math.max(0, radius - fuzziness);

    const wrapW = zoomedDims.w > 0 ? zoomedDims.w : viewW;
    const mapLeft = zoomedDims.x;
    const mapRight = zoomedDims.x + wrapW;
    const cx = regionState.clickX;
    const cy = regionState.clickY;

    const wrapsRightToLeft = cx + radius > mapRight;
    const wrapsLeftToRight = cx - radius < mapLeft;

    ctx.globalCompositeOperation = "destination-in";

    if ((wrapsRightToLeft || wrapsLeftToRight) && maskCanvas && maskCtx) {
      // Cylindrical world-map wrap: union primary circle with its left/right periodic copies
      maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
      maskCtx.globalCompositeOperation = "source-over";

      const centers = [cx];
      if (wrapsRightToLeft) centers.push(cx - wrapW);
      if (wrapsLeftToRight) centers.push(cx + wrapW);

      for (let k = 0; k < centers.length; k++) {
        const x0 = centers[k];
        const grad = maskCtx.createRadialGradient(
          x0,
          cy,
          innerRadius,
          x0,
          cy,
          radius,
        );
        grad.addColorStop(0, "rgba(0, 0, 0, 1)");
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        maskCtx.fillStyle = grad;
        maskCtx.beginPath();
        maskCtx.arc(x0, cy, radius, 0, Math.PI * 2);
        maskCtx.fill();
      }

      ctx.drawImage(maskCanvas, 0, 0, viewW, viewH);
    } else {
      const gradient = ctx.createRadialGradient(
        cx,
        cy,
        innerRadius,
        cx,
        cy,
        radius,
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
    if (ctx) ctx.clearRect(0, 0, viewW, viewH);
  }

  function setCanvasZIndex(index, zIndex) {
    if (displayCanvases[index]) {
      displayCanvases[index].style.zIndex = String(zIndex);
    }
  }

  // --- Pulsing Historical Origin Markers ---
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

  function setOriginsVisible(visible, colors) {
    originsVisible = Boolean(visible);
    if (colors) originsColors = colors.slice();

    if (!originsVisible) {
      if (originsCtx) originsCtx.clearRect(0, 0, viewW, viewH);
      originsLoopActive = false;
      return;
    }

    if (!originsLoopActive) {
      originsLoopActive = true;
      requestAnimationFrame(animateOrigins);
    }
  }

  function animateOrigins(now) {
    if (!originsVisible || !originsCtx) {
      originsLoopActive = false;
      return;
    }

    originsCtx.clearRect(0, 0, viewW, viewH);
    const scale = zoomedDims.w / SAL.MAP_WIDTH;
    const t = now * 0.0022;

    for (let i = 0; i < SAL.REGIONS.length; i++) {
      const reg = SAL.REGIONS[i];
      const x = reg.originX * scale + zoomedDims.x;
      const y = reg.originY * scale + zoomedDims.y;
      const rgb = hexToRgb(originsColors[i] || reg.color);

      // Staggered gentle breathing phase per script
      const pulse = (Math.sin(t + i * 0.55) + 1) * 0.5;
      const haloR = 6 + pulse * 10;
      const haloAlpha = 0.55 - pulse * 0.42;

      originsCtx.beginPath();
      originsCtx.arc(x, y, haloR, 0, Math.PI * 2);
      originsCtx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${haloAlpha.toFixed(3)})`;
      originsCtx.lineWidth = 1.6;
      originsCtx.stroke();

      originsCtx.beginPath();
      originsCtx.arc(x, y, 3.6, 0, Math.PI * 2);
      originsCtx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.92)`;
      originsCtx.fill();

      originsCtx.beginPath();
      originsCtx.arc(x, y, 1.5, 0, Math.PI * 2);
      originsCtx.fillStyle = "rgba(255, 255, 255, 0.9)";
      originsCtx.fill();
    }

    requestAnimationFrame(animateOrigins);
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
    const outCanvas = document.createElement("canvas");
    outCanvas.width = Math.max(1, Math.round(viewW * dpr));
    outCanvas.height = Math.max(1, Math.round(viewH * dpr));
    const oCtx = outCanvas.getContext("2d");

    const bgMap = {
      light: "#ffffff",
      cream: "#f5efe3",
      dark: "#0c1018",
    };
    oCtx.fillStyle = bgMap[options.theme] || "#ffffff";
    oCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);

    const layers = regionStates
      .map((rs, idx) => ({ idx, zIndex: rs.zIndex, visible: rs.radius > 0 }))
      .filter((item) => item.visible)
      .sort((a, b) => a.zIndex - b.zIndex);

    for (const layer of layers) {
      const srcCanvas = displayCanvases[layer.idx];
      if (!srcCanvas) continue;
      oCtx.save();
      if (layer.idx === 12 && options.theme === "dark") {
        oCtx.filter = "invert(1) opacity(0.68)";
      }
      oCtx.drawImage(srcCanvas, 0, 0);
      oCtx.restore();
    }

    if (originsVisible && originsCanvas) {
      oCtx.drawImage(originsCanvas, 0, 0);
    }

    oCtx.save();
    oCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    oCtx.font = '600 12px "Inter", -apple-system, sans-serif';
    oCtx.fillStyle =
      options.theme === "dark"
        ? "rgba(243, 244, 246, 0.55)"
        : "rgba(17, 24, 39, 0.48)";
    oCtx.textAlign = "right";
    oCtx.textBaseline = "bottom";
    oCtx.fillText(
      "SIGNS AND LOCATIONS  ·  Zorka Lednárová & Jan Hreno",
      viewW - 18,
      viewH - 14,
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

  // --- Clean 5-Second Video Recorder (Regions Only — No Menu, Popups, or Cursor) ---
  let activeRecorder = null;
  let recordRafId = null;
  let recordStopTimer = null;
  let recordCountdownTimer = null;

  function pickSupportedVideoMime(hasAudio) {
    if (typeof MediaRecorder === "undefined") return "";
    const candidates = hasAudio
      ? [
          "video/webm;codecs=vp9,opus",
          "video/webm;codecs=vp8,opus",
          "video/webm",
          "video/mp4",
        ]
      : [
          "video/webm;codecs=vp9",
          "video/webm;codecs=vp8",
          "video/webm",
          "video/mp4",
        ];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    }
    return "";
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

    // Cap recording resolution cleanly at max 1600px wide & even dimensions
    const rawW = Math.max(2, Math.round(viewW * dpr));
    const rawH = Math.max(2, Math.round(viewH * dpr));
    const scaleFactor = rawW > 1600 ? 1600 / rawW : 1;
    const recW = Math.max(2, Math.round((rawW * scaleFactor) / 2) * 2);
    const recH = Math.max(2, Math.round((rawH * scaleFactor) / 2) * 2);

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
        rCtx.save();
        if (layer.idx === 12 && theme === "dark") {
          rCtx.filter = "invert(1) opacity(0.68)";
        }
        rCtx.drawImage(srcCanvas, 0, 0, recW, recH);
        rCtx.restore();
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
    const hasAudio = audioTracks.length > 0;
    const stream = new MediaStream([...videoTracks, ...audioTracks]);

    const mimeType = pickSupportedVideoMime(hasAudio);
    const recorderOpts = mimeType
      ? { mimeType, videoBitsPerSecond: 5000000 }
      : { videoBitsPerSecond: 5000000 };

    let recorder;
    try {
      recorder = new MediaRecorder(stream, recorderOpts);
    } catch (_) {
      try {
        recorder = new MediaRecorder(stream);
      } catch (_) {
        canvasStream.getTracks().forEach((tr) => tr.stop());
        detachRecCanvas();
        if (options.onError) options.onError("unsupported");
        return false;
      }
    }

    const chunks = [];
    let failed = false;
    activeRecorder = recorder;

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

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    recorder.onerror = () => {
      failed = true;
      cleanupTimers();
      canvasStream.getTracks().forEach((tr) => tr.stop());
      detachRecCanvas();
      activeRecorder = null;
      if (options.onError) options.onError("unsupported");
    };

    recorder.onstop = () => {
      cleanupTimers();
      canvasStream.getTracks().forEach((tr) => tr.stop());
      detachRecCanvas();
      activeRecorder = null;
      if (failed) return;

      const finalMime = recorder.mimeType || mimeType || "video/webm";
      const blob = new Blob(chunks, { type: finalMime });
      if (blob.size === 0) {
        if (options.onError) options.onError("unsupported");
        return;
      }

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

    recorder.start();
    renderRecordFrame();
    recordRafId = requestAnimationFrame(loop);

    const startTime = Date.now();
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

    return true;
  }

  function stopVideoRecording() {
    if (activeRecorder && activeRecorder.state === "recording") {
      try {
        activeRecorder.stop();
      } catch (_) {}
    }
  }

  SAL.Renderer = {
    initCanvases,
    resizeCanvases,
    loadCoreAssets,
    regenerateTextures,
    drawLayer,
    clearLayer,
    setCanvasZIndex,
    setOriginsVisible,
    createRipple,
    exportPoster,
    recordVideo,
    stopVideoRecording,
    isRecordingVideo: () => Boolean(activeRecorder),
    getDimensions: () => ({ viewW, viewH, dpr, zoomedDims }),
  };
})(window);
