// 把結果加密後才存進公開倉庫：AES-256-GCM 加密內容，再用 RSA 公鑰包住 AES 金鑰。
// 只有持有私鑰的人能解開，公開倉庫裡看不到內容。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { publicEncrypt, randomBytes, createCipheriv, constants } from 'node:crypto';

export async function seal(name, obj) {
  const pub = await readFile(new URL('../keys/results_public.pem', import.meta.url), 'utf8');
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const d = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  const k = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
  const box = { v: 1, k: k.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), d: d.toString('base64') };
  await mkdir(new URL('../out/', import.meta.url), { recursive: true });
  await writeFile(new URL(`../out/${name}.enc`, import.meta.url), JSON.stringify(box) + '\n');
}
