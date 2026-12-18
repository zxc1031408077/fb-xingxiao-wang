// 由 FB_PAGE_TOKEN 取得粉專權杖：本身是粉專權杖就直接用；
// 是個人權杖（USER）就用 /me/accounts 換出粉專權杖（長效個人權杖換出的粉專權杖不會過期）。
export async function resolvePage(token, { ver = 'v22.0', pageId = '' } = {}) {
  const base = `https://graph.facebook.com/${ver}`;
  const get = async (path, params) => {
    const u = new URL(`${base}/${path}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const j = await (await fetch(u)).json().catch(() => ({}));
    if (j.error) throw new Error(`FB ${j.error.code ?? ''}: ${String(j.error.message ?? '').split(token).join('***').slice(0, 200)}`);
    return j;
  };
  const dbg = (await get('debug_token', { input_token: token, access_token: token })).data ?? {};
  if (dbg.type === 'PAGE') {
    const me = await get('me', { fields: 'id,name', access_token: token });
    return { id: me.id, name: me.name, token, via: 'page-token' };
  }
  const acc = await get('me/accounts', { fields: 'id,name,access_token,tasks', limit: '100', access_token: token });
  const pages = acc.data ?? [];
  const pick = pageId ? pages.find((p) => p.id === pageId) : pages.length === 1 ? pages[0] : null;
  if (!pick) {
    const err = new Error(pages.length ? `user token manages ${pages.length} pages; set page_id` : 'user token manages no pages');
    err.pages = pages.map((p) => ({ id: p.id, name: p.name }));
    throw err;
  }
  return { id: pick.id, name: pick.name, token: pick.access_token, via: 'user-token', tasks: pick.tasks };
}
