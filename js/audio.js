/* ==========================================================================
   SIGNS AND LOCATIONS — Spatial Harmonic Web Audio Engine
   Supports multiple instruments (ethereal, kalimba, harp, pad), scales,
   stereo panning, dynamics compression, reverb, and volume control.
   ========================================================================== */

(function (global) {
  const SAL = (global.SAL = global.SAL || {});

  let audioCtx = null;
  let masterGain = null;
  let compressor = null;
  let dryGain = null;
  let wetGain = null;
  let convolver = null;
  let streamDest = null;
  let streamKeepAlive = null;
  let iosSilentAudio = null;
  let iosUnlocked = false;
  let enabled = false;

  // Minimal valid silent PCM WAV to switch iOS Safari out of ambient/silent-switch mute
  const SILENT_WAV_URI =
    "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

  let masterVolume = 0.8; // 0..1
  let currentInstrument = "ethereal"; // "ethereal" | "kalimba" | "harp" | "pad"
  let currentScale = "major"; // "major" | "pentatonic" | "minor"

  const voices = new Array(14).fill(null);

  function createReverbImpulse(ctx, durationSec, decay) {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * durationSec);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    return impulse;
  }

  function ensureContext() {
    if (!audioCtx) {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      audioCtx = new AudioCtx();

      compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-16, audioCtx.currentTime);
      compressor.knee.setValueAtTime(18, audioCtx.currentTime);
      compressor.ratio.setValueAtTime(6, audioCtx.currentTime);
      compressor.attack.setValueAtTime(0.005, audioCtx.currentTime);
      compressor.release.setValueAtTime(0.15, audioCtx.currentTime);

      masterGain = audioCtx.createGain();
      masterGain.gain.setValueAtTime(masterVolume * 0.9, audioCtx.currentTime);

      dryGain = audioCtx.createGain();
      dryGain.gain.setValueAtTime(0.8, audioCtx.currentTime);

      dryGain.connect(compressor);

      // Wrap convolver reverb in try/catch for older/restricted mobile WebKit builds
      try {
        wetGain = audioCtx.createGain();
        wetGain.gain.setValueAtTime(0.26, audioCtx.currentTime);
        convolver = audioCtx.createConvolver();
        convolver.buffer = createReverbImpulse(audioCtx, 1.35, 2.6);
        convolver.connect(wetGain);
        wetGain.connect(compressor);
      } catch (_) {
        convolver = null;
        wetGain = null;
      }

      compressor.connect(masterGain);
      masterGain.connect(audioCtx.destination);
    }
    return audioCtx;
  }

  function unlock() {
    // 1. iOS 17+ AudioSession API: route Web Audio through Playback channel (ignores mute switch)
    try {
      if (navigator.audioSession && navigator.audioSession.type !== "playback") {
        navigator.audioSession.type = "playback";
      }
    } catch (_) {}

    // 2. iOS Safari fallback: play a tiny silent HTML5 <audio> on user gesture to engage Playback channel
    if (!iosUnlocked) {
      try {
        if (!iosSilentAudio) {
          iosSilentAudio = new Audio(SILENT_WAV_URI);
          iosSilentAudio.setAttribute("playsinline", "");
          iosSilentAudio.muted = false;
        }
        const p = iosSilentAudio.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            iosUnlocked = true;
          }).catch(() => {});
        } else {
          iosUnlocked = true;
        }
      } catch (_) {}
    }

    // 3. Create / resume Web AudioContext (handles both "suspended" and iOS "interrupted" states)
    const ctx = ensureContext();
    if (!ctx) return false;
    if (ctx.state !== "running") {
      try {
        const resumePromise = ctx.resume();
        if (resumePromise && typeof resumePromise.catch === "function") {
          resumePromise.catch(() => {});
        }
      } catch (_) {}
    }

    // 4. Play a 1-sample silent buffer directly inside the gesture (classic iOS WebKit unlock)
    try {
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch (_) {}

    return ctx.state === "running";
  }

  function getFrequency(index, forceMajor = false) {
    if (index < SAL.REGIONS.length) {
      const scaleKey = forceMajor ? "major" : currentScale;
      const scale = SAL.SCALES[scaleKey] || SAL.SCALES.major;
      return scale.freqs[index] || SAL.REGIONS[index].baseFreq;
    }
    const overlay = SAL.OVERLAY_LAYERS[index - SAL.REGIONS.length];
    return overlay ? overlay.baseFreq : 220;
  }

  function getNoteName(index) {
    if (index < SAL.REGIONS.length) {
      const scale = SAL.SCALES[currentScale] || SAL.SCALES.major;
      return scale.notes[index] || "";
    }
    return "";
  }

  function createVoice(ctx, freq, pan, filterCutoff, instrument) {
    const now = ctx.currentTime;
    const filter = ctx.createBiquadFilter();
    const envGain = ctx.createGain();
    const oscs = [];
    const subGains = [];

    filter.type = "lowpass";

    if (instrument === "kalimba") {
      // Bell-like chime with metallic overtone & warm sustain
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const chimeGain = ctx.createGain();

      osc1.type = "sine";
      osc1.frequency.setValueAtTime(freq, now);

      osc2.type = "sine";
      osc2.frequency.setValueAtTime(freq * 2.756, now); // Marimba/kalimba overtone

      chimeGain.gain.setValueAtTime(0.24, now);
      chimeGain.gain.exponentialRampToValueAtTime(0.004, now + 0.32);

      filter.frequency.setValueAtTime(Math.min(4800, filterCutoff * 1.6), now);
      filter.Q.setValueAtTime(1.2, now);

      envGain.gain.setValueAtTime(0.0001, now);
      envGain.gain.linearRampToValueAtTime(0.085, now + 0.012);
      envGain.gain.exponentialRampToValueAtTime(0.032, now + 0.45);

      osc1.connect(filter);
      osc2.connect(chimeGain);
      chimeGain.connect(filter);
      oscs.push(osc1, osc2);
      subGains.push(chimeGain);
    } else if (instrument === "harp") {
      // Plucked crystal harp with sparkling filter envelope
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const pluckGain = ctx.createGain();

      osc1.type = "triangle";
      osc1.frequency.setValueAtTime(freq, now);

      osc2.type = "sawtooth";
      osc2.frequency.setValueAtTime(freq * 2, now);

      pluckGain.gain.setValueAtTime(0.14, now);
      pluckGain.gain.exponentialRampToValueAtTime(0.015, now + 0.5);

      filter.frequency.setValueAtTime(Math.min(5400, freq * 10), now);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(480, freq * 2.4),
        now + 0.55,
      );
      filter.Q.setValueAtTime(1.8, now);

      envGain.gain.setValueAtTime(0.0001, now);
      envGain.gain.linearRampToValueAtTime(0.08, now + 0.01);
      envGain.gain.exponentialRampToValueAtTime(0.025, now + 0.6);

      osc1.connect(filter);
      osc2.connect(pluckGain);
      pluckGain.connect(filter);
      oscs.push(osc1, osc2);
      subGains.push(pluckGain);
    } else if (instrument === "pad") {
      // Lush detuned warm organ/strings pad with gentle sub-octave
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const oscSub = ctx.createOscillator();
      const subGain = ctx.createGain();

      osc1.type = "triangle";
      osc1.frequency.setValueAtTime(freq, now);
      osc1.detune.setValueAtTime(-6, now);

      osc2.type = "triangle";
      osc2.frequency.setValueAtTime(freq, now);
      osc2.detune.setValueAtTime(6, now);

      oscSub.type = "sine";
      oscSub.frequency.setValueAtTime(freq * 0.5, now);
      subGain.gain.setValueAtTime(0.28, now);

      filter.frequency.setValueAtTime(Math.max(500, filterCutoff * 0.72), now);
      filter.Q.setValueAtTime(0.6, now);

      envGain.gain.setValueAtTime(0.0001, now);
      envGain.gain.linearRampToValueAtTime(0.052, now + 0.22);

      osc1.connect(filter);
      osc2.connect(filter);
      oscSub.connect(subGain);
      subGain.connect(filter);
      oscs.push(osc1, osc2, oscSub);
      subGains.push(subGain);
    } else {
      // "ethereal": clean sine + soft 2nd harmonic triangle
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const harmGain = ctx.createGain();

      osc1.type = "sine";
      osc1.frequency.setValueAtTime(freq, now);

      osc2.type = "triangle";
      osc2.frequency.setValueAtTime(freq * 2, now);
      harmGain.gain.setValueAtTime(0.12, now);

      filter.frequency.setValueAtTime(filterCutoff, now);
      filter.Q.setValueAtTime(0.8, now);

      envGain.gain.setValueAtTime(0.0001, now);
      envGain.gain.linearRampToValueAtTime(0.055, now + 0.09);

      osc1.connect(filter);
      osc2.connect(harmGain);
      harmGain.connect(filter);
      oscs.push(osc1, osc2);
      subGains.push(harmGain);
    }

    filter.connect(envGain);

    let outputNode = envGain;
    let panner = null;
    if (typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(pan, now);
      envGain.connect(panner);
      outputNode = panner;
    }

    outputNode.connect(dryGain);
    if (convolver) {
      outputNode.connect(convolver);
    }

    oscs.forEach((osc) => osc.start(now));

    return {
      instrument,
      oscs,
      subGains,
      filter,
      envGain,
      panner,
      outputNode,
    };
  }

  function updateTone(index, progress, isRevealing, pan, options = {}) {
    if (!enabled || masterVolume <= 0.001) return;
    const ctx = ensureContext();
    if (!ctx || ctx.state !== "running") return;

    const now = ctx.currentTime;
    const clampedProgress = Math.max(0, Math.min(1, progress || 0));
    const targetFreq =
      options.frequency || getFrequency(index, Boolean(options.exactPitch));

    const clampedPan = Math.max(-0.78, Math.min(0.78, pan || 0));
    const filterCutoff = 650 + clampedProgress * 2200;

    let voice = voices[index];
    if (!voice) {
      voice = createVoice(
        ctx,
        targetFreq,
        clampedPan,
        filterCutoff,
        currentInstrument,
      );
      voices[index] = voice;
    } else {
      // Smooth pitch updates for sustained timbres
      if (voice.instrument === "ethereal") {
        voice.oscs[0].frequency.setTargetAtTime(targetFreq, now, 0.04);
        voice.oscs[1].frequency.setTargetAtTime(targetFreq * 2, now, 0.04);
        voice.filter.frequency.setTargetAtTime(filterCutoff, now, 0.06);
      } else if (voice.instrument === "pad") {
        voice.oscs[0].frequency.setTargetAtTime(targetFreq, now, 0.06);
        voice.oscs[1].frequency.setTargetAtTime(targetFreq, now, 0.06);
        voice.oscs[2].frequency.setTargetAtTime(targetFreq * 0.5, now, 0.06);
        voice.filter.frequency.setTargetAtTime(
          Math.max(500, filterCutoff * 0.72),
          now,
          0.08,
        );
      } else if (voice.instrument === "kalimba") {
        voice.oscs[0].frequency.setTargetAtTime(targetFreq, now, 0.04);
        voice.oscs[1].frequency.setTargetAtTime(targetFreq * 2.756, now, 0.04);
      } else if (voice.instrument === "harp") {
        voice.oscs[0].frequency.setTargetAtTime(targetFreq, now, 0.04);
        voice.oscs[1].frequency.setTargetAtTime(targetFreq * 2, now, 0.04);
      }

      if (voice.panner) {
        voice.panner.pan.setTargetAtTime(clampedPan, now, 0.08);
      }
    }
  }

  function stopTone(index) {
    const voice = voices[index];
    if (!voice || !audioCtx) return;
    voices[index] = null;

    const now = audioCtx.currentTime;
    const release = voice.instrument === "pad" ? 0.32 : 0.18;
    try {
      voice.envGain.gain.cancelScheduledValues(now);
      voice.envGain.gain.setValueAtTime(
        Math.max(0.0001, voice.envGain.gain.value),
        now,
      );
      voice.envGain.gain.linearRampToValueAtTime(0.0001, now + release);
      voice.oscs.forEach((osc) => osc.stop(now + release + 0.03));
      voice.oscs[0].onended = () => {
        try {
          voice.oscs.forEach((osc) => osc.disconnect());
          voice.subGains.forEach((g) => g.disconnect());
          voice.filter.disconnect();
          voice.envGain.disconnect();
          if (voice.panner) voice.panner.disconnect();
        } catch (_) {}
      };
    } catch (_) {}
  }

  function stopAll() {
    for (let i = 0; i < voices.length; i++) {
      stopTone(i);
    }
  }

  function setEnabled(nextEnabled, fromUserGesture = false) {
    enabled = Boolean(nextEnabled);
    if (enabled) {
      if (fromUserGesture) unlock();
    } else {
      stopAll();
      if (audioCtx && audioCtx.state === "running") {
        audioCtx.suspend().catch(() => {});
      }
    }
    return enabled;
  }

  function setVolume(vol01) {
    masterVolume = Math.max(0, Math.min(1, vol01));
    if (masterGain && audioCtx) {
      masterGain.gain.setTargetAtTime(
        masterVolume * 0.9,
        audioCtx.currentTime,
        0.025,
      );
    }
  }

  function setInstrument(name) {
    if (!SAL.INSTRUMENTS.includes(name)) return;
    currentInstrument = name;
    stopAll();
  }

  function setScale(scaleKey) {
    if (!SAL.SCALES[scaleKey]) return;
    currentScale = scaleKey;
  }

  function getMediaStream() {
    if (!enabled || !audioCtx || audioCtx.state !== "running") return null;
    if (typeof audioCtx.createMediaStreamDestination !== "function") {
      return null;
    }
    if (!streamDest) {
      streamDest = audioCtx.createMediaStreamDestination();
      masterGain.connect(streamDest);
      // Silent keep-alive ensures MediaRecorder always receives continuous audio frames
      if (typeof audioCtx.createConstantSource === "function") {
        const silentSrc = audioCtx.createConstantSource();
        silentSrc.offset.value = 0;
        silentSrc.connect(streamDest);
        silentSrc.start();
        streamKeepAlive = silentSrc;
      }
    }
    return streamDest.stream;
  }

  SAL.Audio = {
    unlock,
    setEnabled,
    isEnabled: () => enabled,
    isRunning: () => Boolean(audioCtx && audioCtx.state === "running"),
    getMediaStream,
    setVolume,
    getVolume: () => masterVolume,
    setInstrument,
    getInstrument: () => currentInstrument,
    setScale,
    getScale: () => currentScale,
    getNoteName,
    updateTone,
    stopTone,
    stopAll,
  };
})(window);
