import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePitch, detectPitchLatest } from '../src/pitch.js';

const SR = 44100;

function tone(freq, sec, harmonics = [1], amp = 0.4) {
  const out = new Float32Array(Math.floor(sec * SR));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    harmonics.forEach((h, k) => (s += h * Math.sin(2 * Math.PI * freq * (k + 1) * (i / SR))));
    out[i] = (amp * s) / harmonics.reduce((a, b) => a + b, 0);
  }
  return out;
}

test('純音 220Hz を 1Hz 以内で検出する', () => {
  const frames = analyzePitch(tone(220, 1), SR).filter((f) => f.freq > 0);
  assert.ok(frames.length > 50);
  for (const f of frames) assert.ok(Math.abs(f.freq - 220) < 1, `got ${f.freq}`);
});

test('倍音の多い音 (基本波が弱くても) でオクターブ誤りしない', () => {
  const frames = analyzePitch(tone(330, 1, [0.3, 1, 0.8, 0.5, 0.3]), SR).filter((f) => f.freq > 0);
  assert.ok(frames.length > 50);
  for (const f of frames) assert.ok(Math.abs(f.freq - 330) < 2, `got ${f.freq}`);
});

test('無音は無声と判定する', () => {
  const frames = analyzePitch(new Float32Array(SR), SR);
  assert.ok(frames.length > 50);
  assert.ok(frames.every((f) => f.freq === 0));
});

test('ホワイトノイズはほとんど有声にならない', () => {
  const noise = Float32Array.from({ length: SR }, () => (Math.random() * 2 - 1) * 0.3);
  const frames = analyzePitch(noise, SR);
  const voiced = frames.filter((f) => f.freq > 0).length;
  assert.ok(voiced / frames.length < 0.1, `voiced ratio ${voiced / frames.length}`);
});

test('48kHz でも検出できる', () => {
  const sr = 48000;
  const x = Float32Array.from({ length: sr }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 261.63 * (i / sr)));
  const frames = analyzePitch(x, sr).filter((f) => f.freq > 0);
  assert.ok(frames.length > 50);
  assert.ok(Math.abs(frames[10].freq - 261.63) < 1);
});

test('detectPitchLatest はバッファ末尾の音程を返す', () => {
  const r = detectPitchLatest(tone(196, 0.3), SR, { minRms: 0.01 });
  assert.ok(Math.abs(r.freq - 196) < 1, `got ${r.freq}`);
  assert.equal(detectPitchLatest(new Float32Array(SR / 4), SR).freq, 0);
});
