// 两套匹配实现对照（specs/b13-forbidden-inference-gaps 验收第 3 条）：BFF 的 src/trust/lexicon.ts 按固定格式自己解析词表，
// Python 的 docs/design/sie/sie_lexicon.py 用 PyYAML。同一批句子交给两边，命中的类别必须一致：
//   - 禁用推断词表与“名次 / 概率 / 承诺”词表里的全部禁止示例、允许示例；
//   - evals/anti-examples/cases.yaml 里交给词表的反例句；
//   - 几句绕过写法（繁体、全角、零宽字符、空白）。
// 解释器同 event-lexicon.test.ts：services/learning/.venv/bin/python，没有时退到 python3；缺 PyYAML 时非严格跳过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { forbiddenHits, lexicon, noPromiseLexicon, type Lexicon } from '../src/trust/lexicon.ts';

const ROOT = join(fileURLToPath(new URL('..', import.meta.url)), '..', '..');
const VENV = join(ROOT, 'services', 'learning', '.venv', 'bin', 'python');
const PY = existsSync(VENV) ? VENV : 'python3';
const SIE = join(ROOT, 'docs', 'design', 'sie');

const PY_SCRIPT = `
import json, sys
sys.path.insert(0, sys.argv[1])
try:
    import yaml  # noqa: F401
except ImportError:
    sys.exit(3)
import sie_lexicon
from pathlib import Path
lexes = {"forbidden": sie_lexicon.load(), "no_promise": sie_lexicon.load(Path(sys.argv[1]) / "no-promise.v0.draft.yaml")}
texts = json.load(sys.stdin)
print(json.dumps({k: [sorted({h.category for h in lex.find(t)}) for t in texts] for k, lex in lexes.items()}, ensure_ascii=False))
`;

function examples(lex: Lexicon): string[] {
  return [...lex.categories.flatMap((c) => c.forbiddenExamples), ...lex.allowedExamples];
}

function caseTexts(): string[] {
  const yaml = readFileSync(join(ROOT, 'evals', 'anti-examples', 'cases.yaml'), 'utf8');
  return [...yaml.matchAll(/\btext: "((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]!}"`) as string);
}

const TRICKY = ['这道题你粗\u200b心了', '他屬於C層學生', '知识水平 ： 初级', 'Math ANXIETY', '情緒權重 0.6', '你总是 记不住单位'];

test('禁用推断词表与“名次 / 概率 / 承诺”词表：BFF 与 Python 两套匹配实现对同一批句子的命中类别一致', (t) => {
  const forbidden = lexicon();
  const noPromise = noPromiseLexicon();
  const texts = [...new Set([...examples(forbidden), ...examples(noPromise), ...caseTexts(), ...TRICKY])];
  assert.ok(texts.length >= 100, `对照句子太少：${texts.length}`);
  const r = spawnSync(PY, ['-c', PY_SCRIPT, SIE], { input: JSON.stringify(texts), encoding: 'utf8' });
  if (r.status === 3 && process.env['CONTRACT_STRICT'] !== '1') {
    t.skip('缺少 PyYAML（services/learning/.venv 没装）');
    return;
  }
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const py = JSON.parse(r.stdout) as { forbidden: string[][]; no_promise: string[][] };
  const mismatches: string[] = [];
  texts.forEach((text, i) => {
    const ts = [...new Set(forbiddenHits(text, forbidden))].sort();
    const tsNp = [...new Set(forbiddenHits(text, noPromise))].sort();
    if (JSON.stringify(ts) !== JSON.stringify(py.forbidden[i])) mismatches.push(`禁用推断 #${i}：BFF ${ts} / Python ${py.forbidden[i]}`);
    if (JSON.stringify(tsNp) !== JSON.stringify(py.no_promise[i])) mismatches.push(`名次概率承诺 #${i}：BFF ${tsNp} / Python ${py.no_promise[i]}`);
  });
  assert.deepEqual(mismatches, []);
});
