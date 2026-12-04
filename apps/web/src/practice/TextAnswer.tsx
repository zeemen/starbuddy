// 简答作答的多行输入框（specs/zhixing-practice-subjective PR 3）：错题再练与复测共用，写法同道法诊断（src/diagnosis/Diagnosis.tsx）。
//   - 原生 textarea，有 label；maxLength 取题面视图里的 max_length（BFF 打开票据后再按票据核对一次）；
//   - 已写字数与上限显示在输入框下方，用 aria-describedby 关联；“字数 / 上限”整段放在 data-value 元素里，不拼进文案（文案只是一条中性标签）；
//   - 字数按 UTF-16 码元计（与 textarea 的 maxLength、BFF 同一口径）。
import type { ChangeEvent } from 'react';

export function TextAnswer({ id, countId, label, countLabel, value, max, disabled, onChange }: {
  id: string; countId: string; label: string; countLabel: string; value: string; max: number; disabled: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <p className="diagnosis-field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={8} value={value} maxLength={max} aria-describedby={countId} disabled={disabled}
                onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)} />
      <span id={countId} className="muted" data-testid="text-answer-count">
        <span>{countLabel}</span>{' '}<span data-value="text-count">{`${value.length} / ${max}`}</span>
      </span>
    </p>
  );
}

/** 简答题面：材料与设问是题面的几段（纯文字题面按换行分段，与道法诊断同一做法） */
export function TextStem({ stem, testId }: { stem: string; testId: string }) {
  return <div data-testid={testId} data-item-text="stem">{stem.split('\n').map((para, i) => <p key={i}>{para}</p>)}</div>;
}
