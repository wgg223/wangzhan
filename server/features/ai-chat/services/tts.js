/**
 * 服务端多通道 TTS 合成服务（Edge-TTS 兼容网关 / GPT-SoVITS / ElevenLabs）
 * 零 ALTER TABLE：加密存储于伴随表 ai_user_tts_config；未配置或失败时优雅提示回退浏览器 speechSynthesis。
 */
const axios = require('axios');
const { queryOne, saveDatabase } = require('../../../core/db/database');
const { encrypt, decrypt } = require('../../../core/infra/crypto-secure');
const { validateProviderEndpoint } = require('./provider');
const { getSafeAxiosOptions } = require('../../../core/utils/safe-fetch');

const safeAxiosOpts = () => getSafeAxiosOptions({ allowPrivate: process.env.ALLOW_PRIVATE_AI_ENDPOINTS === '1' });

const SUPPORTED_DRIVERS = ['browser', 'edge', 'gpt_sovits', 'elevenlabs'];

const ensured = new WeakSet();
function ensureTtsTable(db) {
  if (!db || ensured.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_user_tts_config (
      user_id INTEGER PRIMARY KEY,
      driver TEXT DEFAULT 'browser',
      endpoint TEXT DEFAULT '',
      api_key TEXT DEFAULT '',
      voice_id TEXT DEFAULT '',
      role_voice_map_json TEXT DEFAULT '{}',
      speed REAL DEFAULT 1.0,
      enabled INTEGER DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* ignore */ }
  ensured.add(db);
}

function getUserTtsConfig(db, userId, includeSecret = false) {
  ensureTtsTable(db);
  const row = queryOne(db, 'SELECT * FROM ai_user_tts_config WHERE user_id = ?', [userId]);
  if (!row) {
    return {
      user_id: userId,
      driver: 'browser',
      endpoint: '',
      voice_id: '',
      role_voice_map: {},
      speed: 1.0,
      enabled: 0,
      has_key: false
    };
  }
  let roleVoiceMap = {};
  try { roleVoiceMap = JSON.parse(row.role_voice_map_json || '{}'); } catch (e) { roleVoiceMap = {}; }
  const out = {
    user_id: row.user_id,
    driver: SUPPORTED_DRIVERS.includes(row.driver) ? row.driver : 'browser',
    endpoint: row.endpoint || '',
    voice_id: row.voice_id || '',
    role_voice_map: roleVoiceMap,
    speed: Math.min(2.0, Math.max(0.5, Number(row.speed) || 1.0)),
    enabled: row.enabled ? 1 : 0,
    has_key: Boolean(row.api_key && row.api_key.indexOf('ENC:') === 0)
  };
  if (includeSecret) out.api_key = decrypt(row.api_key || '') || '';
  return out;
}

function saveUserTtsConfig(db, userId, patch = {}) {
  ensureTtsTable(db);
  const cur = queryOne(db, 'SELECT * FROM ai_user_tts_config WHERE user_id = ?', [userId]);
  const driver = SUPPORTED_DRIVERS.includes(patch.driver) ? patch.driver : (cur ? cur.driver : 'browser');
  const endpoint = patch.endpoint !== undefined ? String(patch.endpoint || '').trim().slice(0, 300) : (cur ? cur.endpoint : '');
  const voiceId = patch.voice_id !== undefined ? String(patch.voice_id || '').trim().slice(0, 120) : (cur ? cur.voice_id : '');
  const speed = patch.speed !== undefined ? Math.min(2.0, Math.max(0.5, Number(patch.speed) || 1.0)) : (cur ? Number(cur.speed) || 1.0 : 1.0);
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (cur ? cur.enabled : 0);
  let apiKey = cur ? (cur.api_key || '') : '';
  if (patch.api_key && String(patch.api_key).indexOf('ENC:') !== 0) {
    apiKey = encrypt(String(patch.api_key));
  }
  const roleMap = patch.role_voice_map !== undefined && typeof patch.role_voice_map === 'object'
    ? JSON.stringify(patch.role_voice_map)
    : (cur ? cur.role_voice_map_json || '{}' : '{}');
  db.run(`INSERT OR REPLACE INTO ai_user_tts_config (user_id, driver, endpoint, api_key, voice_id, role_voice_map_json, speed, enabled, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
  [userId, driver, endpoint, apiKey, voiceId, roleMap, speed, enabled]);
  saveDatabase();
  return getUserTtsConfig(db, userId);
}

async function synthesizeSpeech(db, userId, text, opts = {}) {
  const cleanText = String(text || '').trim().slice(0, 1500);
  if (!cleanText) throw Object.assign(new Error('待合成文本为空'), { status: 400 });
  const cfg = getUserTtsConfig(db, userId, true);
  if (!cfg.enabled || cfg.driver === 'browser') {
    return { fallback: 'browser', reason: '未启用服务端 TTS' };
  }
  const roleId = opts.roleId ? String(opts.roleId) : '';
  const voiceId = String(opts.voice_id || (roleId && cfg.role_voice_map[roleId]) || cfg.voice_id || '').trim();
  const speed = Math.min(2.0, Math.max(0.5, Number(opts.speed || cfg.speed) || 1.0));

  if (cfg.driver === 'elevenlabs') {
    if (!cfg.api_key || !voiceId) return { fallback: 'browser', reason: 'ElevenLabs 缺少 Key 或 Voice ID' };
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`;
    await validateProviderEndpoint(url);
    const resp = await axios.post(url, {
      text: cleanText,
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.5, similarity_boost: 0.75 }
    }, {
      headers: { 'xi-api-key': cfg.api_key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      responseType: 'arraybuffer',
      timeout: 30000,
      ...safeAxiosOpts()
    });
    return { buffer: Buffer.from(resp.data), mime: 'audio/mpeg', driver: 'elevenlabs' };
  }

  if (cfg.driver === 'edge') {
    if (!cfg.endpoint) return { fallback: 'browser', reason: 'Edge-TTS 网关地址未配置' };
    const url = cfg.endpoint.replace(/\/+$/, '') + '/v1/audio/speech';
    await validateProviderEndpoint(url);
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.api_key) headers.Authorization = 'Bearer ' + cfg.api_key;
    const resp = await axios.post(url, {
      model: 'tts-1',
      input: cleanText,
      voice: voiceId || 'zh-CN-XiaoxiaoNeural',
      speed
    }, { headers, responseType: 'arraybuffer', timeout: 30000, ...safeAxiosOpts() });
    return { buffer: Buffer.from(resp.data), mime: 'audio/mpeg', driver: 'edge' };
  }

  if (cfg.driver === 'gpt_sovits') {
    if (!cfg.endpoint) return { fallback: 'browser', reason: 'GPT-SoVITS 地址未配置' };
    const url = cfg.endpoint.replace(/\/+$/, '') + '/tts';
    await validateProviderEndpoint(url);
    const resp = await axios.post(url, {
      text: cleanText,
      text_lang: opts.lang || 'zh',
      ref_audio_path: voiceId || '',
      speed_factor: speed
    }, { responseType: 'arraybuffer', timeout: 45000, ...safeAxiosOpts() });
    return { buffer: Buffer.from(resp.data), mime: 'audio/wav', driver: 'gpt_sovits' };
  }

  return { fallback: 'browser', reason: '不支持的 TTS 通道' };
}

module.exports = {
  SUPPORTED_DRIVERS,
  ensureTtsTable,
  getUserTtsConfig,
  saveUserTtsConfig,
  synthesizeSpeech
};
