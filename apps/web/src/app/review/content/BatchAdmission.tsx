'use client';
// 一起签准入（specs/math-content-opening 第八节）：勾选本页核过的题，来源、授权、等级填一次，一起批准为已准入；每道题仍各留一条签字记录。
// 不用 ActionForm：表单 action 完成后 React 会清空输入，签字失败时老师要把几十道题重勾一遍。这里自己提交，失败时勾选与填写都留着。
import { startTransition, useActionState, useEffect, useState, type FormEvent } from 'react';
import type { ActionState } from '../actions.ts';
import { RESULT_OK } from '../ActionForm.tsx';

export interface BatchItem { item_id: string; admission_digest: string }

export function BatchAdmission({ action, labels, cv, subject, items, sourceTypes }: {
  action: (prev: ActionState | null, f: FormData) => Promise<ActionState>;
  labels: Record<string, string>;
  cv: string;
  subject: string;
  /** 本页可以一起签的题：待学科审核、还没有待执行的签字 */
  items: BatchItem[];
  sourceTypes: { code: string; label: string }[];
}) {
  const [state, submit, pending] = useActionState(action, null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const chosen = items.filter((i) => picked.has(i.item_id));   // 签完的题已不在 items 里，不会再带上
  const all = items.length > 0 && chosen.length === items.length;
  const failed = !!state && !RESULT_OK.has(state.code);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    startTransition(() => submit(f));
  };
  const toggle = (id: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n; });
  return (
    <form method="post" onSubmit={onSubmit} className="review-form" data-testid="admission-batch" aria-busy={pending} data-hydrated={hydrated ? 'true' : undefined}>
      <h3>一起签准入</h3>
      {items.length === 0 ? <p>这一页没有可以一起签的题。</p> : (
        <>
          <p className="muted">只列本页“待学科审核”、还没签过的题。来源不同的题请分批签；要驳回或改为已拒绝，用下面每道题自己的表单。</p>
          <input type="hidden" name="cv" value={cv} />
          <input type="hidden" name="subject" value={subject} />
          <p><label className="check-line"><input type="checkbox" checked={all} onChange={(e) => setPicked(new Set(e.target.checked ? items.map((i) => i.item_id) : []))} /> 全选本页 {items.length} 题</label></p>
          <ul className="batch-items">
            {items.map((i) => (
              <li key={i.item_id}>
                <label><input type="checkbox" checked={picked.has(i.item_id)} onChange={(e) => toggle(i.item_id, e.target.checked)} /> <code>{i.item_id}</code></label>
              </li>
            ))}
          </ul>
          {chosen.map((i) => <input key={i.item_id} type="hidden" name="item" value={`${i.item_id} ${i.admission_digest}`} />)}
          <p>
            <label htmlFor="adm-batch-ref">来源记录编号</label>{' '}
            <input id="adm-batch-ref" name="source_ref" required pattern="[A-Za-z0-9][A-Za-z0-9._:\-]{0,63}" />{' '}
            <label htmlFor="adm-batch-type">来源类型</label>{' '}
            <select id="adm-batch-type" name="source_type" defaultValue="" required>
              <option value="" disabled>请选择</option>
              {sourceTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
            </select>{' '}
            <label htmlFor="adm-batch-level">学科审核等级</label>{' '}
            <select id="adm-batch-level" name="review_level" defaultValue="" required>
              <option value="" disabled>请选择</option>
              {['Q2', 'Q3', 'Q4', 'Q5'].map((q) => <option key={q} value={q}>{q}</option>)}
            </select>
          </p>
          <p><label className="check-line"><input type="checkbox" name="license_status" value="cleared" required /> 这些题有授权，或无需授权</label></p>
          <p><label className="check-line"><input type="checkbox" name="checked" value="yes" required /> 勾选的题我都逐题核对过题干、答案和提示</label></p>
          <button type="submit" disabled={!hydrated || pending || chosen.length === 0}>批准勾选的 {chosen.length} 题为已准入</button>
          <p className="muted">有一道不合格，整批都不签。签字后还要“执行”才生效。</p>
        </>
      )}
      <p role="status" className={failed ? 'review-result error' : 'review-result'} data-code={state?.code ?? ''}>
        {state ? `${Object.hasOwn(labels, state.code) ? labels[state.code] : labels['INTERNAL']}${state.detail ? `：${state.detail}` : ''}` : ''}
      </p>
    </form>
  );
}
