'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SAMPLES_DIR = path.join(__dirname, '..', 'samples');
const SOURCE = path.join(SAMPLES_DIR, 'demo-meeting.wav');

const TARGETS = [
  { name: 'demo-meeting.mp3', args: ['-codec:a', 'libmp3lame', '-b:a', '64k', '-ac', '1'] },
  { name: 'demo-meeting.m4a', args: ['-codec:a', 'aac', '-b:a', '64k', '-ac', '1'] },
];

function main() {
  if (!fs.existsSync(SOURCE)) {
    throw new Error('缺少 demo-meeting.wav，无法转码。');
  }
  const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    console.log('[transcode] 未检测到 ffmpeg，跳过 MP3/M4A 生成（WAV 样例仍可用）。');
    return;
  }

  for (const target of TARGETS) {
    const output = path.join(SAMPLES_DIR, target.name);
    const result = spawnSync(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', SOURCE, ...target.args, output],
      { encoding: 'utf8' }
    );
    if (result.status !== 0) {
      throw new Error(`转码失败 ${target.name}：${result.stderr || '未知错误'}`);
    }
    console.log(`[transcode] 已生成 ${target.name}`);
  }
}

main();
