'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const ALLOWED_FORMATS = Object.freeze(['wav', 'mp3', 'm4a']);
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const SESSION_ID_RE = /^[a-f0-9]{32}$/;

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function hasPrefix(buffer, offset, text) {
  return buffer.length >= offset + text.length && buffer.toString('ascii', offset, offset + text.length) === text;
}

function detectFormatByMagic(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer.length >= 12 && hasPrefix(buffer, 0, 'RIFF') && hasPrefix(buffer, 8, 'WAVE')) return 'wav';
  if (buffer.length >= 8 && hasPrefix(buffer, 4, 'ftyp')) return 'm4a';
  const isMp3Sync = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
  if (isMp3Sync || hasPrefix(buffer, 0, 'ID3')) return 'mp3';
  return null;
}

function extensionOf(filename) {
  if (typeof filename !== 'string') return null;
  const clean = path.basename(filename).toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return null;
  return clean.slice(dot + 1);
}

function validateUpload({ filename, declaredFormat, buffer }) {
  const ext = extensionOf(filename);
  if (!ext || !ALLOWED_FORMATS.includes(ext)) {
    return { ok: false, code: 'UNSUPPORTED_FORMAT', message: '只支持本地上传 WAV / MP3 / M4A 文件。' };
  }
  if (declaredFormat && declaredFormat !== ext) {
    return { ok: false, code: 'FORMAT_MISMATCH', message: '声明格式与文件扩展名不一致。' };
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, code: 'EMPTY_FILE', message: '文件为空，无法处理。' };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { ok: false, code: 'TOO_LARGE', message: '文件超过 25 MB 上限。' };
  }
  const detected = detectFormatByMagic(buffer);
  if (detected !== ext) {
    return {
      ok: false,
      code: 'MAGIC_MISMATCH',
      message: `文件头与扩展名不符：扩展名为 ${ext}，实际识别为 ${detected || '未知格式'}。`,
    };
  }
  return { ok: true, format: ext, bytes: buffer.length, sha256: sha256(buffer) };
}

function isValidSessionId(sessionId) {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId);
}

function safeResolve(baseDir, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
    throw new Error('非法路径。');
  }
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, relativePath);
  if (resolved !== base && !resolved.startsWith(`${base}${path.sep}`)) {
    throw new Error('路径越界。');
  }
  return resolved;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeXml(text) {
  return escapeHtml(text);
}

function escapeMarkdown(text) {
  return String(text ?? '')
    .replaceAll('\\', '\\\\')
    .replaceAll('`', '\\`')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('|', '\\|')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ');
}

function escapeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    text = `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

module.exports = {
  ALLOWED_FORMATS,
  MAX_UPLOAD_BYTES,
  sha256,
  detectFormatByMagic,
  extensionOf,
  validateUpload,
  isValidSessionId,
  safeResolve,
  escapeHtml,
  escapeXml,
  escapeMarkdown,
  escapeCsvCell,
};
