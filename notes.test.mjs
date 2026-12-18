import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePitch } from '../src/pitch.js';
import {
  segmentNotes, buildNotes, detectKey, estimateTempo, estimateTuningOffset,
  quantizeNotes, snapToScale, trimLeadingSilence, autoOctaveShift, noteLabel, freqToMidi, midiToFreq,
} from '../src/notes.js';
import { synthHum, twinkle } from '../src/demo.js';

const SR = 44100;
const settings = { scale: 'major', root: 'auto', tuning: true, bpm: 120, division: 2, strength: 0.8, gridOrigin: null };

test('周波数と MIDI ノート番号の相互変換', () => {
  assert.equal(Math.round(freqToMidi(440)), 69);
  assert.ok(Math.abs(midiToFreq(60) - 261.6256) < 0.001);
  assert.equal(noteLabel(60), 'ド C4');
  assert.equal(noteLabel(69), 'ラ A4');
});

test('合成した鼻歌 (ビブラート・30セント低め) からきらきら星の音程を復元する', () => {
  const melody = twinkle(0.5, 60);
  const frames = analyzePitch(synthHum(melody, SR), SR);
  const raw = segmentNotes(frames);
  assert.equal(raw.length, melody.length, `notes: ${raw.map((n) => n.midi).join(',')}`);
  const { notes, key } = buildNotes(raw, settings);
  assert.deepEqual(notes.map((n) => n.midi), melody.map((n) => n.midi));
  assert.equal(key, 0); // ハ長調
});

test('音符の長さがほぼ元どおり (クオンタイズ後はグリッド上)', () => {
  const melody = twinkle(0.5, 60);
  const raw = segmentNotes(analyzePitch(synthHum(melody, SR), SR));
  const { notes } = buildNotes(raw, { ...settings, strength: 1 });
  notes.forEach((n, i) => {
    assert.ok(Math.abs(n.start - melody[i].start) < 0.06, `start ${i}: ${n.start} vs ${melody[i].start}`);
    const grid = 0.25;
    assert.ok(Math.abs(n.start / grid - Math.round(n.start / grid)) < 1e-6);
  });
});

test('音の間にすき間がなくても (音程が変わるだけでも) 分割できる', () => {
  const melody = [60, 64, 67, 64].map((midi, i) => ({ start: i * 0.4, dur: 0.4, midi }));
  const raw = segmentNotes(analyzePitch(synthHum(melody, SR, { detuneCents: 0, vibratoCents: 10 }), SR));
  assert.deepEqual(raw.map((n) => n.midi), [60, 64, 67, 64]);
});

test('1オクターブ高い音域でも検出できる', () => {
  const melody = twinkle(0.5, 72);
  const raw = segmentNotes(analyzePitch(synthHum(melody, SR), SR));
  assert.deepEqual(buildNotes(raw, settings).notes.map((n) => n.midi), melody.map((n) => n.midi));
});

test('estimateTuningOffset: 全体が30セント低いと約 -0.3 半音', () => {
  const notes = [60, 62, 64, 65].map((m, i) => ({ start: i, end: i + 1, pitch: m - 0.3, midi: m }));
  assert.ok(Math.abs(estimateTuningOffset(notes) + 0.3) < 0.01);
});

test('snapToScale: スケール外の音は近いスケール音へ', () => {
  const notes = [{ start: 0, end: 1, pitch: 60.7, midi: 61 }]; // C# 寄り (ドに0.7, レに1.3)
  assert.equal(snapToScale(notes, 0, 'major')[0].midi, 60);
  assert.equal(snapToScale(notes, 0, 'chromatic')[0].midi, 61);
  notes[0].pitch = 61.2; // レのほうが近い
  assert.equal(snapToScale(notes, 0, 'major')[0].midi, 62);
});

test('detectKey: ト長調の旋律を G と判定する', () => {
  const pcs = [7, 9, 11, 0, 2, 4, 6, 7, 7, 2, 7];
  const notes = pcs.map((p, i) => ({ start: i, end: i + 1, pitch: 60 + p, midi: 60 + p }));
  assert.equal(detectKey(notes, 'major'), 7);
});

test('estimateTempo: 120BPM の8分グリッド (揺れあり) を推定する', () => {
  const starts = [0, 0.5, 1.0, 1.25, 1.5, 2.0, 2.25, 2.5, 3.0, 3.5, 3.75, 4.0];
  const notes = starts.map((s, i) => ({ start: s + Math.sin(i * 7) * 0.015, end: s + 0.2 }));
  const bpm = estimateTempo(notes);
  assert.ok(Math.abs(bpm - 120) <= 2, `bpm ${bpm}`);
  assert.equal(estimateTempo(notes.slice(0, 2)), null);
});

test('quantizeNotes: 強さ 1 でグリッドに揃い、重ならない', () => {
  const notes = [
    { start: 0.02, end: 0.46, midi: 60 },
    { start: 0.53, end: 0.8, midi: 62 },
    { start: 1.07, end: 1.7, midi: 64 },
  ];
  const q = quantizeNotes(notes, { bpm: 120, division: 2, strength: 1, origin: 0 });
  assert.deepEqual(q.map((n) => +n.start.toFixed(3)), [0, 0.5, 1]);
  for (let i = 0; i < q.length - 1; i++) assert.ok(q[i].end <= q[i + 1].start + 1e-9);
  const half = quantizeNotes(notes, { bpm: 120, division: 2, strength: 0.5, origin: 0 });
  assert.ok(Math.abs(half[0].start - 0.01) < 1e-9);
});

test('trimLeadingSilence: カウントインぶんの小節を詰め、位相を保つ', () => {
  const bpm = 120; // 1小節 = 2秒
  const notes = [{ start: 4.5, end: 5, midi: 60 }, { start: 5.5, end: 6, midi: 62 }];
  const r = trimLeadingSilence(notes, 0.1, bpm);
  assert.ok(Math.abs(r.notes[0].start - 0.5) < 1e-9);
  assert.ok(Math.abs(r.origin - (0.1 - 4)) < 1e-9);
  assert.equal(trimLeadingSilence(notes, 4.5, bpm).notes[0].start, 4.5);
});

test('autoOctaveShift: 低い声はピアノ音域 (中央ド) に寄せる', () => {
  const low = [48, 50, 52].map((m, i) => ({ start: i, end: i + 1, midi: m }));
  assert.equal(autoOctaveShift(low, 60), 12);
  assert.equal(autoOctaveShift(low, 84), 36);
  assert.equal(autoOctaveShift([], 60), 0);
});

test('音が検出できないときは空の結果', () => {
  assert.deepEqual(segmentNotes(analyzePitch(new Float32Array(SR), SR)), []);
  assert.deepEqual(buildNotes([], settings), { notes: [], key: null, origin: 0 });
});
