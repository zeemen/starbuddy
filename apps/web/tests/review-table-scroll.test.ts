// 审核台表格的横向滚动区（specs/table-scroll-focus）：表里没有链接或控件的，一律经 TableScroll 包（可聚焦、角色 region、
// 名称引用表格标题）；直接写 .table-scroll 的只有下面白名单里的几处。静态检查源码，另把源码逐条改坏，确认都会被发现。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REVIEW = fileURLToPath(new URL('../src/app/review/', import.meta.url));
const COMPONENT = 'TableScroll.tsx';
/** 直接写 .table-scroll 的文件 → 理由（每行必有的链接或控件，键盘能进入滚动区）；值是源码里那个元素的标记 */
const HAS_CONTROLS: Record<string, string> = {
  'queue/page.tsx': '<td><a href={`/review/queue/${t.id}`}>',  // 每行一个“查看任务”链接
  'feedback/page.tsx': '<WorklistForm entryId={x.id}',  // 每行一个改状态表单
  'referrals/page.tsx': '<TakeForm id={x.id}',  // 每行一个领取按钮
  'tag-candidates/page.tsx': '<WorklistForm entryId={c.id}',  // 每行一个处理表单
};
/** 必须经 TableScroll 的文件 → 标题 id（源码写法） */
const USES: Record<string, string> = {
  'DiffTable.tsx': '{captionId}',
  'map-versions/[id]/page.tsx': '"changes-caption"',
  'queue/[id]/page.tsx': '"dimensions-caption"',
  'internal-test/page.tsx': '"exits-caption"',
};

type Files = Record<string, string>;
const files: Files = Object.fromEntries((readdirSync(REVIEW, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'))
  .map((f) => [f, readFileSync(REVIEW + f, 'utf8')]));

function problems(src: Files): string[] {
  const out: string[] = [];
  const c = src[COMPONENT] ?? '';
  for (const attr of ['className="table-scroll"', 'role="region"', 'aria-labelledby={captionId}', 'tabIndex={0}']) {
    if (!c.includes(attr)) out.push(`${COMPONENT} 缺 ${attr}`);
  }
  for (const [f, s] of Object.entries(src)) {
    if (f === COMPONENT) continue;
    if (/className="[^"]*\btable-scroll\b/.test(s)) {
      const mark = HAS_CONTROLS[f];
      if (!mark) out.push(`${f} 直接写了 .table-scroll：改用 TableScroll，或说明表里每行都有链接或控件`);
      else if (!s.includes(mark)) out.push(`${f} 在白名单里，但找不到每行的链接或控件`);
    }
    // 每个 TableScroll 引用的 id 恰好有一个同名的表格标题
    const used = [...s.matchAll(/<TableScroll captionId=(\{\w+\}|"[^"]+")>/g)].map((m) => m[1]!);
    if (used.length !== s.split('<TableScroll').length - 1) out.push(`${f} 有 TableScroll 没写 captionId`);
    for (const id of used) if (s.split(`<caption id=${id}>`).length !== 2) out.push(`${f} 的标题 id ${id} 不是恰好一个`);
  }
  for (const [f, id] of Object.entries(USES)) {
    if (!(src[f] ?? '').includes(`<TableScroll captionId=${id}>`)) out.push(`${f} 没有用 TableScroll`);
  }
  return out;
}

test('审核台没有链接或控件的表格都经 TableScroll：可聚焦、有角色与名称', () => {
  assert.deepEqual(problems(files), []);
});

const MUTATIONS: [string, string, string, string][] = [
  ['去掉 tabIndex', COMPONENT, ' tabIndex={0}', ''],
  ['去掉名称', COMPONENT, ' aria-labelledby={captionId}', ''],
  ['去掉角色', COMPONENT, ' role="region"', ''],
  ['差异表改回普通 div', 'DiffTable.tsx', '<TableScroll captionId={captionId}>', '<div className="table-scroll">'],
  ['变化表的标题没有 id', 'map-versions/[id]/page.tsx', '<caption id="changes-caption">', '<caption>'],
  ['逐维分引用了别的 id', 'queue/[id]/page.tsx', '<TableScroll captionId="dimensions-caption">', '<TableScroll captionId="changes-caption">'],
  ['白名单里的表去掉了每行的链接', 'queue/page.tsx', '<td><a href={`/review/queue/${t.id}`}>', '<td><a>'],
];
for (const [name, file, from, to] of MUTATIONS) {
  test(`变异被发现：${name}`, () => {
    const s = files[file] ?? '';
    assert.equal(s.split(from).length, 2, `变异原文不存在或不唯一：${from}`);
    assert.notDeepEqual(problems({ ...files, [file]: s.replace(from, to) }), []);
  });
}
