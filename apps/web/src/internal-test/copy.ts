// 内部成员测试运营的页面文案（LT-06）：
// 系统口吻，不是任何角色的话术；不对学生作任何陈述（规则 11、12）；不含同意书正文（同意文本由人另定，这里只说明退出会发生什么）。
// 反馈框的提示“不要填写姓名、电话等个人信息”是 spec 范围第 3 条要求的原句。

import type { FeedbackCategory } from './routes.ts';

export const FEEDBACK_CATEGORY_LABEL: Record<FeedbackCategory, string> = {
  malfunction: '功能出错',
  wrong_content: '内容有误',
  display: '显示问题',
  slow: '卡顿或很慢',
  login: '登录问题',
  suggestion: '建议',
  other: '其他',
};

export const FEEDBACK = {
  entry: '问题反馈',
  heading: '问题反馈',
  intro: '遇到问题或有建议，可以在这里告诉测试团队。',
  categoryLabel: '问题类型',
  bodyLabel: '具体情况（500 字以内）',
  privacyHint: '不要填写姓名、电话等个人信息',
  attachRoute: (route: string) => `附上刚才所在的页面类型（${route}，不含任何个人信息）`,
  submit: '提交',
  back: '返回',
} as const;

export const FEEDBACK_RESULT: Record<string, string> = {
  recorded: '已提交，谢谢',
  INVALID: '请选择问题类型，并填写 1–500 字的说明',
  TOO_MANY_REQUESTS: '今天提交次数较多，请明天再试',
  TEST_EXITED: '已经退出内部测试，不能再提交',
  CSRF: '页面已过期，请刷新后再试',
  NOT_FOUND: '没有找到',
  UNAVAILABLE: '暂时无法提交，请稍后再试',
  INTERNAL: '暂时无法提交，请稍后再试',
};

export const EXIT = {
  entry: '退出内部测试',
  heading: '退出内部测试',
  effects: [
    '撤回已签的同意',
    '家庭的内部测试登录码作废',
    '孩子的学生模式退出，之后不能再使用学习功能',
    '已有数据保留到测试结束，届时统一删除；之前仍可在“数据查看、导出与删除”里查看、导出或申请删除',
  ],
  confirmLabel: '我已了解上面的内容，确认让孩子退出内部测试',
  submit: '确认退出',
  exitedNotice: '已退出内部测试：学习功能已停用，已有数据保留到测试结束统一删除。',
  back: '返回孩子页',
} as const;

export const EXIT_RESULT: Record<string, string> = {
  exited: '已退出内部测试',
  CONFIRM_MISSING: '请先勾选确认',
  CONFIRMATION_REQUIRED: '请先勾选确认',
  TOO_MANY_REQUESTS: '操作太频繁，请稍后再试',
  FORBIDDEN: '只有家长可以操作',
  CSRF: '页面已过期，请刷新后再试',
  NOT_FOUND: '没有找到',
  UNAVAILABLE: '暂时无法提交，请稍后再试',
  INTERNAL: '暂时无法提交，请稍后再试',
};
