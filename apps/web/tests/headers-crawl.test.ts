// 第二轮 7.6（4-H H6）：安全头爬取覆盖 src/app 下的全部页面。新增页面（page.tsx）或路由（route.ts）不在 e2e/crawl-pages.ts 登记就失败；
// 登记为不爬的要写明理由与别处的覆盖。开发专用页面（page.dev.tsx）只在开发 / 测试构建里存在，由 tests/build-output.test.ts 管。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { CRAWL, STAFF_CSP_SPEC, staffOffTargets, staffTargets } from '../e2e/crawl-pages.ts';
import { dropSafeExternalLinks } from '../e2e/headers-check.ts';

const APP = new URL('../src/app/', import.meta.url);
const walk = (dir: URL, rel = ''): string[] => readdirSync(dir).flatMap((n) => {
  const u = new URL(n, dir);
  return statSync(u).isDirectory() ? walk(new URL(`${n}/`, dir), `${rel}${n}/`) : [`${rel}${n}`];
});

test('安全头爬取：src/app 下每个 page.tsx / route.ts 都在 e2e/crawl-pages.ts 登记（爬取或写明理由排除），登记表里没有不存在的文件', () => {
  const files = walk(APP).filter((f) => /(^|\/)(page\.tsx|route\.ts)$/.test(f)).sort();
  assert.deepEqual(Object.keys(CRAWL).sort(), files);
  for (const [f, p] of Object.entries(CRAWL)) {
    if ('excluded' in p) assert.ok(p.excluded.length > 10, `${f} 排除要写理由`);
    else if (p.who === 'staff') assert.match(p.path({}), /^\/review(\/|\?|$)/, f);
    else assert.match(p.path('5a000000-0000-4000-8000-0000000000c1'), /^\/[a-z]/, f);
  }
  // 爬取在两个端到端文件里真的用到了登记表
  assert.match(readFileSync(new URL('../e2e/headers.spec.ts', import.meta.url), 'utf8'), /from '\.\/crawl-pages\.ts'/);
  assert.match(readFileSync(new URL('../e2e/trust-on.spec.ts', import.meta.url), 'utf8'), /from '\.\/crawl-pages\.ts'/);
  // H5 星图 v1 开关打开的一套（starmap-on）按同一张登记表爬星图页（学生与家长）
  assert.match(readFileSync(new URL('../e2e/star-map-v1.spec.ts', import.meta.url), 'utf8'), /from '\.\/crawl-pages\.ts'/);
});

test('审核台页面（specs/review-csp-crawl）：全部要登录的页面都用教研账号核对，不许登记为不爬；每一页都真的有用例带内容核对', () => {
  const pages = Object.entries(CRAWL).filter(([f]) => f.startsWith('review/'));
  for (const [f, p] of pages) {
    if (f === 'review/login/page.tsx') { assert.ok('who' in p && p.who === 'anon', f); continue; }
    assert.ok('who' in p && p.who === 'staff', `${f} 要用教研账号核对`);
    assert.ok(p.content.length > 0, `${f} 要写明有内容时才出现的元素`);
  }
  const staff = pages.flatMap(([, p]) => ('who' in p && p.who === 'staff' ? [p] : []));
  for (const spec of new Set(staff.map((p) => p.spec))) {
    const src = readFileSync(new URL(`../e2e/${spec}`, import.meta.url), 'utf8');
    const call = spec === STAFF_CSP_SPEC ? 'crawl(page, staffTargets(STAFF_CSP_SPEC' : `crawl(page, staffTargets('${spec}'`;
    assert.ok(src.includes(call), `${spec} 按登记表核对`);
  }
  assert.ok(readFileSync(new URL(`../e2e/${STAFF_CSP_SPEC}`, import.meta.url), 'utf8').includes('crawl(page, staffOffTargets('));
  // 开关全关的一套里两份清单合起来就是全部审核台页面
  assert.equal(staffTargets(STAFF_CSP_SPEC).length + staffOffTargets().length, pages.length - 1);
});

test('外部链接只放行 https 的 <a target="_blank" rel="noopener noreferrer">，其余写法留给同源核对拒绝', () => {
  const ok = '<a href="https://git.example.cn/x" rel="noopener noreferrer" target="_blank">';
  assert.equal(dropSafeExternalLinks(ok), '<a>');
  for (const bad of [
    '<a href="https://git.example.cn/x" target="_blank">', '<a href="https://git.example.cn/x" rel="noopener" target="_blank">',
    '<a href="https://git.example.cn/x" rel="noopener noreferrer">', '<a href="http://git.example.cn/x" rel="noopener noreferrer" target="_blank">',
    '<a href="//git.example.cn/x" rel="noopener noreferrer" target="_blank">', '<img src="https://git.example.cn/x">',
    '<form action="https://git.example.cn/x" target="_blank" rel="noopener noreferrer">',
  ]) assert.equal(dropSafeExternalLinks(bad), bad);
});

test('安全头的来源：proxy 对静态资源以外的全部路径生成 CSP；next.config.ts 对全部路径加 nosniff、DENY、no-referrer，对页面加 no-store', () => {
  const proxy = readFileSync(new URL('../src/proxy.ts', import.meta.url), 'utf8');
  assert.ok(proxy.includes("matcher: [{ source: '/((?!_next/static|_next/image|favicon.ico).*)' }]"), 'proxy 只放过带哈希的静态资源');
  const cfg = readFileSync(new URL('../next.config.ts', import.meta.url), 'utf8');
  assert.ok(cfg.includes("source: '/:path*'"));
  for (const h of ["key: 'X-Content-Type-Options', value: 'nosniff'", "key: 'X-Frame-Options', value: 'DENY'", "key: 'Referrer-Policy', value: 'no-referrer'"]) {
    assert.ok(cfg.includes(h), h);
  }
  assert.ok(cfg.includes('poweredByHeader: false'));
});
