// Notices when a different person starts speaking, by comparing the voice after
// each pause with the voice before it. Chrome's speech recognition can't tell
// speakers apart, so this is an estimate made from the sound alone.
globalThis.createSpeakerDetector = (sampleRate, onChange) => {
  const RATE = 16000;
  const FRAME = 512; // 32ms of sound
  const HOP = 320; // a new frame every 20ms
  const BANDS = 24;
  const TONES = 12;

  const PAUSE = 5; // silent frames
  const SAMPLE = 40; // voiced frames to hear after a pause before deciding
  const MEMORY = 100; // voiced frames to compare with from before the pause
  const MEMORY_MIN = 20;

  // How much each difference says about it being someone else: pitch first, then
  // the tones. Fitted to recordings of 13 people and checked on 13 others.
  const PITCH_WEIGHT = 0.57;
  const TONE_WEIGHTS = [
    0.67, 2.09, 0.12, 1.1, 0.8, 0.86,
    0.53, 0.95, 0.74, 0.51, 0.31, 0.72,
  ];
  const LIMIT = 7.6; // higher means fewer needless changes, but more missed

  const window = Float32Array.from(
    { length: FRAME },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1))
  );
  const toMel = (hz) => 2595 * Math.log10(1 + hz / 700);
  const toHz = (mel) => 700 * (10 ** (mel / 2595) - 1);
  const bandEdges = Array.from({ length: BANDS + 2 }, (_, i) => {
    const mel = toMel(100) + ((toMel(7000) - toMel(100)) * i) / (BANDS + 1);
    return (toHz(mel) * FRAME) / RATE;
  });

  // Fourier transform, in place
  const real = new Float32Array(FRAME);
  const imaginary = new Float32Array(FRAME);
  const transform = () => {
    for (let i = 1, j = 0; i < FRAME; i++) {
      let bit = FRAME >> 1;
      for (; j & bit; bit >>= 1) {
        j ^= bit;
      }
      j ^= bit;
      if (i < j) {
        [real[i], real[j]] = [real[j], real[i]];
      }
    }
    for (let size = 2; size <= FRAME; size *= 2) {
      const half = size / 2;
      for (let k = 0; k < half; k++) {
        const cos = Math.cos((-2 * Math.PI * k) / size);
        const sin = Math.sin((-2 * Math.PI * k) / size);
        for (let a = k; a < FRAME; a += size) {
          const b = a + half;
          const x = real[b] * cos - imaginary[b] * sin;
          const y = real[b] * sin + imaginary[b] * cos;
          real[b] = real[a] - x;
          imaginary[b] = imaginary[a] - y;
          real[a] += x;
          imaginary[a] += y;
        }
      }
    }
  };

  // The character of the voice, separate from its pitch (cepstral coefficients)
  const getTones = (frame) => {
    for (let i = 0; i < FRAME; i++) {
      real[i] = frame[i] * window[i];
      imaginary[i] = 0;
    }
    transform();
    const bands = Array.from({ length: BANDS }, (_, band) => {
      const [low, middle, high] = bandEdges.slice(band, band + 3);
      let sum = 1e-9;
      for (let k = Math.ceil(low); k < high; k++) {
        const weight =
          k < middle ? (k - low) / (middle - low) : (high - k) / (high - middle);
        sum += weight * (real[k] ** 2 + imaginary[k] ** 2);
      }
      return Math.log(sum);
    });
    return Array.from(
      { length: TONES },
      (_, tone) =>
        bands.reduce(
          (sum, level, band) =>
            sum + level * Math.cos((Math.PI * (tone + 1) * (band + 0.5)) / BANDS),
          0
        ) / BANDS
    );
  };

  // Pitch in semitones, or null for sounds without one, such as "s"
  const getPitch = (frame) => {
    const half = Float32Array.from(
      { length: FRAME / 2 },
      (_, i) => (frame[2 * i] + frame[2 * i + 1]) / 2
    );
    const scores = [];
    for (let lag = 20; lag <= 114; lag++) {
      let both = 0;
      let first = 1e-9;
      let second = 1e-9;
      for (let i = 0; i + lag < half.length; i++) {
        both += half[i] * half[i + lag];
        first += half[i] ** 2;
        second += half[i + lag] ** 2;
      }
      scores.push(both / Math.sqrt(first * second));
    }
    const best = Math.max(...scores);
    const index = scores.findIndex(
      (score, i) =>
        i > 0 &&
        i < scores.length - 1 &&
        score > 0.88 * best &&
        score >= scores[i - 1] &&
        score >= scores[i + 1]
    );
    return best < 0.6 || index === -1
      ? null
      : 12 * Math.log2(RATE / 2 / (index + 20) / 100);
  };

  const describe = (frames) => {
    const pitches = frames.map(({ pitch }) => pitch).sort((a, b) => a - b);
    const tones = Array.from({ length: TONES }, (_, tone) => {
      const values = frames.map((frame) => frame.tones[tone]);
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      const spread =
        values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
        values.length;
      return { mean, spread };
    });
    return { pitch: pitches[pitches.length >> 1], tones };
  };

  // Above 0 means it is more likely someone else than the same person
  const compare = (before, after) => {
    const a = describe(before);
    const b = describe(after);
    const pitch = PITCH_WEIGHT * Math.min(Math.abs(a.pitch - b.pitch), 8);
    return (
      TONE_WEIGHTS.reduce((sum, weight, i) => {
        const spread = (a.tones[i].spread + b.tones[i].spread) / 2 + 1e-4;
        const gap = Math.abs(a.tones[i].mean - b.tones[i].mean);
        return sum + (weight * gap) / Math.sqrt(spread);
      }, pitch) - LIMIT
    );
  };

  let time = 0;
  let loudest = 0;
  let silence = 0;
  let voiced = []; // voiced frames of the current speaker, newest last
  let pauses = []; // { time, index in voiced, score once enough is heard }

  const judge = (pause) => {
    if (
      pause.score !== undefined ||
      voiced.length - pause.index < SAMPLE
    ) {
      return;
    }
    const before = voiced.slice(0, pause.index).slice(-MEMORY);
    const after = voiced.slice(pause.index, pause.index + SAMPLE);
    pause.score =
      before.length < MEMORY_MIN ? -Infinity : compare(before, after);
  };

  const addFrame = (frame) => {
    const loudness = Math.sqrt(
      frame.reduce((sum, value) => sum + value ** 2, 0) / FRAME
    );
    loudest = Math.max(loudness, loudest * 0.998);
    if (loudness < 0.003 || loudness < loudest * 0.08) {
      silence++;
      return;
    }
    if (silence >= PAUSE) {
      pauses.push({ time, index: voiced.length });
    }
    silence = 0;

    const pitch = getPitch(frame);
    if (pitch === null) {
      return;
    }
    voiced.push({ pitch, tones: getTones(frame) });

    pauses.forEach(judge);
    while (pauses.length && pauses[0].score !== undefined) {
      const [first] = pauses;
      if (first.score <= 0) {
        pauses.shift();
        continue;
      }
      // Someone may pause just before the other person starts, so the new voice
      // is already heard after both pauses. Take the one that differs most.
      const nearby = pauses.filter(({ index }) => index < first.index + SAMPLE);
      if (nearby.some(({ score }) => score === undefined)) {
        break;
      }
      const change = nearby.reduce((a, b) => (b.score > a.score ? b : a));
      // Forget the previous speaker, and judge later pauses against the new one
      voiced = voiced.slice(change.index);
      pauses = pauses
        .filter(({ index }) => index > change.index)
        .map(({ time: at, index }) => ({ time: at, index: index - change.index }));
      pauses.forEach(judge);
      onChange(time - change.time);
    }
    if (!pauses.length && voiced.length > 4 * MEMORY) {
      voiced = voiced.slice(-MEMORY);
    }
  };

  // Takes the microphone's samples in chunks of any size. Calls onChange with how
  // many seconds ago the new speaker started.
  const step = sampleRate / RATE;
  let position = 0;
  let previous = 0;
  let waiting = [];
  return (samples) => {
    for (; position < samples.length; position += step) {
      const i = Math.floor(position);
      const from = i ? samples[i - 1] : previous;
      waiting.push(from + (samples[i] - from) * (position - i));
    }
    position -= samples.length;
    previous = samples[samples.length - 1];

    let start = 0;
    for (; start + FRAME <= waiting.length; start += HOP) {
      addFrame(Float32Array.from(waiting.slice(start, start + FRAME)));
      time += HOP / RATE;
    }
    waiting = waiting.slice(start);
  };
};
