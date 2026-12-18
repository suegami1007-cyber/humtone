// 音符列 → 標準 MIDI ファイル (SMF フォーマット0)。

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

/** 可変長数値 (Variable Length Quantity) */
export function vlq(n) {
  const bytes = [n & 0x7f];
  while ((n >>>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}

/**
 * @param notes {start,end,midi,velocity}[]  秒単位
 * @param opts  {bpm, program(GM音色番号 0-127), transpose(半音), ppq}
 * @returns Uint8Array
 */
export function notesToMidi(notes, { bpm = 120, program = 0, transpose = 0, ppq = 480, channel = 0 } = {}) {
  const ticksPerSec = (bpm / 60) * ppq;
  const events = [];
  for (const n of notes) {
    const note = clamp(Math.round(n.midi + transpose), 0, 127);
    const on = Math.round(n.start * ticksPerSec);
    const off = Math.max(on + 1, Math.round(n.end * ticksPerSec));
    const vel = clamp(Math.round(n.velocity ?? 90), 1, 127);
    events.push({ tick: on, order: 1, bytes: [0x90 | channel, note, vel] });
    events.push({ tick: off, order: 0, bytes: [0x80 | channel, note, 0] }); // 同時刻ならノートオフが先
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const tempo = Math.round(60e6 / bpm);
  const body = [
    0x00, 0xff, 0x51, 0x03, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255,
    0x00, 0xc0 | channel, clamp(program, 0, 127),
  ];
  let last = 0;
  for (const e of events) {
    body.push(...vlq(e.tick - last), ...e.bytes);
    last = e.tick;
  }
  body.push(0x00, 0xff, 0x2f, 0x00);

  return Uint8Array.from([
    ...ascii('MThd'), ...u32(6), ...u16(0), ...u16(1), ...u16(ppq),
    ...ascii('MTrk'), ...u32(body.length), ...body,
  ]);
}
