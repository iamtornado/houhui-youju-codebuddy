'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { detectFormatByMagic } = require('../src/security');

const ROOT = path.join(__dirname, '..');
const SAMPLES_DIR = path.join(ROOT, 'samples');
const EXPECTED_PATH = path.join(SAMPLES_DIR, 'expected.json');
const MANIFEST_PATH = path.join(SAMPLES_DIR, 'manifest.json');

const CANDIDATES = [
  { filename: 'demo-meeting.wav', format: 'wav', pinned: true },
  { filename: 'demo-meeting.mp3', format: 'mp3', pinned: false },
  { filename: 'demo-meeting.m4a', format: 'm4a', pinned: false },
];

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function main() {
  const expected = JSON.parse(fs.readFileSync(EXPECTED_PATH, 'utf8'));
  const entries = [];

  for (const candidate of CANDIDATES) {
    const fullPath = path.join(SAMPLES_DIR, candidate.filename);
    if (!fs.existsSync(fullPath)) continue;

    const buffer = fs.readFileSync(fullPath);
    const detected = detectFormatByMagic(buffer);
    if (detected !== candidate.format) {
      throw new Error(`样例文件格式不符：${candidate.filename}（头部识别为 ${detected || '未知'}）`);
    }

    const hash = sha256(buffer);
    if (candidate.pinned) {
      if (hash !== expected.pinnedWavSha256 || buffer.length !== expected.pinnedWavBytes) {
        throw new Error('WAV 样例哈希或字节数与固定值不一致，拒绝构建清单。');
      }
    }

    entries.push({
      sha256: hash,
      format: candidate.format,
      filename: candidate.filename,
      sampleId: expected.sampleId,
      durationSec: expected.durationSec,
      bytes: buffer.length,
      source: candidate.pinned ? 'pinned' : 'derived-from-pinned-wav',
    });
  }

  if (!entries.some((entry) => entry.format === 'wav')) {
    throw new Error('缺少已登记的 WAV 合成样例，拒绝构建空清单。');
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    sampleId: expected.sampleId,
    entries,
  };
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[manifest] 已登记 ${entries.length} 个合成样例：${entries.map((e) => e.format).join(', ')}`);
}

main();
