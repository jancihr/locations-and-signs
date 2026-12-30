/* ==========================================================================
   SIGNS AND LOCATIONS — Interactive 3D WebGL Globe Renderer & Raycaster
   Zero-dependency WebGL sphere projection with drag-to-rotate, inertia, zoom,
   exact SVG Path2D region hit-testing, and live 2D canvas texture compositing.
   ========================================================================== */

(function (global) {
  const SAL = (global.SAL = global.SAL || {});

  const DEG2RAD = Math.PI / 180;
  // Calibrated to img/regions.png (2320x1474): Greenland top ~85°N, Tierra del Fuego ~58°S
  const LAT_MAX_RAD = 85 * DEG2RAD;
  const LAT_MIN_RAD = -58 * DEG2RAD;
  const FOV_DEG = 38;
  const FOV_RAD = FOV_DEG * DEG2RAD;

  // Target 2x crisp equirectangular texture dimensions (clamped at init to GPU MAX_TEXTURE_SIZE)
  const IS_TOUCH =
    typeof window !== "undefined" &&
    Boolean(
      window.matchMedia &&
        window.matchMedia("(hover: none), (pointer: coarse)").matches,
    );
  let texW = IS_TOUCH ? 3072 : 4096;
  let texH = IS_TOUCH ? 1952 : 2600;

  // Offscreen region ID buffer (1/4 map resolution, pure vector Path2D — never taints on file://)
  const HIT_SCALE = 0.25;
  const HIT_W = Math.round(SAL.MAP_WIDTH * HIT_SCALE);
  const HIT_H = Math.round(SAL.MAP_HEIGHT * HIT_SCALE);

  let canvas = null;
  let gl = null;
  let isWebGL2 = false;
  let program = null;
  let uniforms = {};
  let attribs = {};
  let vboPos = null;
  let vboUv = null;
  let ibo = null;
  let indexCount = 0;

  let mapTexture = null;
  let landTexture = null;
  let landTextureReady = false;
  let lastUploadedDrawVersion = -1;
  let lastUploadedTheme = "";

  // Live composite canvas holding the cropped 2D map layers
  let texCanvas = null;
  let texCtx = null;

  // Pure-vector region ID hit-test buffer
  let hitPixels = null;

  // Runtime state
  let active = false;
  let initialized = false;
  let webglSupported = true;
  let rafId = null;
  let lastFrameMs = 0;

  // Camera & rotation state (start focused on Europe / Middle East / Asia / Africa)
  let rotY = -22 * DEG2RAD; // Yaw
  let rotX = 22 * DEG2RAD; // Pitch
  let velY = 0;
  let velX = 0;
  let camDist = 3.15;
  let targetCamDist = 3.15;
  let baseCamDist = 3.15;
  let maxCamDist = 5.5;

  // Pointer interaction state
  let isPointerDown = false;
  let isDragging = false;
  let pointerEventsBound = false;
  let activePointerId = null;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let lastMoveTime = 0;
  let isHoveringGlobe = false;
  let hoveredRegionIdx = -1;
  let lastInteractionMs = 0;

  // Multi-touch pinch zoom state on 3D globe
  const activeTouches = new Map();
  let pinchStartDist = 0;
  let pinchStartCam = 3.15;

  // External callbacks provided by app.js
  let callbacks = {
    getTheme: () => "cream",
    getRegionStates: () => [],
    isAutoPlaying: () => false,
    onRegionClick: () => {},
    onRegionHover: () => {},
    onRegionMove: () => {},
    onRegionLeave: () => {},
    onUserActivity: () => {},
  };

  // --- Shaders (WebGL 2 GLSL 300 es with wrap-free textureGrad + WebGL 1 fallback) ---
  const VERT_SRC_GL2 = `#version 300 es
    in vec3 aPos;
    in vec2 aUv;

    uniform mat4 uProj;
    uniform mat4 uModelView;
    uniform mat3 uNormalMat;

    out vec2 vUv;
    out vec3 vNormal;
    out vec3 vViewPos;
    out vec3 vLocalPos;

    void main() {
      vec4 mvPos = uModelView * vec4(aPos, 1.0);
      vViewPos = mvPos.xyz;
      vNormal = normalize(uNormalMat * aPos);
      vLocalPos = aPos;
      vUv = aUv;
      gl_Position = uProj * mvPos;
    }
  `;

  const FRAG_SRC_GL2 = `#version 300 es
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif

    in vec2 vUv;
    in vec3 vNormal;
    in vec3 vViewPos;
    in vec3 vLocalPos;

    uniform sampler2D uMapTex;
    uniform sampler2D uLandTex;
    uniform float uHasLand;
    uniform vec3 uOceanInner;
    uniform vec3 uOceanOuter;
    uniform vec3 uLandTint;
    uniform vec3 uRimColor;
    uniform float uRimStrength;
    uniform float uLatMax;
    uniform float uLatMin;
    uniform float uIsDark;

    out vec4 fragColor;

    void main() {
      vec3 N = normalize(vNormal);
      vec3 V = normalize(-vViewPos);
      vec3 L = normalize(vec3(-0.45, 0.55, 0.85));

      float ndl = max(dot(N, L), 0.0);
      float ndv = max(dot(N, V), 0.0);
      float fresnel = pow(1.0 - ndv, 2.8);

      // Compute exact spherical coordinates from local unit sphere position
      vec3 lp = normalize(vLocalPos);
      float lat = asin(clamp(lp.y, -1.0, 1.0));
      float lon = atan(lp.x, lp.z);

      // Continuous wrap-free derivatives eliminate the mipmap/anisotropic seam at the 180° meridian
      float u = fract(lon / 6.28318530718 + 0.5);
      float uShift = fract(lon / 6.28318530718);
      float v = (uLatMax - lat) / (uLatMax - uLatMin);
      float inMap = step(0.0, v) * step(v, 1.0);

      float dux1 = dFdx(u);
      float dux2 = dFdx(uShift);
      float duy1 = dFdy(u);
      float duy2 = dFdy(uShift);
      vec2 dUvDx = vec2(abs(dux1) < abs(dux2) ? dux1 : dux2, dFdx(v));
      vec2 dUvDy = vec2(abs(duy1) < abs(duy2) ? duy1 : duy2, dFdy(v));

      // Base globe shading (gentle cartographic sphere with limb depth)
      float shade = 0.58 + 0.42 * ndl;
      vec3 baseColor = mix(uOceanOuter, uOceanInner, pow(ndv, 0.55)) * shade;

      // Whisper-faint landmass silhouette so continents remain orientable even when empty
      if (uHasLand > 0.5 && inMap > 0.5) {
        float landAlpha = textureGrad(uLandTex, vec2(u, v), dUvDx, dUvDy).a;
        float silMix = landAlpha * (uIsDark > 0.5 ? 0.16 : 0.11);
        baseColor = mix(baseColor, uLandTint, silMix);
      }

      // Live animated typography, borders, origins & ripples from 2D map canvases
      vec4 mapSample = vec4(0.0);
      if (inMap > 0.5) {
        mapSample = textureGrad(uMapTex, vec2(u, v), dUvDx, dUvDy);
      }

      // Keep typography ink vivid & crisp with subtle 3D limb curvature (premultiplied alpha)
      float inkShade = 0.84 + 0.18 * ndl;
      vec3 color = baseColor * (1.0 - mapSample.a) + mapSample.rgb * inkShade;

      // Soft atmospheric rim glow around sphere horizon
      color += uRimColor * fresnel * uRimStrength;

      // Crisp antialiasing at outer silhouette edge
      float edgeAlpha = smoothstep(0.0, 0.045, ndv);
      fragColor = vec4(color, edgeAlpha);
    }
  `;

  const VERT_SRC = `
    attribute vec3 aPos;
    attribute vec2 aUv;

    uniform mat4 uProj;
    uniform mat4 uModelView;
    uniform mat3 uNormalMat;

    varying vec2 vUv;
    varying vec3 vNormal;
    varying vec3 vViewPos;
    varying vec3 vLocalPos;

    void main() {
      vec4 mvPos = uModelView * vec4(aPos, 1.0);
      vViewPos = mvPos.xyz;
      vNormal = normalize(uNormalMat * aPos);
      vLocalPos = aPos;
      vUv = aUv;
      gl_Position = uProj * mvPos;
    }
  `;

  const FRAG_SRC = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif

    varying vec2 vUv;
    varying vec3 vNormal;
    varying vec3 vViewPos;
    varying vec3 vLocalPos;

    uniform sampler2D uMapTex;
    uniform sampler2D uLandTex;
    uniform float uHasLand;
    uniform vec3 uOceanInner;
    uniform vec3 uOceanOuter;
    uniform vec3 uLandTint;
    uniform vec3 uRimColor;
    uniform float uRimStrength;
    uniform float uLatMax;
    uniform float uLatMin;
    uniform float uIsDark;

    void main() {
      vec3 N = normalize(vNormal);
      vec3 V = normalize(-vViewPos);
      vec3 L = normalize(vec3(-0.45, 0.55, 0.85));

      float ndl = max(dot(N, L), 0.0);
      float ndv = max(dot(N, V), 0.0);
      float fresnel = pow(1.0 - ndv, 2.8);

      // Compute exact spherical coordinates from local unit sphere position
      vec3 lp = normalize(vLocalPos);
      float lat = asin(clamp(lp.y, -1.0, 1.0));
      float lon = atan(lp.x, lp.z);

      float u = fract(lon / 6.28318530718 + 0.5);
      float v = (uLatMax - lat) / (uLatMax - uLatMin);
      float inMap = step(0.0, v) * step(v, 1.0);

      // Base globe shading (gentle cartographic sphere with limb depth)
      float shade = 0.58 + 0.42 * ndl;
      vec3 baseColor = mix(uOceanOuter, uOceanInner, pow(ndv, 0.55)) * shade;

      // Whisper-faint landmass silhouette so continents remain orientable even when empty
      if (uHasLand > 0.5 && inMap > 0.5) {
        float landAlpha = texture2D(uLandTex, vec2(u, v)).a;
        float silMix = landAlpha * (uIsDark > 0.5 ? 0.16 : 0.11);
        baseColor = mix(baseColor, uLandTint, silMix);
      }

      // Live animated typography, borders, origins & ripples from 2D map canvases
      vec4 mapSample = vec4(0.0);
      if (inMap > 0.5) {
        mapSample = texture2D(uMapTex, vec2(u, v));
      }

      // Keep typography ink vivid & crisp with subtle 3D limb curvature (premultiplied alpha)
      float inkShade = 0.84 + 0.18 * ndl;
      vec3 color = baseColor * (1.0 - mapSample.a) + mapSample.rgb * inkShade;

      // Soft atmospheric rim glow around sphere horizon
      color += uRimColor * fresnel * uRimStrength;

      // Crisp antialiasing at outer silhouette edge
      float edgeAlpha = smoothstep(0.0, 0.045, ndv);
      gl_FragColor = vec4(color, edgeAlpha);
    }
  `;

  // --- Minimal 4x4 / 3x3 Matrix Helpers ---
  function perspectiveMatrix(fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  // ModelView = Translate(0, 0, -camDist) * Rx(rotX) * Ry(rotY)
  function buildModelViewMatrix(rx, ry, dist) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);

    // Column-major order for WebGL
    // M = Rx * Ry:
    // col 0: (cy, sx*sy, -cx*sy)
    // col 1: (0, cx, sx)
    // col 2: (sy, -sx*cy, cx*cy)
    return new Float32Array([
      cy, sx * sy, -cx * sy, 0,
      0, cx, sx, 0,
      sy, -sx * cy, cx * cy, 0,
      0, 0, -dist, 1,
    ]);
  }

  function buildNormalMatrix(rx, ry) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    return new Float32Array([
      cy, sx * sy, -cx * sy,
      0, cx, sx,
      sy, -sx * cy, cx * cy,
    ]);
  }

  // --- Geometry: High-Resolution UV Sphere ---
  function buildSphereGeometry(latBands, lonBands) {
    const positions = [];
    const uvs = [];
    const indices = [];

    for (let i = 0; i <= latBands; i++) {
      const vFrac = i / latBands; // 0 = North Pole, 1 = South Pole
      const lat = Math.PI * 0.5 - vFrac * Math.PI;
      const cosLat = Math.cos(lat);
      const sinLat = Math.sin(lat);

      for (let j = 0; j <= lonBands; j++) {
        const uFrac = j / lonBands; // 0..1 -> -pi..+pi
        const isSeam = j === 0 || j === lonBands;
        const lon = (uFrac - 0.5) * Math.PI * 2;
        const x = isSeam ? 0 : cosLat * Math.sin(lon);
        const y = sinLat;
        const z = isSeam ? -cosLat : cosLat * Math.cos(lon);

        positions.push(x, y, z);
        uvs.push(uFrac, vFrac);
      }
    }

    const stride = lonBands + 1;
    for (let i = 0; i < latBands; i++) {
      for (let j = 0; j < lonBands; j++) {
        const a = i * stride + j;
        const b = (i + 1) * stride + j;
        const c = (i + 1) * stride + (j + 1);
        const d = i * stride + (j + 1);
        indices.push(a, b, c, a, c, d);
      }
    }

    return {
      positions: new Float32Array(positions),
      uvs: new Float32Array(uvs),
      indices: new Uint16Array(indices),
    };
  }

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  // --- Pure-Vector SVG Path2D Hit Buffer (Exact 1:1 Match With 2D SVG Regions) ---
  function buildHitBuffer() {
    const mapSvg = document.getElementById("map-svg");
    if (!mapSvg) return;

    const hitCanvas = document.createElement("canvas");
    hitCanvas.width = HIT_W;
    hitCanvas.height = HIT_H;
    const hCtx = hitCanvas.getContext("2d", { willReadFrequently: true });
    hCtx.clearRect(0, 0, HIT_W, HIT_H);
    hCtx.save();
    hCtx.scale(HIT_SCALE, HIT_SCALE);

    const paths = mapSvg.querySelectorAll("path[data-region]");
    paths.forEach((pathEl) => {
      const idx = parseInt(pathEl.dataset.region, 10);
      const d = pathEl.getAttribute("d");
      if (Number.isNaN(idx) || !d) return;
      try {
        const p2d = new Path2D(d);
        // Encode region index as (idx + 1) in red channel (0 = ocean)
        hCtx.fillStyle = `rgb(${idx + 1}, 0, 0)`;
        hCtx.fill(p2d);
      } catch (_) {}
    });
    hCtx.restore();

    try {
      hitPixels = hCtx.getImageData(0, 0, HIT_W, HIT_H).data;
    } catch (_) {
      hitPixels = null;
    }
  }

  function lookupRegionAtUV(u, v) {
    if (!hitPixels || v < 0 || v > 1) return -1;
    const wrappedU = ((u % 1) + 1) % 1;
    const hx = Math.min(HIT_W - 1, Math.max(0, Math.floor(wrappedU * HIT_W)));
    const hy = Math.min(HIT_H - 1, Math.max(0, Math.floor(v * HIT_H)));
    const offset = (hy * HIT_W + hx) * 4;
    const alpha = hitPixels[offset + 3];
    if (alpha < 128) return -1;
    const code = hitPixels[offset];
    if (code >= 1 && code <= 12) return code - 1;
    return -1;
  }

  // --- Exact Ray-Sphere Intersection + Inverse Rotation ---
  function pickSphere(clientX, clientY) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    const aspect = rect.width / rect.height;
    const f = 1.0 / Math.tan(FOV_RAD / 2);

    // Ray from (0, 0, camDist) along normalized direction D
    let dx = (ndcX * aspect) / f;
    let dy = ndcY / f;
    let dz = -1.0;
    const len = Math.hypot(dx, dy, dz);
    dx /= len;
    dy /= len;
    dz /= len;

    const b = camDist * dz;
    const c = camDist * camDist - 1.0;
    const disc = b * b - c;
    if (disc < 0) return null;

    const t = -b - Math.sqrt(disc);
    if (t <= 0) return null;

    // Hit point on unit sphere in world space
    const wx = t * dx;
    const wy = t * dy;
    const wz = camDist + t * dz;

    // Inverse transform: P_local = Ry(-rotY) * (Rx(-rotX) * P_world)
    const cx = Math.cos(rotX), sx = Math.sin(rotX);
    const cy = Math.cos(rotY), sy = Math.sin(rotY);

    // Step 1: Rx(-rotX)
    const x1 = wx;
    const y1 = wy * cx + wz * sx;
    const z1 = -wy * sx + wz * cx;

    // Step 2: Ry(-rotY)
    const lx = x1 * cy - z1 * sy;
    const ly = y1;
    const lz = x1 * sy + z1 * cy;

    const lat = Math.asin(Math.max(-1, Math.min(1, ly)));
    const lon = Math.atan2(lx, lz);
    const u = ((lon / (Math.PI * 2) + 0.5) % 1 + 1) % 1;
    const v = (LAT_MAX_RAD - lat) / (LAT_MAX_RAD - LAT_MIN_RAD);

    const regionIdx = lookupRegionAtUV(u, v);
    return { u, v, lat, lon, regionIdx };
  }

  // --- Theme Palette for 3D Globe ---
  function getThemeColors(theme) {
    if (theme === "light") {
      return {
        bg: [1.0, 1.0, 1.0, 1.0],
        oceanInner: [0.97, 0.98, 0.995],
        oceanOuter: [0.85, 0.88, 0.92],
        landTint: [0.22, 0.28, 0.38],
        grid: [0.42, 0.48, 0.58],
        rim: [0.35, 0.55, 0.85],
        rimStrength: 0.22,
        isDark: 0.0,
      };
    }
    if (theme === "cream") {
      return {
        bg: [0.961, 0.937, 0.890, 1.0],
        oceanInner: [0.95, 0.92, 0.85],
        oceanOuter: [0.83, 0.78, 0.69],
        landTint: [0.36, 0.28, 0.19],
        grid: [0.52, 0.44, 0.32],
        rim: [0.76, 0.62, 0.42],
        rimStrength: 0.24,
        isDark: 0.0,
      };
    }
    // Night (dark)
    return {
      bg: [0.047, 0.063, 0.094, 1.0],
      oceanInner: [0.105, 0.145, 0.23],
      oceanOuter: [0.035, 0.052, 0.092],
      landTint: [0.55, 0.68, 0.88],
      grid: [0.45, 0.62, 0.85],
      rim: [0.32, 0.64, 0.98],
      rimStrength: 0.42,
      isDark: 1.0,
    };
  }

  // --- Upload Static Landmass Silhouette Texture ---
  function uploadLandSilhouetteIfReady() {
    if (landTextureReady || !gl || !landTexture) return;
    const landImg = SAL.Renderer && SAL.Renderer.getLandMaskImage
      ? SAL.Renderer.getLandMaskImage()
      : null;
    if (!landImg || !landImg.complete || !landImg.naturalWidth) return;

    gl.bindTexture(gl.TEXTURE_2D, landTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, landImg);
      if (isWebGL2) {
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      landTextureReady = true;
    } catch (_) {
      // Ignore if image tainted on file://
      landTextureReady = false;
    }
  }

  // --- Composite Live 2D Canvases Into Seamless 360° Globe Texture ---
  function updateLiveMapTexture(forceUpload = false) {
    if (!gl || !mapTexture || !texCtx || !SAL.Renderer) return;
    const theme = callbacks.getTheme();
    const drawVersion = SAL.Renderer.getDrawVersion
      ? SAL.Renderer.getDrawVersion()
      : -1;
    if (
      !forceUpload &&
      drawVersion >= 0 &&
      drawVersion === lastUploadedDrawVersion &&
      theme === lastUploadedTheme
    ) {
      return;
    }

    const regionStates = callbacks.getRegionStates();
    const dims = SAL.Renderer.getDimensions();
    const { zoomedDims, dpr } = dims;
    const srcLayers = SAL.Renderer.getCompositeSources
      ? SAL.Renderer.getCompositeSources()
      : null;
    if (!srcLayers) return;

    texCtx.clearRect(0, 0, texW, texH);
    texCtx.imageSmoothingEnabled = true;
    texCtx.imageSmoothingQuality = "high";

    function drawCroppedLayer(srcCanvas, filterCss) {
      if (!srcCanvas || !srcCanvas.width || !srcCanvas.height) return;
      const sx = Math.max(0, Math.min(srcCanvas.width - 1, zoomedDims.x * dpr));
      const sy = Math.max(0, Math.min(srcCanvas.height - 1, zoomedDims.y * dpr));
      const sw = Math.max(1, Math.min(srcCanvas.width - sx, zoomedDims.w * dpr));
      const sh = Math.max(1, Math.min(srcCanvas.height - sy, zoomedDims.h * dpr));
      texCtx.save();
      if (filterCss) texCtx.filter = filterCss;
      texCtx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, texW, texH);
      texCtx.restore();
    }

    // Draw visible script & overlay layers sorted by zIndex
    const ordered = regionStates
      .map((rs, idx) => ({ idx, zIndex: rs.zIndex, visible: rs.radius > 0 }))
      .filter((item) => item.visible)
      .sort((a, b) => a.zIndex - b.zIndex);

    for (let i = 0; i < ordered.length; i++) {
      const layer = ordered[i];
      const srcCanvas = srcLayers.displayCanvases[layer.idx];
      if (!srcCanvas) continue;
      drawCroppedLayer(srcCanvas, null);
    }

    // Draw pulsing historical origin markers if enabled
    if (srcLayers.originsVisible && srcLayers.originsCanvas) {
      drawCroppedLayer(srcLayers.originsCanvas, null);
    }

    // Draw active click ripples
    if (srcLayers.rippleCanvas) {
      drawCroppedLayer(srcLayers.rippleCanvas, null);
    }

    gl.bindTexture(gl.TEXTURE_2D, mapTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texCanvas);
      if (isWebGL2) {
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      lastUploadedDrawVersion = drawVersion;
      lastUploadedTheme = theme;
    } catch (_) {}
  }

  // --- Render One WebGL Frame ---
  function renderFrame() {
    if (!gl || !program || !canvas) return;
    uploadLandSilhouetteIfReady();
    updateLiveMapTexture();

    const theme = callbacks.getTheme();
    const pal = getThemeColors(theme);

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(pal.bg[0], pal.bg[1], pal.bg[2], pal.bg[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(program);

    const aspect = canvas.width / Math.max(1, canvas.height);
    const proj = perspectiveMatrix(FOV_RAD, aspect, 0.1, 20.0);
    const mv = buildModelViewMatrix(rotX, rotY, camDist);
    const nMat = buildNormalMatrix(rotX, rotY);

    gl.uniformMatrix4fv(uniforms.uProj, false, proj);
    gl.uniformMatrix4fv(uniforms.uModelView, false, mv);
    gl.uniformMatrix3fv(uniforms.uNormalMat, false, nMat);

    gl.uniform3fv(uniforms.uOceanInner, pal.oceanInner);
    gl.uniform3fv(uniforms.uOceanOuter, pal.oceanOuter);
    gl.uniform3fv(uniforms.uLandTint, pal.landTint);
    gl.uniform3fv(uniforms.uRimColor, pal.rim);
    gl.uniform1f(uniforms.uRimStrength, pal.rimStrength);
    gl.uniform1f(uniforms.uHasLand, landTextureReady ? 1.0 : 0.0);
    gl.uniform1f(uniforms.uLatMax, LAT_MAX_RAD);
    gl.uniform1f(uniforms.uLatMin, LAT_MIN_RAD);
    gl.uniform1f(uniforms.uIsDark, pal.isDark);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, mapTexture);
    gl.uniform1i(uniforms.uMapTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, landTexture);
    gl.uniform1i(uniforms.uLandTex, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, vboPos);
    gl.enableVertexAttribArray(attribs.aPos);
    gl.vertexAttribPointer(attribs.aPos, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, vboUv);
    gl.enableVertexAttribArray(attribs.aUv);
    gl.vertexAttribPointer(attribs.aUv, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
  }

  function loop(now) {
    if (!active) {
      rafId = null;
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
    lastFrameMs = now;

    // Smooth camera zoom interpolation
    camDist += (targetCamDist - camDist) * Math.min(1, dt * 10);

    // Rotational inertia & gentle ambient drift when idle (pauses while hovering/dragging)
    if (!isDragging) {
      if (Math.abs(velY) > 0.0001 || Math.abs(velX) > 0.0001) {
        rotY += velY * dt;
        rotX = Math.max(-1.28, Math.min(1.28, rotX + velX * dt));
        const damping = Math.pow(0.06, dt);
        velY *= damping;
        velX *= damping;
      } else if (
        !isHoveringGlobe &&
        now - lastInteractionMs > 2500
      ) {
        // Gentle meditative earth rotation when user isn't aiming at a region
        rotY += 0.045 * dt;
      }
    }

    renderFrame();
    rafId = requestAnimationFrame(loop);
  }

  // --- Resize Handling ---
  function computeIdealCamDist(w, h) {
    const aspect = w / Math.max(1, h);
    // On portrait screens, zoom in boldly so the 3D planet fills ~68-80% of vertical screen height
    if (aspect < 1.0) {
      return Math.max(3.15, Math.min(4.65, 3.15 + (1.0 - aspect) * 2.1));
    }
    return 3.15;
  }

  function resize() {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));

    const aspect = w / Math.max(1, h);
    const prevBase = baseCamDist;
    const nextBase = computeIdealCamDist(w, h);
    baseCamDist = nextBase;
    // Allow pinching out far enough to see the whole sphere with margins even on narrow portrait phones
    maxCamDist = Math.max(6.0, 3.6 / Math.max(0.32, aspect));

    // Keep user's relative zoom ratio across orientation changes, or snap to ideal distance
    if (prevBase > 0) {
      const zoomRatio = targetCamDist / prevBase;
      targetCamDist = Math.max(1.85, Math.min(maxCamDist, nextBase * zoomRatio));
      camDist = targetCamDist;
    } else {
      targetCamDist = nextBase;
      camDist = nextBase;
    }

    if (active) renderFrame();
  }

  // --- Pointer & Wheel Interaction (Drag-to-Rotate + Click Regions + Hover Card) ---
  function updateCursor() {
    if (!canvas) return;
    if (isDragging) {
      canvas.style.cursor = "grabbing";
    } else if (hoveredRegionIdx >= 0) {
      canvas.style.cursor = "pointer";
    } else if (isHoveringGlobe) {
      canvas.style.cursor = "grab";
    } else {
      canvas.style.cursor = "default";
    }
  }

  function bindPointerEvents() {
    if (pointerEventsBound) return;
    pointerEventsBound = true;
    // Prevent iOS Safari native bounce/scroll gestures while touching the 3D globe
    canvas.addEventListener(
      "touchstart",
      (e) => {
        if (active) e.preventDefault();
      },
      { passive: false },
    );
    canvas.addEventListener(
      "touchmove",
      (e) => {
        if (active) e.preventDefault();
      },
      { passive: false },
    );

    canvas.addEventListener("pointerdown", (e) => {
      if (!active) return;
      if (e.button !== undefined && e.button !== 0 && e.pointerType === "mouse") return;

      callbacks.onUserActivity();
      lastInteractionMs = performance.now();

      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size === 2) {
        const pts = Array.from(activeTouches.values());
        pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        pinchStartCam = targetCamDist;
        isDragging = true;
        return;
      }

      isPointerDown = true;
      isDragging = false;
      activePointerId = e.pointerId;
      downX = e.clientX;
      downY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
      lastMoveTime = performance.now();
      velX = 0;
      velY = 0;

      // Avoid pointer capture on touch so iOS Safari delivers the second finger for pinch-zoom
      if (e.pointerType !== "touch" && canvas.setPointerCapture) {
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch (_) {}
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!active) return;

      if (activeTouches.has(e.pointerId)) {
        activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      // Two-finger pinch zoom on touch devices
      if (activeTouches.size === 2 && pinchStartDist > 0) {
        const pts = Array.from(activeTouches.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const ratio = pinchStartDist / Math.max(10, dist);
        targetCamDist = Math.max(1.85, Math.min(maxCamDist, pinchStartCam * ratio));
        lastInteractionMs = performance.now();
        return;
      }

      if (isPointerDown && e.pointerId === activePointerId) {
        const totalDist = Math.hypot(e.clientX - downX, e.clientY - downY);
        const dragThreshold = e.pointerType === "touch" ? 12 : 5;
        if (!isDragging && totalDist > dragThreshold) {
          isDragging = true;
          hoveredRegionIdx = -1;
          callbacks.onRegionLeave();
          updateCursor();
        }

        if (isDragging) {
          const now = performance.now();
          const dt = Math.max(0.004, (now - lastMoveTime) / 1000);
          const dx = e.clientX - lastX;
          const dy = e.clientY - lastY;

          // Scale drag sensitivity proportionally to camera distance
          const sens = (0.0046 * camDist) / 3.15;
          const dRotY = dx * sens;
          const dRotX = dy * sens;

          rotY += dRotY;
          rotX = Math.max(-1.28, Math.min(1.28, rotX + dRotX));

          velY = Math.max(-6, Math.min(6, dRotY / dt));
          velX = Math.max(-5, Math.min(5, dRotX / dt));

          lastX = e.clientX;
          lastY = e.clientY;
          lastMoveTime = now;
          lastInteractionMs = now;
        }
        return;
      }

      // Hover hit-testing when not dragging
      const hit = pickSphere(e.clientX, e.clientY);
      isHoveringGlobe = Boolean(hit);
      const nextRegion = hit ? hit.regionIdx : -1;
      if (nextRegion !== hoveredRegionIdx) {
        hoveredRegionIdx = nextRegion;
        if (nextRegion >= 0) {
          callbacks.onRegionHover(nextRegion, e.clientX);
        } else {
          callbacks.onRegionLeave();
        }
      } else if (nextRegion >= 0) {
        callbacks.onRegionMove(e.clientX);
      }
      updateCursor();
    });

    function handlePointerEnd(e) {
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) pinchStartDist = 0;

      if (!isPointerDown || e.pointerId !== activePointerId) return;

      const wasDragging = isDragging;
      isPointerDown = false;
      isDragging = false;
      activePointerId = null;

      if (canvas.releasePointerCapture) {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch (_) {}
      }

      if (!wasDragging) {
        // Click on the 3D globe! Convert sphere hit -> exact 2D viewport coords
        const hit = pickSphere(e.clientX, e.clientY);
        if (hit && hit.regionIdx >= 0) {
          const dims = SAL.Renderer.getDimensions();
          const { zoomedDims } = dims;
          const mapScreenX = zoomedDims.x + hit.u * zoomedDims.w;
          const mapScreenY = zoomedDims.y + hit.v * zoomedDims.h;
          callbacks.onRegionClick(hit.regionIdx, mapScreenX, mapScreenY, e.clientX);
        }
      }

      lastInteractionMs = performance.now();
      updateCursor();
    }

    canvas.addEventListener("pointerup", handlePointerEnd);
    canvas.addEventListener("pointercancel", handlePointerEnd);
    canvas.addEventListener("pointerleave", () => {
      if (!isPointerDown) {
        isHoveringGlobe = false;
        if (hoveredRegionIdx >= 0) {
          hoveredRegionIdx = -1;
          callbacks.onRegionLeave();
        }
        updateCursor();
      }
    });

    // Smooth wheel / trackpad zoom on the 3D globe
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!active) return;
        e.preventDefault();
        callbacks.onUserActivity();
        lastInteractionMs = performance.now();
        const factor = Math.exp(e.deltaY * 0.0012);
        targetCamDist = Math.max(1.85, Math.min(maxCamDist, targetCamDist * factor));
      },
      { passive: false },
    );

    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    });

    canvas.addEventListener("webglcontextrestored", () => {
      initialized = false;
      landTextureReady = false;
      if (active) {
        setActive(true);
      }
    });
  }

  // --- Initialization ---
  function init(opts = {}) {
    callbacks = Object.assign(callbacks, opts);
    if (initialized) return webglSupported;

    canvas = document.getElementById("globe-canvas");
    if (!canvas) {
      webglSupported = false;
      return false;
    }

    const ctxAttrs = {
      alpha: false,
      antialias: true,
      depth: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    };
    const gl2 = canvas.getContext("webgl2", ctxAttrs);
    if (gl2) {
      gl = gl2;
      isWebGL2 = true;
    } else {
      gl =
        canvas.getContext("webgl", ctxAttrs) ||
        canvas.getContext("experimental-webgl", ctxAttrs);
      isWebGL2 = false;
    }

    if (!gl) {
      webglSupported = false;
      return false;
    }

    // Clamp 2x texture target safely to GPU hardware limit
    const maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
    const desiredW = IS_TOUCH ? 3072 : 4096;
    const desiredH = IS_TOUCH ? 1952 : 2600;
    if (desiredW > maxTexSize) {
      const scale = maxTexSize / desiredW;
      texW = maxTexSize;
      texH = Math.max(256, Math.round(desiredH * scale));
    } else {
      texW = desiredW;
      texH = desiredH;
    }

    let vShader = isWebGL2
      ? compileShader(gl.VERTEX_SHADER, VERT_SRC_GL2)
      : null;
    let fShader = isWebGL2
      ? compileShader(gl.FRAGMENT_SHADER, FRAG_SRC_GL2)
      : null;
    if (!vShader || !fShader) {
      // Fallback to GLSL ES 1.00 if WebGL 2 shader compilation fails
      if (vShader) gl.deleteShader(vShader);
      if (fShader) gl.deleteShader(fShader);
      vShader = compileShader(gl.VERTEX_SHADER, VERT_SRC);
      fShader = compileShader(gl.FRAGMENT_SHADER, FRAG_SRC);
    }
    if (!vShader || !fShader) {
      webglSupported = false;
      return false;
    }

    program = gl.createProgram();
    gl.attachShader(program, vShader);
    gl.attachShader(program, fShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      webglSupported = false;
      return false;
    }

    attribs = {
      aPos: gl.getAttribLocation(program, "aPos"),
      aUv: gl.getAttribLocation(program, "aUv"),
    };
    uniforms = {
      uProj: gl.getUniformLocation(program, "uProj"),
      uModelView: gl.getUniformLocation(program, "uModelView"),
      uNormalMat: gl.getUniformLocation(program, "uNormalMat"),
      uMapTex: gl.getUniformLocation(program, "uMapTex"),
      uLandTex: gl.getUniformLocation(program, "uLandTex"),
      uHasLand: gl.getUniformLocation(program, "uHasLand"),
      uOceanInner: gl.getUniformLocation(program, "uOceanInner"),
      uOceanOuter: gl.getUniformLocation(program, "uOceanOuter"),
      uLandTint: gl.getUniformLocation(program, "uLandTint"),
      uRimColor: gl.getUniformLocation(program, "uRimColor"),
      uRimStrength: gl.getUniformLocation(program, "uRimStrength"),
      uLatMax: gl.getUniformLocation(program, "uLatMax"),
      uLatMin: gl.getUniformLocation(program, "uLatMin"),
      uIsDark: gl.getUniformLocation(program, "uIsDark"),
    };

    const geo = buildSphereGeometry(96, 128);
    indexCount = geo.indices.length;

    vboPos = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vboPos);
    gl.bufferData(gl.ARRAY_BUFFER, geo.positions, gl.STATIC_DRAW);

    vboUv = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vboUv);
    gl.bufferData(gl.ARRAY_BUFFER, geo.uvs, gl.STATIC_DRAW);

    ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.indices, gl.STATIC_DRAW);

    // Optional anisotropic filtering for ultra-crisp typography at curved sphere limbs
    const anisoExt =
      gl.getExtension("EXT_texture_filter_anisotropic") ||
      gl.getExtension("MOZ_EXT_texture_filter_anisotropic") ||
      gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
    const maxAniso = anisoExt
      ? Math.min(8, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4)
      : 0;
    const minFilter = isWebGL2 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR;
    const wrapS = isWebGL2 ? gl.REPEAT : gl.CLAMP_TO_EDGE;

    mapTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, mapTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (anisoExt && maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    }

    landTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, landTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (anisoExt && maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    }
    // 1x1 transparent placeholder until land mask image is ready
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0]),
    );

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    texCanvas = document.createElement("canvas");
    texCanvas.width = texW;
    texCanvas.height = texH;
    texCtx = texCanvas.getContext("2d");
    lastUploadedDrawVersion = -1;
    lastUploadedTheme = "";

    buildHitBuffer();
    bindPointerEvents();
    resize();

    initialized = true;
    webglSupported = true;
    return true;
  }

  function setActive(nextActive) {
    if (nextActive) {
      if (!initialized && !init(callbacks)) {
        return false;
      }
      if (!webglSupported) return false;
      active = true;
      lastUploadedDrawVersion = -1;
      lastInteractionMs = performance.now();
      resize();
      renderFrame();
      if (!rafId) {
        lastFrameMs = performance.now();
        rafId = requestAnimationFrame(loop);
      }
      return true;
    } else {
      active = false;
      isPointerDown = false;
      isDragging = false;
      isHoveringGlobe = false;
      hoveredRegionIdx = -1;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      return true;
    }
  }

  function configure(opts = {}) {
    callbacks = Object.assign(callbacks, opts);
  }

  SAL.Globe3D = {
    configure,
    init,
    setActive,
    resize,
    renderFrame,
    isActive: () => active,
    isSupported: () => webglSupported,
    getCanvas: () => canvas,
  };
})(window);
