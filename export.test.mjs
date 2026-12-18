import test from 'node:test';
import assert from 'node:assert/strict';
import { notesToMidi, vlq } from '../src/midi.js';
import { encodeWav } from '../src/wav.js';

test('vlq: 仕様書の例', () => {
  assert.deepEqual(vlq(0), [0x00]);
  assert.deepEqual(vlq(0x7f), [0x7f]);
  assert.deepEqual(vlq(0x80), [0x81, 0x00]);
  assert.deepEqual(vlq(0x3fff), [0xff, 0x7f]);
  assert.deepEqual(vlq(0x200000), [0x81, 0x80, 0x80, 0x00]);
});

/** 最小限の SMF パーサ。ノートオン/オフを取り出す。 */
function parse(bytes) {
  const dv = new DataView(bytes.buffer);
  const tag = (o) => String.fromCharCode(...bytes.slice(o, o + 4));
  assert.equal(tag(0), 'MThd');
  const out = { format: dv.getUint16(8), tracks: dv.getUint16(10), ppq: dv.getUint16(12), events: [], tempo: null, program: null };
  assert.equal(tag(14), 'MTrk');
  const end = 22 + dv.getUint32(18);
  assert.equal(end, bytes.length, 'トラック長が一致する');
  let p = 22;
  let tick = 0;
  while (p < end) {
    let delta = 0;
    let b;
    do {
      b = bytes[p++];
      delta = (delta << 7) | (b & 0x7f);
    } while (b & 0x80);
    tick += delta;
    const st = bytes[p++];
    if (st === 0xff) {
      const type = bytes[p++];
      const len = bytes[p++];
      if (type === 0x51) out.tempo = (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2];
      p += len;
    } else if ((st & 0xf0) === 0xc0) {
      out.program = bytes[p++];
    } else {
      out.events.push({ tick, type: st & 0xf0, note: bytes[p], vel: bytes[p + 1] });
      p += 2;
    }
  }
  return out;
}

test('notesToMidi: ヘッダ・テンポ・音色・ノートが正しい', () => {
  const notes = [
    { start: 0, end: 0.5, midi: 60, velocity: 100 },
    { start: 0.5, end: 1.0, midi: 62, velocity: 80 },
  ];
  const m = parse(notesToMidi(notes, { bpm: 120, program: 40, transpose: 12 }));
  assert.equal(m.format, 0);
  assert.equal(m.tracks, 1);
  assert.equal(m.ppq, 480);
  assert.equal(m.tempo, 500000);
  assert.equal(m.program, 40);
  assert.deepEqual(m.events.map((e) => [e.tick, e.type, e.note]), [
    [0, 0x90, 72],
    [480, 0x80, 72], // 同時刻ならオフが先
    [480, 0x90, 74],
    [960, 0x80, 74],
  ]);
  assert.equal(m.events[0].vel, 100);
});

test('notesToMidi: 範囲外の音は 0〜127 に収める', () => {
  const m = parse(notesToMidi([{ start: 0, end: 1, midi: 120, velocity: 90 }], { transpose: 24 }));
  assert.equal(m.events[0].note, 127);
});

test('encodeWav: ヘッダとサンプル、ピーク正規化', () => {
  const ch = Float32Array.from([0, 0.25, -0.5, 0.1]);
  const buf = encodeWav([ch, ch], 44100);
  const dv = new DataView(buf);
  const tag = (o) => String.fromCharCode(...new Uint8Array(buf, o, 4));
  assert.equal(tag(0), 'RIFF');
  assert.equal(tag(8), 'WAVE');
  assert.equal(tag(36), 'data');
  assert.equal(dv.getUint16(22, true), 2);
  assert.equal(dv.getUint32(24, true), 44100);
  assert.equal(buf.byteLength, 44 + 4 * 2 * 2);
  const peak = Math.abs(dv.getInt16(44 + 2 * 2 * 2, true)); // 3サンプル目 (-0.5 が最大)
  assert.ok(Math.abs(peak / 32768 - 0.89) < 0.01, `peak ${peak}`);
  const raw = new DataView(encodeWav([ch], 8000, { normalize: false }));
  assert.ok(Math.abs(raw.getInt16(46, true) - 0.25 * 0x7fff) <= 1);
});
