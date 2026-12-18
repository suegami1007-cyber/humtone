// ピッチ列 → 音符 → スケール補正 → クオンタイズ。DOM にも Web Audio にも依存しない純粋関数群。

export const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);

const KANA = ['ド', 'ド♯', 'レ', 'レ♯', 'ミ', 'ファ', 'ファ♯', 'ソ', 'ソ♯', 'ラ', 'ラ♯', 'シ'];
export const KEY_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

/** 例: 60 → "ド C4" */
export function noteLabel(m) {
  const n = Math.round(m);
  const pc = ((n % 12) + 12) % 12;
  return `${KANA[pc]} ${KEY_NAMES[pc]}${Math.floor(n / 12) - 1}`;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function median(arr) {
  if (!arr.length) return NaN;
  const a = Float64Array.from(arr).sort();
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const a = Float64Array.from(arr).sort();
  return a[Math.min(a.length - 1, Math.floor(a.length * p))];
}

/** 周囲の大多数からちょうどオクターブずれているフレームだけを1オクターブ戻す (倍音/半周期の誤検出対策)。 */
function fixOctaveJumps(track, radius = 7) {
  const out = track.slice();
  for (let i = 0; i < track.length; i++) {
    if (Number.isNaN(track[i])) continue;
    const nb = [];
    for (let j = Math.max(0, i - radius); j <= Math.min(track.length - 1, i + radius); j++) {
      if (j !== i && !Number.isNaN(track[j])) nb.push(track[j]);
    }
    if (nb.length < 4) continue;
    const d = track[i] - median(nb);
    const k = Math.round(d / 12);
    if (k !== 0 && Math.abs(d - 12 * k) < 1.2) out[i] = track[i] - 12 * k;
  }
  return out;
}

/** 有声フレームだけを対象にしたメディアンフィルタ (ビブラートや単発の外れ値を均す)。 */
function medianSmooth(track, radius) {
  return track.map((v, i) => {
    if (Number.isNaN(v)) return v;
    const w = [];
    for (let j = Math.max(0, i - radius); j <= Math.min(track.length - 1, i + radius); j++) {
      if (!Number.isNaN(track[j])) w.push(track[j]);
    }
    return median(w);
  });
}

/**
 * 音量 (rms) の谷で音符を分割する。同じ高さの音を「ん・ん・ん」と繰り返したときのように、
 * 音程は変わらないが音量が大きくへこむ箇所を、次の音の出だしとみなす。
 * @returns [開始フレーム, 終了フレーム][]  (谷のフレーム自体はどちらにも含めない)
 */
function splitAtDips(frames, s, e, minFrames, depth = 0.5) {
  const rms = (k) => frames[k].rms;
  const cuts = [];
  let segStart = s;
  for (let v = s + 1; v < e; v++) {
    if (!(rms(v) <= rms(v - 1) && rms(v) < rms(v + 1))) continue; // 極小値だけ見る
    let lp = 0;
    for (let k = segStart; k <= v; k++) lp = Math.max(lp, rms(k));
    let rp = 0;
    for (let k = v; k <= e; k++) rp = Math.max(rp, rms(k));
    if (rms(v) < depth * Math.min(lp, rp) && v - segStart >= minFrames && e - v >= minFrames) {
      cuts.push(v);
      segStart = v;
    }
  }
  const ranges = [];
  let a = s;
  for (const v of cuts) {
    ranges.push([a, v - 1]);
    a = v + 1;
  }
  ranges.push([a, e]);
  return ranges;
}

/**
 * ピッチ列を音符に切り分ける。
 * - 音程が閾値以上ずれた状態が一定時間続いたら次の音符
 * - 無声区間が一定時間以上続いたら音符の終わり
 * - 音程が同じでも、音量が大きくへこんだら次の音符
 * @returns {{start:number,end:number,pitch:number,midi:number,velocity:number}[]}
 */
export function segmentNotes(frames, o = {}) {
  const { minNoteSec = 0.09, maxGapSec = 0.07, switchSemitones = 0.75, switchSec = 0.04 } = o;
  if (frames.length < 3) return [];
  const hop = frames[1].t - frames[0].t;
  const switchFrames = Math.max(2, Math.round(switchSec / hop));
  const maxGapFrames = Math.max(1, Math.round(maxGapSec / hop));

  let track = frames.map((f) => (f.freq > 0 ? freqToMidi(f.freq) : NaN));
  track = medianSmooth(fixOctaveJumps(track), 2);
  const rmsRef = percentile(frames.filter((f) => f.freq > 0).map((f) => f.rms), 0.95) || 1;

  const notes = [];
  let cur = null;
  let pending = [];
  let gap = 0;

  const minSplitFrames = Math.max(2, Math.round(0.06 / hop));

  const emit = (a, b) => {
    const ps = [];
    let rms = 0;
    for (let k = a; k <= b; k++) {
      if (Number.isNaN(track[k])) continue;
      ps.push(track[k]);
      rms += frames[k].rms;
    }
    if (!ps.length) return;
    const t0 = frames[a].t - hop / 2;
    const t1 = frames[b].t + hop / 2;
    if (t1 - t0 < minNoteSec) return;
    const pitch = median(ps);
    notes.push({
      start: Math.max(0, t0),
      end: t1,
      pitch,
      midi: Math.round(pitch),
      velocity: Math.round(50 + 70 * clamp(rms / ps.length / rmsRef, 0, 1)),
    });
  };

  const finish = () => {
    if (!cur) return;
    for (const [a, b] of splitAtDips(frames, cur.s, cur.e, minSplitFrames)) emit(a, b);
    cur = null;
    pending = [];
  };

  for (let i = 0; i < track.length; i++) {
    const m = track[i];
    if (Number.isNaN(m)) {
      gap++;
      pending = [];
      if (cur && gap > maxGapFrames) finish();
      continue;
    }
    gap = 0;
    if (!cur) {
      cur = { s: i, e: i, pitches: [m] };
      continue;
    }
    if (Math.abs(m - median(cur.pitches)) <= switchSemitones) {
      cur.pitches.push(m);
      cur.e = i;
      pending = [];
      continue;
    }
    pending.push({ i, m });
    if (pending.length >= switchFrames) {
      const ms = pending.map((p) => p.m);
      if (Math.max(...ms) - Math.min(...ms) <= 1.0) {
        const run = pending;
        finish();
        cur = { s: run[0].i, e: i, pitches: run.map((p) => p.m) };
        pending = [];
      } else {
        pending.shift(); // まだ音程が動いている途中 (しゃくり/グリッサンド)
      }
    }
  }
  finish();
  return notes;
}

// ---------------------------------------------------------------- スケール

export const SCALES = {
  chromatic: { label: '補正なし (半音すべて)', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  major: { label: 'メジャー (長調)', steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { label: 'マイナー (短調)', steps: [0, 2, 3, 5, 7, 8, 10] },
  pentatonicMajor: { label: 'ペンタトニック (ヨナ抜き)', steps: [0, 2, 4, 7, 9] },
  pentatonicMinor: { label: 'マイナーペンタトニック', steps: [0, 3, 5, 7, 10] },
  blues: { label: 'ブルース', steps: [0, 3, 5, 6, 7, 10] },
  miyako: { label: '都節 (和風)', steps: [0, 1, 5, 7, 8] },
};

/** 鳴らされた時間で重み付けして、いちばん当てはまるキー(主音)を選ぶ。 */
export function detectKey(notes, scaleName) {
  const steps = SCALES[scaleName].steps;
  const w = new Array(12).fill(0);
  for (const n of notes) {
    w[(((Math.round(n.pitch) % 12) + 12) % 12)] += Math.max(0.05, n.end - n.start);
  }
  let best = 0;
  let bestScore = -1;
  for (let r = 0; r < 12; r++) {
    let s = w[r] * 0.02; // 同点なら主音がよく鳴っているキーを優先
    for (const st of steps) s += w[(r + st) % 12];
    if (s > bestScore) {
      bestScore = s;
      best = r;
    }
  }
  return best;
}

/** 全体が一貫して高め/低めに歌われているときのずれ (半音単位, -0.5〜0.5) を円環平均で推定。 */
export function estimateTuningOffset(notes) {
  let c = 0;
  let s = 0;
  for (const n of notes) {
    const w = Math.max(0.05, n.end - n.start);
    const a = 2 * Math.PI * (n.pitch - Math.round(n.pitch));
    c += w * Math.cos(a);
    s += w * Math.sin(a);
  }
  return Math.atan2(s, c) / (2 * Math.PI);
}

/** 各音を、スケール内でいちばん近い音に吸着させる (midi を更新)。 */
export function snapToScale(notes, root, scaleName) {
  const steps = SCALES[scaleName].steps;
  const inScale = (m) => steps.includes((((m - root) % 12) + 12) % 12);
  return notes.map((n) => {
    const c = Math.round(n.pitch);
    let best = c;
    let bd = Infinity;
    for (let m = c - 2; m <= c + 2; m++) {
      if (!inScale(m)) continue;
      const d = Math.abs(m - n.pitch);
      if (d < bd) {
        bd = d;
        best = m;
      }
    }
    return { ...n, midi: best };
  });
}

// ---------------------------------------------------------------- リズム

/** 音の出だしの揃い具合から BPM を推定する。確信が持てなければ null。 */
export function estimateTempo(notes, { minBpm = 70, maxBpm = 160, prior = 110 } = {}) {
  const onsets = notes.map((n) => n.start);
  if (onsets.length < 3) return null;
  let best = null;
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.5) {
    const grid = 60 / bpm / 2; // 8分音符グリッド
    let c = 0;
    let s = 0;
    for (const t of onsets) {
      const a = (2 * Math.PI * t) / grid;
      c += Math.cos(a);
      s += Math.sin(a);
    }
    const r = Math.hypot(c, s) / onsets.length;
    const w = Math.exp(-0.5 * Math.pow(Math.log(bpm / prior) / 0.4, 2));
    const score = r * (0.6 + 0.4 * w);
    if (!best || score > best.score) best = { bpm, score };
  }
  return Math.round(best.bpm);
}

/**
 * 拍に揃える。division は 1拍の分割数 (1=4分, 2=8分, 4=16分)。strength 0〜1 で効き具合を調整。
 * 出力は単音 (モノフォニック) で、重ならないように整える。
 */
export function quantizeNotes(notes, { bpm, division = 2, strength = 1, origin = 0 }) {
  const grid = 60 / bpm / division;
  const minDur = 0.04;
  const out = notes.map((n) => ({ ...n })).sort((a, b) => a.start - b.start);
  for (const n of out) {
    const dur = n.end - n.start;
    const qs = origin + Math.round((n.start - origin) / grid) * grid;
    const qd = Math.max(grid, Math.round(dur / grid) * grid);
    n.start += (qs - n.start) * strength;
    n.end = n.start + dur + (qd - dur) * strength;
    if (n.start < 0) {
      n.end -= n.start;
      n.start = 0;
    }
  }
  for (let i = 0; i < out.length - 1; i++) {
    const a = out[i];
    const b = out[i + 1];
    if (b.start < a.start + minDur) {
      b.start = a.start + minDur;
      b.end = Math.max(b.end, b.start + minDur);
    }
    a.end = Math.max(a.start + minDur, Math.min(a.end, b.start));
  }
  return out;
}

/** 最初の音の前にある「小節まるごとの空白」(カウントインなど) を詰める。グリッドの位相は保つ。 */
export function trimLeadingSilence(notes, origin, bpm, beatsPerBar = 4) {
  if (!notes.length) return { notes, origin };
  const bar = (beatsPerBar * 60) / bpm;
  const first = Math.min(...notes.map((n) => n.start));
  const k = Math.floor((first - origin) / bar + 1e-6);
  if (k <= 0) return { notes, origin };
  const shift = k * bar;
  return {
    notes: notes.map((n) => ({ ...n, start: n.start - shift, end: n.end - shift })),
    origin: origin - shift,
  };
}

// ---------------------------------------------------------------- 仕上げ

/** 音域の中央値が楽器の得意な音域 (center) に近づくよう、オクターブ単位の移調量(半音)を返す。 */
export function autoOctaveShift(notes, center) {
  if (!notes.length) return 0;
  const med = median(notes.map((n) => n.midi));
  return Math.round((center - med) / 12) * 12;
}

/**
 * 生の音符 → 仕上がりの音符。
 * settings: { scale, root('auto'|0-11), tuning, bpm, division, strength(0-1), gridOrigin(number|null) }
 * gridOrigin が null のときは最初の音を 0 秒・拍の頭として扱う。
 */
export function buildNotes(raw, s) {
  if (!raw.length) return { notes: [], key: null, origin: 0 };
  let notes = raw.map((n) => ({ ...n }));
  if (s.tuning) {
    const off = estimateTuningOffset(notes);
    notes = notes.map((n) => ({ ...n, pitch: n.pitch - off }));
  }
  const scale = s.scale in SCALES ? s.scale : 'chromatic';
  let key = 0;
  if (scale !== 'chromatic') key = s.root === 'auto' ? detectKey(notes, scale) : Number(s.root);
  notes = snapToScale(notes, key, scale);

  let origin = s.gridOrigin;
  if (origin == null) {
    const first = Math.min(...notes.map((n) => n.start));
    notes = notes.map((n) => ({ ...n, start: n.start - first, end: n.end - first }));
    origin = 0;
  }
  if (s.strength > 0) {
    notes = quantizeNotes(notes, { bpm: s.bpm, division: s.division, strength: s.strength, origin });
  }
  const trimmed = trimLeadingSilence(notes, origin, s.bpm);
  return { notes: trimmed.notes, key: scale === 'chromatic' ? null : key, origin: trimmed.origin };
}
