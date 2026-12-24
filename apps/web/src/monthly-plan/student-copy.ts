// 学习计划的文案（PLT-14 第 3 步）：学生端“本月计划”页与家长端页面里的“学习计划”一段共用。改动属必停。
// 只描述“做什么”（知识点、节奏、复测与小复评安排），不对孩子作评价，不出现名次、概率、承诺、同伴比较（规则 11、12）。
// 计划里的先后只按顺序排列展示，不编号、不写“第 N”。本文件不含任何家长诉求、注意事项、回顾与分差的文案（学生端只引用本文件）。

export const MY_PLAN = {
  entry: '本月计划',
  heading: '本月学习计划',
  back: '返回今日',
  month: '月份',
  empty: '本月的学习计划还没有生成',
  unavailable: '暂时无法获取',
} as const;

/** 学习计划一段（两端共用） */
export const PLAN_SECTION = {
  priorityHeading: '本月优先知识点',
  priorityNone: '本月没有列出的知识点',
  rhythmHeading: '每周节奏',
  sessions: '每周次数',
  minutes: '每次分钟',
  retestsHeading: '本月复测',
  retestCount: '次数',
  retestDates: '日期',
  miniHeading: '分科小复评',
  none: '暂无',
} as const;
