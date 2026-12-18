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
        const score = commission * Math.log10(Math.max(sales, 1)) * ratingW * discW * priceW;
        return { n, price, rate, sales, rating, disc, commission, score };
      })
      .filter((x) => x.rating >= cfg.minRating && x.sales >= cfg.minSales && x.n.productLink
        && x.rate >= (cfg.minRate ?? 0) && x.commission >= (cfg.minCommission ?? 0)
        && x.price >= (cfg.priceMin ?? 0) && x.price <= (cfg.priceMax ?? Infinity))
      .sort((a, b) => b.score - a.score)
      .filter((x) => { const k = String(x.n.shopId ?? x.n.shopName); const c = shopCount.get(k) ?? 0; if (c >= (cfg.maxPerShop ?? 99)) return false; shopCount.set(k, c + 1); return true; })
      .slice(0, cfg.candidatesPerCategory);
    for (const x of ranked) {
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
