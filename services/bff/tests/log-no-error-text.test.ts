// 应用日志不记异常文字（specs/log-no-db-error-text）：迁移 0061 把幂等键、usage_id 等标识从库报错的主消息移进了 DETAIL；
// 日志脱敏只遮 UUID，不遮非 UUID 的幂等键。谁把错误对象或它的文字写进日志，标识就经日志带出。所以约定：日志只记 SQLSTATE 与异常类名。
// 本测试静态扫 src/**/*.ts：catch (x) { … } 与 .catch((x) => …) 绑定的名字 x，在同一块里出现在日志调用的参数中时，只许
//   x.code（SQLSTATE 或本仓错误编码）、x.name、x.constructor.name、x instanceof …、typeof x；
// 其余写法（x.message、x.detail、x.hint、x.stack、String(x)、`${x}`、JSON.stringify(x)、直接传 x、(x as Error).message 等）一律拦。
// 日志调用：emit、note（ctx.note / note?.）、observe、refuse（main.ts 启动拒绝，经 emit）、log（server / trust-routes 的访问日志函数）、
// warn / #warn（staging OTP）、console.*。
// 扫不到的：先赋给别的变量再写进日志（const m = e.message; note('detail', m)）；评审把关。
// 豁免：catch 那一行带注释 “log-text-ok: 理由”，并且对应的 try 块里不碰库（没有 query(、pool、withAccount、withTx、connect(）。
// 只给启动时的配置拒绝用：那里的消息是本仓写的配置说明，运维据此改配置。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const BFF = fileURLToPath(new URL('..', import.meta.url));
const files = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(n) ? [p] : [];
});

/** 把字符串字面量与注释的内容换成空格（长度不变），模板字符串只留 ${…} 里的表达式；括号匹配与找名字都在这份上做 */
export function blank(src: string): string {
  const out = src.split('');
  const stack: ('code' | 'tpl')[] = ['code'];
  const depth: number[] = [0];  // 每层 ${ 里的花括号深度
  let i = 0;
  const wipe = (a: number, b: number) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  while (i < src.length) {
    const mode = stack[stack.length - 1];
    const c = src[i]!;
    if (mode === 'tpl') {
      if (c === '\\') { wipe(i, i + 2); i += 2; continue; }
      if (c === '`') { stack.pop(); depth.pop(); i += 1; continue; }
      if (c === '$' && src[i + 1] === '{') { stack.push('code'); depth.push(0); i += 2; continue; }
      wipe(i, i + 1); i += 1; continue;
    }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; wipe(i, end); i = end; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; wipe(i, end); i = end; continue; }
    if (c === '\'' || c === '"') {
      let k = i + 1;
      while (k < src.length && src[k] !== c && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
      wipe(i + 1, k); i = k + 1; continue;
    }
    if (c === '`') { stack.push('tpl'); depth.push(0); i += 1; continue; }
    if (c === '{') depth[depth.length - 1]! += 1;
    if (c === '}') {
      if (depth[depth.length - 1] === 0 && stack.length > 1) { stack.pop(); depth.pop(); i += 1; continue; }  // ${ … } 收尾
      depth[depth.length - 1]! -= 1;
    }
    i += 1;
  }
  return out.join('');
}

const PAIRS: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
/** 已 blank 的文本里，从 open 处的括号找到匹配的收尾位置；找不到返回 -1 */
function close(code: string, open: number): number {
  const want: string[] = [];
  for (let i = open; i < code.length; i++) {
    const c = code[i]!;
    if (c in PAIRS) want.push(PAIRS[c]!);
    else if (c === ')' || c === '}' || c === ']') {
      if (want.pop() !== c) return -1;
      if (want.length === 0) return i;
    }
  }
  return -1;
}

interface Block { name: string; start: number; end: number; catchAt: number }
/** catch (x) { … } 与 .catch((x) => …) / .catch(x => …)：绑定名与块（或箭头函数体）的范围 */
export function catchBlocks(code: string): Block[] {
  const out: Block[] = [];
  for (const m of code.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*(?::[^)]*)?\)\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const end = close(code, open);
    if (end > 0) out.push({ name: m[1]!, start: open, end, catchAt: m.index });
  }
  for (const m of code.matchAll(/\.catch\s*\(\s*(?:\(\s*([A-Za-z_$][\w$]*)\s*(?::[^)]*)?\)|([A-Za-z_$][\w$]*))\s*=>/g)) {
    const open = m.index + m[0].indexOf('(');
    const end = close(code, open);
    if (end > 0) out.push({ name: (m[1] ?? m[2])!, start: open, end, catchAt: m.index });
  }
  return out;
}

const LOG_CALL = /(?<![\w$.#])(?:[A-Za-z_$][\w$]*\s*\??\.\s*)*(#warn|emit|note|observe|refuse|log|warn|console\s*\.\s*\w+)\s*(?:\?\.)?\s*\(/g;
const SAFE_PROP = new Set(['code', 'name']);

/** 日志调用参数里 name 的一次出现是否放行：x.code、x.name、x.constructor.name、x instanceof …、typeof x、(x as T).code */
function safeUse(code: string, at: number, name: string): boolean {
  if (/\btypeof\s*$/.test(code.slice(Math.max(0, at - 16), at))) return true;
  let rest = code.slice(at + name.length);
  if (/^\s+instanceof\b/.test(rest)) return true;
  const cast = /^\s+as\s+[^)]*\)/.exec(rest);
  if (cast) rest = rest.slice(cast[0].length);
  const prop = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(rest);
  if (!prop) return false;
  if (SAFE_PROP.has(prop[1]!)) return true;
  return prop[1] === 'constructor' && /^\s*\??\.\s*name\b/.test(rest.slice(prop[0].length));
}

export interface Finding { line: number; name: string; text: string }
/** 一份源码里违反约定的出现（行号、绑定名、所在日志调用的开头）；exempt 收到带“log-text-ok: 理由”且 try 块不碰库的 catch 行号 */
export function scan(src: string, exempt: number[] = [], badExempt: number[] = []): Finding[] {
  const code = blank(src);
  const lineOf = (i: number) => src.slice(0, i).split('\n').length;
  const out: Finding[] = [];
  for (const b of catchBlocks(code)) {
    const catchLine = lineOf(b.catchAt);
    const lineText = src.split('\n')[catchLine - 1] ?? '';
    const mark = /log-text-ok:\s*(\S.{3,})/.exec(lineText);
    if (mark) {
      if (tryTouchesDb(code, b.catchAt)) badExempt.push(catchLine);
      else { exempt.push(catchLine); continue; }
    }
    const body = code.slice(b.start, b.end + 1);
    const seen = new Set<number>();
    for (const c of body.matchAll(LOG_CALL)) {
      const open = b.start + c.index + c[0].length - 1;
      if (seen.has(open) || /^Math\s*\./.test(c[0])) continue;
      seen.add(open);
      const end = close(code, open);
      if (end < 0) continue;
      const args = code.slice(open + 1, end);
      for (const u of args.matchAll(new RegExp(`(?<![\\w$.])${b.name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))) {
        if (/[{,]\s*$/.test(args.slice(0, u.index)) && /^\s*:(?!:)/.test(args.slice(u.index + b.name.length))) continue;  // { e: … } 的键名
        if (!safeUse(args, u.index, b.name)) {
          out.push({ line: lineOf(open + 1 + u.index), name: b.name, text: src.slice(open - c[0].length + 1, Math.min(end + 1, open + 80)).trim() });
        }
      }
    }
  }
  return out;
}

/** catch 前面那个 try 块里有没有碰库的写法 */
function tryTouchesDb(code: string, catchAt: number): boolean {
  const brace = code.lastIndexOf('}', catchAt);
  for (const m of code.slice(0, brace).matchAll(/\btry\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    if (close(code, open) === brace) return /\.query\s*\(|\bpool\b|\bwithAccount\b|\bwithTx\b|\bconnect\s*\(/.test(code.slice(open, brace));
  }
  return true;  // 找不到对应的 try：按碰库处理（豁免不成立）
}

// 正反例（内联样例，不读 src）：每条反例都要被拦，每条正例都要放行
const BAD: string[] = [
  `try { await q(); } catch (e) { ctx.note('detail', (e as Error).message); }`,
  `try { await q(); } catch (err) { note('detail', err.detail); }`,
  `try { await q(); } catch (e) { emit('warn', { event: 'x', detail: (e as { hint?: string }).hint }); }`,
  `try { await q(); } catch (e) { emit('error', { event: 'x', msg: String(e) }); }`,
  'try { await q(); } catch (e) { emit(\'error\', { event: \'x\', msg: `failed: ${e}` }); }',
  `try { await q(); } catch (e) { log({ event: 'x', note: JSON.stringify(e) }); }`,
  `try { await q(); } catch (e) { this.#warn({ event: 'x', e }); }`,
  `try { await q(); } catch (e) { console.error(e); }`,
  `try { await q(); } catch (e) { refuse((e as Error).stack ?? ''); }`,
  `p.catch((e: unknown) => emit('error', { event: 'x', detail: (e as Error).message }));`,
  `p.catch(err => { ctx.deps.log({ event: 'x', msg: err.message }); });`,
  `try { a(); } catch (outer) { try { b(); } catch (inner) { note('detail', outer.message); } }`,
  `try { await q(); } catch (e) { observe?.('gate_reason', e); }`,
  `try { await q(); } catch (e) { note('detail', ok ? e : 'x'); }`,  // 三元里的 e 不是键名
  // 豁免不成立：try 块碰库
  `try { await pool.query('x'); } catch (e) {  // log-text-ok: 启动配置说明\n  refuse((e as Error).message); }`,
];
const GOOD: string[] = [
  `try { await q(); } catch (e) { ctx.note('sqlstate', (e as { code?: string }).code); }`,
  `try { await q(); } catch (e) { emit('warn', { event: 'x', exc_type: e instanceof Error ? e.name : typeof e }); }`,
  `try { await q(); } catch (e) { note('error_class', (e as Error).constructor.name); }`,
  `p.catch((e: unknown) => { emit('error', { event: 'x', exc_type: e instanceof Error ? e.name : typeof e }); });`,
  `try { await q(); } catch (e) { if ((e as Error).message === 'NOTHING') return 1; throw e; }`,  // 读消息做判断、不进日志
  `try { await q(); } catch (e) { note('outcome', 'failed'); }`,
  `try { await q(); } catch (e) { emit('info', { event: 'e', msg: 'e.message' }); }`,  // 字符串里的同名文字不算
  `try { a(); } catch (e) {  // log-text-ok: 启动配置说明，try 块里不碰库\n  refuse((e as Error).message); }`,
  `const e = 1; emit('info', { event: 'x', items: e });`,  // 不在 catch 块里
  `try { await q(); } catch (e) { emit('info', { event: 'x', e: 1 }); }`,  // 键名
  `try { await q(); } catch (e) { note('items', Math.log(2)); }`,
];

test('自检：反例都被拦、正例都放行（内联样例）', () => {
  const missed = BAD.filter((s) => scan(s).length === 0);
  const wrong = GOOD.filter((s) => scan(s).length > 0);
  assert.deepEqual(missed, [], '这些反例没拦住');
  assert.deepEqual(wrong, [], '这些正例被误拦');
});

test('src 里 catch 绑定的错误对象：日志里只记 code / name / 类名，不记消息、DETAIL、HINT、堆栈（specs/log-no-db-error-text）', () => {
  const bad: string[] = [];
  const badExempt: string[] = [];
  const exempt: string[] = [];
  let blocks = 0;
  for (const f of files(join(BFF, 'src'))) {
    const t = readFileSync(f, 'utf8');
    blocks += catchBlocks(blank(t)).length;
    const ex: number[] = [];
    const bx: number[] = [];
    for (const x of scan(t, ex, bx)) bad.push(`${relative(BFF, f)}:${x.line}（${x.name}）${x.text}`);
    for (const n of ex) exempt.push(`${relative(BFF, f)}:${n}`);
    for (const n of bx) badExempt.push(`${relative(BFF, f)}:${n}`);
  }
  assert.ok(blocks >= 40, `扫描到了 catch 块（${blocks}）`);
  assert.deepEqual(badExempt, [], '这些 catch 带了 log-text-ok 豁免，但 try 块碰库：库的报错文字不能进日志');
  assert.deepEqual(bad, [], '日志里只记 SQLSTATE（x.code）与异常类名（x.name），不记错误的消息、DETAIL、HINT、堆栈');
  assert.ok(exempt.every((e) => e.startsWith('src/main.ts:')), `豁免只给启动配置拒绝（main.ts）：${exempt.join('、')}`);
});
