// 点点按钮式问答的前端开关（specs/t5-tutoring 第四节；做法同 ./features.ts）。
// 默认关闭：关闭时点点面板与开关上线前零差异。打开方式：STARBUDDY_DIANDIAN_QA=diandian_qa；只在 dev / test 生效
// （试用环境 deploy/compose/local-test.yaml 打开），staging、pilot、生产一律关闭，与点点的意图入口同一口径。
// 只有前端开关：“今天先做什么”用现有的今日计划接口，“平台怎么用”是固定文案，BFF 没有新路由。只在服务端读，不进浏览器。
import { diagnosisEnabled } from '../diagnosis/features.ts';
import { lessonEnabled } from '../lesson/features.ts';
import { launchTier } from '../lib/launch-env.ts';
import { practiceEnabled } from '../practice/features.ts';
import { retestEnabled } from '../retest/features.ts';
import { DIANDIAN_FAQ, type FaqId } from '../shell/copy.ts';
import { trustEnabled } from '../shell/features.ts';

type Env = Record<string, string | undefined>;

export const DIANDIAN_QA_FEATURE = 'diandian_qa';

export function diandianQaEnabled(env: Env = process.env): boolean {
  if (launchTier(env) !== 'local') return false;
  return (env['STARBUDDY_DIANDIAN_QA'] ?? '').split(',').map((s) => s.trim()).includes(DIANDIAN_QA_FEATURE);
}

/** 讲某个功能的问答，只在那个功能打开时出现（不介绍页面上没有的东西）；没列在这里的总是出现 */
const NEEDS: Partial<Record<FaqId, (env: Env) => boolean>> = {
  practice: practiceEnabled,
  hint: practiceEnabled,
  retest: retestEnabled,
  lesson: lessonEnabled,
  quota: (e) => practiceEnabled(e) && lessonEnabled(e),
  diagnosis: diagnosisEnabled,
  review: (e) => practiceEnabled(e) || retestEnabled(e),
  why: (e) => trustEnabled('why', e),
  dispute: (e) => trustEnabled('why', e) && trustEnabled('dispute', e),
};

export const faqIds = (env: Env = process.env): FaqId[] => DIANDIAN_FAQ.map((f) => f.id).filter((id) => NEEDS[id]?.(env) ?? true);
