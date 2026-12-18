// 依 config/products.json 挑「分潤高、轉換率高」的商品，產生帶 fb 標記的單品分潤連結，加密存到 data 分支
// 轉換率 API 沒有提供，用銷量與評分當替代指標。
import { readFile } from 'node:fs/promises';
import { shopeeClient } from '../src/shopee.mjs';
import { seal } from '../src/seal.mjs';

const cfg = JSON.parse(await readFile(new URL('../config/products.json', import.meta.url), 'utf8'));
const client = shopeeClient({
  appId: process.env.SHOPEE_APP_ID,
  secret: process.env.SHOPEE_SECRET,
  url: process.env.SHOPEE_API_URL || undefined,
});

const out = { checkedAt: new Date().toISOString(), ok: true, rule: cfg.rule, categories: [] };

for (const cat of cfg.categories) {
  const entry = { key: cat.key, name: cat.name, keyword: cat.keyword, scanned: 0, candidates: [], error: null };
  try {
    const seen = new Map();
    for (const s of cfg.searches) {
      for (let page = 1; page <= s.pages; page++) {
        const nodes = await client.search(cat.keyword, { page, sortType: s.sortType });
        for (const n of nodes) if (!seen.has(String(n.itemId))) seen.set(String(n.itemId), n);
        if (nodes.length < 50) break;
      }
    }
    entry.scanned = seen.size;
    const shopCount = new Map();
    const fails = { rating: 0, sales: 0, rate: 0, commission: 0, price: 0 };
    for (const n of seen.values()) {
      const price = Number(n.priceMin ?? n.price ?? 0), rate = Number(n.commissionRate ?? 0);
      if (Number(n.ratingStar ?? 0) < cfg.minRating) fails.rating++;
      if (Number(n.sales ?? 0) < cfg.minSales) fails.sales++;
      if (rate < (cfg.minRate ?? 0)) fails.rate++;
      if (price * rate < (cfg.minCommission ?? 0)) fails.commission++;
      if (price < (cfg.priceMin ?? 0) || price > (cfg.priceMax ?? Infinity)) fails.price++;
    }
    entry.fails = fails;
    const ranked = [...seen.values()]
      .map((n) => {
        const price = Number(n.priceMin ?? n.price ?? 0);
        const rate = Number(n.commissionRate ?? 0);
        const sales = Number(n.sales ?? 0);
        const rating = Number(n.ratingStar ?? 0);
        const disc = Number(n.priceDiscountRate ?? 0);
        const commission = Math.round(price * rate * 10) / 10;
        const ratingW = 1 + Math.max(0, rating - 4.8) * 2;            // 4.8→1.0, 5.0→1.4
        const discW = 1 + Math.min(disc, 60) / 200;                  // 有折扣比較好下手
        const priceW = price <= 1000 ? 1.15 : 1;                     // 千元內衝動價
        const score = commission * Math.log10(Math.max(sales, 1)) * ratingW * discW * priceW * (1 + rate * 5); // 偏重高分潤率
        return { n, price, rate, sales, rating, disc, commission, score };
      })
      .filter((x) => x.rating >= cfg.minRating && x.sales >= cfg.minSales && x.n.productLink
        && x.rate >= (cfg.minRate ?? 0) && x.commission >= (cfg.minCommission ?? 0)
        && x.price >= (cfg.priceMin ?? 0) && x.price <= (cfg.priceMax ?? Infinity))
      .sort((a, b) => b.score - a.score)
      .filter((x) => { const k = String(x.n.shopId ?? x.n.shopName); const c = shopCount.get(k) ?? 0; if (c >= (cfg.maxPerShop ?? 99)) return false; shopCount.set(k, c + 1); return true; })
      .slice(0, cfg.candidatesPerCategory);
    // 同款比價：用商品名搜尋，標題很像的當同款；比最低價貴 15% 以上就換成那家（條件也要過）或刪掉
    const bigrams = (t) => { const z = String(t).replace(/【[^】]*】|\[[^\]]*\]|[\s\p{P}\p{S}]/gu, '').toLowerCase(); const b = new Set(); for (let i = 0; i < z.length - 1; i++) b.add(z.slice(i, i + 2)); return b; };
    const sim = (a, b) => { const A = bigrams(a), B = bigrams(b); let k = 0; for (const x of A) if (B.has(x)) k++; return k / Math.max(1, Math.min(A.size, B.size)); };
    const checked = [];
    for (const x of ranked) {
      const q = String(x.n.productName).replace(/【[^】]*】|\[[^\]]*\]/g, ' ').trim().slice(0, 24);
      let same = [];
      try { same = (await client.search(q, { page: 1, sortType: 2 })).filter((m) => String(m.itemId) !== String(x.n.itemId) && sim(m.productName, x.n.productName) >= 0.6); } catch {}
      const priced = same.map((m) => ({ m, price: Number(m.priceMin ?? m.price ?? 0) })).filter((m) => m.price > 0);
      const low = priced.sort((a, b) => a.price - b.price)[0];
      x.sameCount = priced.length; x.sameLow = low ? low.price : null;
      if (low && x.price > low.price * 1.15) {
        const m = low.m, rate = Number(m.commissionRate ?? 0);
        if (Number(m.ratingStar ?? 0) >= cfg.minRating && Number(m.sales ?? 0) >= cfg.minSales && rate >= (cfg.minRate ?? 0) && m.productLink) {
          checked.push({ ...x, n: m, price: low.price, rate, sales: Number(m.sales ?? 0), rating: Number(m.ratingStar ?? 0), disc: Number(m.priceDiscountRate ?? 0), commission: Math.round(low.price * rate * 10) / 10, swappedFrom: x.price });
        } // 否則刪掉：同款有更便宜的
        continue;
      }
      checked.push(x);
    }
    for (const x of checked) {
      const n = x.n;
      entry.candidates.push({
        itemId: String(n.itemId),
        title: n.productName,
        price: x.price,
        priceMax: n.priceMax ? Number(n.priceMax) : null,
        commissionRate: x.rate,
        estCommission: x.commission,
        sales: x.sales,
        rating: n.ratingStar ? Number(n.ratingStar) : null,
        discount: x.disc || null,
        sameProductListings: x.sameCount ?? 0,
        sameProductLowest: x.sameLow ?? null,
        swappedFromPrice: x.swappedFrom ?? null,
        score: Math.round(x.score * 10) / 10,
        shopName: n.shopName ?? null,
        imageUrl: n.imageUrl ?? null,
        productLink: n.productLink,
        affiliateLink: await client.shortLink(n.productLink, cfg.subId),
      });
    }
    if (!entry.candidates.length) entry.error = `看了 ${seen.size} 件，沒有符合條件的商品`;
  } catch (e) {
    entry.error = e.message;
    out.ok = false;
  }
  out.categories.push(entry);
  // 公開 log 只印數量，不印商品和連結
  console.log(`${cat.key}: scanned ${entry.scanned}, picked ${entry.candidates.length}${entry.error ? ', error (see encrypted result)' : ''}`);
}

await seal('products', out);
