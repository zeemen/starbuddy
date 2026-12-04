'use client';
// 学生端正式做题页的客户端部分（specs/diagnosis-student-entry）：把正式 server action 包成诊断组件要的 api，做法同开发演示页的
// 客户端部分（每个动作一个新的幂等键；同一步的作答、暂停以会话与步骤序号为幂等锚点，重复点击不会重复判分）。
import { useMemo } from 'react';
import { diagnosisCopyFor } from './copy.ts';
import { Diagnosis, type DiagnosisApi } from './Diagnosis.tsx';
import type { DiagnosisSubject } from './features.ts';
import {
  abandonDiagnosisAction, answerDiagnosisAction, currentDiagnosisAction, pauseDiagnosisAction, probeDiagnosisAction, startDiagnosisAction,
} from './actions.ts';

/** subject：前端学科码（页面已核对在范围内）；开始诊断时交给 server action，由它映射成 BFF 学科码 */
export function DiagnosisStudent({ csrf, student, subject }: { csrf: string; student: string; subject: DiagnosisSubject }) {
  const api = useMemo<DiagnosisApi>(() => ({
    start: () => startDiagnosisAction(csrf, student, subject, crypto.randomUUID()),
    current: (session) => currentDiagnosisAction(csrf, student, session),
    probe: (session, seq, prediction) => probeDiagnosisAction(csrf, student, session, seq, prediction, crypto.randomUUID()),
    answer: (session, seq, answer, work, elapsed) => answerDiagnosisAction(csrf, student, session, seq, answer, work, elapsed, crypto.randomUUID()),
    pause: (session, seq, elapsed) => pauseDiagnosisAction(csrf, student, session, seq, elapsed, crypto.randomUUID()),
    abandon: (session) => abandonDiagnosisAction(csrf, student, session, crypto.randomUUID()),
  }), [csrf, student, subject]);
  return <Diagnosis api={api} copy={diagnosisCopyFor(subject).copy} />;
}
