'use strict';

const STAGE_ORDER = Object.freeze(['upload', 'transcribe', 'organize', 'export']);

class StageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StageError';
    this.code = code;
  }
}

function createStages() {
  const stage = () => ({
    state: 'pending',
    progress: 0,
    error: null,
    code: null,
    startedAt: null,
    finishedAt: null,
  });
  return {
    upload: stage(),
    transcribe: stage(),
    organize: stage(),
    export: stage(),
  };
}

function markRunning(session, name) {
  const target = session.stages[name];
  target.state = 'running';
  target.error = null;
  target.code = null;
  target.startedAt = new Date().toISOString();
  target.finishedAt = null;
}

function markSucceeded(session, name) {
  const target = session.stages[name];
  target.state = 'succeeded';
  target.progress = 100;
  target.finishedAt = new Date().toISOString();
}

function markFailed(session, name, error) {
  const target = session.stages[name];
  target.state = 'failed';
  target.error = error && error.message ? error.message : String(error);
  target.code = error && error.code ? error.code : 'STAGE_FAILED';
  target.finishedAt = new Date().toISOString();
}

function consumeDemoFailure(session, name) {
  const list = session.artifacts.demoFailStages || [];
  const index = list.indexOf(name);
  if (index === -1) return false;
  list.splice(index, 1);
  return true;
}

function resetFrom(session, name) {
  const index = STAGE_ORDER.indexOf(name);
  if (index < 0) throw new Error(`未知阶段：${name}`);
  for (const stage of STAGE_ORDER.slice(index)) {
    session.stages[stage] = {
      state: 'pending',
      progress: 0,
      error: null,
      code: null,
      startedAt: null,
      finishedAt: null,
    };
  }
}

async function runStage(session, name, task) {
  markRunning(session, name);
  try {
    if (consumeDemoFailure(session, name)) {
      throw new StageError('DEMO_INJECTED_FAILURE', `演示注入的${name}阶段失败。`);
    }
    const result = await task();
    markSucceeded(session, name);
    return result;
  } catch (error) {
    markFailed(session, name, error);
    throw error;
  }
}

async function runFrom(session, startStage, { validateUpload, registry, adapter, renderExports }) {
  const index = STAGE_ORDER.indexOf(startStage);
  if (index < 0) throw new Error(`未知阶段：${startStage}`);

  for (const name of STAGE_ORDER.slice(index)) {
    if (name === 'upload') {
      await runStage(session, name, async () => {
        const result = validateUpload({
          filename: session.artifacts.filename,
          declaredFormat: session.artifacts.declaredFormat,
          buffer: session.artifacts.uploadBuffer,
        });
        if (!result.ok) {
          throw new StageError(result.code, result.message);
        }
        const entry = registry.lookup(result.sha256, result.format);
        if (!entry) {
          throw new StageError(
            'UNREGISTERED_SAMPLE',
            '上传文件不是已登记的双人中文合成样例；不会返回任何转写、纪要或待办结果。'
          );
        }
        session.sample = {
          id: entry.sampleId,
          label: registry.label,
          sha256: entry.sha256,
          format: entry.format,
          filename: result.filename || session.artifacts.filename,
          bytes: result.bytes,
          durationSec: entry.durationSec,
          verifiedAt: new Date().toISOString(),
        };
      });
    } else if (name === 'transcribe') {
      await runStage(session, name, async () => {
        session.transcript = await adapter.transcribe(
          session.artifacts.uploadBuffer,
          session.sample.format
        );
      });
    } else if (name === 'organize') {
      await runStage(session, name, async () => {
        const organized = await adapter.organize(session.transcript);
        session.minutes = organized.minutes;
        session.mindMap = organized.mindMap;
        session.todos = organized.todos;
      });
    } else if (name === 'export') {
      await runStage(session, name, async () => {
        session.artifacts.exports = renderExports(session);
      });
    }
  }
  return session;
}

function canRetry(session, stage) {
  if (!STAGE_ORDER.includes(stage)) return { ok: false, message: '未知阶段。' };
  if (session.stages[stage].state !== 'failed') {
    return { ok: false, message: `只有失败阶段可以重试；当前“${stage}”不是失败状态。` };
  }
  const index = STAGE_ORDER.indexOf(stage);
  for (const prior of STAGE_ORDER.slice(0, index)) {
    if (session.stages[prior].state !== 'succeeded') {
      return { ok: false, message: `前置阶段“${prior}”未完成，请先重试它。` };
    }
  }
  return { ok: true };
}

module.exports = {
  STAGE_ORDER,
  StageError,
  createStages,
  markRunning,
  markSucceeded,
  markFailed,
  resetFrom,
  runStage,
  runFrom,
  canRetry,
  consumeDemoFailure,
};
