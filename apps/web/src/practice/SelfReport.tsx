// 交题前问一句有没有把握（specs/practice-unsure）：可以不选；是学生自己说的，只用来安排再练，不改判分、不显示给别人。
//   - 原生单选，整组由 fieldset 的 legend 说明；缺省一个都不选，不选就不提交这一项；
//   - 简答不问（简答都要等复核）。
import { useId } from 'react';
import { PRACTICE, PRACTICE_SELF_REPORT } from '../shell/copy.ts';
import { SELF_REPORTS, type SelfReport } from './view.ts';

export function SelfReportField({ value, disabled, onChange }: { value: SelfReport | null; disabled: boolean; onChange: (v: SelfReport) => void }) {
  const note = useId();
  return (
    <fieldset className="diagnosis-options" disabled={disabled} aria-describedby={note} data-testid="practice-self-report">
      <legend>{PRACTICE.selfReport}</legend>
      {SELF_REPORTS.map((v) => (
        <label key={v}>
          <input type="radio" name="practice-self-report" value={v} checked={value === v} onChange={() => onChange(v)} />
          {' '}<span>{PRACTICE_SELF_REPORT[v]}</span>
        </label>
      ))}
      <p id={note} className="muted">{PRACTICE.selfReportNote}</p>
    </fieldset>
  );
}
