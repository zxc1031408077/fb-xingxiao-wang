// 生成一支影片。PREVIEW=1 時只回傳影片和截圖（不碰 FB）；否則存成 FB 粉專「草稿」（不公開）。
// 用法：JOB=<config/jobs.json 的 key> ITEM_ID=<蝦皮商品編號> [IMAGE_URL=<首幀圖片>] node scripts/generate.mjs
// 公開倉庫：log 只印狀態；商品、連結、文案、影片網址、粉專資訊只寫進加密結果。
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile as rf, writeFile as wf, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shopeeClient } from '../src/shopee.mjs';
import { seal } from '../src/seal.mjs';

// 手動觸發的參數直接從事件檔讀，不經過 env，所以不會印在公開的 Actions 紀錄裡
const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const inp = { ...process.env, ...Object.fromEntries(Object.entries(ev.inputs ?? {}).map(([k, v]) => [k.toUpperCase(), v])) };
const { JOB, ITEM_ID, IMAGE_URL, REFERENCE_URL, REGEN = '', CHARACTER = '' } = inp;
const PREVIEW = String(inp.PREVIEW ?? '') === 'true' || inp.PREVIEW === '1';
const SAFETY = 'She is a fictional adult in her mid-20s and does not resemble any real person or celebrity. Tasteful and fully clothed.';
const LEO_RAW = (process.env.LEO_API_URL || '').trim();
// 容許存成結尾有斜線或 /v1 的網址
const LEO_BASE = LEO_RAW.replace(/\/+$/, '').replace(/\/v1$/i, '');
const LEO_KEY = (process.env.LEO_PROXY_API_KEY || '').trim().replace(/^(X-API-Key:|Bearer)\s*/i, '');
const FB_TOKEN = process.env.FB_PAGE_TOKEN;
const FB_VER = process.env.FB_GRAPH_VERSION || 'v22.0';

const scrub = (s) => [LEO_KEY, FB_TOKEN, LEO_RAW, LEO_BASE, process.env.SHOPEE_APP_ID, process.env.SHOPEE_SECRET]
  .filter(Boolean).reduce((t, k) => t.split(k).join('***'), String(s)).slice(0, 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = JSON.parse(await readFile(new URL('../config/jobs.json', import.meta.url), 'utf8'));
const pcfg = JSON.parse(await readFile(new URL('../config/products.json', import.meta.url), 'utf8'));

const out = { job: JOB, itemId: ITEM_ID, startedAt: new Date().toISOString() };

async function leo(method, path, body, headers = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    let res;
    try {
      res = await fetch(`${LEO_BASE}${path}`, {
        method,
        headers: { 'X-API-Key': LEO_KEY, 'Content-Type': 'application/json', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      await sleep(Math.min(2 ** attempt, 16) * 1000);
      continue;
    }
    const wait = Math.max(0.5, Math.min(Number(res.headers.get('retry-after')) || 2, 30)) * 1000;
    if (res.status === 429 || res.status >= 500) { await sleep(wait); continue; }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) throw new Error(`video API HTTP ${res.status}: ${scrub(text)}`);
    return { json, wait };
  }
  throw new Error('video API unreachable');
}

try {
  const job = cfg.jobs.find((j) => j.key === JOB);
  if (!job) throw new Error('unknown job');
  // job.raw：不帶商品、不放人物（例如純貓咪影片），提示詞只用 scene + rules
  if (!job.raw && !/^\d+$/.test(ITEM_ID ?? '')) throw new Error('ITEM_ID must be a Shopee item number');
  if (!LEO_BASE || !LEO_KEY) throw new Error('missing LEO_API_URL or LEO_PROXY_API_KEY');

  // 1. 商品與分潤連結
  if (!job.raw) {
  const shopee = shopeeClient({ appId: process.env.SHOPEE_APP_ID, secret: process.env.SHOPEE_SECRET });
  const p = await shopee.getById(ITEM_ID);
  if (!p?.productLink) throw new Error('product not found');
  const price = Number(p.priceMin ?? p.price ?? 0);
  const link = await shopee.shortLink(p.productLink, pcfg.subId);
  out.product = { title: p.productName, price, commissionRate: p.commissionRate, affiliateLink: link };
  out.postText = job.post.replace('{price}', String(price)).replace('{link}', link);
  } else out.postText = job.post || '';

  // 2. 建立影片任務（同樣內容用同一個冪等鍵，重跑不會重複生成）
  const prompt = (job.raw ? `${job.scene} ${job.rules}` : `${CHARACTER || cfg.character} ${SAFETY} ${job.scene} ${job.rules || cfg.rules}`).slice(0, 2000);
  const V = { ...cfg.video, ...(job.video || {}) };
  const isWan = /^wan/i.test(V.model);
  const input = { prompt: isWan ? prompt.slice(0, 1500) : prompt, duration: V.duration, resolution: V.resolution, aspect_ratio: V.aspect_ratio };
  if (!isWan && V.quality) input.quality = V.quality;
  if (isWan && job.negative) input.negative_prompt = String(job.negative).slice(0, 500);
  let mode = 'text-to-video';
  if (IMAGE_URL) { input.image_url = IMAGE_URL; mode = 'image-to-video'; }
  else if (REFERENCE_URL) { input.reference_image_urls = [REFERENCE_URL]; mode = 'reference-to-video'; }
  const payload = { provider: 'leonardo', task_type: 'VIDEO_GENERATION', model: V.model, mode, input };
  const idem = `fbxw-${createHash('sha256').update(JSON.stringify(payload) + REGEN).digest('hex').slice(0, 32)}`;
  let task = (await leo('POST', '/v1/tasks', payload, { 'Idempotency-Key': idem })).json;
  out.leoTaskUuid = task.task_uuid;
  console.log(`video task created, status ${task.status}`);

  // 3. 等待完成（最多 25 分鐘）
  const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELED']);
  const deadline = Date.now() + 25 * 60 * 1000;
  let last = task.status;
  while (!TERMINAL.has(task.status) && Date.now() < deadline) {
    const r = await leo('GET', `/v1/tasks/${task.task_uuid}`);
    task = r.json;
    if (task.status !== last) { console.log(`status ${task.status}`); last = task.status; }
    if (!TERMINAL.has(task.status)) await sleep(Math.max(r.wait, 5000));
  }
  out.leoStatus = task.status;
  if (task.status !== 'COMPLETED') {
    throw new Error(TERMINAL.has(task.status)
      ? `video ${task.status}: ${task.error_code ?? ''} ${scrub(task.error_message ?? '')}`
      : 'still running after 25 minutes; re-run the same job to keep waiting');
  }
  const media = (task.output?.media ?? []).find((m) => m.url && (!m.type || /video/i.test(m.type))) ?? task.output?.media?.[0];
  if (!media?.url) throw new Error('completed but no media url');
  out.mediaUrl = media.url;

  // 預覽模式：下載影片、截幾張畫面，加密後給你看，不碰 FB
  if (PREVIEW) {
    const dir = await mkdtemp(join(tmpdir(), 'v-'));
    const vid = join(dir, 'v.mp4');
    const res = await fetch(media.url);
    if (!res.ok) throw new Error(`download video HTTP ${res.status}`);
    await wf(vid, Buffer.from(await res.arrayBuffer()));
    out.video = (await rf(vid)).toString('base64');
    out.frames = [];
    for (const t of [1, 4, 7, 10, 13]) {
      const f = join(dir, `f${t}.jpg`);
      try {
        execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', String(t), '-i', vid, '-frames:v', '1', '-q:v', '2', f]);
        out.frames.push({ t, jpg: (await rf(f)).toString('base64') });
      } catch {}
    }
    console.log(`preview ready, ${out.frames.length} frames`);
  } else {
  // 4. 傳到 FB 粉專存成草稿（不公開）
  if (!FB_TOKEN) throw new Error('missing FB_PAGE_TOKEN');
  const me = await (await fetch(`https://graph.facebook.com/${FB_VER}/me?fields=id&access_token=${encodeURIComponent(FB_TOKEN)}`)).json();
  if (me.error) throw new Error(`FB token: ${scrub(me.error.message)}`);
  const form = new URLSearchParams({
    file_url: media.url,
    description: out.postText,
    published: 'false',
    unpublished_content_type: 'DRAFT',
    access_token: FB_TOKEN,
  });
  const up = await (await fetch(`https://graph-video.facebook.com/${FB_VER}/${me.id}/videos`, { method: 'POST', body: form })).json();
  if (up.error) throw new Error(`FB draft upload: ${scrub(up.error.message)}`);
  out.fbVideoId = up.id;
  console.log('saved as FB draft');
  }
} catch (e) {
  out.error = scrub(e.message);
  const code = (e.message.match(/HTTP \d+|INVALID_API_KEY|unknown job|ITEM_ID|missing [A-Z_ ]+|not found|FAILED|CANCELED|25 minutes/g) || []).join(' ');
  console.log(`failed: ${code || 'see encrypted result'}`);
  process.exitCode = 1;
}
out.finishedAt = new Date().toISOString();
await seal(`generate-${JOB}`, out);
