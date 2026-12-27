// 试用环境的合成教研账号（specs/trial-review-console）：读 trial-staff.tsv，算出当前的 6 位码（RFC 6238，与 platform.staff_totp 相同）。
// 云上试用机的入口页引用它；本机试用由 trial.sh staff 直接运行。口令与密钥都是种子里的合成值（db/seeds/dev/review-synthetic.sql），只在一次性库里有效。
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function totp(secretHex, seconds) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(seconds / 30)));
  const h = createHmac('sha1', Buffer.from(secretHex, 'hex')).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const staff = (file, seconds = Date.now() / 1000) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
  const [login, password, secret, what] = l.split('\t');
  return { login, password, what, code: totp(secret, seconds) };
});

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const s of staff(process.argv[2])) console.log(`  ${s.login}  口令 ${s.password}  6 位码 ${s.code}  ${s.what}`);
}
