// 把確認過的影片和文案發到 FB 粉專（公開）。只在使用者確認影片和完整文案後手動觸發。
// 參數從事件檔讀（不印在公開紀錄）：video_url、post_text。
import { readFile } from 'node:fs/promises';
import { seal } from '../src/seal.mjs';
import { resolvePage } from '../src/fb.mjs';

const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const { video_url: VIDEO_URL = '', post_text: POST_TEXT, page_id: PAGE_ID = '', video_id: EDIT_ID = '', schedule_at: SCHEDULE_AT = '' } = ev.inputs ?? {};
const TOKEN = (process.env.FB_PAGE_TOKEN || '').trim();
const VER = process.env.FB_GRAPH_VERSION || 'v22.0';
const scrub = (s) => String(s).split(TOKEN || '\u0000').join('***').slice(0, 300);
const out = { startedAt: new Date().toISOString() };

try {
  if (!TOKEN) throw new Error('missing FB_PAGE_TOKEN');
  if (!EDIT_ID && !/^https:\/\//.test(VIDEO_URL)) throw new Error('video_url must be https');
  if (!POST_TEXT) throw new Error('missing post_text');
  if (EDIT_ID && !/^\d+$/.test(EDIT_ID)) throw new Error('video_id must be digits');
  // 一定發在粉專，不會發到個人帳號
  let page;
  try { page = await resolvePage(TOKEN, { ver: VER, pageId: PAGE_ID }); } catch (e) { throw new Error(`FB token: ${scrub(e.message)}`); }
  out.page = { id: page.id, name: page.name };
  const me = { id: page.id };
  if (EDIT_ID) {
    // 只改已發影片的文案
    const ed = await (await fetch(`https://graph.facebook.com/${VER}/${EDIT_ID}`, { method: 'POST', body: new URLSearchParams({ description: POST_TEXT, access_token: page.token }) })).json();
    if (ed.error) throw new Error(`FB edit: ${scrub(ed.error.message)}`);
    out.edited = EDIT_ID; out.editResult = ed;
    console.log('edited');
  } else {
  const form = new URLSearchParams({ file_url: VIDEO_URL, description: POST_TEXT, published: 'true', access_token: page.token });
  if (SCHEDULE_AT) {
    // 排定時發文：粉專會在這個時間自動公開
    const t = Math.floor(new Date(SCHEDULE_AT).getTime() / 1000);
    if (!Number.isFinite(t) || t < Date.now() / 1000 + 600) throw new Error('schedule_at must be 10+ min ahead');
    form.set('published', 'false'); form.set('scheduled_publish_time', String(t));
    out.scheduledFor = new Date(t * 1000).toISOString();
  }
  const up = await (await fetch(`https://graph-video.facebook.com/${VER}/${me.id}/videos`, { method: 'POST', body: form })).json();
  if (up.error) throw new Error(`FB upload: ${scrub(up.error.message)}`);
  out.fbVideoId = up.id;
  console.log('posted');
  }
} catch (e) {
  out.error = scrub(e.message);
  const code = (e.message.match(/FB token|FB upload|FB edit|missing [a-zA-Z_]+|https|schedule_at/g) || []).join(' ');
  console.log(`failed: ${code || 'see encrypted result'}`);
  process.exitCode = 1;
}
out.finishedAt = new Date().toISOString();
await seal('publish', out);
