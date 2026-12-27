// 云上试用环境的入口（specs/t4-cloud-trial）：HTTPS + 访问口令，之后才转给只监听回环的前端。只服务合成数据的 test 模式。
// 没有通过口令的请求一个字节都到不了应用。自带三页：口令页、试用账号与验证码页、其余全部转发。只用 Node 标准库。
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { staff } from './trial-staff.mjs';

const need = (k) => { const v = process.env[k]; if (!v) throw new Error(`缺 ${k}`); return v; };
const HOST = need('TRIAL_HOST'); // 浏览器地址栏里的主机（公网 IP，可带端口）
const PASSWORD = need('TRIAL_PASSWORD');
if (PASSWORD.length < 16) throw new Error('TRIAL_PASSWORD 至少 16 位（由 trial-cloud.sh 随机生成）');
const [CERT, KEY, ACCOUNTS, STAFF, CODES] = ['TRIAL_CERT_FILE', 'TRIAL_KEY_FILE', 'TRIAL_ACCOUNTS_FILE', 'TRIAL_STAFF_FILE', 'TRIAL_CODES_FILE'].map(need);
const PORT = Number(process.env.TRIAL_PORT ?? 3443);
const UP = { host: '127.0.0.1', port: Number(process.env.TRIAL_UPSTREAM_PORT ?? 3000) };
const UP_ORIGIN = 'http://127.0.0.1:3000'; // BFF 在 test 模式认的壳来源
const COOKIE = '__Host-sb_trial';
const TTL = 7 * 24 * 3600;

const sha = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(sha(a), sha(b));
const sign = (exp) => createHmac('sha256', sha(`sb-trial:${PASSWORD}`)).update(String(exp)).digest('base64url');
const cookies = (req) => (req.headers.cookie ?? '').split(';').map((c) => c.trim()).filter(Boolean);
function authed(req) {
  const v = cookies(req).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
  const [exp, mac] = v.split('.');
  return /^\d{1,12}$/.test(exp ?? '') && Number(exp) > Date.now() / 1000 && same(mac ?? '', sign(exp));
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function page(res, status, title, body, extra = {}) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", ...extra,
  }).end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.7 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1c2333}td,th{padding:.45rem .6rem;border-bottom:1px solid #ccd;text-align:left}
input,button{font:inherit;padding:.5rem .8rem}code{font-size:1.15em;white-space:nowrap}</style><h1>${title}</h1>${body}</html>`);
}
const loginPage = (res, status, note = '') => page(res, status, '魁星点斗 · 试用环境', `<p>内部试用，账号都是虚构的。请勿填写真实姓名、手机号或学校。</p>${note && `<p role="alert"><strong>${note}</strong></p>`}
<form method="post" action="/__trial/login"><label>访问口令 <input name="password" type="password" autocomplete="current-password" required autofocus></label> <button>进入</button></form>`);

function codesPage(res) {
  const latest = new Map();
  let text = '';
  try { text = readFileSync(CODES, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; } // 还没有人取过验证码
  for (const l of text.split('\n')) {
    try { const m = JSON.parse(l); latest.set(m.phone, m.code); } catch { /* 空行，或正写到一半的最后一行 */ }
  }
  const rows = readFileSync(ACCOUNTS, 'utf8').split('\n').filter(Boolean).map((l) => {
    const [phone, what, path] = l.split('\t');
    return `<tr><td><code>${esc(phone)}</code></td><td>${esc(what)}${path ? `<br><a href="${esc(path)}">打开</a>` : ''}</td><td><code>${esc(latest.get(phone) ?? '—')}</code></td></tr>`;
  });
  const teachers = staff(STAFF).map((s) => `<tr><td><code>${esc(s.login)}</code></td><td><code>${esc(s.password)}</code></td><td>${esc(s.what)}</td><td><code>${esc(s.code)}</code></td></tr>`);
  page(res, 200, '试用账号与验证码', `<h2>家长与学生</h2><p>1. 选一个账号，到<a href="/login" target="_blank" rel="noopener">登录页</a>填号码，点“获取验证码”。2. 回到本页，验证码会在 5 秒内出现（5 分钟内有效）。</p>
<table><tr><th>号码</th><th>看什么</th><th>最近的验证码</th></tr>${rows.join('')}</table>
<h2>审核台（工作人员用）</h2>
<p>到<a href="/review/login" target="_blank" rel="noopener">审核台登录页</a>填登录名、口令和下面的 6 位码。6 位码每 30 秒换一次，每个只能用一次；提示不对就等下一个。</p>
<table><tr><th>登录名</th><th>口令</th><th>看什么</th><th>现在的 6 位码</th></tr>${teachers.join('')}</table>
<h3>走一遍真题诊断</h3>
<p>1. 用 +99900000105 登录，点“打开学生模式”，到科目“数学”里点“诊断”，故意做错几道。2. 这些是题库里的真题，还没有经过老师审核，所以判分要先由老师看过：
用审核台账号登录，打开“复核队列”，选数学，逐条领取“判分”任务，结案码选“维持原结果”。3. 约一分钟后回到学生页面，打开“错题再练”，就能接着练同一知识点的题。
发现题目不对，请截图发回来，附上审核台任务里写的题号。</p>
<h3>走一遍转介跟进</h3>
<p>1. 用 +99900000109 登录，点“打开学生模式”，再打开“点点”，随便打一道题发出去。2. 点“不是题目，想找人说说”。
3. 用审核台账号登录，打开“转介跟进”，领取那一条，再选处理结果。试用环境没有接模型，点点认不出题目，所以打题目进去都会出选择卡。</p>
<p>账号是大家共用的，别人的操作你也会看到。同一号码每分钟 1 次、每天 10 次验证码。请勿填写任何真实信息。</p>`, { refresh: '5' });
}

function login(req, res) {
  if (req.headers.origin !== `https://${HOST}`) return loginPage(res, 403, '请从本页提交口令');
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (d) => { body += d; if (body.length > 1024) req.destroy(); });
  req.on('end', () => {
    if (!same(new URLSearchParams(body).get('password')?.trim() ?? '', PASSWORD)) return void setTimeout(() => loginPage(res, 401, '口令不对'), 500);
    const exp = Math.floor(Date.now() / 1000) + TTL;
    res.writeHead(303, { location: '/__trial/', 'cache-control': 'no-store',
      'set-cookie': `${COOKIE}=${exp}.${sign(exp)}; Path=/; Max-Age=${TTL}; HttpOnly; Secure; SameSite=Lax` }).end();
  });
}

const HOP = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer', 'upgrade'];
function forward(req, res) {
  const headers = { ...req.headers };
  for (const k of Object.keys(headers)) if (HOP.includes(k) || k.startsWith('x-forwarded-') || k === 'forwarded') delete headers[k];
  headers.host = `127.0.0.1:${UP.port}`;
  // 来源校验在应用里照常：只有“来自本站页面”换成应用认的来源，其余原样带过去、由应用拒绝
  if (headers.origin === `https://${HOST}`) headers.origin = UP_ORIGIN;
  headers['x-real-ip'] = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  headers.cookie = cookies(req).filter((c) => !c.startsWith(`${COOKIE}=`)).join('; ');
  const up = http.request({ ...UP, method: req.method, path: req.url, headers }, (r) => {
    const h = { ...r.headers };
    for (const k of HOP) delete h[k];
    if (h.location?.startsWith(`${UP_ORIGIN}/`)) h.location = h.location.slice(UP_ORIGIN.length);
    if (h['set-cookie']) h['set-cookie'] = h['set-cookie'].map((c) => (/;\s*secure/i.test(c) ? c : `${c}; Secure`));
    h['x-robots-tag'] = 'noindex, nofollow';
    res.writeHead(r.statusCode, h);
    r.pipe(res);
    r.on('error', () => res.destroy());
  });
  up.on('error', () => (res.headersSent ? res.destroy() : page(res, 502, '暂时打不开', '<p>服务正在启动或已停止，请稍后刷新。</p>')));
  res.on('close', () => up.destroy());
  req.pipe(up);
}

const server = https.createServer({ cert: readFileSync(CERT), key: readFileSync(KEY), minVersion: 'TLSv1.2' }, (req, res) => {
  res.on('error', () => {});
  if (req.headers.host !== HOST) return void res.writeHead(421).end();
  const path = req.url.split('?')[0];
  if (path === '/__trial/login') return req.method === 'POST' ? login(req, res) : loginPage(res, 200);
  if (!authed(req)) {
    if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html')) return void res.writeHead(303, { location: '/__trial/login', 'cache-control': 'no-store' }).end();
    return void res.writeHead(401, { 'cache-control': 'no-store' }).end();
  }
  if (path === '/__trial/' || path === '/__trial') return codesPage(res);
  forward(req, res);
});
server.maxConnections = 500; // 没有口令的人也能建连接：超出的直接断开，不占内存
server.listen(PORT, process.env.TRIAL_LISTEN ?? '0.0.0.0', function () { console.log(`trial-gateway: 监听 ${this.address().port}`); });
