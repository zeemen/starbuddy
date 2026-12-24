// 家长端“月度计划”页的文案（PLT-14 第 3 步）：改动属必停。
// 只描述家长能看到什么、能做什么，不对孩子作评价；分差只有区间，与“下一步做什么”（本页的学习计划）同屏；
// 不出现名次、录取概率、提分承诺、同伴比较，“偏科”不作为标签（规则 11、12；spec 硬约束）。学生端不引用本文件。

export const MONTHLY_PLAN = {
  entry: '月度计划',
  heading: '月度计划',
  month: '月份',
  generated: '生成日期',
  unavailable: '暂时无法获取',
  notEntitled: '当前套餐不含月度计划',
  goalsHeading: '本月诉求摘要',
  goalsIntro: '这里仅供查看，孩子看不到；只用来安排计划的先后',
  goalsEdit: '修改我的诉求',
  goalsNone: '还没有填写诉求',
  goalsOff: '诉求功能还没有开放',
  focus: '关注学科',
  target: '学校考试目标分',
  school: '关注学校',
  reviewHeading: '上月回顾',
  reviewNone: '没有上个月的计划',
  litHeading: '上月计划里已点亮的知识点',
  gapsHeading: '目标分与最近一次成绩',
  gapsNone: '没有可对照的目标分与成绩',
  gapBand: '与目标分相差（分）',
  gapReached: '已达到目标分',
  gapNext: '下一步见本页的学习计划',
  examDate: '考试日期',
  planHeading: '孩子本月的学习计划',
  notesHeading: '家长注意事项',
  notesNone: '本月没有注意事项',
  back: '返回孩子页',
} as const;
