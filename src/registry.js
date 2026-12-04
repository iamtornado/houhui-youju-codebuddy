'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ALLOWED_FORMATS, sha256 } = require('./security');

class SampleRegistry {
  constructor({ samplesDir, expected, manifest }) {
    this.expected = expected;
    this.label = expected.label || expected.sampleId;
    this.byHash = new Map();
    for (const entry of manifest.entries || []) {
      if (!/^[a-f0-9]{64}$/.test(entry.sha256 || '')) continue;
      if (!ALLOWED_FORMATS.includes(entry.format)) continue;
      if (entry.sampleId !== expected.sampleId) continue;
      if (entry.format === 'wav' && entry.sha256 !== expected.pinnedWavSha256) continue;
      this.byHash.set(`${entry.sha256}:${entry.format}`, {
        ...entry,
        sha256: entry.sha256.toLowerCase(),
      });
    }
    if (this.byHash.size === 0) {
      throw new Error('合成样例清单为空或服务端口径不一致，拒绝启动。');
    }
  }

  static load(samplesDir) {
    const expectedPath = path.join(samplesDir, 'expected.json');
    const manifestPath = path.join(samplesDir, 'manifest.json');
    const expected = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    const wavPath = path.join(samplesDir, 'demo-meeting.wav');
    if (!fs.existsSync(wavPath)) {
      throw new Error('缺少随仓合成样例 WAV，拒绝启动。');
    }
    const actualHash = sha256(fs.readFileSync(wavPath));
    if (actualHash !== expected.pinnedWavSha256) {
      throw new Error('合成样例 WAV 与固定身份不符，拒绝启动。');
    }

    return new SampleRegistry({ samplesDir, expected, manifest });
  }

  lookup(hash, format) {
    if (typeof hash !== 'string' || !ALLOWED_FORMATS.includes(format)) return null;
    return this.byHash.get(`${hash.toLowerCase()}:${format}`) || null;
  }

  get size() {
    return this.byHash.size;
  }
}

module.exports = { SampleRegistry };
