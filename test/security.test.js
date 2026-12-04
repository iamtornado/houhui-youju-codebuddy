'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  detectFormatByMagic,
  validateUpload,
  safeResolve,
  escapeCsvCell,
  escapeXml,
  escapeMarkdown,
  isValidSessionId,
  MAX_UPLOAD_BYTES,
} = require('../src/security');

const WAV = fs.readFileSync(path.join(__dirname, '..', 'samples', 'demo-meeting.wav'));

test('文件头识别 WAV / MP3 / M4A', () => {
  assert.equal(detectFormatByMagic(WAV), 'wav');
  assert.equal(detectFormatByMagic(Buffer.from([0xff, 0xfb, 0x90, 0x64])), 'mp3');
  const m4a = Buffer.alloc(16);
  m4a.write('ftyp', 4, 'ascii');
  assert.equal(detectFormatByMagic(m4a), 'm4a');
  assert.equal(detectFormatByMagic(Buffer.from('hello world')), null);
});

test('上传校验：扩展名与文件头必须一致', () => {
  assert.equal(validateUpload({ filename: 'a.wav', buffer: WAV }).ok, true);
  const mismatch = validateUpload({ filename: 'a.mp3', buffer: WAV });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'MAGIC_MISMATCH');
  const unsupported = validateUpload({ filename: 'a.txt', buffer: WAV });
  assert.equal(unsupported.code, 'UNSUPPORTED_FORMAT');
});

test('上传校验：空文件与超限文件被拒绝', () => {
  assert.equal(validateUpload({ filename: 'a.wav', buffer: Buffer.alloc(0) }).code, 'EMPTY_FILE');
  const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 1);
  WAV.copy(oversized, 0, 0, 12);
  assert.equal(validateUpload({ filename: 'a.wav', buffer: oversized }).code, 'TOO_LARGE');
});

test('路径越界被拒绝，会话编号格式受限', () => {
  assert.throws(() => safeResolve('/tmp/app', '../escape'), /路径越界/);
  assert.throws(() => safeResolve('/tmp/app', 'a\0b'), /非法路径/);
  assert.equal(safeResolve('/tmp/app', './ok.txt'), path.resolve('/tmp/app/ok.txt'));
  assert.equal(isValidSessionId('a'.repeat(32)), true);
  assert.equal(isValidSessionId('../evil'), false);
});

test('CSV 公式注入与分隔符被转义', () => {
  assert.equal(escapeCsvCell('=SUM(1+1)'), "'=SUM(1+1)");
  assert.equal(escapeCsvCell('+cmd'), "'+cmd");
  assert.equal(escapeCsvCell('a,"b"'), '"a,""b"""');
});

test('SVG/XML 与 Markdown 注入被转义', () => {
  assert.equal(escapeXml('<script>x</script>'), '&lt;script&gt;x&lt;/script&gt;');
  assert.ok(!escapeXml('"><img onerror=alert(1)>').includes('<img'));
  assert.equal(escapeMarkdown('a|b'), 'a\\|b');
});
