// 本機解密：node tools/open-results.mjs <私鑰路徑> <檔案.enc>
import { readFileSync } from 'node:fs';
import { privateDecrypt, createDecipheriv, constants } from 'node:crypto';
const [keyPath, file] = process.argv.slice(2);
const box = JSON.parse(readFileSync(file, 'utf8'));
const key = privateDecrypt({ key: readFileSync(keyPath, 'utf8'), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(box.k, 'base64'));
const dc = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
dc.setAuthTag(Buffer.from(box.tag, 'base64'));
process.stdout.write(Buffer.concat([dc.update(Buffer.from(box.d, 'base64')), dc.final()]).toString('utf8') + '\n');
