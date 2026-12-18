// Web Audio API だけで作った楽器たち。サンプル音源は使わない (ファイルを増やさず、オフライン書き出しにも使える)。
// AudioContext でも OfflineAudioContext でも同じコードで動く。
import { midiToFreq } from './notes.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const noiseCache = new WeakMap();
function noiseBuffer(ctx) {
  let b = noiseCache.get(ctx);
  if (!b) {
    const len = Math.floor(ctx.sampleRate * 2);
    b = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, b);
  }
  return b;
}

/** ノートオフ後の余韻 (リリース) をかける最終段。 */
function releaseStage(ctx, dest, t, dur, rel) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(1, t);
  g.gain.setValueAtTime(1, t + dur);
  g.gain.linearRampToValueAtTime(0, t + dur + rel);
  g.connect(dest);
  return { node: g, end: t + dur + rel + 0.05 };
}

function osc(ctx, type, freq, t0, t1) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  o.start(t0);
  o.stop(t1);
  return o;
}

function addVibrato(ctx, params, t, end, { rate = 5.5, cents = 8, delay = 0.2 } = {}) {
  const lfo = osc(ctx, 'sine', rate, t, end);
  const depth = ctx.createGain();
  depth.gain.setValueAtTime(0, t);
  depth.gain.linearRampToValueAtTime(cents, t + delay + 0.3);
  lfo.connect(depth);
  for (const p of params) depth.connect(p);
}

// ------------------------------------------------------------------ 各楽器
// 引数: ctx, 出力先ノード, { freq(Hz), t(開始秒), dur(長さ秒), vel(0〜1) }

function piano(ctx, dest, { freq, t, dur, vel }) {
  const { node: out, end } = releaseStage(ctx, dest, t, dur, 0.25);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(9000, freq * 14), t);
  lp.frequency.exponentialRampToValueAtTime(Math.max(freq * 3, 800), t + 1.2);
  lp.Q.value = 0.3;
  lp.connect(out);
  const tau = clamp(2.2 * Math.pow(261.6 / freq, 0.6), 0.5, 4); // 低い音ほど長く響く
  const partials = [[1, 1], [2, 0.55], [3, 0.32], [4, 0.2], [5, 0.12], [6, 0.08], [7, 0.05]];
  const peak = 0.32 * vel;
  for (const [k, amp] of partials) {
    const f = freq * k * (1 + 0.00012 * k * k); // わずかな非調和性
    if (f > 12000) break;
    const o = osc(ctx, 'sine', f, t, end);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak * amp, t + 0.004);
    g.gain.setTargetAtTime(0, t + 0.004, tau / (1 + 0.6 * (k - 1))); // 高次倍音ほど早く減衰
    o.connect(g);
    g.connect(lp);
  }
}

/** Karplus–Strong 法の撥弦。ピッチはバッファの再生速度で正確に合わせる。 */
function pluckBuffer(ctx, freq, seconds) {
  const sr = ctx.sampleRate;
  const N = Math.max(2, Math.round(sr / freq));
  const baseFreq = sr / N;
  const len = Math.ceil(seconds * sr);
  const buffer = ctx.createBuffer(1, len, sr);
  const out = buffer.getChannelData(0);
  const line = new Float32Array(N);
  let prev = 0;
  let peak = 0;
  for (let i = 0; i < N; i++) {
    prev = prev * 0.5 + (Math.random() * 2 - 1) * 0.5; // なまらせたノイズ = ピックの柔らかさ
    line[i] = prev;
    peak = Math.max(peak, Math.abs(prev));
  }
  for (let i = 0; i < N; i++) line[i] /= peak || 1;
  const rho = clamp(Math.pow(0.001, 1 / (2.4 * baseFreq)), 0.96, 0.9985); // 約2.4秒で -60dB
  let idx = 0;
  for (let i = 0; i < len; i++) {
    const nx = idx + 1 === N ? 0 : idx + 1;
    const v = line[idx];
    out[i] = v;
    line[idx] = rho * 0.5 * (v + line[nx]);
    idx = nx;
  }
  return { buffer, baseFreq };
}

function guitar(ctx, dest, { freq, t, dur, vel }) {
  const tail = 0.12;
  const { node: out, end } = releaseStage(ctx, dest, t, dur, tail);
  const { buffer, baseFreq } = pluckBuffer(ctx, freq, clamp(dur + tail + 0.3, 0.8, 4));
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = freq / baseFreq;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(7000, freq * 10);
  const g = ctx.createGain();
  g.gain.value = 0.9 * vel;
  src.connect(lp);
  lp.connect(g);
  g.connect(out);
  src.start(t);
  src.stop(end);
}

function violin(ctx, dest, { freq, t, dur, vel }) {
  const { node: out, end } = releaseStage(ctx, dest, t, dur, 0.14);
  const body = ctx.createBiquadFilter();
  body.type = 'peaking';
  body.frequency.value = 2800;
  body.gain.value = 4;
  body.Q.value = 0.9;
  body.connect(out);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = clamp(freq * 7, 1200, 6000);
  lp.Q.value = 0.8;
  lp.connect(body);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(0.3 * vel, t + 0.09); // 弓が弦を捉えるまでの立ち上がり
  amp.gain.linearRampToValueAtTime(0.26 * vel, t + 0.25);
  amp.connect(lp);
  const oscs = [-6, 6].map((c) => {
    const o = osc(ctx, 'sawtooth', freq, t, end);
    o.detune.value = c;
    o.connect(amp);
    return o;
  });
  addVibrato(ctx, oscs.map((o) => o.detune), t, end, { rate: 5.6, cents: 9, delay: 0.18 });
}

function flute(ctx, dest, { freq, t, dur, vel }) {
  const { node: out, end } = releaseStage(ctx, dest, t, dur, 0.12);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(0.42 * vel, t + 0.07);
  amp.gain.linearRampToValueAtTime(0.38 * vel, t + 0.2);
  amp.connect(out);
  const oscs = [[1, 1], [2, 0.18], [3, 0.06]].map(([k, a]) => {
    const o = osc(ctx, 'sine', freq * k, t, end);
    const g = ctx.createGain();
    g.gain.value = a;
    o.connect(g);
    g.connect(amp);
    return o;
  });
  addVibrato(ctx, oscs.map((o) => o.detune), t, end, { rate: 5, cents: 6, delay: 0.25 });
  // 息の音
  const breath = ctx.createBufferSource();
  breath.buffer = noiseBuffer(ctx);
  breath.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = clamp(freq * 3, 800, 6000);
  bp.Q.value = 1.5;
  const bg = ctx.createGain();
  bg.gain.value = 0.18;
  breath.connect(bp);
  bp.connect(bg);
  bg.connect(amp);
  breath.start(t);
  breath.stop(end);
}

function synth(ctx, dest, { freq, t, dur, vel }) {
  const { node: out, end } = releaseStage(ctx, dest, t, dur, 0.1);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 4;
  lp.frequency.setValueAtTime(Math.min(freq * 8, 14000), t);
  lp.frequency.exponentialRampToValueAtTime(Math.min(freq * 3.5, 9000), t + 0.4);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(0.22 * vel, t + 0.01);
  amp.gain.linearRampToValueAtTime(0.16 * vel, t + 0.15);
  lp.connect(amp);
  amp.connect(out);
  const a = osc(ctx, 'square', freq, t, end);
  const b = osc(ctx, 'sawtooth', freq, t, end);
  b.detune.value = 7;
  for (const o of [a, b]) {
    const g = ctx.createGain();
    g.gain.value = 0.5;
    o.connect(g);
    g.connect(lp);
  }
}

function bass(ctx, dest, { freq, t, dur, vel }) {
  const { node: out, end } = releaseStage(ctx, dest, t, dur, 0.1);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 1;
  lp.frequency.setValueAtTime(clamp(freq * 9, 300, 2500), t);
  lp.frequency.exponentialRampToValueAtTime(clamp(freq * 2.5, 250, 900), t + 0.3);
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(0.5 * vel, t + 0.008);
  amp.gain.linearRampToValueAtTime(0.3 * vel, t + 0.25);
  lp.connect(amp);
  amp.connect(out);
  for (const type of ['sawtooth', 'sine']) {
    const o = osc(ctx, type, freq, t, end);
    o.connect(lp);
  }
}

function musicbox(ctx, dest, { freq, t, dur, vel }) {
  const hold = Math.max(dur, 0.9); // オルゴールの櫛歯は止められないので、短い音でも余韻を残す
  const { node: out, end } = releaseStage(ctx, dest, t, hold, 0.3);
  for (const [ratio, amp, tau] of [[1, 1, 0.9], [2, 0.3, 0.5], [4.02, 0.25, 0.25], [6.3, 0.1, 0.15]]) {
    const f = freq * ratio;
    if (f > 14000) break;
    const o = osc(ctx, 'sine', f, t, end);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.3 * vel * amp, t + 0.002);
    g.gain.setTargetAtTime(0, t + 0.002, tau);
    o.connect(g);
    g.connect(out);
  }
}

/** center: その楽器が心地よく鳴る音域の中心 (MIDI)。program: General MIDI の音色番号。 */
export const INSTRUMENTS = {
  piano: { label: 'ピアノ', icon: '🎹', program: 0, center: 60, play: piano },
  guitar: { label: 'ギター', icon: '🎸', program: 24, center: 55, play: guitar },
  violin: { label: 'バイオリン', icon: '🎻', program: 40, center: 72, play: violin },
  flute: { label: 'フルート', icon: '🪈', program: 73, center: 79, play: flute },
  synth: { label: 'シンセ', icon: '🎛️', program: 80, center: 67, play: synth },
  bass: { label: 'ベース', icon: '🔊', program: 33, center: 40, play: bass },
  musicbox: { label: 'オルゴール', icon: '🎼', program: 10, center: 84, play: musicbox },
};

// ------------------------------------------------------------------ 共通の出力段・再生・書き出し

function impulse(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
  }
  return b;
}

/** リバーブ + コンプレッサー。楽器の出力はすべて master.input につなぐ。 */
export function createMaster(ctx) {
  const input = ctx.createGain();
  input.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  comp.attack.value = 0.005;
  comp.release.value = 0.2;
  const conv = ctx.createConvolver();
  conv.buffer = impulse(ctx, 1.4);
  const wet = ctx.createGain();
  wet.gain.value = 0.18;
  input.connect(comp);
  input.connect(conv);
  conv.connect(wet);
  wet.connect(comp);
  comp.connect(ctx.destination);
  return { input };
}

/** 音符をまとめてスケジュールする。戻り値は最後の音の終了時刻 (startAt からの秒)。 */
export function scheduleNotes(ctx, dest, notes, instrumentId, { startAt, transpose = 0 }) {
  const inst = INSTRUMENTS[instrumentId];
  let last = 0;
  for (const n of notes) {
    const midi = clamp(n.midi + transpose, 0, 127);
    inst.play(ctx, dest, {
      freq: midiToFreq(midi),
      t: startAt + n.start,
      dur: Math.max(0.05, n.end - n.start),
      vel: clamp((n.velocity ?? 90) / 127, 0.2, 1),
    });
    last = Math.max(last, n.end);
  }
  return last;
}

/** OfflineAudioContext でステレオ AudioBuffer にレンダリングする (WAV 書き出し用)。 */
export async function renderToBuffer(notes, instrumentId, { sampleRate = 44100, transpose = 0 } = {}) {
  const last = notes.reduce((m, n) => Math.max(m, n.end), 0);
  const length = Math.ceil((last + 3) * sampleRate);
  const ctx = new OfflineAudioContext(2, length, sampleRate);
  const master = createMaster(ctx);
  scheduleNotes(ctx, master.input, notes, instrumentId, { startAt: 0.05, transpose });
  return ctx.startRendering();
}
