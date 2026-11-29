// 构建产物检查（spec 验收“不缓存、不外链”）：.next/ 里没有加载外部资源的引用（白名单为空）。
// 只查“会被浏览器自动加载”的写法：CSS 的 url(http…) 与 @import、HTML 的 src / srcset / poster 与 <link href> 指向外部、
// 以及脚本里的 importScripts / new Worker / fetch("http…")。命名空间字符串（http://www.w3.org/2000/svg）
// 与 React 报错信息里的文档链接不会被加载，不算外链。运行时的真实请求由 e2e 的“所有请求都是同源”兜底。
// 需要先 next build；make web-test 先构建再跑本测试。
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const NEXT = fileURLToPath(new URL('../.next', import.meta.url));
const BUILT = existsSync(join(NEXT, 'BUILD_ID'));
/** 打包器把非 ASCII 字符串写成反斜杠 u 加四位小写十六进制的写法 */
const escapeUnicode = (s: string): string =>
  [...s].map((c) => (c.charCodeAt(0) < 128 ? c : `${String.fromCharCode(92)}u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)).join('');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? (name === 'cache' ? [] : files(p)) : [p];
  });
}

test('构建产物里没有外部资源引用', { skip: BUILT ? false : '没有 .next 构建产物（先 next build）' }, () => {
  const offenders: string[] = [];
  const LOCAL = /^(https?:)?\/\/(127\.0\.0\.1|localhost)(:|\/)/;
  for (const p of files(NEXT)) {
    if (!/\.(css|html|js|json|rsc|txt)$/.test(p)) continue;
    const text = readFileSync(p, 'utf8');
    const refs = [
      ...text.matchAll(/url\(\s*['"]?((?:https?:)?\/\/[^)'"\s]+)/g),
      ...text.matchAll(/@import\s+(?:url\()?['"]?((?:https?:)?\/\/[^)'"\s;]+)/g),
      ...text.matchAll(/\b(?:src|srcset|poster)=\\?["']((?:https?:)?\/\/[^"'\\\s]+)/g),
      // href 只看 <link>（样式、预加载、图标会被自动加载）；<a href> 是用户点击的链接，不是资源
      ...text.matchAll(/<link\b[^>]*?\bhref=\\?["']((?:https?:)?\/\/[^"'\\\s]+)/g),
      ...text.matchAll(/(?:importScripts|new Worker|fetch)\(\s*["'`]((?:https?:)?\/\/[^"'`]+)/g),
    ].map((m) => m[1]!).filter((u) => !LOCAL.test(u));
    for (const u of refs) offenders.push(`${relative(NEXT, p)}: ${u}`);
  }
  assert.deepEqual(offenders, []);
});

// 开发专用页面（冲刺 2-L 探针演示页 /dev/probe，文件名 page.dev.tsx）不在生产构建里：路由表里没有、服务端产物里没有、
// 任何产物里都没有演示页的文案与标记。端到端的测试构建输出到单独的 .next-e2e（scripts/e2e.sh），.next 永远是生产构建，
// 这项检查不再有“测试构建就跳过”的出口。
test('生产构建里没有开发专用页面（探针演示页、数学诊断演示页、符号样张页）', {
  skip: BUILT ? false : '没有 .next 构建产物（先 next build）',
}, () => {
  const routes = JSON.parse(readFileSync(join(NEXT, 'app-path-routes-manifest.json'), 'utf8')) as Record<string, string>;
  assert.ok(Object.keys(routes).length > 0, '路由表为空，检查不到东西');
  assert.deepEqual(Object.values(routes).filter((r) => r.startsWith('/dev/')), []);
  assert.ok(!existsSync(join(NEXT, 'server', 'app', 'dev', 'probe')));
  assert.ok(!existsSync(join(NEXT, 'server', 'app', 'dev', 'diagnosis')));  // 数学诊断演示页（SIE-02a）
  assert.ok(!existsSync(join(NEXT, 'server', 'app', 'dev', 'star-glyphs')));  // 符号样张页（4-H H2 起只在开发构建里）
  assert.ok(!existsSync(join(NEXT, 'server', 'app', 'dev', 'first-report')));  // 首份报告演示页（SIE-02b 第二步 PR 2）
  assert.ok(!existsSync(join(NEXT, 'server', 'app', 'dev', 'stage')));  // 舞台样张页（specs/stage-whiteboard-step1）
  assert.ok(!existsSync(join(NEXT, 'server', 'app', 'dev', 'lesson-preview')));  // 讲评课草稿预览页（specs/lesson-preview-dev）
  const markers = ['探针演示', '\\u63a2\\u9488\\u6f14\\u793a', 'probe-demo', 'page.dev', 'first-report-page', 'data-report-verify',
    // 数学诊断演示页：页面标题、说明与 testid。诊断组件本身（含结束页文案“老师会看你的过程”）自 specs/diagnosis-student-entry 起
    // 随学生端正式做题页进入生产构建（运行时由前端开关 STARBUDDY_DIAGNOSIS_UI 决定是否可达），不再作为演示页的标记
    '数学诊断演示', '\\u6570\\u5b66\\u8bca\\u65ad\\u6f14\\u793a', 'diagnosis-page', ...['只用于本地开发与测试'].flatMap((s) => [s, escapeUnicode(s)]),
    '星形符号样张',
    // 舞台样张页：页面标记与合成样例标题（原文与 \u 转义两种写法）。白板本身（packages/stage，属性名 data-stage-part 等）自
    // specs/stage-production-build 起随讲评课页面进入生产构建（运行时由前端开关 STARBUDDY_LESSON 决定是否可达），不再作为标记
    'data-stage-page', 'data-stage-demo', ...['舞台样张', '（合成样例）一元一次方程'].flatMap((s) => [s, escapeUnicode(s)]),
    // 讲评课草稿预览页（specs/lesson-preview-dev）：页面与预览组件的标记、标题与水印。播放组件本身随讲评课页面进入生产构建，不作为标记
    'data-lesson-preview', 'aya-lesson-pack/1', ...['讲评课草稿预览', '本机草稿'].flatMap((s) => [s, escapeUnicode(s)])];
  const hits = files(NEXT).filter((p) => /\.(css|html|js|json|rsc|txt)$/.test(p))  // 不查 .map：源码映射里带注释原文
    .filter((p) => { const t = readFileSync(p, 'utf8'); return markers.some((m) => t.includes(m)); })
    .map((p) => relative(NEXT, p));
  assert.deepEqual(hits, []);
});

// 讲评课页面（specs/stage-production-build）：普通页面，生产构建里有这个路由，并且已经把 packages/stage 的白板编进产物
// （构建与开发阶段 Turbopack 根目录放到仓库根，next.config.ts）。是否可达由运行时开关决定，staging、pilot、生产一律 404。
test('生产构建里有讲评课页面，白板随它编进产物', { skip: BUILT ? false : '没有 .next 构建产物（先 next build）' }, () => {
  const routes = JSON.parse(readFileSync(join(NEXT, 'app-path-routes-manifest.json'), 'utf8')) as Record<string, string>;
  assert.ok(Object.values(routes).includes('/s/[studentId]/learn/[subject]/lesson/[lessonId]'));
  const withBoard = files(NEXT).filter((p) => /\.js$/.test(p)).filter((p) => readFileSync(p, 'utf8').includes('data-stage-part'));
  assert.ok(withBoard.length > 0, '产物里找不到白板（data-stage-part）');
});

// 开发身份桩（4-H H2 删除）：生产构建里找不到它的任何痕迹——请求头名、cookie 名、开关名、开发登录与写 cookie 的路由、
// 合成账号列表里的账号 ID。
test('生产构建里没有开发身份桩的痕迹', { skip: BUILT ? false : '没有 .next 构建产物（先 next build）' }, () => {
  const routes = JSON.parse(readFileSync(join(NEXT, 'app-path-routes-manifest.json'), 'utf8')) as Record<string, string>;
  assert.deepEqual(Object.values(routes).filter((r) => r.startsWith('/dev') || r.startsWith('/star-map')), []);
  const markers = ['x-dev-account-id', 'sb_dev_account', 'STARBUDDY_DEV_AUTH', '/dev/login', '/dev/session', 'SYNTHETIC_ACCOUNTS',
    '5a000000-0000-4000-8000-0000000000b1', '5a000000-0000-4000-8000-0000000000a1', 'devAccountFromCookie'];
  const hits = files(NEXT).filter((p) => !p.endsWith('.map'))
    .filter((p) => { const t = readFileSync(p, 'utf8'); return markers.some((m) => t.includes(m)); })
    .map((p) => relative(NEXT, p));
  assert.deepEqual(hits, []);
});
