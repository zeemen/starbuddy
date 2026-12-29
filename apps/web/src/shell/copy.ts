// 统一壳（H4）的全部界面文案（spec 第 8、18 节：壳的文案收在一个文件里，不含关于学生的描述）。
// 系统口吻，不以点点或任何老师的身份说话；不比较、不评价、不催促、不推断（禁语 A–G 类自查，lessons H4）；学生端不出现购买、升级、营销。
// 关于学生的句子不在这里：它们只来自洞察服务的 RenderedStatement.text（带 data-claim-id）。
// 2026-12-24 起占位全部换成文字（specs/t1-copy-drafts，对照表 specs/launch-test-2026/copy-placeholders.csv 的“定稿文字”列）；再改文案仍是必停项（人设、判断话术）。
// 监护人同意的正文是测试草稿（FAMILY_SHELL.consentText），真实家庭使用之前换成法务定稿。
// tests/shell.test.ts 逐条过禁语扫描（personas.guard）、比较 / 营销词表与禁用推断词表。

export const NAV = { label: '主导航', today: '今日', starMap: '星图', subjects: '科目', exit: '退出学生模式', exitNote: '退出后回到登录页；家长需要重新用短信验证码登录。' } as const;

export const SUBJECT_LABEL: Record<string, string> = { math: '数学', chinese: '语文', politics: '道法' };
export const subjectLabel = (code: string): string => SUBJECT_LABEL[code] ?? code;

export const TASK_KIND: Record<string, string> = {
  diagnose: '诊断', practice: '练习', review: '复习', lesson: '微课', retest: '复测', mock_exam: '模考',
};

/** 内容类推荐理由（只描述题目或知识点，不描述学生）：BFF 给编码，这里给固定短句 */
export const CONTENT_RATIONALE: Record<string, string> = {
  high_exam_weight: '考试常考',
  prerequisite_of_many: '后面很多知识点要用到它',
};

/** 家长端置信度说明（SIE 第八章：家长看不到无置信度的推断）。正文由人写人审 */
export const CONFIDENCE_BAND: Record<string, string> = {
  few_evidence: '依据较少，先作参考',
  moderate: '已有一些依据',
  strong: '依据较多',
};

export const TODAY = {
  title: '今日',
  noSubjects: '还没有在读的科目。',
  /** 当前年级不在 7–9（/me 的 grade 为 null）：今日计划不排学科（PR3），不再说“还没有在读的科目” */
  notInGrade: '不在初中年级，今日计划暂不安排',
  nothingToday: '今天暂无安排',
  minutes: (n: number) => `约 ${n} 分钟`,
  neutralTitle: (subject: string) => `${subjectLabel(subject)} · 本周任务`,
  rationaleLabel: '推荐理由',
} as const;

export const SUBJECTS = {
  title: '科目',
  enter: (name: string) => `进入${name}`,
  backToStarMap: '回到星图',
  starSky: (name: string) => `${name}星空`,
  todayTasks: '今天的任务',
  notEnrolled: '这一科还没有开通。',
} as const;

/**
 * H5 星图 v1（开关 starmap_v1，默认关；specs/star-map-v1-h5）的界面文案。系统口吻，不描述学生：
 * 星的状态词（未亮、半亮、亮）只渲染在带 data-claim-id 的元素里（BFF 给了匹配判断的星）；中性底星的读屏文字是 neutral；
 * 数字与日期不拼进文案，由组件放在 data-value 元素里；知识节点、领域、主题的名字来自已发布地图（公共层），放在 data-node-name 元素里。
 * 星数说明、迁移摘要不在这里：只来自洞察服务的 RenderedStatement.text。
 */
export const STAR_MAP_V1 = {
  title: '星图',
  watermark: '原型 · 合成数据',
  noSubjects: '还没有选科',
  building: '地图建设中',
  neutral: '暂无可展示的结论',
  sep: '：',
  nextCheck: '下一次验证',
  nextCheckPending: '下一次验证时间待安排',
  starUnit: '颗星',
  folded: '星比较多，已按领域收起；点开一个领域查看其中的星。',
  unnamedDomain: '领域',
  unnamedTopic: '主题',
  skillViewTitle: '能力视图',
  skillViewComing: '能力视图即将开放',
} as const;

/** 星图 v1 上画了的星的状态词（只在带 data-claim-id 的元素里出现） */
export const STAR_DISPLAY_V1: Record<'unlit' | 'half' | 'lit' | 'retained', string> = { unlit: '未亮', half: '半亮', lit: '亮', retained: '亮·保持' };

export const BALANCE = {
  heading: '额度与时长',
  trialDaysLeft: (n: number) => (n > 0 ? `试用还剩 ${n} 天` : '试用今天到期'),
  trialAfter: (n: number) => `试用结束后，可以继续查看星图和历史记录，每天可以做 ${n} 次题库自练。`,
  retained: (k: number | null) => `可以查看星图和历史记录；今天还能做 ${k ?? 0} 次题库自练`,
  aiUnavailable: '需要连接老师的功能暂时不可用。',
  needGuardianStudent: '需要家长开通',
  notOpenedGuardian: '尚未开通',
  openPlaceholder: '开通入口即将提供。',
  minutesLeft: (n: number) => `今天还剩 ${n} 分钟`,
  capReached: '今天的陪练到这里，可以继续做题库自练',
  curfew: (start: string, end: string) => `现在是休息时间（${start}–${end}），明天 ${end} 后可以继续`,
  curfewNear: (m: number) => `还有 ${m} 分钟到休息时间`,
  unavailable: '暂时无法获取。',
  adjustCap: '调整上限',
  adjustCurfew: '调整宵禁',
  capAndCurfew: (cap: number, start: string, end: string) => `单日上限 ${cap} 分钟；休息时间 ${start}–${end}`,
  remaining: (n: number, unit: string) => `剩余 ${n}${unit === 'minute' ? ' 分钟' : unit === 'byte' ? ' 字节' : ' 次'}`,
  periodEnd: (d: string) => `本周期到 ${d}`,
} as const;

export const RESOURCE_LABEL: Record<string, string> = {
  diagnosis_screen: '诊断（筛查）', diagnosis_full: '诊断（完整）', mock_exam: '模考', mistake_analysis: '错题分析',
  lesson_whiteboard: '讲评课', voice_realtime: '语音陪练', ai_active_time: '互动时长', upload: '上传', storage_bytes: '存储空间',
  deep_report: '深度报告',
};
export const resourceLabel = (code: string): string => RESOURCE_LABEL[code] ?? code;

export const SOURCE_LABEL: Record<string, string> = { trial: '试用', pilot_virtual: '试点', paid: '订阅', addon: '附加' };

export const REST = {
  reminder: (m: number, b: number) => `已经连续使用 ${m} 分钟，可以起来活动 ${b} 分钟。`,
  ack: '知道了',
} as const;

export const DIANDIAN = {
  entry: '点点',
  placeholder: '点点正在准备中。',
} as const;

/** 选科结果（BFF 的 outcome 一一映射） */
export const ENROLL_RESULT: Record<string, string> = {
  enrolled: '已开通。',
  already_active: '已开通。',
  limit_reached: '可开通的科目数已满。',
  change_next_period: '本周期已换过科目，下个周期可以开通。',
  no_subscription: '尚未开通。',
  not_launched: '暂未开放。',
  paused: '已暂停。',
  not_active: '这一科本来没有开通。',
  change_limit_reached: '本周期已换过 1 科。',
  GRADE_OUT_OF_RANGE: '不在初中年级，不能新开通学科。',
  NOT_FOUND: '没有找到这个孩子的档案。',
  CSRF: '页面已过期，请刷新后再试。',
  TOO_MANY_REQUESTS: '操作太频繁了，请稍后再试。',
  INVALID: '填写的内容不符合要求。',
  INTERNAL: '暂时无法完成，请稍后再试。',
};
export const slotText = (slot: string | undefined, limit: number | null | undefined): string =>
  `${slot === 'elective' ? '选修' : '核心'}${typeof limit === 'number' ? `（上限 ${limit} 科）` : ''}`;

export const ENROLLMENT = {
  heading: '选科',
  rulePickOne: '核心科目任选 1 科',
  ruleAllLaunched: '已上线核心科目全部可选',
  electiveSlots: (n: string) => (n === 'all_launched' ? '选修科目全部可选' : `选修槽 ${n} 个`),
  changeRule: '每个周期可换 1 科，换上的科目下个周期生效。',
  active: '已开通',
  paused: '已暂停',
  none: '未开通',
  notOpen: '暂未开放',
  enroll: (name: string) => `开通${name}`,
  pause: (name: string) => `暂停${name}`,
  studentReadOnly: '选科由家长确认。',
  /** 当前年级不在 7–9（BFF 按届别推算）：只能暂停已开通的学科，不能新选 */
  onlyPause: '不在初中年级：已开通的学科只能暂停，不能新开通。',
} as const;

export const TIME_GUARD = {
  heading: '时长设置',
  capLabel: '单日上限（分钟）',
  capHint: (plan: number) => `可以设为 0 到 ${plan} 分钟；不填表示按档位上限 ${plan} 分钟`,
  curfewStart: '休息时间开始',
  curfewEnd: '休息时间结束',
  curfewHint: (start: string, end: string) => `休息时间只能比默认的 ${start}–${end} 更长；两个都不填表示按默认时段`,
  save: '保存',
  saved: '已保存。',
  cap_above_plan: '单日上限不能超过档位上限。',
  curfew_must_cover_default: '休息时间需要覆盖默认时段。',
} as const;
export const TIME_RESULT: Record<string, string> = {
  saved: TIME_GUARD.saved, cap_above_plan: TIME_GUARD.cap_above_plan, curfew_must_cover_default: TIME_GUARD.curfew_must_cover_default,
  NOT_FOUND: ENROLL_RESULT['NOT_FOUND']!, CSRF: ENROLL_RESULT['CSRF']!, TOO_MANY_REQUESTS: ENROLL_RESULT['TOO_MANY_REQUESTS']!,
  INVALID: ENROLL_RESULT['INVALID']!, INTERNAL: ENROLL_RESULT['INTERNAL']!,
};

export const FAMILY_SHELL = {
  childPage: '孩子页',
  childPageFor: (label: string) => `${label}的孩子页`,
  createHeading: '新建孩子档案',
  gradeLabel: '年级',
  // 建档年级只用来推算中考届别（迁移 0045）：库里按“9 月 1 日起算的学年”推算，暑假（6–8 月）建档算上一学年
  gradeHint: '填本学年的年级（学年从 9 月 1 日起算；暑假里填刚读完的年级）。',
  regionLabel: '地区',
  regionDefault: 'nanjing',
  birthLabel: '出生年月（可不填）',
  create: '建档',
  consentHeading: '同意',
  consentText: '测试用草稿：正式的隐私政策与监护人同意书还没有发布，请只用合成档案测试。点“同意并记录”表示允许平台为这个孩子记录作答与学习数据，用来诊断、安排练习和生成报告；之后可以在“数据查看、导出与删除”里查看、导出或申请删除。',
  consentGrant: '同意并记录',
  consentFor: (label: string) => `为${label}记录同意`,
  onboarding: '完善学习档案',
  timeSettings: '时长设置',
  backToFamily: '回到家长首页',
} as const;
export const FAMILY_SHELL_RESULT: Record<string, string> = {
  created: '已建档。',
  recorded: '已记录。',
  NOT_FOUND: ENROLL_RESULT['NOT_FOUND']!,
  CSRF: ENROLL_RESULT['CSRF']!,
  TOO_MANY_REQUESTS: ENROLL_RESULT['TOO_MANY_REQUESTS']!,
  INVALID: ENROLL_RESULT['INVALID']!,
  INTERNAL: ENROLL_RESULT['INTERNAL']!,
};

/** 信任界面预留位（冲刺 5 实现，功能开关默认关；开关关时不渲染）。入口文字由人写人审 */
export const TRUST_SLOT: Record<string, string> = {
  why: '为什么',
  dispute: '我不同意',
  reconcile: '对账卡',
  weekly: '周报',
  data_rights: '数据查看、导出与删除',
};

/**
 * 信任界面（冲刺 5-H：“为什么”“我不同意”、考试录入与对账卡、家长数据权利）的全部文案。
 * 异议、对账卡、置信度等话术改动属必停。
 * 异议类型、下一步、异议状态、偏差方向、平台调整按编码映射到固定短句：文字不含编码原文
 * （例如 one_off_slip 不出现在页面上），也不写任何评价性文字（规则 11、12）。
 * 关于学生的句子不在这里：只来自判断（RenderedStatement.text，带 data-claim-id）。数字、日期、节点编号不拼进文案，
 * 由组件放在 data-value 元素里（端到端逐个文本节点核对：要么是这里的文案，要么在 data-claim-id / data-value 里）。
 */
export const TRUST = {
  unavailable: '暂时无法获取',
  entryWhy: '为什么',
  entryExams: '考试',
  entryDisputes: '我提出的异议',
  entryData: '数据查看、导出与删除',
  navLabel: '判断与数据',
  back: '返回',
  when: '时间',
} as const;

export const WHY = {
  heading: '为什么',
  statusLabel: '状态',
  evidenceHeading: '依据',
  evidenceEmpty: '没有可展示的依据',
  colTime: '时间',
  colKind: '证据种类',
  colLevel: '证据等级',
  colNode: '知识点编号',
  version: '依据版本',
  dashedNote: '这一条还在验证中',
} as const;

/** 判断状态（学生看“初步判断 / 待验证”，家长另附置信度说明 CONFIDENCE_BAND） */
export const WHY_STATUS: Record<string, string> = {
  hypothesis: '初步判断', to_verify: '待验证', established: '已有足够依据',
};
/** 证据种类（来源类型，规则 6） */
export const EVIDENCE_SOURCE: Record<string, string> = {
  objective: '客观记录', self: '学生自述', guardian: '家长观察', inferred: '平台推算',
};
export const EVIDENCE_LEVEL: Record<string, string> = { A: '可单独作为依据', B: '需要和其他依据一起看' };

export const DISPUTE = {
  heading: '我不同意',
  listHeading: '我提出的异议',
  empty: '还没有提出过异议',
  colKind: '类型',
  colStatus: '状态',
  colCreated: '提出时间',
  colResolved: '结束时间',
  colClaim: '对应的判断',
  openClaim: '查看',
  toList: '查看我提出的异议',
  colAction: '撤回',
  withdraw: '撤回这条异议',
  /** 提交后安排了验证题时，下一步提示后面跟的截止日期前缀（日期本身由组件放在 data-value 里） */
  verifyBy: '验证截止',
} as const;
/** 异议三条路（编码 → 短句；one_off_slip 只给学生本人） */
export const DISPUTE_KIND: Record<string, string> = {
  i_know: '其实已经会了', one_off_slip: '那次只是偶然', data_error: '记录有误',
};
/** 提交后的下一步（BFF next_step 编码 → 短句）与出错提示 */
export const DISPUTE_RESULT: Record<string, string> = {
  verification_scheduled: '已记下，并安排了验证题，做完后再看这条判断',
  observe_followups: '已记下，会结合后面的同类题再看',
  open_fact_for_correction: '已记下，请到原来填写的地方核对并改正',
  NOT_FOUND: '没有找到',
  STATE_CONFLICT: '这一条现在不能提出异议',
  CONFLICT: '这一条现在不能提出异议',
  FORBIDDEN: '没有权限',
  TOO_MANY: '操作太频繁了，请稍后再试',
  TOO_MANY_REQUESTS: '操作太频繁了，请稍后再试',
  CSRF: '页面已过期，请刷新后再试',
  INVALID: '填写的内容不符合要求',
  UNAVAILABLE: '暂时无法获取',
  INTERNAL: '暂时无法完成，请稍后再试',
};
/** 下一步编码在 DOM 里只给序号（data-code="next-1"），编码本身不进页面（specs/why-page-e2e） */
export const DISPUTE_NEXT_DOM: Record<string, string> = {
  verification_scheduled: 'next-1', observe_followups: 'next-2', open_fact_for_correction: 'next-3',
};
/** 撤回异议的结果（sie-deletion-generation 3c）：只有“已撤回”与出错提示 */
export const DISPUTE_WITHDRAW_RESULT: Record<string, string> = {
  withdrawn: '已撤回',
  STATE_CONFLICT: '这条异议已经结束，不能撤回',
  CONFLICT: '这条异议已经结束，不能撤回',
  NOT_FOUND: DISPUTE_RESULT['NOT_FOUND']!, FORBIDDEN: DISPUTE_RESULT['FORBIDDEN']!, TOO_MANY: DISPUTE_RESULT['TOO_MANY']!,
  TOO_MANY_REQUESTS: DISPUTE_RESULT['TOO_MANY_REQUESTS']!, CSRF: DISPUTE_RESULT['CSRF']!, INVALID: DISPUTE_RESULT['INVALID']!,
  UNAVAILABLE: DISPUTE_RESULT['UNAVAILABLE']!, INTERNAL: DISPUTE_RESULT['INTERNAL']!,
};
export const DISPUTE_STATUS: Record<string, string> = {
  open: '已提出', verifying: '验证中', resolved_supported: '验证支持这条异议，原判断不再使用',
  resolved_unsupported: '原判断维持不变', fact_corrected: '记录已更正', rejected: '已结束，原判断不再显示',
  withdrawn: '已撤回',
};

export const EXAM = {
  heading: '考试',
  planHeading: '录入考试安排',
  subject: '学科',
  type: '考试类型',
  date: '考试日期',
  fullScore: '满分',
  fullScoreHint: '七八年级一般是 100 分，九年级一般是 120 分',
  scope: '考试范围（勾选这次考试要考的知识点）',
  scopeHint: '可以整个主题一起勾；最多 64 个知识点',
  wholeTopic: '整个主题',
  noMap: '这一科的知识地图还没发布，暂时不能录考试安排',
  switchSubject: '换成这一科',
  submitPlan: '保存考试安排',
  scoreHeading: '录入成绩',
  rawScore: '得分',
  submitScore: '保存成绩',
  toPlan: '录入新的考试安排',
  scopeHeading: '考试范围',
  scopeAdjusted: '（这个知识点已调整）',
  deleteHeading: '删除这场考试安排',
  deleteNote: '只能删自己录的；删掉后预测与对账一并删除，不能恢复，已录的成绩会留下',
  submitDelete: '删除',
} as const;
/** 考试页上的再练条目（specs/exam-scope-practice） */
export const EXAM_PRACTICE = { heading: '范围里可以再练的题' } as const;
/** 考试录入的学科（产品命名空间；英语不显示） */
export const EXAM_SUBJECT: Record<string, string> = {
  aya: '数学', wenli: '语文', zhixing: '道法',
};
export const EXAM_TYPE: Record<string, string> = {
  monthly: '月考', midterm: '期中', final: '期末',
  mock1: '一模', mock2: '二模', other: '其他',
};
/** 删除考试安排的结果：NOT_FOUND 单独说明（不是本人录的或已删过），其余同录入 */
export const EXAM_DELETE_RESULT: Record<string, string> = {
  NOT_FOUND: '这场考试安排不是你录的，或已经删掉了',
  CSRF: DISPUTE_RESULT['CSRF']!, INVALID: DISPUTE_RESULT['INVALID']!, FORBIDDEN: DISPUTE_RESULT['FORBIDDEN']!, INTERNAL: DISPUTE_RESULT['INTERNAL']!,
  TOO_MANY_REQUESTS: DISPUTE_RESULT['TOO_MANY_REQUESTS']!,
};
export const EXAM_RESULT: Record<string, string> = {
  saved: '已保存',
  NOT_FOUND: DISPUTE_RESULT['NOT_FOUND']!, CONFLICT: '刚刚有人录入了同一场考试，请刷新后再看',
  SCOPE_EMPTY: '请至少勾选一个知识点',
  SCOPE_TOO_MANY: '最多 64 个知识点，请缩小范围',
  UNAVAILABLE: TRUST.unavailable,
  TOO_MANY: DISPUTE_RESULT['TOO_MANY']!, TOO_MANY_REQUESTS: DISPUTE_RESULT['TOO_MANY_REQUESTS']!, CSRF: DISPUTE_RESULT['CSRF']!,
  INVALID: DISPUTE_RESULT['INVALID']!, FORBIDDEN: DISPUTE_RESULT['FORBIDDEN']!, INTERNAL: DISPUTE_RESULT['INTERNAL']!,
};

export const PREDICTION = {
  heading: '考前预测区间',
  interval: '区间',
  to: '到',
  frozen: '已固定，不再变动',
  notFrozen: '考试当天固定，之后不再变动',
  levelNote: '这个区间的把握程度约为',
  none: '暂时没有可展示的预测',
} as const;

export const RECONCILE = {
  heading: '对账卡',
  actual: '实际得分',
  within: '实际得分在预测区间内',
  outside: '实际得分在预测区间外',
  nodes: '偏差涉及的知识点编号',
  directions: '偏差方向',
  adjustments: '平台据此做的调整',
  statements: '说明',
  none: '暂时没有对账卡',
} as const;
/** 偏差方向（四值编码 → 中性短语，不评价学生） */
export const DEVIATION_DIRECTION: Record<string, string> = {
  item_type_transfer: '题型变化', time_shortage: '时间分配',
  calculation_slip: '计算环节', diagnosis_optimistic: '平台原来的估计偏高',
};
export const ADJUSTMENT: Record<string, string> = {
  claims_to_verify: '相关判断改为待验证', retest_scheduled: '已安排复测', interval_widened: '放宽了预测区间',
  model_parameter_adjusted: '调整了平台的估计方法', none: '这次没有调整',
};

export const DATA_RIGHTS = {
  heading: '数据查看、导出与删除',
  exportHeading: '导出',
  exportNote: '导出文件只能下载一次，过一段时间会失效',
  // 0049：profile 主题同时有建档年级 grade 与届别 exam_cohort，说明两者的区别（措辞由人写人审）
  exportGradeNote: '导出文件里的 grade 是建档时填写的年级；当前年级由届别推算。',
  exportStart: '生成导出文件',
  download: '下载导出文件',
  exportGone: '下载凭据已失效，请重新生成',
  erasureHeading: '删除',
  erasureNote: '申请后需要再确认一次；确认后有冷静期，冷静期内可以撤回',
  erasureStart: '申请删除',
  confirmCheck: '我已了解删除后无法恢复',
  confirm: '确认删除',
  reauth: '为了安全，请先重新登录，再重新申请并确认',
  relogin: '重新登录',
  requestsHeading: '删除申请',
  none: '没有删除申请',
  colStatus: '状态',
  colRequested: '申请时间',
  colCooling: '冷静期剩余',
  days: '天',
  hours: '小时',
  cancel: '撤回',
  receiptHeading: '删除回执',
  receiptTable: '数据表',
  receiptRows: '删除行数',
  receiptScopes: '范围',
  // 0088：家长端列表里孩子本人发起的删除申请（家长能看到状态，不能撤回）
  initiatorStudent: '孩子本人申请',
} as const;
/**
 * 学生本人的“我的数据”（B16 本人入口 PR 3，开关 self_data_rights）：满 14 周岁才有入口。面向学生的说明改动属必停；
 * 表头、天、小时、撤回等中性标签与家长页共用 DATA_RIGHTS。
 */
export const SELF_DATA = {
  entry: '我的数据',
  heading: '我的数据：导出与删除',
  exportNote: '导出文件只能下载一次，过一段时间会失效',
  erasureNote: '申请后需要再确认一次；确认后有冷静期，冷静期内只有你自己可以撤回',
  guardianNotice: '家长能看到删除申请和状态',
  reauth: '为了安全，请家长重新打开学生模式，再重新申请并确认',
  requestsHeading: '我的删除申请',
} as const;
/** 删除申请状态（pending 按是否已确认分两种显示） */
export const ERASURE_STATUS: Record<string, string> = {
  awaiting_confirm: '等待再次确认', cooling_off: '冷静期内', cancelled: '已取消', executed: '已删除',
};
export const ERASURE_CANCEL_REASON: Record<string, string> = {
  guardian: '家长撤回', link_revoked: '家长与孩子的绑定已解除', confirm_expired: '超过了确认时限',
  // 0088：只出现在孩子本人发起的请求上（本人撤回、执行时学生账号已停用）
  self: '本人撤回', account_inactive: '学生账号已停用',
};
export const ERASURE_SCOPE: Record<string, string> = {
  claim_ledger: '平台作出的判断', facts: '填写的信息与考试记录', evidence: '作答与学习记录', inference: '平台推算的结果',
  reports: '报告与周报', uploads: '上传的文件',
};
export const DATA_RESULT: Record<string, string> = {
  ready: '导出文件已生成',
  requested: '已申请，请再确认一次',
  confirmed: '已确认，进入冷静期',
  cancelled: '已撤回',
  REAUTH_REQUIRED: '为了安全，请先重新登录，再重新申请并确认',
  CONFIRMATION_REQUIRED: '确认已失效，请重新申请',
  STATE_CONFLICT: '现在不能进行这项操作',
  CONFLICT: '现在不能进行这项操作',
  NOT_FOUND: DISPUTE_RESULT['NOT_FOUND']!, FORBIDDEN: DISPUTE_RESULT['FORBIDDEN']!, TOO_MANY: DISPUTE_RESULT['TOO_MANY']!,
  TOO_MANY_REQUESTS: DISPUTE_RESULT['TOO_MANY_REQUESTS']!, CSRF: DISPUTE_RESULT['CSRF']!, INVALID: DISPUTE_RESULT['INVALID']!,
  UNAVAILABLE: DISPUTE_RESULT['UNAVAILABLE']!, INTERNAL: DISPUTE_RESULT['INTERNAL']!,
};

/**
 * 跨科周报 v0（冲刺 5-H 设计要点 4）：学生版“成长手记”、家长版周报。段落标题与衔接文字改动属必停；
 * 关于学生的句子只来自判断（BFF 转来的判断渲染句，带 data-claim-id）；客观栏的数字放在 data-value 里，只配中性的栏目标签。
 */
export const WEEKLY = {
  studentHeading: '成长手记',
  guardianHeading: '本周周报',
  entryStudent: '成长手记',
  entryGuardian: '本周周报',
  empty: '这一周还没有周报',
  weekStart: '从',
  weekEnd: '到',
  preliminary: '初步判断',
  objectiveHeading: '使用记录',
  objectiveSource: '来自使用记录，不是判断',
  usage: '使用时长（分钟）',
  // 计划完成 / 跳过（PLT-15）：学生自己点的记录，同一任务以最后一次为准；不是核实过的完成，更不是掌握（规则 6、11）。
  // 0057 起单独一栏、来源学生自述（self）；（仍是“来自使用记录，不是判断”的豁免，用户已确认）
  selfMarkedHeading: '学生自己标记',
  selfMarkedSource: '学生自己标记的，来自使用记录，不是判断',
  planDone: '自己标记完成的计划任务',
  planSkipped: '自己标记跳过的计划任务',
  colSubject: '学科',
  colPractice: '练习时长（分钟）',
  colAttempts: '作答题数',
} as const;
/** 周报句子的判断来源不是模型推断时的标注（客观记录、学生自述、家长观察；规则 6） */
export const WEEKLY_SOURCE: Record<string, string> = {
  objective: '客观记录', self: '学生自述', guardian: '家长观察',
};
/** 周报段落（编码 → 标题）：学生 lit / working_on / next；家长 progress / stuck / suggestion / prediction */
export const WEEKLY_SECTION: Record<string, string> = {
  lit: '亮起的星', working_on: '正在练的', next: '接下来',
  progress: '这周的进展', stuck: '还在练的', suggestion: '可以这样做', prediction: '考试预测',
};

/**
 * 首份报告开发演示页（SIE-02b 第二步 PR 2，开关 report，只在开发、测试构建里）的页面标签。
 * 报告的顶部提示语、标题与各节衔接短语是洞察服务按策略版本登记的固定文字，关于学生的句子只来自判断
 * （BFF 转来的 sentences[].text，带 data-claim-id），都不在这里。待验证的判断画虚线、不显示结论文字，只配下面的中性标签。
 */
export const FIRST_REPORT = {
  heading: '首份报告（开发演示）',
  devNote: '开发演示：合成数据',
  preliminary: '初步判断',
  verifyHeading: '待验证',
  verifyNote: '这一条还在验证中',
  empty: '还没有可展示的报告',
} as const;
/** 报告的节（判断类别编码 → 标题） */
export const FIRST_REPORT_SECTION: Record<string, string> = { node_mastery: '按知识点看', node_transfer: '换一种题型看' };

/**
 * 错题再练（specs/practice-loop-stage1 PR 4，前端开关 practice，默认关；只给学生本人，家长端没有入口）的全部文案。
 * 面向学生的话术改动属必停。
 * 只陈述事实，不评价、不推断：不显示错因、掌握度、星态，不出现“粗心”“薄弱”之类的词（规则 11、12；七科合同第 5 条）。
 * 条目来源（“这道题上次没做对”一类关于学生作答的陈述）是否算规则 11 所指的关于学生的陈述待人确认（lessons PR 1+2 待人确认 9），
 * 默认只说来自哪里、不说做得如何；“已做对 / 闭环”只是再练状态，不是掌握结论，列表上也用中性的“这一条已完成”。
 * 判分结论只来自验证器或 Rubric（BFF 转来的 verdict 枚举，规则 3）；待复核时只显示“等待复核”，不显示结论。
 * 数字、日期、知识节点编号不拼进文案，由组件放在 data-value 元素里。
 */
export const PRACTICE = {
  entry: '错题再练',
  heading: '错题再练',
  back: '返回科目',
  backToList: '返回再练列表',
  empty: '这一科现在没有要再练的题',
  unavailable: '暂时无法获取',
  colSource: '来源',
  colNode: '知识点',
  colLevel: '层次',
  colStatus: '状态',
  colRound: '轮次',
  roundOf: '轮，共',
  nextRoundAt: '下一轮开放时间',
  start: '再练一道同类题',
  itemHeading: '题目',
  choiceLegend: '选一个答案',
  choiceLegendMulti: '选出所有合适的答案',
  answerLabel: '答案',
  textLabel: '写下你的回答',
  textCount: '已写字数 / 字数上限',
  submit: '提交',
  needAnswer: '先写好答案再提交',
  retry: '再提交一次',
  newItem: '换一道题',
  another: '再练一道',
  resultHeading: '这次作答',
  pendingReview: '等待复核',
  itemUnavailable: '这一条暂时没有可练的题',
  // 判分后留在页面上的题目与作答、接着练（specs/practice-keep-item）
  myAnswer: '我的回答',
  chosen: '我选的',
  following: '练下一条',
  // 交题前自报的把握度（specs/practice-unsure）
  selfReport: '这道题你有把握吗（可以不选）',
  selfReportNote: '照实选就好，不影响判分。没把握或猜的，做对了错题也会留着再练',
  keptUnsure: '你选了没把握或猜的，这一条先留着',
  allDone: '现在能练的都练完了',
  // 再练提示（specs/t5-tutoring 第二节）：提示原文来自内容包，这里只有按钮与状态
  hint: '要提示',
  hintMore: '再要一级提示',
  hintHeading: '提示',
  hintWithheld: '这一级没有提示，先自己试试',
  hintEnd: '这道题没有更多提示了',
  hintFailed: '提示暂时拿不到，可以先自己试试',
} as const;

/**
 * 讲题对话（specs/t5-tutoring 第三节；目前只有数学阿鸦）。老师的话由模型写、阿鸦适配器检查，这里只有页面文字。
 * disclosure 是登记表里阿鸦的身份披露原文；limitBefore、limitAfter 是阿鸦登记过的两句到上限的话（tests/practice.test.ts 逐字核对）
 */
export const PRACTICE_CHAT = {
  heading: '和阿鸦聊这道题',
  disclosure: '我是 AI 扮演的数学教练',
  cost: '老师每回一句，用 1 分钟 AI 时长。',
  counts: '聊过之后做对，不算独立做对。',
  me: '我',
  tutor: '阿鸦',
  label: '卡在哪一步？写给阿鸦',
  send: '发给阿鸦',
  resend: '原样再发一次',
  remaining: '还能说的句数',
  waiting: '阿鸦正在想',
  // 引老师的一句话（specs/tutor-quote）。quoted 也是发出去的消息开头：这是学生说的话，不是老师的话术
  pick: '这句没看懂',
  quoted: '我没看懂你这句话：',
  unpick: '不引这句了',
  limitBefore: '这道题先聊到这儿。把你现在的答案提交上去，再看结果。',
  limitAfter: '这道题先聊到这儿。换一道同类题，用刚才的方法走一遍。',
} as const;
/** 对话的失败提示（src/practice/view.ts 的 ChatError） */
export const PRACTICE_CHAT_ERROR = {
  retry: '没收到回话，过一会儿原样再发一次',
  quota: '现在没有可用的 AI 时长，先自己试试',
  hint_first: '先把上面的提示看完，再来聊',
  broken: '这段对话接不上了，换一道题可以重新聊',
  unavailable: '这道题现在聊不了，先自己试试',
} as const;

/** 条目来源（wrong / hint_followup → 来源）：只说来自哪里，不说对错（待人确认：是否算关于学生的陈述） */
export const PRACTICE_SOURCE: Record<string, string> = { wrong: '来自以前的作答', hint_followup: '来自看过提示的题' };
/** 题目的认知层次（描述题目，不描述学生） */
export const PRACTICE_LEVEL: Record<string, string> = {
  know: '识记', understand: '理解', apply: '运用', synthesize: '综合',
};
/** 条目的再练状态（只是再练进度，不是掌握结论） */
export const PRACTICE_STATUS: Record<string, string> = {
  due: '可以再练',
  waiting: '下一轮还没开始',
  closed: '这一条已完成',
  exhausted: '可以先看看讲解',
  unavailable: '暂时没有可练的题',
};
/** 判分结论（验证器或 Rubric 的 verdict 枚举）；needs_review 与待复核同样只显示“等待复核” */
export const PRACTICE_VERDICT: Record<string, string> = {
  correct: '判分结果：正确',
  incorrect: '判分结果：不正确',
  partial: '判分结果：部分正确',
  not_applicable: '这次作答已记录',
};
/** 自报的把握度（specs/practice-unsure） */
export const PRACTICE_SELF_REPORT = { confident: '有把握', unsure: '没把握', guessed: '猜的' } as const;
/** 作答之后条目的新状态 */
export const PRACTICE_AFTER: Record<string, string> = {
  due: '这一条还可以再练',
  waiting: '下一轮开放时间',
  closed: '这一条已完成',
  exhausted: '可以先看看讲解',
};
/**
 * 简答作答在等复核（specs/zhixing-practice-subjective PR 3；条目 status = waiting、waiting_reason = pending_review）：
 * 列表上的状态与作答之后的说明。只说这一条在等复核、复核之后才能继续，不说作答好坏、不说学生（规则 11、12）；人写人审
 */
export const PRACTICE_PENDING_REVIEW_WAIT: Record<'status' | 'after', string> = {
  status: '等复核',
  after: '这一条要等复核之后才能继续',
};
/** 取题与作答被拒的提示（BFF 的 402 宵禁与额度、409、410、422、429、503 等映射成这些编码，见 src/practice/view.ts） */
export const PRACTICE_ERROR: Record<string, string> = {
  curfew: '现在是休息时间，明天再继续',
  no_entitlement: '这项功能暂时不可用，需要家长开通',
  daily_limit_reached: '今天的题库自练次数已经用完，明天可以继续',
  not_due: '这一条现在不能再练，请回到列表看看',
  ticket_used: '这道题不能再提交了，请换一道题',
  expired: '这道题已经过期，请换一道题',
  invalid_answer: '答案的格式不对，请检查后再提交',
  retry: '这次没有确认提交成功，请再提交一次',
  rate_limited: '请稍等一会儿再提交一次',
  unavailable: '暂时无法完成，请稍后再试',
};

/** 错题再练的全部文案（并入 ALL_SHELL_COPY：禁语、禁用推断词表、比较营销词表的扫描在 tests/shell.test.ts） */
export const ALL_PRACTICE_COPY: string[] = [
  ...Object.values(PRACTICE), ...Object.values(PRACTICE_SOURCE), ...Object.values(PRACTICE_LEVEL), ...Object.values(PRACTICE_STATUS),
  ...Object.values(PRACTICE_VERDICT), ...Object.values(PRACTICE_SELF_REPORT), ...Object.values(PRACTICE_AFTER), ...Object.values(PRACTICE_PENDING_REVIEW_WAIT), ...Object.values(PRACTICE_ERROR),
  ...Object.values(PRACTICE_CHAT), ...Object.values(PRACTICE_CHAT_ERROR),
];

/**
 * 复测与验证题（specs/retest-delivery-kge05，前端开关 STARBUDDY_RETEST_UI，默认关；只给学生本人，家长端没有入口）的全部文案。
 * 面向学生的话术改动属必停。
 * 条目类别只写“复测”“验证题”，不说为什么安排；不出现关于学生的陈述（规则 11），
 * 不显示掌握度、星态、错因、任务原因，不出现“粗心”“薄弱”之类的词（规则 12）。“做完”只表示这一条不再出题，不是掌握结论。
 * 判分结论只来自验证器或 Rubric（BFF 转来的 verdict 枚举，规则 3）；待复核时只显示“等待复核”。
 */
export const RETEST = {
  entry: '复测',
  heading: '复测',
  back: '返回科目',
  backToList: '返回复测列表',
  empty: '这一科现在没有到期的复测',
  unavailable: '暂时无法获取',
  colKind: '类别',
  colNode: '知识点',
  colLevel: '层次',
  colStatus: '状态',
  start: '开始',
  itemHeading: '题目',
  choiceLegend: '选一个答案',
  choiceLegendMulti: '选出所有合适的答案',
  answerLabel: '答案',
  textLabel: '写下你的回答',
  textCount: '已写字数 / 字数上限',
  submit: '提交',
  needAnswer: '先写好答案再提交',
  retry: '再提交一次',
  newItem: '换一道题',
  another: '再做一道',
  resultHeading: '这次作答',
  pendingReview: '等待复核',
  itemUnavailable: '这一条暂时没有可做的题',
  myAnswer: '我的回答',
  chosen: '我选的',
} as const;
/** 条目类别（retest / verify） */
export const RETEST_KIND: Record<string, string> = { retest: '复测', verify: '验证题' };
/** 题目的认知层次（描述题目，不描述学生） */
export const RETEST_LEVEL: Record<string, string> = {
  know: '识记', understand: '理解', apply: '运用', synthesize: '综合',
};
/** 列表上的条目状态；waiting 只会是简答作答在等复核（specs/zhixing-practice-subjective PR 3，人写人审） */
export const RETEST_STATUS: Record<string, string> = {
  due: '可以开始',
  waiting: '等复核',
  unavailable: '暂时没有可做的题',
};
/** 判分结论（验证器或 Rubric 的 verdict 枚举） */
export const RETEST_VERDICT: Record<string, string> = {
  correct: '判分结果：正确',
  incorrect: '判分结果：不正确',
  partial: '判分结果：部分正确',
  not_applicable: '这次作答已记录',
};
/** 作答之后条目的新状态（done 只表示这一条不再出题） */
export const RETEST_AFTER: Record<string, string> = {
  due: '这一条还可以再做一道',
  waiting: '这一条要等复核之后才能继续',
  done: '这一条已完成',
};
/** 取题与作答被拒的提示（编码同错题再练，见 src/retest/view.ts） */
export const RETEST_ERROR: Record<string, string> = {
  curfew: '现在是休息时间',
  no_entitlement: '这项功能暂时不可用',
  daily_limit_reached: '今天的次数已经用完',
  not_due: '这一条现在不能做，请回到列表看看',
  ticket_used: '这道题不能再提交了，请换一道题',
  expired: '这道题已经过期，请换一道题',
  invalid_answer: '答案的格式不对，请检查后再提交',
  retry: '这次没有确认提交成功，请再提交一次',
  rate_limited: '请稍等一会儿再提交一次',
  unavailable: '暂时无法完成，请稍后再试',
};

/** 复测与验证题的全部文案（并入 ALL_SHELL_COPY：禁语、禁用推断词表、比较营销词表的扫描在 tests/shell.test.ts） */
export const ALL_RETEST_COPY: string[] = [
  ...Object.values(RETEST), ...Object.values(RETEST_KIND), ...Object.values(RETEST_LEVEL), ...Object.values(RETEST_STATUS),
  ...Object.values(RETEST_VERDICT), ...Object.values(RETEST_AFTER), ...Object.values(RETEST_ERROR),
];

/**
 * 今日计划跨科编排（PLT-11，specs/today-plan-orchestration-plt11；前端开关 STARBUDDY_TODAY_ORCH，默认关；只给学生本人）的全部文案。
 * 面向学生的话术改动属必停。
 * 不出现关于学生的陈述（推荐理由沿用按科任务的那一条，渲染在 TaskList 里）；不显示掌握、置信度、证据、来源与原因编码；
 * 截掉的条数是唯一外露的数字，放在 data-value 里，不拼进文案。
 */
export const TODAY_ORCH = {
  heading: '今天的顺序',
  go: '去做',
  minutes: '预计分钟',
  untitled: '一项任务',
  empty: '今天没有要做的',
  unavailable: '暂时无法获取',
  truncated: '留到之后的任务数',
  partial: '有些内容暂时没有列出',
} as const;
/** 条目类别：复测列表的复测 / 验证、再练、计划原有的类别（只写类别名） */
export const TODAY_ORCH_KIND: Record<string, string> = {
  retest: '复测', verify: '验证题', practice: '错题再练',
  diagnose: '诊断', review: '复习', lesson: '微课',
  mock_exam: '模考',
};
/**
 * 今日计划“完成”“先跳过”（PLT-15 PR2，specs/today-plan-snapshot-plt15 范围第 3 条；只给学生本人、只对带任务 ID 的条目）。
 * 改动属必停；不评价学生、不出现人设话术，
 * 也不说“已掌握”“已完成核实”：这只是学生自己点的记录（规则 6）。
 */
export const TODAY_MARK = {
  done: '完成',
  skip: '先跳过',
  recorded: '已记下',
} as const;
export const ALL_TODAY_ORCH_COPY: string[] = [...Object.values(TODAY_ORCH), ...Object.values(TODAY_ORCH_KIND), ...Object.values(TODAY_MARK)];

/**
 * 做题等待时的动作级过程状态（specs/process-status；诊断、再练、复测共用，组件 src/shell/ProcessStatus.tsx）。
 * 面向学生的话术改动属必停。
 * 只说“在做什么动作”，不说服务端内部步骤（不写“正在核对答案”“正在判分”），不评价、不预计时间、不说快慢原因。
 */
export const PROCESS_STATUS = {
  preparing: '正在准备',
  submitting: '正在提交',
  next: '正在准备下一步',
  seconds: '秒',
  still: '还在处理，请稍等',
} as const;

/**
 * 讲解白板“指着元素提问”（specs/stage-point-to-ask 第二节第 4、5 条；预制答疑见 specs/stage-point-to-ask-answer）：菜单四种问题、取消、问这一步、读屏标签、没有答疑时的兜底。
 * 面向学生的文案，改动属必停；{step}、{index} 由调用方替换，不拼接其他文字。
 */
export const STAGE_ASK = {
  why_step: '这一步为什么这样做',
  what_is: '这里是什么意思',
  where_from: '这个是从哪来的',
  again: '再讲一遍这一步',
  cancel: '取消',
  ask_step: '问这一步',
  menu: '想问什么',
  element_label: '第 {step} 步写的第 {index} 项',
  slot_item_figure: '题图',
  slot_student_answer: '我的作答',
  no_answer: '这一步还没有准备好回答，可以再讲一遍这一步',
} as const;

/**
 * 讲评课页面（specs/stage-lesson-session ③b-5）：开始、余量、上限、各种不能继续的原因。面向学生的话术改动属必停。
 * 菜单、兜底与“再讲一遍”沿用 STAGE_ASK；等待用 PROCESS_STATUS。
 * 只陈述事实，不评价学生、不说为什么额度不够。{n} 由调用方替换为数字（放在 data-value 里），不拼接其他文字。
 */
export const LESSON = {
  heading: '讲评课',
  start: '开始这节讲评课',
  startHint: '开始后计一次讲评课',
  questionsLeft: '这节课还可以问',
  questionsUnit: '次',
  limit: '这节课的提问次数用完了，可以再讲一遍这一步',
  play: '播放',
  pause: '暂停',
  prev: '上一步',
  next: '下一步',
  restart: '从头再讲',
  back: '返回学科',
  // 讲评课目录（specs/lesson-catalog PR D）：科目页列表与再练、复测判分之后的入口
  catalogHeading: '讲评课',
  catalogSteps: '共',
  catalogStepsUnit: '步',
  catalogEmpty: '这一科还没有讲评课',
  catalogUnavailable: '讲评课列表暂时无法获取',
  forItem: '看这道题的讲评课',
} as const;
export const LESSON_ERROR = {
  login: '请重新登录',
  not_found: '没有找到这节讲评课',
  quota: '现在不能开始这节讲评课',
  curfew: '现在是休息时间',
  expired: '这节讲评课已结束，可以重新开始',
  closed: '这节讲评课不能继续了，可以重新开始',
  retry: '暂时没有连上，请再试一次',
  unavailable: '这节讲评课暂时打不开',
  invalid: '这个问题暂时问不了',
  content: '这节讲评课的内容暂时打不开',
  retryButton: '再试一次',
} as const;
export const ALL_LESSON_COPY: string[] = [...Object.values(LESSON), ...Object.values(LESSON_ERROR)];

/**
 * 点点课堂外带题来问（specs/diandian-entry-intent PR 4；点点规格书 4.15）。面向学生的话属人设话术，改动必停、
 * 跑人设回归。点点不答题：这里没有任何讲解、答案、对错、难易的话，也不对学生作任何陈述（规则 11、12）。
 * 选择卡的问句只有一个问号（一问一停）；交接句只说去哪一科（规格 4.15 第 5 条：只说交给哪位老师，老师称呼由人设负责人写定）。
 * 转介话术不在这里：用登记表的原文（DIANDIAN_REFERRAL，tests/entry.test.ts 逐字核对 packages/personas/registry.yaml）。
 */
export const DIANDIAN_ENTRY = {
  label: '带一道题来问点点',
  placeholder: '把题目打在这里',
  limit: '最多 500 字',
  send: '发给点点',
  choose: '是要提示，还是好好学这个知识点？',
  hint: '要提示',
  learn: '好好学',
  later: '先不弄',
  talk: '不是题目，想找人说说',
  handoff: '这题交给这一科的老师',
  go: '去这一科',
  pickSubject: '先选一科',
  back_to_study: '我们回到学习上来吧',
  again: '再问一题',
} as const;
export const DIANDIAN_ENTRY_ERROR = {
  no_subjects: '还没有开通可以带题来问的科目',
  curfew: '现在是休息时间',
  busy: '问得太快了，过一会儿再试',
  invalid: '题目需要在 500 字以内',
  not_found: '现在不能带题来问',
} as const;
/** 点点的转介话术：登记表原文（备考搭子 V1.0 §4.9，点点 V1.2 第一章原样继承），只在决定为 referral 时出现 */
export const DIANDIAN_REFERRAL = '这个我可能帮不了你，但这事儿值得找信得过的人聊聊——学校心理老师、班主任，或者家里人。要不我们先回到刚才那道题？';
/**
 * 告诉学生转介会留记录（specs/referral-student-notice；面向学生，改动必停）。点点入口与讲题对话共用。这是平台说明，不是点点或老师说的话。
 * before：点“不是题目，想找人说说”之前就看得到；after：转介话术下面，系统自己判断出来的也显示。
 * 说的都要属实：记录里没有学生写的话（迁移 0095）；领取的人能查看监护人手机号（迁移 0096）。实现变了，这两句要跟着改。
 */
export const REFERRAL_NOTICE = {
  before: '点了会留一条记录：负责的老师能看到你点过，看不到你写了什么；需要时可能会联系你家里。',
  after: '这会留一条记录：负责的老师能看到有这件事，看不到你写了什么；需要时可能会联系你家里。',
} as const;
export const ALL_DIANDIAN_ENTRY_COPY: string[] = [...Object.values(DIANDIAN_ENTRY), ...Object.values(DIANDIAN_ENTRY_ERROR), ...Object.values(REFERRAL_NOTICE)];

/**
 * 点点按钮式问答（specs/t5-tutoring 第四节，前端开关 STARBUDDY_DIANDIAN_QA，默认关；点点规格书 4.15 第 7 条）。面向学生的话属人设话术，改动必停、跑人设回归。
 * 不调模型：“今天先做什么”只引今日计划的第一项与它已有的理由，不新增关于学生的陈述（规则 11）；“平台怎么用”是固定问答，
 * 与登记表 packages/personas/registry.yaml 点点的 faq 逐字相同（tests/diandian-qa.test.ts 核对）。
 */
export const DIANDIAN_QA = {
  label: '可以问点点',
  today: '今天先做什么',
  howto: '平台怎么用',
  todayLead: '今天的计划里，排在第一的是这个',
  todayNoReason: '计划里没有写这一项的理由',
  todayPage: '今天的安排在“今日”页',
  todayGo: '去“今日”页',
} as const;
export const DIANDIAN_FAQ = [
  { id: 'start', q: '从哪里开始？', a: '从“今日”开始就行，今天要做的都按顺序列在上面。' },
  { id: 'star', q: '星图上的星是什么？', a: '一颗星对应一个知识点。亮不亮，由平台按作答记录来算。' },
  { id: 'star_lit', q: '星怎么才会亮？', a: '要自己做对，换几种题型、换个变式也能做对。反复刷同一类题，星不会亮。' },
  { id: 'practice', q: '错题再练是什么？', a: '以前没做对的题，会换成同类题再练。练完一轮，隔几天还有下一轮。' },
  { id: 'hint', q: '要提示会有什么影响？', a: '提示一级一级给，提交前有上限。第一条只是思路提醒；再往后看了提示做对，就不算独立做对，之后还会再练到。' },
  { id: 'retest', q: '复测是什么？', a: '练过的知识点，隔一段时间再做一次。复测的时候没有提示。' },
  { id: 'lesson', q: '讲评课怎么用？', a: '在科目页挑一节，老师会一步一步讲。哪一步没听懂，点“问这一步”。' },
  { id: 'diagnosis', q: '诊断是做什么的？', a: '诊断会出一组题，后面先练什么，会参考它的结果。它不是考试。' },
  { id: 'review', q: '为什么写着“等待复核”？', a: '有些作答要由人再核对一遍，核对完才有结果。等的时候可以先做别的。' },
  { id: 'why', q: '“为什么”点开是什么？', a: '是这句话依据了哪些记录，一条一条列出来。' },
  { id: 'dispute', q: '觉得平台说得不对怎么办？', a: '点开那句话旁边的“为什么”，里面有“我不同意”。选好原因提交，平台会记下来。' },
  { id: 'quota', q: '要提示、上讲评课算次数吗？', a: '要提示不算次数。讲评课每开始一节，算一次。' },
  { id: 'rest', q: '休息时间为什么不能做题？', a: '到了休息时间就先停，结束以后再继续。家长可以把这段时间设长，不能设短。' },
  { id: 'subjects', q: '怎么加一科，或者换一科？', a: '选科由家长确认，在家长的页面里改。' },
  { id: 'who', q: '点点是谁？', a: '这是 AI 扮演的陪练角色。我可以告诉你今天先做什么、平台怎么用；讲题找这一科的老师。' },
] as const;
export type FaqId = (typeof DIANDIAN_FAQ)[number]['id'];
export const ALL_DIANDIAN_QA_COPY: string[] = [...Object.values(DIANDIAN_QA), ...DIANDIAN_FAQ.flatMap((f) => [f.q, f.a])];

/** 信任界面的全部文案（静态检查逐条扫描；端到端的“每个文本节点”核对也用它） */
export const ALL_TRUST_COPY: string[] = [
  ...Object.values(TRUST), ...Object.values(WHY), ...Object.values(WHY_STATUS), ...Object.values(EVIDENCE_SOURCE),
  ...Object.values(EVIDENCE_LEVEL), ...Object.values(DISPUTE), ...Object.values(DISPUTE_KIND), ...Object.values(DISPUTE_RESULT),
  ...Object.values(DISPUTE_WITHDRAW_RESULT),
  ...Object.values(DISPUTE_STATUS), ...Object.values(EXAM), ...Object.values(EXAM_PRACTICE), ...Object.values(EXAM_SUBJECT), ...Object.values(EXAM_TYPE),
  ...Object.values(EXAM_RESULT), ...Object.values(EXAM_DELETE_RESULT), ...Object.values(PREDICTION), ...Object.values(RECONCILE), ...Object.values(DEVIATION_DIRECTION),
  ...Object.values(ADJUSTMENT), ...Object.values(DATA_RIGHTS), ...Object.values(SELF_DATA), ...Object.values(ERASURE_STATUS), ...Object.values(ERASURE_CANCEL_REASON),
  ...Object.values(ERASURE_SCOPE), ...Object.values(DATA_RESULT), ...Object.values(CONFIDENCE_BAND), ...Object.values(TRUST_SLOT),
  ...Object.values(WEEKLY), ...Object.values(WEEKLY_SECTION), ...Object.values(WEEKLY_SOURCE),
  ...Object.values(FIRST_REPORT), ...Object.values(FIRST_REPORT_SECTION),
];

/** 全部文案（静态检查逐条扫描） */
export const ALL_SHELL_COPY: string[] = [
  ...Object.values(NAV), ...Object.values(SUBJECT_LABEL), ...Object.values(TASK_KIND), ...Object.values(CONTENT_RATIONALE),
  ...Object.values(CONFIDENCE_BAND), TODAY.title, TODAY.noSubjects, TODAY.notInGrade, TODAY.nothingToday, TODAY.minutes(10), TODAY.neutralTitle('math'),
  TODAY.rationaleLabel, SUBJECTS.title, SUBJECTS.enter('数学'), SUBJECTS.backToStarMap,
  SUBJECTS.starSky('数学'), SUBJECTS.todayTasks, SUBJECTS.notEnrolled,
  ...Object.values(STAR_MAP_V1),  // STAR_DISPLAY_V1 不在这里：状态词只能出现在 data-claim-id 内（禁语等扫描在 tests/shell.test.ts 另列）
  BALANCE.heading, BALANCE.trialDaysLeft(14), BALANCE.trialDaysLeft(0), BALANCE.trialAfter(3), BALANCE.retained(3), BALANCE.aiUnavailable,
  BALANCE.needGuardianStudent, BALANCE.notOpenedGuardian, BALANCE.openPlaceholder, BALANCE.minutesLeft(30), BALANCE.capReached,
  BALANCE.curfew('21:30', '06:30'), BALANCE.curfewNear(20), BALANCE.unavailable, BALANCE.adjustCap, BALANCE.adjustCurfew,
  BALANCE.capAndCurfew(90, '21:30', '06:30'),
  BALANCE.remaining(3, 'count'), BALANCE.periodEnd('2026-10-30'),
  ...Object.values(RESOURCE_LABEL), ...Object.values(SOURCE_LABEL), REST.reminder(40, 10), REST.ack, ...Object.values(DIANDIAN),
  ...Object.values(ENROLL_RESULT), slotText('core', 1), ENROLLMENT.heading, ENROLLMENT.rulePickOne, ENROLLMENT.ruleAllLaunched,
  ENROLLMENT.electiveSlots('2'), ENROLLMENT.changeRule, ENROLLMENT.active, ENROLLMENT.paused, ENROLLMENT.none, ENROLLMENT.notOpen,
  ENROLLMENT.enroll('数学'), ENROLLMENT.pause('数学'), ENROLLMENT.studentReadOnly, ENROLLMENT.onlyPause,
  TIME_GUARD.heading, TIME_GUARD.capLabel, TIME_GUARD.capHint(90), TIME_GUARD.curfewStart, TIME_GUARD.curfewEnd, TIME_GUARD.curfewHint('21:30', '06:30'),
  TIME_GUARD.save, ...Object.values(TIME_RESULT),
  FAMILY_SHELL.childPage, FAMILY_SHELL.childPageFor('孩子 1 · 八年级'), FAMILY_SHELL.createHeading, FAMILY_SHELL.gradeLabel, FAMILY_SHELL.gradeHint,
  FAMILY_SHELL.regionLabel, FAMILY_SHELL.birthLabel, FAMILY_SHELL.create, FAMILY_SHELL.consentHeading, FAMILY_SHELL.consentText,
  FAMILY_SHELL.consentGrant, FAMILY_SHELL.consentFor('孩子 1 · 八年级'), FAMILY_SHELL.onboarding, FAMILY_SHELL.timeSettings,
  FAMILY_SHELL.backToFamily, ...Object.values(FAMILY_SHELL_RESULT), ...Object.values(TRUST_SLOT),
  ...ALL_TRUST_COPY, ...ALL_PRACTICE_COPY, ...ALL_RETEST_COPY, ...ALL_TODAY_ORCH_COPY, ...Object.values(PROCESS_STATUS),
  ...Object.values(STAGE_ASK), ...ALL_LESSON_COPY, ...ALL_DIANDIAN_ENTRY_COPY, ...ALL_DIANDIAN_QA_COPY, DIANDIAN_REFERRAL,
];
