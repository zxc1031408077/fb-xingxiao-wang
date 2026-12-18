// 純文字貼文排定時發到 FB 粉專。只在使用者確認完整文案和時間後手動觸發。
// 參數從事件檔讀（不印在公開紀錄）：post_text、schedule_at。
import { readFile } from 'node:fs/promises';
import { seal } from '../src/seal.mjs';
import { resolvePage } from '../src/fb.mjs';

const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const { post_text: POST_TEXT = '', schedule_at: SCHEDULE_AT = '', page_id: PAGE_ID = '', delete_id: DELETE_ID = '' } = ev.inputs ?? {};
const TOKEN = (process.env.FB_PAGE_TOKEN || '').trim();
const VER = process.env.FB_GRAPH_VERSION || 'v22.0';
const scrub = (s) => String(s).split(TOKEN || '\u0000').join('***').slice(0, 300);
const out = { startedAt: new Date().toISOString() };

try {
  if (!TOKEN) throw new Error('missing FB_PAGE_TOKEN');
  if (DELETE_ID) {
    // 只刪「還沒公開」的排程貼文（例如重複排到的），已公開的不碰
    if (!/^\d+_\d+$/.test(DELETE_ID)) throw new Error('delete_id format');
    let pg;
    try { pg = await resolvePage(TOKEN, { ver: VER, pageId: PAGE_ID }); } catch (e) { throw new Error(`FB token: ${scrub(e.message)}`); }
    if (!DELETE_ID.startsWith(pg.id + '_')) throw new Error('delete_id not on this page');
    const u = new URL(`https://graph.facebook.com/${VER}/${DELETE_ID}`);
    u.searchParams.set('fields', 'is_published'); u.searchParams.set('access_token', pg.token);
    const g = await (await fetch(u)).json();
    if (g.error) throw new Error(`FB get: ${scrub(g.error.message)}`);
    if (g.is_published !== false) throw new Error('refuse: post is published');
    const d = await (await fetch(`https://graph.facebook.com/${VER}/${DELETE_ID}`, { method: 'DELETE', body: new URLSearchParams({ access_token: pg.token }) })).json();
    if (d.error) throw new Error(`FB delete: ${scrub(d.error.message)}`);
    out.deleted = DELETE_ID; out.deleteResult = d;
    console.log('deleted');
    out.finishedAt = new Date().toISOString();
    await seal('publish-text', out);
    process.exit(0);
  }
  if (!POST_TEXT) throw new Error('missing post_text');
  const t = Math.floor(new Date(SCHEDULE_AT).getTime() / 1000);
  if (!Number.isFinite(t) || t < Date.now() / 1000 + 600) throw new Error('schedule_at must be 10+ min ahead');
  let page;
  try { page = await resolvePage(TOKEN, { ver: VER, pageId: PAGE_ID }); } catch (e) { throw new Error(`FB token: ${scrub(e.message)}`); }
  out.page = { id: page.id, name: page.name };
  const form = new URLSearchParams({ message: POST_TEXT, published: 'false', scheduled_publish_time: String(t), access_token: page.token });
  const r = await (await fetch(`https://graph.facebook.com/${VER}/${page.id}/feed`, { method: 'POST', body: form })).json();
  if (r.error) throw new Error(`FB post: ${scrub(r.error.message)}`);
  out.postId = r.id;
  out.scheduledFor = new Date(t * 1000).toISOString();
  // 回讀確認：還沒公開，時間正確
  const u = new URL(`https://graph.facebook.com/${VER}/${r.id}`);
  u.searchParams.set('fields', 'is_published,scheduled_publish_time,message');
  u.searchParams.set('access_token', page.token);
  const chk = await (await fetch(u)).json();
  if (chk.error) out.checkError = scrub(chk.error.message);
  else out.check = { is_published: chk.is_published, scheduled_publish_time: chk.scheduled_publish_time, textMatches: chk.message === POST_TEXT };
  console.log('scheduled');
} catch (e) {
  out.error = scrub(e.message);
  const code = (e.message.match(/FB token|FB post|FB get|FB delete|refuse|delete_id[a-z ]*|missing [a-zA-Z_]+|schedule_at/g) || []).join(' ');
  console.log(`failed: ${code || 'see encrypted result'}`);
  process.exitCode = 1;
}
out.finishedAt = new Date().toISOString();
await seal('publish-text', out);
