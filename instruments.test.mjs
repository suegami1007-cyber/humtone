// Node には Web Audio がないので、API の使い方を厳密にチェックする簡易モックで全楽器を動かす。
// 存在しないメソッド・不正な時刻・exponentialRamp の 0 以下などを検出するのが目的 (音の良さは耳で確認する)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { INSTRUMENTS, createMaster, scheduleNotes } from '../src/instruments.js';

const finite = (t, what) => assert.ok(Number.isFinite(t) && t >= 0, `${what}: ${t}`);

class Param {
  constructor(v = 0) {
    this.value = v;
  }
  setValueAtTime(v, t) {
    assert.ok(Number.isFinite(v), `value ${v}`);
    finite(t, 'setValueAtTime time');
    return this;
  }
  linearRampToValueAtTime(v, t) {
    assert.ok(Number.isFinite(v), `value ${v}`);
    finite(t, 'linearRamp time');
    return this;
  }
  exponentialRampToValueAtTime(v, t) {
    assert.ok(Number.isFinite(v) && v > 0, `exponentialRamp target must be > 0: ${v}`);
    finite(t, 'exponentialRamp time');
    return this;
  }
  setTargetAtTime(v, t, tc) {
    assert.ok(Number.isFinite(v));
    finite(t, 'setTarget time');
    assert.ok(tc > 0, `time constant ${tc}`);
    return this;
  }
}

class Node {
  connect(target) {
    assert.ok(target instanceof Node || target instanceof Param, 'connect target');
    this.connected = true;
    return target;
  }
  disconnect() {}
}
class Gain extends Node {
  gain = new Param(1);
}
class Osc extends Node {
  type = 'sine';
  frequency = new Param(440);
  detune = new Param(0);
  start(t) {
    finite(t, 'osc.start');
    assert.ok(!this.t0, 'start once');
    this.t0 = t;
  }
  stop(t) {
    assert.ok(this.t0 !== undefined, 'stop before start');
    assert.ok(t >= this.t0, `stop ${t} < start ${this.t0}`);
    assert.ok(Number.isFinite(this.frequency.value) && this.frequency.value > 0 && this.frequency.value < 22050, `freq ${this.frequency.value}`);
  }
}
class Biquad extends Node {
  type = 'lowpass';
  frequency = new Param(350);
  Q = new Param(1);
  gain = new Param(0);
  detune = new Param(0);
}
class BufSrc extends Node {
  buffer = null;
  loop = false;
  playbackRate = new Param(1);
  start(t) {
    finite(t, 'src.start');
    assert.ok(this.buffer, 'buffer set before start');
  }
  stop(t) {
    finite(t, 'src.stop');
  }
}
class Conv extends Node {
  buffer = null;
}
class Comp extends Node {
  threshold = new Param();
  knee = new Param();
  ratio = new Param();
  attack = new Param();
  release = new Param();
}

function mockContext(sampleRate = 44100) {
  const destination = new Node();
  return {
    sampleRate,
    currentTime: 0,
    destination,
    createGain: () => new Gain(),
    createOscillator: () => new Osc(),
    createBiquadFilter: () => new Biquad(),
    createBufferSource: () => new BufSrc(),
    createConvolver: () => new Conv(),
    createDynamicsCompressor: () => new Comp(),
    createBuffer: (ch, len, sr) => {
      assert.ok(len > 0 && Number.isInteger(len), `buffer length ${len}`);
      const data = Array.from({ length: ch }, () => new Float32Array(len));
      return { length: len, sampleRate: sr, numberOfChannels: ch, getChannelData: (i) => data[i] };
    },
  };
}

const notes = [
  { start: 0, end: 0.06, midi: 28, velocity: 60 }, // 低くて短い
  { start: 0.1, end: 0.5, midi: 60, velocity: 90 },
  { start: 0.5, end: 2.5, midi: 84, velocity: 120 }, // 長い
  { start: 3, end: 3.2, midi: 104, velocity: 127 }, // かなり高い
  { start: 3.2, end: 3.4, midi: -5, velocity: 0 }, // 範囲外 → クランプされる
];

for (const [id, inst] of Object.entries(INSTRUMENTS)) {
  test(`楽器 ${id} が全音域でエラーなくスケジュールできる`, () => {
    const ctx = mockContext();
    const master = createMaster(ctx);
    const last = scheduleNotes(ctx, master.input, notes, id, { startAt: 0.1, transpose: 0 });
    assert.equal(last, 3.4);
    assert.ok(Number.isInteger(inst.program) && inst.program >= 0 && inst.program < 128);
    assert.ok(inst.label && inst.icon && inst.center > 0);
  });
}

test('48kHz・移調ありでも動く', () => {
  const ctx = mockContext(48000);
  const master = createMaster(ctx);
  for (const id of Object.keys(INSTRUMENTS)) {
    scheduleNotes(ctx, master.input, notes, id, { startAt: 0, transpose: 12 });
  }
});
