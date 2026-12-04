// 自适应诊断组件与演示页的全部文案（数学 SIE-02a，spec 设计要点 5、待人确认 #8；道法占位见 DIAGNOSIS_POLITICS_COPY）。
// 面向学生的话术，属于 CLAUDE.md 必停项：定稿前需人设评审；tests/diagnosis.test.ts 用点点禁语表
// A–E 类（packages/personas/forbidden/）扫描这里的每一条，另查一遍不评价、不给结论的用词。
// 诊断中不显示对错之外的任何评价（本组件连对错也不显示），结束页不给结论（规则 11）：作答过过程题时说“完成了，老师会看你的过程”；
// 放弃了、或本次没有选出过程题时用中性文案（不许诺“老师会看”，契约审查 B1；需人设评审）。
// 宵禁时段（BFF 402 curfew）只说“今天先到这里”（安全审查 B2；需人设评审）。

export const DIAGNOSIS_COPY = {
  heading: '数学：二次函数',
  intro: '接下来有一组二次函数的题，按自己的节奏做，可以随时暂停，下次接着做。',
  timerLabel: '已用时间',
  timerOf: (used: string, budget: string) => `${used}，共 ${budget}`,
  stepLabel: (seq: number) => `第 ${seq} 步`,
  stemHeading: '题目',
  choiceLegend: '选一个答案',
  choiceLegendMulti: '选出所有合适的答案',
  answerLabel: '答案',
  processHint: '这道题请把解题过程一步一步写下来，最后写出答案。',
  processLabel: '解题过程',
  explainHint: '这道题请用自己的话讲给老师听：你是怎么想的，为什么这样做。最后写出答案。',
  explainLabel: '讲给老师听',
  submit: '提交',
  pause: '暂停',
  paused: '已暂停，暂停期间不计时。',
  resume: '继续',
  finished: '完成了，老师会看你的过程。',
  endedNeutral: '这一组题到这里结束了。',
  curfew: '今天先到这里，下次接着做。',
  // 会话中途届别被改（BFF 409 reason = grade_changed）：中性说明，不评价；点“重新开始”放弃旧会话再开新的（需人设评审）
  gradeChanged: '年级信息有更新，这一组题需要重新开始。',
  restart: '重新开始',
  notSaved: '这次没有提交上，请再点一次。',
  unavailable: '现在还不能开始，请稍后再来。',
  needAnswer: '先写好答案再提交。',
  needWork: '先写好过程再提交。',
} as const;

/**
 * 学生端入口与做题页的导航文案（specs/diagnosis-student-entry）：面向学生的新话术属人设必停，人写人审之前一律是明显占位
 * {{TODO_COPY:diagnosis.*}}，占位后附中性提示便于走查（同再练、复测、PWA 的做法）。
 */
export const DIAGNOSIS_ENTRY_COPY = {
  entry: '{{TODO_COPY:diagnosis.entry}} 诊断',
  back: '{{TODO_COPY:diagnosis.back}} 返回科目',
} as const;

/**
 * 道法诊断（specs/zhixing-diagnosis-session PR 3）与数学不同的文案：面向学生的新话术属人设必停，人写人审之前一律是占位
 * {{TODO_COPY:diagnosis.politics.*}}，占位后附中性提示便于走查。其余（计时、暂停、提交、结束页、宵禁等）沿用 DIAGNOSIS_COPY。
 * textLabel / textCount：简答作答框的标签与字数（已写字数 / 上限，上限来自题面视图的 max_length）
 */
export const DIAGNOSIS_POLITICS_COPY = {
  entry: '{{TODO_COPY:diagnosis.politics.entry}} 诊断',
  heading: '{{TODO_COPY:diagnosis.politics.heading}} 道德与法治',
  intro: '{{TODO_COPY:diagnosis.politics.intro}} 按自己的节奏作答，可以随时暂停',
  textLabel: '{{TODO_COPY:diagnosis.politics.textLabel}} 作答',
  textCount: (used: number, max: number) => `{{TODO_COPY:diagnosis.politics.textCount}} ${used} / ${max}`,
} as const;

type Widen<T> = { readonly [K in keyof T]: T[K] extends (...a: infer A) => string ? (...a: A) => string : string };
/** 诊断组件用的整套文案：数学即 DIAGNOSIS_COPY；道法换掉标题、说明，另带简答作答框的标签与字数 */
export type DiagnosisCopy = Widen<typeof DIAGNOSIS_COPY> & { readonly textLabel?: string; readonly textCount?: (used: number, max: number) => string };

/** 按前端学科码取组件文案与入口文案（不在范围的学科不会走到这里：页面与入口先核对学科） */
export function diagnosisCopyFor(subject: string): { copy: DiagnosisCopy; entry: string } {
  if (subject === 'politics') {
    const p = DIAGNOSIS_POLITICS_COPY;
    return { copy: { ...DIAGNOSIS_COPY, heading: p.heading, intro: p.intro, textLabel: p.textLabel, textCount: p.textCount }, entry: p.entry };
  }
  return { copy: DIAGNOSIS_COPY, entry: DIAGNOSIS_ENTRY_COPY.entry };
}

/** 开发环境演示页（只在开发、测试构建里存在）的文案 */
export const DIAGNOSIS_DEMO_COPY = {
  title: '数学诊断演示（开发环境）',
  note: '只用于本地开发与测试：题面是合成的占位文字，数据全部是合成的；正式做题页随冲刺 4 的统一外壳接入。',
} as const;

/** 全部面向学生的文案（禁语扫描用） */
export function allDiagnosisCopy(): string[] {
  const c = DIAGNOSIS_COPY;
  return [
    c.heading, c.intro, c.timerLabel, c.timerOf('03:20', '35:00'), c.stepLabel(3), c.stemHeading, c.choiceLegend,
    c.choiceLegendMulti, c.answerLabel, c.processHint, c.processLabel, c.explainHint, c.explainLabel, c.submit, c.pause,
    c.paused, c.resume, c.finished, c.endedNeutral, c.curfew, c.gradeChanged, c.restart, c.notSaved, c.unavailable, c.needAnswer, c.needWork,
    DIAGNOSIS_DEMO_COPY.title, DIAGNOSIS_DEMO_COPY.note, DIAGNOSIS_ENTRY_COPY.entry, DIAGNOSIS_ENTRY_COPY.back,
    DIAGNOSIS_POLITICS_COPY.entry, DIAGNOSIS_POLITICS_COPY.heading, DIAGNOSIS_POLITICS_COPY.intro, DIAGNOSIS_POLITICS_COPY.textLabel,
    DIAGNOSIS_POLITICS_COPY.textCount(120, 4000),
  ];
}

/** mm:ss（不到一小时）；超过一小时 h:mm:ss */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(r)}` : `${two(m)}:${two(r)}`;
}
