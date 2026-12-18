// 只讀取、不發文：檢查 FB_PAGE_TOKEN 是哪個粉專、有哪些權限、何時過期，加密存到 data 分支
import { seal } from '../src/seal.mjs';
import { resolvePage } from '../src/fb.mjs';

const token = process.env.FB_PAGE_TOKEN;
const ver = process.env.FB_GRAPH_VERSION || 'v22.0';
const base = `https://graph.facebook.com/${ver}`;
const scrub = (s) => (token ? String(s).split(token).join('***') : String(s)).slice(0, 300);

const out = { checkedAt: new Date().toISOString(), ok: false };

async function get(path, params) {
  const u = new URL(`${base}/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u);
  const json = await res.json().catch(() => ({}));
  if (json.error) throw new Error(`${json.error.type ?? ''} ${json.error.code ?? ''}：${scrub(json.error.message ?? '')}`);
  return json;
}

try {
  if (!token) throw new Error('缺少 FB_PAGE_TOKEN');
  const me = await get('me', { fields: 'id,name', access_token: token });
  out.id = me.id;
  out.name = me.name;
  const dbg = (await get('debug_token', { input_token: token, access_token: token })).data ?? {};
  out.tokenType = dbg.type ?? null; // 粉專權杖應該是 PAGE
  out.isValid = dbg.is_valid ?? null;
  out.expiresAt = dbg.expires_at ? (dbg.expires_at === 0 ? 'never' : new Date(dbg.expires_at * 1000).toISOString()) : 'never';
  out.dataAccessExpiresAt = dbg.data_access_expires_at ? new Date(dbg.data_access_expires_at * 1000).toISOString() : null;
  out.scopes = dbg.scopes ?? [];
  const need = ['pages_manage_posts', 'pages_read_engagement', 'pages_manage_engagement'];
  out.missingScopes = need.filter((s) => !out.scopes.includes(s));
  if (out.tokenType === 'USER') {
    try {
      const page = await resolvePage(token, { ver });
      const pd = (await get('debug_token', { input_token: page.token, access_token: page.token })).data ?? {};
      out.page = { id: page.id, name: page.name, tasks: page.tasks, tokenType: pd.type, expiresAt: pd.expires_at ? new Date(pd.expires_at * 1000).toISOString() : 'never', scopes: pd.scopes };
      out.ok = pd.type === 'PAGE' && pd.is_valid !== false && !out.missingScopes.includes('pages_manage_posts');
    } catch (e) { out.pageError = e.message; out.pages = e.pages; }
  } else {
    out.ok = out.tokenType === 'PAGE' && out.isValid !== false;
  }
} catch (e) {
  out.error = e.message;
}

// 公開 log 不印粉專名稱或編號
console.log(`fb token check: ${out.ok ? 'ok' : 'not ok'}`);
await seal('fb-check', out);
