// 用影片 API 的中文配音模型（seed-audio-1.0）把旁白稿轉成語音，加密存到 data 分支。
// 參數從事件檔讀，不印在公開紀錄：text、voice_id、speed、regen。
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { seal } from '../src/seal.mjs';

const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const { text = '', voice_id = 'zh_female_jitangnv_uranus_bigtts', speed = '1.0', regen = '' } = ev.inputs ?? {};
const LEO_RAW = (process.env.LEO_API_URL || '').trim();
const LEO_BASE = LEO_RAW.replace(/\/+$/, '').replace(/\/v1$/i, '');
const LEO_KEY = (process.env.LEO_PROXY_API_KEY || '').trim().replace(/^(X-API-Key:|Bearer)\s*/i, '');
const scrub = (s) => [LEO_KEY, LEO_RAW, LEO_BASE].filter(Boolean).reduce((t, k) => t.split(k).join('***'), String(s)).slice(0, 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { startedAt: new Date().toISOString(), voice_id };

async function leo(method, path, body, headers = {}) {
  for (let i = 0; i < 6; i++) {
    let res;
    try { res = await fetch(`${LEO_BASE}${path}`, { method, headers: { 'X-API-Key': LEO_KEY, 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }); }
    catch { await sleep(2 ** i * 1000); continue; }
    if (res.status === 429 || res.status >= 500) { await sleep(3000); continue; }
    const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch {}
    if (!res.ok) throw new Error(`API HTTP ${res.status}: ${scrub(t)}`);
    return j;
  }
  throw new Error('API unreachable');
}

try {
  if (!LEO_BASE || !LEO_KEY) throw new Error('missing LEO_API_URL or LEO_PROXY_API_KEY');
  if (!text.trim()) throw new Error('missing text');
  const payload = { provider: 'leonardo', task_type: 'AUDIO_GENERATION', model: 'seed-audio-1.0', mode: 'text-to-speech',
    input: { prompt: text.trim(), voice_id, speed: Number(speed), volume: 1.0, pitch: 0, quantity: 1 } };
  const idem = `fbxw-tts-${createHash('sha256').update(JSON.stringify(payload) + regen).digest('hex').slice(0, 28)}`;
  let task = await leo('POST', '/v1/tasks', payload, { 'Idempotency-Key': idem });
  out.taskUuid = task.task_uuid;
  const deadline = Date.now() + 10 * 60 * 1000;
  while (!['COMPLETED', 'FAILED', 'CANCELED'].includes(task.status) && Date.now() < deadline) { await sleep(5000); task = await leo('GET', `/v1/tasks/${task.task_uuid}`); }
  out.status = task.status;
  if (task.status !== 'COMPLETED') throw new Error(`tts ${task.status}: ${task.error_code ?? ''} ${scrub(task.error_message ?? '')}`);
  const m = (task.output?.media ?? []).find((x) => x.url);
  if (!m) throw new Error('no audio url');
  const r = await fetch(m.url);
  if (!r.ok) throw new Error(`download HTTP ${r.status}`);
  out.mime = r.headers.get('content-type');
  out.audio = Buffer.from(await r.arrayBuffer()).toString('base64');
  console.log('tts ok');
} catch (e) {
  out.error = scrub(e.message);
  console.log('tts failed (see encrypted result)');
  process.exitCode = 1;
}
await seal('tts', out);
