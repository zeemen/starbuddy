// 审核台处理成功后条目会离开列表的四处（specs/review-done-notice）：每一条的表单用 WorklistForm，整个列表（含为空的那一支）包在
// Worklist 里，server action 带回是哪一条。静态检查源码，另把源码逐条改坏，确认都会被发现；真实行为见 e2e/review*.spec.ts。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p: string) => readFileSync(new URL(`../src/app/review/${p}`, import.meta.url), 'utf8');
/** 页面 → [server action, 列表为空的标记, 表单里的条目 ID 字段] */
const PAGES: Record<string, [string, string, string]> = {
  'tag-candidates/page.tsx': ['decideTagAction', 'data-testid="tag-empty"', 'candidate'],
  'policy/page.tsx': ['signPolicyRecordAction', 'data-testid="no-policy-drafts"', 'id'],
  'feedback/page.tsx': ['feedbackStatusAction', 'data-testid="feedback-empty"', 'id'],
  'referrals/page.tsx': ['resolveReferralAction', 'data-testid="referral-empty"', 'id'],
};
type Files = Record<string, string>;
const files: Files = Object.fromEntries([...Object.keys(PAGES), 'actions.ts'].map((f) => [f, read(f)]));

function problems(src: Files): string[] {
  const out: string[] = [];
  for (const [f, [action, empty, id]] of Object.entries(PAGES)) {
    const s = src[f]!;
    const from = s.indexOf(`<Worklist action={${action}}`);
    const to = s.indexOf('</Worklist>');
    if (from < 0 || to < from) { out.push(`${f} 的列表没有包在 Worklist 里`); continue; }
    for (const mark of [empty, '<WorklistForm entryId={']) {
      const at = s.indexOf(mark);
      if (at < from || at > to) out.push(`${f} 的 ${mark} 不在 Worklist 里`);
    }
    if (s.includes('<ActionForm')) out.push(`${f} 还有 ActionForm`);
    const a = src['actions.ts']!.split(`export async function ${action}(`)[1]?.split('\nexport ')[0] ?? '';
    const last = a.slice(a.lastIndexOf('return '));
    if (!last.includes(`...entryOf(f, ${id})`)) out.push(`${action} 没有带回是哪一条`);
  }
  return out;
}

test('四个待处理列表：列表与空列表都在 Worklist 里，结果带回是哪一条', () => {
  assert.deepEqual(problems(files), []);
});

test('逐条改坏都会被发现', () => {
  for (const [f, [action, empty, id]] of Object.entries(PAGES)) {
    const s = files[f]!;
    const bad: Files[] = [
      { ...files, [f]: s.replace('<Worklist action', '<Other action') },
      { ...files, [f]: s.replace(empty, '').replace('<Worklist ', `<p ${empty} /><Worklist `) },
      { ...files, [f]: s.replace('<WorklistForm ', '<ActionForm ') },
      { ...files, 'actions.ts': files['actions.ts']!.replace(new RegExp(`(export async function ${action}\\([\\s\\S]*?)(\\.\\.\\.entryOf\\(f, ${id}\\) \\};\\n\\})`), '$1};\n}') },
    ];
    bad.forEach((b, i) => {
      assert.notDeepEqual(b, files, `${f} 变异 ${i} 没有改到`);
      assert.notDeepEqual(problems(b), [], `${f} 变异 ${i}`);
    });
  }
});
