// 蝦皮分潤 Open API（台灣）用戶端。金鑰只從環境變數讀，不寫進程式碼。
import { createHash } from 'node:crypto';

const DEFAULT_URL = 'https://open-api.affiliate.shopee.tw/graphql';
const FIELDS = 'itemId productName commissionRate price priceMin priceMax priceDiscountRate sales ratingStar imageUrl shopId shopName productLink offerLink';

export function shopeeClient({ appId, secret, url = DEFAULT_URL }) {
  if (!appId || !secret) throw new Error('缺少 SHOPEE_APP_ID 或 SHOPEE_SECRET');

  // 錯誤訊息會進公開的 log 和檔案，先把金鑰遮掉
  const scrub = (s) => String(s).split(appId).join('***').split(secret).join('***').slice(0, 300);

  async function gql(query) {
    const payload = JSON.stringify({ query });
    const ts = Math.floor(Date.now() / 1000);
    const signature = createHash('sha256').update(`${appId}${ts}${payload}${secret}`).digest('hex');
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `SHA256 Credential=${appId}, Timestamp=${ts}, Signature=${signature}`,
      },
      body: payload,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { throw new Error(`蝦皮回應無法解析（HTTP ${res.status}）：${scrub(text)}`); }
    if (json.errors?.length) {
      const e = json.errors[0];
      throw new Error(`蝦皮 API 錯誤：${scrub(e.message)}（${e.extensions?.code ?? ''}）`);
    }
    if (!res.ok) throw new Error(`蝦皮 HTTP ${res.status}：${scrub(text)}`);
    return json.data;
  }

  return {
    // sortType：2 = 依銷量，5 = 依分潤率
    async search(keyword, { page = 1, limit = 50, sortType = 2 } = {}) {
      const q = `{ productOfferV2(keyword: ${JSON.stringify(keyword)}, sortType: ${sortType}, page: ${page}, limit: ${limit}) { nodes { ${FIELDS} } } }`;
      const data = await gql(q);
      return data?.productOfferV2?.nodes ?? [];
    },
    async getById(itemId) {
      const q = `{ productOfferV2(itemId: ${Number(itemId)}, page: 1, limit: 1) { nodes { ${FIELDS} } } }`;
      const data = await gql(q);
      return data?.productOfferV2?.nodes?.[0] ?? null;
    },
    // 產生單品分潤連結（蝦皮自己的 s.shopee.tw 連結，不再經過其他縮網址）
    async shortLink(originUrl, subId) {
      const subIds = subId ? `, subIds: [${JSON.stringify(subId)}]` : '';
      const q = `mutation { generateShortLink(input: { originUrl: ${JSON.stringify(originUrl)}${subIds} }) { shortLink } }`;
      const data = await gql(q);
      const link = data?.generateShortLink?.shortLink;
      if (!link) throw new Error('產生分潤連結沒有回傳連結');
      return link;
    },
  };
}
