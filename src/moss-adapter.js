'use strict';

// MOSS 转写适配：multipart /audio/transcriptions，response_format=diarized_json。
// 只把服务端配置的地址/凭据用于请求；客户端上传内容无法指定目标地址。

const MIME_BY_FORMAT = Object.freeze({
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
});

class ModelDataError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ModelDataError';
    this.code = code;
  }
}

function normalizeTimestamp(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new ModelDataError('BAD_TIMESTAMP', `转写结果中的${label}不是有效时间。`);
  }
  return Math.round(number * 1000) / 1000;
}

function normalizeSegments(payload) {
  const list = Array.isArray(payload && payload.segments)
    ? payload.segments
    : Array.isArray(payload && payload.utterances)
      ? payload.utterances
      : null;
  if (!list || list.length === 0) {
    throw new ModelDataError('BAD_STRUCTURE', '转写结果没有可用的分段数据。');
  }

  const speakerMap = new Map();
  return list.map((segment, index) => {
    const text = String((segment && segment.text) || '').trim();
    if (!text) {
      throw new ModelDataError('BAD_STRUCTURE', `第 ${index + 1} 段转写文本为空。`);
    }

    const startSec = normalizeTimestamp(
      segment.start !== undefined ? segment.start : segment.start_time,
      '开始时间'
    );
    const endSec = normalizeTimestamp(
      segment.end !== undefined ? segment.end : segment.end_time,
      '结束时间'
    );
    if (endSec <= startSec) {
      throw new ModelDataError('BAD_TIMESTAMP', `第 ${index + 1} 段结束时间不大于开始时间。`);
    }

    const rawSpeaker = segment.speaker !== undefined
      ? segment.speaker
      : segment.speaker_id !== undefined
        ? segment.speaker_id
        : segment.speaker_label;
    const label = String(rawSpeaker === undefined || rawSpeaker === null ? '' : rawSpeaker).trim();
    if (!label) {
      throw new ModelDataError('BAD_SPEAKER', `第 ${index + 1} 段缺少说话人标识。`);
    }
    if (!speakerMap.has(label)) {
      speakerMap.set(label, `S${speakerMap.size + 1}`);
    }

    return {
      id: `t${index + 1}`,
      speaker: speakerMap.get(label),
      startSec,
      endSec,
      text,
      sourceStatus: 'pending',
    };
  });
}

function createMossTranscriber({ config, http }) {
  if (!config || !config.baseUrl || !config.model || !config.apiKey) {
    throw new Error('MOSS 配置不完整，拒绝构造适配器。');
  }
  if (!http || typeof http.post !== 'function') {
    throw new Error('缺少可注入的 MOSS 网络实现，拒绝构造适配器。');
  }

  const endpoint = `${config.baseUrl}/audio/transcriptions`;

  return {
    async transcribe(buffer, format) {
      const mime = MIME_BY_FORMAT[format];
      if (!mime || !Buffer.isBuffer(buffer)) {
        throw new ModelDataError('BAD_AUDIO', '转写输入不是受支持的音频。');
      }

      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(buffer)], { type: mime }), `audio.${format}`);
      form.append('model', config.model);
      form.append('response_format', 'diarized_json');

      const payload = await http.post(endpoint, {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        body: form,
      });
      return normalizeSegments(payload);
    },
  };
}

module.exports = { ModelDataError, normalizeSegments, createMossTranscriber };
