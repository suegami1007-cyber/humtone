// HumTone のブラウザ側の制御。録音 → 解析 → ロール表示と編集 → 再生/書き出し。
import { analyzePitch, detectPitchLatest } from './pitch.js';
import {
  segmentNotes, buildNotes, estimateTempo, autoOctaveShift,
  SCALES, KEY_NAMES, noteLabel, freqToMidi,
} from './notes.js';
import { INSTRUMENTS, createMaster, scheduleNotes, renderToBuffer } from './instruments.js';
import { notesToMidi } from './midi.js';
import { encodeWav } from './wav.js';
import { synthHum, twinkle } from './demo.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const MAX_REC_SEC = 60;
const METRO_OFFSET = 0.1; // 録音開始から最初のクリックまでの秒数
const PPS = 140; // ロールの横方向: 1秒あたりのピクセル
const ROW = 16; // ロールの縦方向: 半音1つの高さ
const KEYW = 52; // 左の鍵盤の幅
const COLOR = {
  paper: '#f1dd9e', paperDark: '#e8d083', sea: '#0d2b33', coral: '#ff4d6d',
  keyWhite: '#e1ebe7', keyBlack: '#2f5964',
};
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);
const isBlack = (m) => BLACK_KEYS.has(((m % 12) + 12) % 12);

const state = {
  ac: null,
  instrument: 'piano',
  samples: null,
  sampleRate: 44100,
  raw: [],
  notes: [],
  origin: 0,
  key: null,
  bpm: 100,
  gridOrigin: null,
  selected: -1,
  rec: null,
  player: null,
  view: { lo: 55, hi: 79, w: 600, h: 400 },
  dpr: 1,
  busy: false,
  workletReady: false,
  preview: null,
};

// ------------------------------------------------------------------ 共通部品

function setStatus(text, kind = 'info') {
  const el = $('status');
  el.textContent = text;
  el.dataset.kind = kind;
}

function ensureAC() {
  if (!state.ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    state.ac = new AC();
  }
  if (state.ac.state === 'suspended') state.ac.resume();
  return state.ac;
}

function currentTranspose() {
  const inst = INSTRUMENTS[state.instrument];
  const oct = $('octave').checked ? autoOctaveShift(state.notes, inst.center) : 0;
  return oct + (Number($('transpose').value) || 0);
}

function readSettings() {
  return {
    scale: $('scale').value,
    root: $('root').value === 'auto' ? 'auto' : Number($('root').value),
    tuning: $('tuning').checked,
    bpm: clamp(Number($('bpm').value) || 100, 40, 220),
    division: Number($('division').value),
    strength: Number($('strength').value) / 100,
    gridOrigin: state.gridOrigin,
  };
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ------------------------------------------------------------------ 画面の初期化

function buildControls() {
  const box = $('insts');
  for (const [id, inst] of Object.entries(INSTRUMENTS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'inst';
    b.dataset.id = id;
    b.setAttribute('role', 'radio');
    const icon = document.createElement('span');
    icon.className = 'inst-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = inst.icon;
    const label = document.createElement('span');
    label.textContent = inst.label;
    b.append(icon, label);
    box.append(b);
  }
  box.addEventListener('click', (e) => {
    const b = e.target.closest('.inst');
    if (b) pickInstrument(b.dataset.id, true);
  });
  box.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const ids = Object.keys(INSTRUMENTS);
    const next = ids[(ids.indexOf(state.instrument) + keys[e.key] + ids.length) % ids.length];
    pickInstrument(next, true);
    box.querySelector(`[data-id="${next}"]`).focus();
  });
  pickInstrument('piano', false);

  const scale = $('scale');
  for (const [id, s] of Object.entries(SCALES)) scale.add(new Option(s.label, id));
  scale.value = 'major';
  const root = $('root');
  root.add(new Option('自動', 'auto'));
  KEY_NAMES.forEach((k, i) => root.add(new Option(k, String(i))));
}

function pickInstrument(id, audition) {
  state.instrument = id;
  for (const b of $('insts').children) {
    const on = b.dataset.id === id;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  updateInfo();
  if (audition) previewNote(state.notes[0]?.midi ?? 60);
}

// ------------------------------------------------------------------ 録音

function micError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    setStatus('マイクの使用が許可されていません。アドレスバー付近のマイクの設定で許可してから、もう一度押してください。', 'error');
  } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    setStatus('マイクが見つかりません。接続を確認するか、「音声ファイルを読み込む」を使ってください。', 'error');
  } else {
    console.error(err);
    setStatus('マイクを開始できませんでした。他のアプリがマイクを使っていないか確認してください。', 'error');
  }
}

function click(ac, t, accent) {
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.frequency.value = accent ? 1500 : 1000;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.3, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  o.connect(g);
  g.connect(ac.destination);
  o.start(t);
  o.stop(t + 0.06);
}

function startMetronome(ac, bpm, firstAt) {
  const beat = 60 / bpm;
  let next = firstAt;
  let k = 0;
  const tick = () => {
    while (next < ac.currentTime + 0.3) {
      click(ac, next, k % 4 === 0);
      next += beat;
      k++;
    }
  };
  tick();
  return setInterval(tick, 40);
}

async function startRecording() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    setStatus('マイクを使うには、https または localhost でページを開く必要があります。「音声ファイルを読み込む」なら、そのままでも使えます。', 'error');
    return;
  }
  stopPlayback();
  const ac = ensureAC();
  $('rec').disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
  } catch (err) {
    $('rec').disabled = false;
    micError(err);
    return;
  }

  const rec = {
    stream, chunks: [], length: 0, tail: new Float32Array(8192), lastDetect: 0,
    metro: null, node: null, src: null, sink: null, metronome: $('metronome').checked,
  };
  try {
    await ac.resume();
    const src = ac.createMediaStreamSource(stream);
    const sink = ac.createGain();
    sink.gain.value = 0; // 出力につないでおかないと処理が止まるブラウザがある。無音でつなぐ。
    sink.connect(ac.destination);
    const onChunk = (buf) => handleChunk(rec, buf);
    let node;
    try {
      if (!state.workletReady) {
        await ac.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
        state.workletReady = true;
      }
      node = new AudioWorkletNode(ac, 'recorder-processor');
      node.port.onmessage = (e) => onChunk(e.data);
    } catch (err) {
      console.warn('AudioWorklet が使えないので ScriptProcessor に切り替えます', err);
      node = ac.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e) => onChunk(e.inputBuffer.getChannelData(0).slice());
    }
    src.connect(node);
    node.connect(sink);
    Object.assign(rec, { src, node, sink });
    if (rec.metronome) {
      const bpm = readSettings().bpm;
      rec.metro = startMetronome(ac, bpm, ac.currentTime + METRO_OFFSET);
    }
  } catch (err) {
    console.error(err);
    stream.getTracks().forEach((t) => t.stop());
    $('rec').disabled = false;
    setStatus('録音を開始できませんでした。ページを読み込み直してもう一度試してください。', 'error');
    return;
  }

  state.rec = rec;
  const btn = $('rec');
  btn.disabled = false;
  btn.classList.add('is-on');
  btn.setAttribute('aria-pressed', 'true');
  $('rec-label').textContent = '止める';
  $('live-sub').textContent = '録音中 0:00';
  setStatus(rec.metronome ? 'クリックが4回鳴ってから、ハミングを始めましょう。' : 'ハミングしてください。終わったら「止める」を押します。');
}

function handleChunk(rec, buf) {
  if (state.rec !== rec) return;
  rec.chunks.push(buf);
  rec.length += buf.length;
  const n = Math.min(buf.length, rec.tail.length);
  rec.tail.copyWithin(0, n);
  rec.tail.set(buf.subarray(buf.length - n), rec.tail.length - n);

  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  const level = Math.sqrt(s / buf.length);
  $('meter').style.transform = `scaleX(${clamp(level * 7, 0, 1)})`;

  const now = performance.now();
  if (now - rec.lastDetect > 80) {
    rec.lastDetect = now;
    const r = detectPitchLatest(rec.tail, state.ac.sampleRate, { minRms: 0.008 });
    $('live-note').textContent = r.freq > 0 ? noteLabel(freqToMidi(r.freq)) : ' ';
    const sec = Math.floor(rec.length / state.ac.sampleRate);
    $('live-sub').textContent = `録音中 ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }
  if (rec.length >= MAX_REC_SEC * state.ac.sampleRate) stopRecording();
}

async function stopRecording() {
  const rec = state.rec;
  if (!rec) return;
  state.rec = null;
  if (rec.metro) clearInterval(rec.metro);
  if (rec.node.port) rec.node.port.onmessage = null;
  else rec.node.onaudioprocess = null;
  rec.node.disconnect();
  rec.src.disconnect();
  rec.sink.disconnect();
  rec.stream.getTracks().forEach((t) => t.stop());

  const samples = new Float32Array(rec.length);
  let off = 0;
  for (const c of rec.chunks) {
    samples.set(c, off);
    off += c.length;
  }
  const btn = $('rec');
  btn.classList.remove('is-on');
  btn.setAttribute('aria-pressed', 'false');
  $('rec-label').textContent = '録音する';
  $('live-note').textContent = ' ';
  $('live-sub').textContent = `最長${MAX_REC_SEC}秒まで録音できます`;
  $('meter').style.transform = 'scaleX(0)';
  await processRecording(samples, state.ac.sampleRate, { metronome: rec.metronome });
}

// ------------------------------------------------------------------ 解析

async function processRecording(samples, sampleRate, { metronome = false } = {}) {
  state.samples = samples;
  state.sampleRate = sampleRate;
  $('rec').disabled = true;
  setStatus('音程を解析しています…');
  await new Promise((r) => setTimeout(r, 30)); // 画面を更新させてから重い処理に入る
  let raw;
  try {
    raw = segmentNotes(analyzePitch(samples, sampleRate));
  } catch (err) {
    console.error(err);
    $('rec').disabled = false;
    setStatus('解析中にエラーが起きました。別の録音で試してください。', 'error');
    return;
  }
  $('rec').disabled = false;
  state.raw = raw;
  if (!raw.length) {
    state.notes = [];
    state.selected = -1;
    layout();
    updateInfo();
    updateButtons();
    setStatus('音が見つかりませんでした。マイクに近づいて、「んー」と少し長めに歌ってみてください。', 'error');
    return;
  }
  if (metronome) {
    state.gridOrigin = METRO_OFFSET;
  } else {
    state.gridOrigin = null;
    const bpm = estimateTempo(raw);
    if (bpm) $('bpm').value = String(bpm);
  }
  rebuild();
  $('scroll').scrollLeft = 0;
  setStatus(`${state.notes.length}個の音を見つけました。「再生」で聴いて、気になる音は直せます。`);
}

function rebuild() {
  const s = readSettings();
  $('root').disabled = s.scale === 'chromatic';
  state.bpm = s.bpm;
  if (state.raw.length) {
    const r = buildNotes(state.raw, s);
    state.notes = r.notes;
    state.origin = r.origin;
    state.key = r.key;
  } else {
    state.notes = [];
    state.key = null;
  }
  state.selected = -1;
  layout();
  updateInfo();
  updateButtons();
}

function updateInfo() {
  const el = $('info');
  if (!state.notes.length) {
    el.textContent = '録音すると、ここに演奏の楽譜 (ロール) が現れます。';
    return;
  }
  const parts = [`${state.notes.length}個の音`, `テンポ ${state.bpm}`];
  if (state.key != null) parts.push(`キー ${KEY_NAMES[state.key]}`);
  const t = currentTranspose();
  if (t !== 0) {
    parts.push(`${INSTRUMENTS[state.instrument].label}の高さに ${t > 0 ? '+' : ''}${t} 半音移して再生`);
  }
  el.textContent = parts.join('、');
}

function updateButtons() {
  const has = state.notes.length > 0;
  const sel = state.selected >= 0;
  const playing = !!state.player;
  $('play').disabled = !has || (playing && state.player.kind !== 'notes');
  $('play-orig').disabled = !state.samples || (playing && state.player.kind !== 'orig');
  $('dl-wav').disabled = !has || state.busy;
  $('dl-mid').disabled = !has;
  $('note-add').disabled = !has;
  for (const id of ['note-up', 'note-down', 'note-del']) $(id).disabled = !sel;
}

// ------------------------------------------------------------------ ロールの描画

function layout() {
  const notes = state.notes;
  let lo = 55;
  let hi = 79;
  let dur = 6;
  if (notes.length) {
    lo = Math.min(...notes.map((n) => n.midi)) - 4;
    hi = Math.max(...notes.map((n) => n.midi)) + 4;
    dur = Math.max(...notes.map((n) => n.end));
  }
  if (hi - lo < 16) {
    const c = (hi + lo) / 2;
    lo = Math.floor(c - 8);
    hi = Math.ceil(c + 8);
  }
  lo = Math.max(0, lo);
  hi = Math.min(127, hi);
  const wrapW = $('scroll').clientWidth || 600;
  const w = Math.max(wrapW, Math.ceil((dur + 1.5) * PPS));
  const h = (hi - lo + 1) * ROW;
  state.dpr = Math.min(window.devicePixelRatio || 1, 2, 16000 / w);
  state.view = { lo, hi, w, h };
  for (const [cv, cw] of [[$('roll'), w], [$('keys'), KEYW]]) {
    cv.width = Math.round(cw * state.dpr);
    cv.height = Math.round(h * state.dpr);
    cv.style.width = `${cw}px`;
    cv.style.height = `${h}px`;
  }
  $('strip').classList.toggle('is-empty', !notes.length);
  draw();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function draw() {
  const { lo, hi, w, h } = state.view;
  const dpr = state.dpr;
  const ctx = $('roll').getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = COLOR.paper;
  ctx.fillRect(0, 0, w, h);

  for (let m = lo; m <= hi; m++) {
    const y = (hi - m) * ROW;
    if (isBlack(m)) {
      ctx.fillStyle = COLOR.paperDark;
      ctx.fillRect(0, y, w, ROW);
    }
    if (m % 12 === 0) {
      ctx.fillStyle = 'rgba(13,43,51,0.28)';
      ctx.fillRect(0, y + ROW - 1, w, 1);
    }
  }

  const beat = 60 / state.bpm;
  const off = ((state.origin % beat) + beat) % beat;
  for (let t = off; t * PPS < w; t += beat) {
    const idx = Math.round((t - state.origin) / beat);
    const bar = ((idx % 4) + 4) % 4 === 0;
    ctx.fillStyle = bar ? 'rgba(13,43,51,0.34)' : 'rgba(13,43,51,0.14)';
    ctx.fillRect(Math.round(t * PPS), 0, bar ? 2 : 1, h);
  }

  state.notes.forEach((n, i) => {
    const x = n.start * PPS;
    const nw = Math.max(8, (n.end - n.start) * PPS - 1);
    const y = (hi - n.midi) * ROW + 2;
    roundRect(ctx, x, y, nw, ROW - 4, 6);
    ctx.fillStyle = i === state.selected ? COLOR.coral : COLOR.sea;
    ctx.fill();
  });

  drawKeys();
}

function drawKeys() {
  const { lo, hi, h } = state.view;
  const dpr = state.dpr;
  const ctx = $('keys').getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, KEYW, h);
  ctx.font = '700 10px "Zen Kaku Gothic New", sans-serif';
  ctx.textBaseline = 'middle';
  for (let m = lo; m <= hi; m++) {
    const y = (hi - m) * ROW;
    ctx.fillStyle = isBlack(m) ? COLOR.keyBlack : COLOR.keyWhite;
    ctx.fillRect(0, y, isBlack(m) ? KEYW * 0.62 : KEYW, ROW - 1);
    if (m % 12 === 0) {
      ctx.fillStyle = COLOR.sea;
      ctx.fillText(`C${Math.floor(m / 12) - 1}`, 8, y + ROW / 2);
    }
  }
}

// ------------------------------------------------------------------ ロールの編集

const unit = () => 60 / state.bpm / readSettings().division;

function snapTime(t) {
  const u = unit();
  let s = state.origin + Math.round((t - state.origin) / u) * u;
  while (s < -1e-9) s += u;
  return Math.max(0, s);
}

function pointer(e) {
  const r = $('roll').getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

const midiAtY = (y) => state.view.hi - Math.floor(y / ROW);

function hitTest(x, y) {
  const m = midiAtY(y);
  for (let i = state.notes.length - 1; i >= 0; i--) {
    const n = state.notes[i];
    if (n.midi === m && x >= n.start * PPS - 2 && x <= n.end * PPS + 2) return i;
  }
  return -1;
}

function onResizeEdge(i, x) {
  const n = state.notes[i];
  return (n.end - n.start) * PPS > 24 && x > n.end * PPS - 8;
}

function sortKeepingSelection() {
  const sel = state.notes[state.selected];
  state.notes.sort((a, b) => a.start - b.start);
  state.selected = sel ? state.notes.indexOf(sel) : -1;
}

function afterEdit() {
  layout();
  updateInfo();
  updateButtons();
}

function selectNote(i) {
  state.selected = i;
  draw();
  updateButtons();
}

function previewNote(midi) {
  try {
    const ac = ensureAC();
    state.preview ||= createMaster(ac);
    scheduleNotes(ac, state.preview.input, [{ start: 0, end: 0.45, midi, velocity: 100 }], state.instrument, {
      startAt: ac.currentTime + 0.01,
      transpose: currentTranspose(),
    });
  } catch (err) {
    console.warn(err);
  }
}

let drag = null;

function setupRoll() {
  const cv = $('roll');
  cv.tabIndex = 0;
  cv.setAttribute('role', 'application');

  cv.addEventListener('pointerdown', (e) => {
    const { x, y } = pointer(e);
    const i = hitTest(x, y);
    if (i < 0) {
      if (state.selected >= 0) selectNote(-1);
      return;
    }
    const n = state.notes[i];
    drag = {
      note: n, x0: x, y0: y, orig: { start: n.start, end: n.end, midi: n.midi },
      mode: onResizeEdge(i, x) ? 'resize' : 'move', moved: false,
    };
    cv.setPointerCapture(e.pointerId);
    selectNote(i);
    previewNote(n.midi);
  });

  cv.addEventListener('pointermove', (e) => {
    const { x, y } = pointer(e);
    if (!drag) {
      const i = hitTest(x, y);
      cv.style.cursor = i < 0 ? 'default' : onResizeEdge(i, x) ? 'ew-resize' : 'grab';
      return;
    }
    const { note, orig } = drag;
    const dt = (x - drag.x0) / PPS;
    if (drag.mode === 'resize') {
      note.end = Math.max(note.start + unit(), snapTime(orig.end + dt));
    } else {
      const s = snapTime(orig.start + dt);
      note.start = s;
      note.end = s + (orig.end - orig.start);
      const midi = clamp(orig.midi - Math.round((y - drag.y0) / ROW), state.view.lo, state.view.hi);
      if (midi !== note.midi) {
        note.midi = midi;
        previewNote(midi);
      }
    }
    drag.moved = true;
    draw();
  });

  const end = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) {
      sortKeepingSelection();
      afterEdit();
    }
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);

  cv.addEventListener('dblclick', (e) => {
    const { x, y } = pointer(e);
    if (hitTest(x, y) >= 0 || !state.notes.length) return;
    addNote(snapTime(x / PPS), midiAtY(y));
  });

  cv.addEventListener('keydown', (e) => {
    if (state.selected < 0) return;
    const n = state.notes[state.selected];
    const u = unit();
    if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
    else if (e.key === 'ArrowUp') shiftPitch(1);
    else if (e.key === 'ArrowDown') shiftPitch(-1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const d = e.key === 'ArrowLeft' ? -u : u;
      if (n.start + d < 0) return e.preventDefault();
      n.start += d;
      n.end += d;
      sortKeepingSelection();
      afterEdit();
    } else return;
    e.preventDefault();
  });
}

function addNote(start, midi) {
  const note = { start, end: start + unit(), pitch: midi, midi: clamp(midi, 0, 127), velocity: 90 };
  state.notes.push(note);
  state.notes.sort((a, b) => a.start - b.start);
  state.selected = state.notes.indexOf(note);
  afterEdit();
  previewNote(note.midi);
}

function shiftPitch(d) {
  const n = state.notes[state.selected];
  if (!n) return;
  n.midi = clamp(n.midi + d, 0, 127);
  afterEdit();
  previewNote(n.midi);
}

function deleteSelected() {
  if (state.selected < 0) return;
  state.notes.splice(state.selected, 1);
  state.selected = -1;
  afterEdit();
}

// ------------------------------------------------------------------ 再生

function stopPlayback() {
  const p = state.player;
  if (!p) return;
  state.player = null;
  cancelAnimationFrame(p.raf);
  try {
    p.stop();
  } catch {
    /* すでに止まっている */
  }
  $('playhead').classList.remove('on');
  $('play').textContent = '再生';
  $('play-orig').textContent = '元の鼻歌を聴く';
  updateButtons();
}

function runPlayer(p) {
  state.player = p;
  $(p.kind === 'notes' ? 'play' : 'play-orig').textContent = '停止';
  if (p.kind === 'notes') {
    $('playhead').classList.add('on');
    $('scroll').scrollLeft = 0;
  }
  const scroller = $('scroll');
  const tick = () => {
    if (state.player !== p) return;
    const t = p.ac.currentTime - p.startAt;
    if (t > p.duration) return stopPlayback();
    if (p.kind === 'notes') {
      const x = Math.max(0, t) * PPS;
      $('playhead').style.transform = `translateX(${x}px)`;
      if (x > scroller.scrollLeft + scroller.clientWidth * 0.85) scroller.scrollLeft = x - scroller.clientWidth * 0.15;
    }
    p.raf = requestAnimationFrame(tick);
  };
  p.raf = requestAnimationFrame(tick);
  updateButtons();
}

function playNotes() {
  if (state.player) return stopPlayback();
  if (!state.notes.length) return;
  const ac = ensureAC();
  const master = createMaster(ac);
  const startAt = ac.currentTime + 0.1;
  const last = scheduleNotes(ac, master.input, state.notes, state.instrument, {
    startAt, transpose: currentTranspose(),
  });
  runPlayer({ kind: 'notes', ac, startAt, duration: last + 0.8, stop: () => master.input.disconnect() });
}

function playOriginal() {
  if (state.player) return stopPlayback();
  if (!state.samples) return;
  const ac = ensureAC();
  const buf = ac.createBuffer(1, state.samples.length, state.sampleRate);
  buf.copyToChannel(state.samples, 0);
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.connect(ac.destination);
  const startAt = ac.currentTime + 0.05;
  src.start(startAt);
  runPlayer({ kind: 'orig', ac, startAt, duration: buf.duration + 0.2, stop: () => src.stop() });
}

// ------------------------------------------------------------------ 書き出し

async function exportWav() {
  if (!state.notes.length) return;
  state.busy = true;
  updateButtons();
  setStatus('WAV を書き出しています…');
  try {
    const buf = await renderToBuffer(state.notes, state.instrument, { transpose: currentTranspose() });
    const wav = encodeWav([buf.getChannelData(0), buf.getChannelData(1)], buf.sampleRate);
    download(new Blob([wav], { type: 'audio/wav' }), `humtone-${state.instrument}.wav`);
    setStatus('WAV を保存しました。');
  } catch (err) {
    console.error(err);
    setStatus('WAV の書き出しに失敗しました。ブラウザを変えて試してください。', 'error');
  } finally {
    state.busy = false;
    updateButtons();
  }
}

function exportMidi() {
  if (!state.notes.length) return;
  const bytes = notesToMidi(state.notes, {
    bpm: state.bpm,
    program: INSTRUMENTS[state.instrument].program,
    transpose: currentTranspose(),
  });
  download(new Blob([bytes], { type: 'audio/midi' }), 'humtone.mid');
  setStatus('MIDI を保存しました。音楽ソフトに読み込んで、好きな音色に変えられます。');
}

// ------------------------------------------------------------------ 入力ソース

async function loadFile(file) {
  if (!file) return;
  stopPlayback();
  setStatus('音声ファイルを読み込んでいます…');
  try {
    const ac = ensureAC();
    const audio = await ac.decodeAudioData(await file.arrayBuffer());
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const d = audio.getChannelData(c);
      for (let i = 0; i < d.length; i++) mono[i] += d[i] / audio.numberOfChannels;
    }
    const max = MAX_REC_SEC * audio.sampleRate;
    await processRecording(mono.length > max ? mono.subarray(0, max) : mono, audio.sampleRate);
  } catch (err) {
    console.error(err);
    setStatus('このファイルは読み込めませんでした。mp3、wav、m4a などの音声ファイルを選んでください。', 'error');
  }
}

async function loadDemo() {
  stopPlayback();
  const sr = 44100;
  await processRecording(synthHum(twinkle(0.5, 55), sr), sr);
}

// ------------------------------------------------------------------ 起動

function init() {
  buildControls();
  setupRoll();

  $('rec').addEventListener('click', () => (state.rec ? stopRecording() : startRecording()));
  $('btn-demo').addEventListener('click', loadDemo);
  $('file').addEventListener('change', (e) => {
    loadFile(e.target.files[0]);
    e.target.value = '';
  });
  $('play').addEventListener('click', playNotes);
  $('play-orig').addEventListener('click', playOriginal);
  $('note-up').addEventListener('click', () => shiftPitch(1));
  $('note-down').addEventListener('click', () => shiftPitch(-1));
  $('note-del').addEventListener('click', deleteSelected);
  $('note-add').addEventListener('click', () => {
    const last = state.notes.reduce((m, n) => Math.max(m, n.end), 0);
    const pitch = state.notes[state.notes.length - 1]?.midi ?? 60;
    addNote(snapTime(last), pitch);
  });
  $('dl-wav').addEventListener('click', exportWav);
  $('dl-mid').addEventListener('click', exportMidi);

  for (const id of ['scale', 'root', 'tuning', 'division', 'bpm']) $(id).addEventListener('change', rebuild);
  $('strength').addEventListener('input', () => {
    $('strength-out').textContent = `${$('strength').value}%`;
    rebuild();
  });
  for (const id of ['octave', 'transpose']) $(id).addEventListener('change', updateInfo);

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 120);
  });

  layout();
  updateButtons();
}

init();
