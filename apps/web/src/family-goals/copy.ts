// 家长诉求页的文案（PLT-14 第 1 步）：
// 只描述家长要填什么，不对孩子作任何评价、不出现名次、录取概率、提分承诺、同伴比较（规则 11、12；spec 硬约束）。
// “偏科”不作为标签出现。

export const FAMILY_GOALS = {
  entry: '我的诉求',
  heading: '我的诉求',
  intro: '这里填的是家长自己的想法，孩子看不到；只用来安排学习计划的先后。',
  focusLegend: '最想关注的学科（最多 2 科）',
  focusNone: '孩子还没有在读的学科',
  targetLegend: '学校考试分科目标分（可不填）',
  targetHint: '按学校月考、期中、期末的分科分填写，不是中考总分',
  fullScore: '满分',
  targetScore: '目标分',
  schoolLabel: '关注的高中学校',
  schoolNone: '不选',
  schoolNotYet: '初三起可以选择关注的学校',
  schoolEmpty: '学校名单还没有发布',
  noteLabel: '补充说明（200 字以内）',
  noteHint: '请写具体的学习安排，不写对孩子的评价',
  save: '保存',
  current: (v: number) => `当前是第 ${v} 版`,
  none: '还没有填写',
  historyHeading: '以前的版本',
  historyItem: (v: number, day: string) => `第 ${v} 版（${day}）`,
  unavailable: '暂时无法获取',
  back: '返回孩子页',
} as const;

/** 提交结果码 → 提示（BFF 的问题码原样映射；不认识的走 INTERNAL） */
export const FAMILY_GOALS_RESULT: Record<string, string> = {
  saved: '已保存',
  INVALID: '填写的内容不合要求，请检查',
  TEXT_NOT_ACCEPTED: '补充说明里有不能保存的表述，请改写成具体的学习安排',
  SCHOOL_NOT_OPEN_FOR_GRADE: '初三起才能选择关注的学校',
  GOAL_GRADE_NOT_SUPPORTED: '当前年级不能填写',
  TOO_MANY: '今天修改次数较多，请明天再试',
  TOO_MANY_REQUESTS: '操作太频繁，请稍后再试',
  CONFLICT: '刚刚有另一次保存，请刷新后再试',
  CSRF: '页面已过期，请刷新后再试',
  NOT_FOUND: '没有找到',
  UNAVAILABLE: '暂时无法保存，请稍后再试',
  INTERNAL: '暂时无法保存，请稍后再试',
};
