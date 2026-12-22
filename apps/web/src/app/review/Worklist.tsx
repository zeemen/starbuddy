'use client';
// 审核台的待处理列表（specs/review-done-notice）：处理成功后条目会离开列表，整行连同行内的结果区一起卸载，所以结果存在列表之外。
// Worklist 包住整个列表（含列表为空的那一支），整页共用一个 useActionState；WorklistForm 是每一条的表单。
// 成功（以及对不上条目的失败，如登录过期）显示在页面级提示里，写明是哪一条；失败显示在那一条自己的表单下方。
// 结果不经地址栏传递，别人不能用链接伪造提示文字。
import { createContext, useActionState, useContext, useEffect, useState, type ReactNode } from 'react';
import { RESULT_OK } from './ActionForm.tsx';
import type { ActionState } from './actions.ts';

interface Shared { state: ActionState | null; submit: (f: FormData) => void; pending: boolean; message: (s: ActionState) => string }
const Ctx = createContext<Shared | null>(null);

export function Worklist({ action, labels, children }: {
  action: (prev: ActionState | null, f: FormData) => Promise<ActionState>;
  labels: Record<string, string>;
  children: ReactNode;
}) {
  const [state, submit, pending] = useActionState(action, null);
  const message = (s: ActionState) => `${Object.hasOwn(labels, s.code) ? labels[s.code] : labels['INTERNAL']}${s.detail ? `：${s.detail}` : ''}`;
  const ok = !!state && RESULT_OK.has(state.code);
  const shown = state && (ok || !state.entry) ? state : null;
  return (
    <Ctx value={{ state, submit, pending, message }}>
      <div className="worklist">
        <p role="status" className={shown && !ok ? 'worklist-notice error' : 'worklist-notice'} data-testid="worklist-notice" data-code={shown?.code ?? ''}>
          {shown ? `${shown.entry ? `${shown.entry.label}：` : ''}${message(shown)}` : ''}
        </p>
        {children}
      </div>
    </Ctx>
  );
}

/** entryId 与 action 返回的 entry.id 对应；label 是给审核员看的条目名，成功后写进页面级提示 */
export function WorklistForm({ entryId, label, children, testId }: { entryId: string; label: string; children: ReactNode; testId: string }) {
  const shared = useContext(Ctx);
  if (!shared) throw new Error('WorklistForm 必须放在 Worklist 里');
  const { state, submit, pending, message } = shared;
  const [hydrated, setHydrated] = useState(false);  // 水合完成标记，同 ActionForm
  useEffect(() => setHydrated(true), []);
  const [sent, setSent] = useState(false);          // 整页共用一个 pending，只有提交的那一条标 aria-busy
  useEffect(() => { if (!pending) setSent(false); }, [pending]);
  const failed = state && !RESULT_OK.has(state.code) && state.entry?.id === entryId ? state : null;
  return (
    <form action={submit} onSubmit={() => setSent(true)} className="review-form" data-testid={testId} aria-busy={sent && pending}
      data-hydrated={hydrated ? 'true' : undefined}>
      <input type="hidden" name="entry_label" value={label} />
      {children}
      <p role="status" className={failed ? 'review-result error' : 'review-result'} data-code={failed?.code ?? ''}>{failed ? message(failed) : ''}</p>
    </form>
  );
}
