'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SAMPLE_RATE = 16000;
const BITS_PER_SAMPLE = 16;
const OUTPUT = path.join(__dirname, '..', 'samples', 'demo-meeting.wav');

// 双人交替的确定性“语音占位”合成片段。
// 段长与 docs/sample-generation.md、samples/expected.json 的时间戳一一对应。
const SEGMENTS = [
  { duration: 4.0, freq: 220 }, // S1
  { duration: 4.5, freq: 330 }, // S2
  { duration: 3.5, freq: 220 }, // S1
  { duration: 5.0, freq: 330 }, // S2
  { duration: 4.0, freq: 220 }, // S1
  { duration: 3.5, freq: 330 }, // S2
  { duration: 3.0, freq: 220 }, // S1
];

const TOTAL_SECONDS = SEGMENTS.reduce((sum, seg) => sum + seg.duration, 0);

function envelope(local, duration) {
  const fade = 0.18;
  if (local < fade) return local / fade;
  if (local > duration - fade) return (duration - local) / fade;
  return 1;
}

function buildPcm() {
  const totalSamples = Math.floor(TOTAL_SECONDS * SAMPLE_RATE);
  const pcm = Buffer.alloc(totalSamples * 2);
  let cursor = 0;

  for (const seg of SEGMENTS) {
    const segSamples = Math.floor(seg.duration * SAMPLE_RATE);
    for (let i = 0; i < segSamples; i += 1) {
      const t = i / SAMPLE_RATE;
      const env = envelope(t, seg.duration);
      const tremolo = 0.85 + 0.15 * Math.sin(2 * Math.PI * 3.3 * t);
      const wave =
        Math.sin(2 * Math.PI * seg.freq * t) +
        0.28 * Math.sin(2 * Math.PI * seg.freq * 2 * t) +
        0.09 * Math.sin(2 * Math.PI * seg.freq * 3 * t);
      const value = Math.max(-1, Math.min(1, 0.26 * env * tremolo * wave));
      pcm.writeInt16LE(Math.round(value * 32767), cursor * 2);
      cursor += 1;
    }
  }
  return pcm;
}

function buildWav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * (BITS_PER_SAMPLE / 8), 28);
  header.writeUInt16LE(BITS_PER_SAMPLE / 8, 32);
  header.writeUInt16LE(BITS_PER_SAMPLE, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const generated = buildWav(buildPcm());

  if (checkOnly) {
    if (!fs.existsSync(OUTPUT)) {
      console.error(`[check] 缺少样例文件：${OUTPUT}`);
      process.exit(1);
    }
    const existing = fs.readFileSync(OUTPUT);
    if (!existing.equals(generated)) {
      console.error('[check] 样例文件与确定性生成结果不一致，已拒绝继续使用。');
      process.exit(1);
    }
    console.log('[check] 样例文件与确定性生成结果一致。');
    return;
  }

  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, generated);
  console.log(`[generate] 已生成 ${OUTPUT}（${TOTAL_SECONDS}s, ${SAMPLE_RATE}Hz, 16bit mono）`);
}

main();
