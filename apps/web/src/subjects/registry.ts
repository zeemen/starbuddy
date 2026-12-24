// 壳内各科路由模块的清单（spec 第 18 节“前端合并壳，不合并页”）：学科码、状态。
// 路由统一为 /s/{studentId}/learn/{subject}；科目页只调 BFF，不调原产品、不读适配器内容包（规则 1），不用 iframe 与跳转（frame-src 'none'）。
//   live：数学、道法、语文（显示今天的任务；再练、复测、诊断、讲评课入口按各自开关与学科范围出现，没有内容时如实显示没有）；
//   hidden：英语（对照文档决定 #1），不显示入口，路由 404。
// 中文名取 src/shell/copy.ts 的 SUBJECT_LABEL（subject_catalog 没有中文名列）。
export type SubjectStatus = 'live' | 'hidden';

export interface SubjectModule { code: 'math' | 'chinese' | 'politics' | 'english'; status: SubjectStatus }

export const SUBJECT_MODULES: readonly SubjectModule[] = [
  { code: 'math', status: 'live' },
  { code: 'politics', status: 'live' },
  { code: 'chinese', status: 'live' },
  { code: 'english', status: 'hidden' },
];

export const visibleSubjects = (): SubjectModule[] => SUBJECT_MODULES.filter((m) => m.status !== 'hidden');
export const subjectModule = (code: string): SubjectModule | null =>
  SUBJECT_MODULES.find((m) => m.code === code && m.status !== 'hidden') ?? null;
