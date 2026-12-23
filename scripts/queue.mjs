// 排程佇列：FB 影片只能排約 4 週內的時間，所以把使用者確認過的影片和文案加密存起來，
// 每天檢查一次，進入 FB 可排的範圍就排上去。內容加密（金鑰由 FB 權杖衍生），公開倉庫看不到。
// mode=seal：把佇列（事件輸入 queue，JSON 陣列 [{id,at,url,text}]）加密存到 out/queue.enc
// mode=run：讀 data 分支的 q/queue.enc 和 q/done.txt，排該排的，更新 out/done.txt
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHmac, createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { seal } from '../src/seal.mjs';
import { resolvePage } from '../src/fb.mjs';

const MODE = process.argv[2];
const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const TOKEN = (process.env.FB_PAGE_TOKEN || '').trim();
const VER = process.env.FB_GRAPH_VERSION || 'v22.0';
const WINDOW_DAYS = 30; // FB 實際可排範圍約 28–29 天；超出會回「時間無效」，那支就隔天再試
const scrub = (s) => String(s).split(TOKEN || '\u0000').join('***').slice(0, 300);
const key = () => createHmac('sha256', TOKEN).update('fb-queue-v1').digest();
const hid = (it) => createHash('sha256').update(`${it.id}|${it.at}`).digest('hex').slice(0, 32);
await mkdir(new URL('../out/', import.meta.url), { recursive: true });
const outFile = (n) => new URL(`../out/${n}`, import.meta.url);
const res = { mode: MODE, startedAt: new Date().toISOString(), items: [] };

try {
  if (!TOKEN) throw new Error('missing FB_PAGE_TOKEN');
  if (MODE === 'seal') {
    const q = JSON.parse(ev.inputs?.queue ?? '[]');
    if (!Array.isArray(q) || !q.length) throw new Error('empty queue');
    for (const it of q) {
      if (!it.id || !/^https:\/\//.test(it.url) || !it.text || !Number.isFinite(Date.parse(it.at))) throw new Error('bad item');
    }
    const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key(), iv);
    const d = Buffer.concat([c.update(JSON.stringify(q), 'utf8'), c.final()]);
    await writeFile(outFile('queue.enc'), JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), d: d.toString('base64') }) + '\n');
    res.count = q.length; res.ids = q.map((x) => x.id);
    console.log(`sealed ${q.length}`);
  } else if (MODE === 'run') {
    const show = (p) => { try { return execFileSync('git', ['show', `FETCH_HEAD:${p}`], { encoding: 'utf8', maxBuffer: 1e8 }); } catch { return ''; } };
    execFileSync('git', ['fetch', '-q', '--depth=1', '--filter=blob:none', 'origin', 'data']);
    const box = JSON.parse(show('q/queue.enc') || 'null');
    if (!box) { console.log('no queue'); }
    else {
      const dc = createDecipheriv('aes-256-gcm', key(), Buffer.from(box.iv, 'base64'));
      dc.setAuthTag(Buffer.from(box.tag, 'base64'));
      const q = JSON.parse(Buffer.concat([dc.update(Buffer.from(box.d, 'base64')), dc.final()]).toString('utf8'));
      const done = new Set(show('q/done.txt').split('\n').filter(Boolean));
      const now = Date.now();
      const due = q.filter((it) => !done.has(hid(it)) && Date.parse(it.at) - now <= WINDOW_DAYS * 864e5);
      let page = null;
      if (due.length) {
        try { page = await resolvePage(TOKEN, { ver: VER }); } catch (e) { throw new Error(`FB token: ${scrub(e.message)}`); }
        res.page = { id: page.id, name: page.name };
      }
      for (const it of due) {
        const r = { id: it.id, at: it.at };
        const t = Math.floor(Date.parse(it.at) / 1000);
        if (t < now / 1000 + 900) { r.error = 'missed: less than 15 min ahead'; res.items.push(r); continue; }
        const form = new URLSearchParams({ file_url: it.url, description: it.text, published: 'false', scheduled_publish_time: String(t), access_token: page.token });
        const up = await (await fetch(`https://graph-video.facebook.com/${VER}/${page.id}/videos`, { method: 'POST', body: form })).json().catch((e) => ({ error: { message: e.message } }));
        if (up.error && /scheduled publish time/i.test(up.error.message || '')) r.notYet = true;
        else if (up.error) r.error = `FB upload: ${scrub(up.error.message)}`;
        else { r.fbVideoId = up.id; r.scheduledFor = new Date(t * 1000).toISOString(); done.add(hid(it)); }
        res.items.push(r);
      }
      await writeFile(outFile('done.txt'), [...done].join('\n') + '\n');
      res.remaining = q.filter((it) => !done.has(hid(it))).length;
      console.log(`scheduled ${res.items.filter((x) => x.fbVideoId).length}, not yet ${res.items.filter((x) => x.notYet).length}, failed ${res.items.filter((x) => x.error).length}, remaining ${res.remaining}`);
      if (res.items.some((x) => x.error)) process.exitCode = 1;
    }
  } else throw new Error('mode must be seal or run');
} catch (e) {
  res.error = scrub(e.message);
  console.log('failed: see encrypted result');
  process.exitCode = 1;
}
res.finishedAt = new Date().toISOString();
await seal(`queue-${MODE}`, res);
