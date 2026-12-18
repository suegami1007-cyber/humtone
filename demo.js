// マイクがなくても試せる「それっぽい鼻歌」を合成する。テストでも再利用している。
import { midiToFreq } from './notes.js';

/** きらきら星 (ド始まり)。beat は1拍の秒数。 */
export function twinkle(beat = 0.5, baseMidi = 60) {
  const seq = [
    [0, 1], [0, 1], [7, 1], [7, 1], [9, 1], [9, 1], [7, 2],
    [5, 1], [5, 1], [4, 1], [4, 1], [2, 1], [2, 1], [0, 2],
  ];
  let t = 0;
  return seq.map(([semi, beats]) => {
    const note = { start: t, dur: beats * beat * 0.92, midi: baseMidi + semi };
    t += beats * beat;
    return note;
  });
}

/**
 * 倍音を持つ正弦波の合成にビブラートと音程のずれを加えた、鼻歌っぽい信号を作る。
 * @param notes {start:number, dur:number, midi:number}[]
 */
export function synthHum(notes, sampleRate = 44100, o = {}) {
  const {
    vibratoHz = 5.2,
    vibratoCents = 25,
    detuneCents = -30, // 全体に少しフラットに歌う
    tail = 0.4,
    amp = 0.4,
    harmonics = [1, 0.5, 0.28, 0.14, 0.07],
  } = o;
  const total = Math.ceil((Math.max(...notes.map((n) => n.start + n.dur)) + tail) * sampleRate);
  const out = new Float32Array(total);
  const norm = harmonics.reduce((a, b) => a + b, 0);
  for (const n of notes) {
    const i0 = Math.floor(n.start * sampleRate);
    const len = Math.floor(n.dur * sampleRate);
    const edge = Math.min(0.03, n.dur / 4);
    const f0 = midiToFreq(n.midi + detuneCents / 100);
    let phase = 0;
    for (let i = 0; i < len && i0 + i < total; i++) {
      const t = i / sampleRate;
      const vib = Math.sin(2 * Math.PI * vibratoHz * t) * Math.min(1, t / 0.3);
      const f = f0 * Math.pow(2, (vibratoCents / 1200) * vib);
      phase += (2 * Math.PI * f) / sampleRate;
      const env = Math.min(1, t / edge, (n.dur - t) / edge);
      let s = 0;
      for (let k = 0; k < harmonics.length; k++) s += harmonics[k] * Math.sin((k + 1) * phase);
      out[i0 + i] += (amp * env * s) / norm;
    }
  }
  return out;
}
