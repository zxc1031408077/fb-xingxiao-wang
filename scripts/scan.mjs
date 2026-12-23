// 大範圍掃商品：一次搜很多關鍵字、多種排序、多頁，列出「全部」符合選品規則的商品（不只每類前幾名），
// 並統計每條規則刷掉多少件。mode=links 時替指定商品做同款比價並產生分潤連結。結果加密存到 data 分支。
import { readFile } from 'node:fs/promises';
import { shopeeClient } from '../src/shopee.mjs';
import { seal } from '../src/seal.mjs';

const cfg = JSON.parse(await readFile(new URL('../config/products.json', import.meta.url), 'utf8'));
const ev = process.env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
const MODE = ev.inputs?.mode || 'scan';
const client = shopeeClient({ appId: process.env.SHOPEE_APP_ID, secret: process.env.SHOPEE_SECRET });
const out = { mode: MODE, startedAt: new Date().toISOString(), rule: cfg.rule };
const num = (x) => Number(x ?? 0);
const passes = (n) => {
  const price = num(n.priceMin ?? n.price), rate = num(n.commissionRate);
  const f = [];
  if (num(n.ratingStar) < cfg.minRating) f.push('rating');
  if (num(n.sales) < cfg.minSales) f.push('sales');
  if (rate < (cfg.minRate ?? 0)) f.push('rate');
  if (price * rate < (cfg.minCommission ?? 0)) f.push('commission');
  if (price < (cfg.priceMin ?? 0) || price > (cfg.priceMax ?? Infinity)) f.push('price');
  return f;
};
const bigrams = (t) => { const z = String(t).replace(/【[^】]*】|\[[^\]]*\]|[\s\p{P}\p{S}]/gu, '').toLowerCase(); const b = new Set(); for (let i = 0; i < z.length - 1; i++) b.add(z.slice(i, i + 2)); return b; };
const sim = (a, b) => { const A = bigrams(a), B = bigrams(b); let k = 0; for (const x of A) if (B.has(x)) k++; return k / Math.max(1, Math.min(A.size, B.size)); };

if (MODE === 'scan') {
  const kws = String(ev.inputs?.keywords ?? '').split(/\n|\|/).map((s) => s.trim()).filter(Boolean).slice(0, 200);
  const plan = [{ sortType: 2, pages: 5 }, { sortType: 5, pages: 3 }, { sortType: 1, pages: 2 }];
  const all = new Map(); const per = []; let calls = 0, returned = 0;
  const t0 = Date.now(); let truncated = false;
  for (const kw of kws) {
    if (Date.now() - t0 > 45 * 60e3) { truncated = true; break; }
    const seen = new Set();
    for (const s of plan) for (let p = 1; p <= s.pages; p++) {
      let nodes = [];
      try { nodes = await client.search(kw, { page: p, sortType: s.sortType }); } catch (e) { per.push({ kw, error: String(e.message).slice(0, 120) }); break; }
      calls++; returned += nodes.length;
      for (const n of nodes) { const id = String(n.itemId); seen.add(id); if (!all.has(id)) all.set(id, { n, kws: new Set() }); all.get(id).kws.add(kw); }
      if (nodes.length < 50) break;
    }
    const pass = [...seen].filter((id) => !passes(all.get(id).n).length).length;
    per.push({ kw, unique: seen.size, pass });
  }
  const fails = { rating: 0, sales: 0, rate: 0, commission: 0, price: 0 }; let pass = 0;
  const items = [];
  for (const { n, kws: k } of all.values()) {
    const f = passes(n); f.forEach((x) => fails[x]++);
    if (!f.length) { pass++; items.push({ itemId: String(n.itemId), title: n.productName, price: num(n.priceMin ?? n.price), commissionRate: num(n.commissionRate), sales: num(n.sales), rating: num(n.ratingStar), shopId: String(n.shopId ?? ''), shopName: n.shopName, imageUrl: n.imageUrl, productLink: n.productLink, kws: [...k] }); }
  }
  Object.assign(out, { truncated, keywordsDone: per.length, keywords: kws.length, apiCalls: calls, returned, unique: all.size, failsByRule: fails, passAll: pass, perKeyword: per, items });
  console.log(`keywords ${kws.length}, calls ${calls}, unique ${all.size}, pass ${pass}`);
} else if (MODE === 'links') {
  const ids = String(ev.inputs?.keywords ?? '').split(/[,\s|]+/).filter((x) => /^\d+$/.test(x)).slice(0, 150);
  out.items = [];
  for (const id of ids) {
    const r = { itemId: id };
    try {
      const n = await client.getById(id);
      if (!n) throw new Error('not found');
      const price = num(n.priceMin ?? n.price);
      Object.assign(r, { title: n.productName, price, commissionRate: num(n.commissionRate), sales: num(n.sales), rating: num(n.ratingStar), fails: passes(n) });
      const q = String(n.productName).replace(/【[^】]*】|\[[^\]]*\]/g, ' ').trim().slice(0, 24);
      let same = [];
      try { same = (await client.search(q, { page: 1, sortType: 2 })).filter((m) => String(m.itemId) !== id && sim(m.productName, n.productName) >= 0.6); } catch {}
      const prices = same.map((m) => num(m.priceMin ?? m.price)).filter((p) => p > 0).sort((a, b) => a - b);
      r.sameListings = prices.length; r.sameLowest = prices[0] ?? null;
      r.tooPricey = prices.length ? price > prices[0] * 1.15 : false;
      r.same = same.sort((a, b) => num(a.priceMin ?? a.price) - num(b.priceMin ?? b.price)).slice(0, 8).map((m) => ({ itemId: String(m.itemId), title: m.productName, price: num(m.priceMin ?? m.price), commissionRate: num(m.commissionRate), sales: num(m.sales), rating: num(m.ratingStar), shopId: String(m.shopId ?? ''), imageUrl: m.imageUrl, fails: passes(m) }));
      r.affiliateLink = await client.shortLink(n.productLink, cfg.subId);
    } catch (e) { r.error = String(e.message).slice(0, 200); }
    out.items.push(r);
  }
  console.log(`links ${out.items.filter((x) => x.affiliateLink).length}/${ids.length}`);
}
else if (MODE === 'images') {
  // 只下載商品主圖（不呼叫蝦皮 API），輸入一行一個「商品編號 圖片網址」
  out.items = [];
  for (const line of String(ev.inputs?.keywords ?? '').split(/\n|\|/).slice(0, 150)) {
    const [id, url] = line.trim().split(/\s+/);
    if (!/^\d+$/.test(id || '') || !/^https:\/\/cf\.shopee\.tw\//.test(url || '')) continue;
    const r = { itemId: id };
    try { const res = await fetch(url + '_tn'); r.status = res.status; if (res.ok) r.image = Buffer.from(await res.arrayBuffer()).toString('base64'); } catch (e) { r.error = String(e.message).slice(0, 100); }
    out.items.push(r);
  }
  console.log(`images ${out.items.filter((x) => x.image).length}`);
}
out.finishedAt = new Date().toISOString();
await seal(`scan-${MODE}`, out);
