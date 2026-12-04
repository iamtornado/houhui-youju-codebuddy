'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeResolve, isValidSessionId } = require('./security');

class SessionStore {
  constructor({ rootDir }) {
    this.rootDir = path.resolve(rootDir);
    this.uploadDir = safeResolve(this.rootDir, 'uploads');
    fs.mkdirSync(this.uploadDir, { recursive: true });
    this.sessions = new Map();
  }

  create(partial) {
    const sessionId = crypto.randomBytes(16).toString('hex');
    const session = {
      schemaVersion: 1,
      sessionId,
      createdAt: new Date().toISOString(),
      mode: partial.mode || 'offline-demo',
      stages: partial.stages,
      sample: null,
      transcript: [],
      minutes: {},
      mindMap: {},
      todos: [],
      artifacts: {
        uploadBuffer: partial.uploadBuffer,
        filename: partial.filename,
        declaredFormat: partial.declaredFormat,
        demoFailStages: partial.demoFailStages || [],
        exports: null,
      },
    };
    this.sessions.set(sessionId, session);
    return session;
  }

  get(sessionId) {
    if (!isValidSessionId(sessionId)) return null;
    return this.sessions.get(sessionId) || null;
  }

  saveAudio(session, buffer) {
    const sessionId = session.sessionId;
    if (!isValidSessionId(sessionId)) throw new Error('非法会话编号。');
    const ext = session.sample && session.sample.format ? session.sample.format : 'bin';
    const target = safeResolve(this.uploadDir, `${sessionId}.${ext}`);
    fs.writeFileSync(target, buffer);
    session.artifacts.audioPath = target;
    return target;
  }

  audioPath(session) {
    if (!session.artifacts.audioPath) return null;
    return safeResolve(this.rootDir, path.relative(this.rootDir, session.artifacts.audioPath));
  }

  delete(sessionId) {
    const session = this.get(sessionId);
    if (!session) return false;
    if (session.artifacts.audioPath && fs.existsSync(session.artifacts.audioPath)) {
      fs.unlinkSync(session.artifacts.audioPath);
    }
    this.sessions.delete(sessionId);
    return true;
  }
}

function publicSession(session) {
  if (!session) return null;
  return {
    schemaVersion: session.schemaVersion,
    sessionId: session.sessionId,
    createdAt: session.createdAt,
    mode: session.mode,
    stages: session.stages,
    sample: session.sample,
    transcript: session.transcript,
    minutes: session.minutes,
    mindMap: session.mindMap,
    todos: session.todos,
  };
}

module.exports = { SessionStore, publicSession };
