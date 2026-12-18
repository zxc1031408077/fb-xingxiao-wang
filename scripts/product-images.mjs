// 下載指定商品的主圖（用來對照影片裡的衣服），加密存到 data 分支。商品編號從事件檔讀，不印在紀錄。
import { readFile } from 'node:fs/promises';
import { shopeeClient } from '../src/shopee.mjs';
import { seal } from '../src/seal.mjs';

const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const ids = String(ev.inputs?.item_ids ?? '').split(/[,\s]+/).filter((x) => /^\d+$/.test(x)).slice(0, 6);
const client = shopeeClient({ appId: process.env.SHOPEE_APP_ID, secret: process.env.SHOPEE_SECRET });
const out = { items: [] };
for (const id of ids) {
  const it = { itemId: id };
  try {
    const n = await client.getById(id);
    it.title = n?.productName ?? null;
    if (n?.imageUrl) {
      const r = await fetch(n.imageUrl);
      it.status = r.status;
      if (r.ok) it.image = Buffer.from(await r.arrayBuffer()).toString('base64');
    }
  } catch (e) { it.error = String(e.message).slice(0, 200); }
  out.items.push(it);
}
console.log(`images: ${out.items.filter((i) => i.image).length}/${ids.length}`);
await seal('images', out);
