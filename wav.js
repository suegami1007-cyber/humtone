// Float32 PCM → 16bit WAV。

/**
 * @param channels Float32Array[]  (1ch または 2ch)
 * @param sampleRate number
 * @returns ArrayBuffer
 */
export function encodeWav(channels, sampleRate, { normalize = true, peak = 0.89 } = {}) {
  const n = channels[0].length;
  const nc = channels.length;
  let max = 0;
  if (normalize) {
    for (const c of channels) {
      for (let i = 0; i < n; i++) {
        const a = Math.abs(c[i]);
        if (a > max) max = a;
      }
    }
  }
  const gain = normalize && max > 0 ? peak / max : 1;

  const buf = new ArrayBuffer(44 + n * nc * 2);
  const v = new DataView(buf);
  const str = (off, s) => [...s].forEach((ch, i) => v.setUint8(off + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * nc * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, nc, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nc * 2, true);
  v.setUint16(32, nc * 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * nc * 2, true);

  let off = 44;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < nc; ch++) {
      const s = Math.max(-1, Math.min(1, channels[ch][i] * gain));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return buf;
}
