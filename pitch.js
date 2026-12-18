// YIN アルゴリズムによるピッチ検出 (de Cheveigné & Kawahara, 2002)。
// ブラウザでも Node でも動く純粋な JS。依存ライブラリなし。

export const PITCH_DEFAULTS = {
  minFreq: 70, // 検出する最低周波数 (Hz)
  maxFreq: 1000, // 検出する最高周波数 (Hz)
  threshold: 0.18, // YIN の閾値。小さいほど厳しい (有声/無声の判定)
  hopSec: 0.01, // フレーム間隔
  windowSec: 0.04, // 解析窓
  targetRate: 16000, // 計算量を減らすためこの付近までダウンサンプル
  silenceRatio: 0.08, // 全体の大きい音 (95%点) に対する無音ゲートの割合
  minRms: 0.004, // 絶対的な無音ゲート
};

/** 単純平均でダウンサンプルする (鼻歌の基本周波数帯なら十分)。 */
export function downsample(samples, sampleRate, targetRate = 16000) {
  const factor = Math.max(1, Math.round(sampleRate / targetRate));
  if (factor === 1) return { data: samples, rate: sampleRate };
  const n = Math.floor(samples.length / factor);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const base = i * factor;
    for (let k = 0; k < factor; k++) s += samples[base + k];
    out[i] = s / factor;
  }
  return { data: out, rate: sampleRate / factor };
}

function setup(rate, o) {
  const W = Math.round(o.windowSec * rate);
  const tauMin = Math.max(2, Math.floor(rate / o.maxFreq));
  const tauMax = Math.ceil(rate / o.minFreq);
  return { W, tauMin, tauMax, need: W + tauMax + 2 };
}

function frameRms(x, off, W) {
  let s = 0;
  let s2 = 0;
  for (let j = 0; j < W; j++) {
    const v = x[off + j];
    s += v;
    s2 += v * v;
  }
  const mean = s / W;
  return Math.sqrt(Math.max(0, s2 / W - mean * mean));
}

/**
 * 1フレーム分の YIN。x[off .. off+W+tauMax+1] を読む。
 * 見つからなければ freq = 0 (無声)。
 */
function yin(x, off, rate, p, threshold, buf) {
  const { W, tauMin, tauMax } = p;
  let running = 0;
  let best = -1;
  buf[0] = 1;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    let d = 0;
    for (let j = 0; j < W; j++) {
      const diff = x[off + j] - x[off + j + tau];
      d += diff * diff;
    }
    running += d;
    buf[tau] = running === 0 ? 1 : (d * tau) / running; // 累積平均正規化差関数
    if (best < 0) {
      if (tau >= tauMin && tau <= tauMax && buf[tau] < threshold) best = tau;
    } else if (buf[tau] < buf[best]) {
      best = tau; // 谷の底まで下る
    } else {
      break;
    }
  }
  if (best < 0) return { freq: 0, clarity: 0 };
  let t = best;
  if (best > 1 && best < tauMax) {
    // 放物線補間でサンプル以下の精度に
    const a = buf[best - 1];
    const b = buf[best];
    const c = buf[best + 1];
    const denom = a - 2 * b + c;
    if (denom !== 0) t = best + (a - c) / (2 * denom);
  }
  return { freq: rate / t, clarity: 1 - buf[best] };
}

/**
 * 録音全体を解析して、10ms ごとのピッチ列を返す。
 * @returns {{t:number, freq:number, clarity:number, rms:number}[]}  freq=0 は無声/無音
 */
export function analyzePitch(samples, sampleRate, opts = {}) {
  const o = { ...PITCH_DEFAULTS, ...opts };
  const { data, rate } = downsample(samples, sampleRate, o.targetRate);
  const p = setup(rate, o);
  const hop = Math.max(1, Math.round(o.hopSec * rate));
  const offsets = [];
  for (let off = 0; off + p.need <= data.length; off += hop) offsets.push(off);
  if (!offsets.length) return [];

  const rmsList = offsets.map((off) => frameRms(data, off, p.W));
  const sorted = Float32Array.from(rmsList).sort();
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const gate = Math.max(o.minRms, o.silenceRatio * p95);

  const buf = new Float32Array(p.tauMax + 3);
  return offsets.map((off, i) => {
    const t = (off + p.W / 2) / rate;
    const rms = rmsList[i];
    if (rms < gate) return { t, freq: 0, clarity: 0, rms };
    const r = yin(data, off, rate, p, o.threshold, buf);
    if (r.freq < o.minFreq || r.freq > o.maxFreq) return { t, freq: 0, clarity: 0, rms };
    return { t, freq: r.freq, clarity: r.clarity, rms };
  });
}

/** リアルタイム表示用: バッファの末尾だけを解析して現在の音程を返す。 */
export function detectPitchLatest(samples, sampleRate, opts = {}) {
  const o = { ...PITCH_DEFAULTS, ...opts };
  const { data, rate } = downsample(samples, sampleRate, o.targetRate);
  const p = setup(rate, o);
  if (data.length < p.need) return { freq: 0, clarity: 0, rms: 0 };
  const off = data.length - p.need;
  const rms = frameRms(data, off, p.W);
  if (rms < o.minRms) return { freq: 0, clarity: 0, rms };
  const r = yin(data, off, rate, p, o.threshold, new Float32Array(p.tauMax + 3));
  if (r.freq < o.minFreq || r.freq > o.maxFreq) return { freq: 0, clarity: 0, rms };
  return { ...r, rms };
}
