// 已发布知识地图（公共知识层）与学生在读学科：星图 v1 与考试范围选择器（specs/sie-exam-scope 第二节第 1 条）共用的两段查询。
// BFF 经 0011 的 RLS 只读得到已发布地图里 active 的节点；这里再显式写明条件，读不到即视为没有已发布地图。
// 两个函数都在调用方的 withAccount 连接上执行，不自己开事务。
import type { Query } from './http/routes.ts';

/** 学科产品命名空间（英语搁置） */
export type MapSubject = 'aya' | 'wenli' | 'zhixing';
/** 学科显示顺序（与选科、今日计划同一顺序；按学科代码） */
const ORDER = ['math', 'chinese', 'politics'];

export interface EnrolledSubject { code: string; product: MapSubject }
export interface MapRow { subject: string; id: string; level: 'domain' | 'topic' | 'node'; name: string; parent_id: string | null }
export interface PublishedMaps {
  /** 学科 → 已发布地图版本号 */
  versions: Map<string, string>;
  /** 领域、主题、知识点三层，按 id 排序 */
  rows: MapRow[];
}

/** 在读学科（subject_enrollment.status = 'active'，英语与 planned 不取），按显示顺序 */
export async function enrolledSubjects(q: Query, studentId: string): Promise<EnrolledSubject[]> {
  const { rows } = await q<EnrolledSubject>(
    `SELECT c.code, c.product::text AS product FROM platform.subject_enrollment e
       JOIN platform.subject_catalog c ON c.product = e.subject
      WHERE e.student_id = $1 AND e.status = 'active' AND c.status <> 'planned' AND c.product IN ('aya', 'wenli', 'zhixing')
      ORDER BY array_position($2::text[], c.code) NULLS LAST, c.code`, [studentId, ORDER]);
  return rows;
}

/** 这些学科当前已发布地图的版本号与 领域 → 主题 → 知识点（只取 active）；没有已发布地图的学科不在结果里 */
export async function publishedMaps(q: Query, subjects: readonly string[]): Promise<PublishedMaps> {
  if (subjects.length === 0) return { versions: new Map(), rows: [] };
  const { rows: versions } = await q<{ subject: string; version: string }>(
    `SELECT v.subject::text AS subject, v.version FROM kge.map_version v
      WHERE v.status = 'published' AND v.subject = ANY ($1::platform.subject[])`, [subjects]);
  if (versions.length === 0) return { versions: new Map(), rows: [] };
  const { rows } = await q<MapRow>(
    `SELECT v.subject::text AS subject, n.id, n.level, n.name, n.parent_id
       FROM kge.map_version v JOIN kge.knowledge_node n ON n.map_version_id = v.id
      WHERE v.status = 'published' AND n.status = 'active' AND n.level IN ('domain', 'topic', 'node')
        AND v.subject = ANY ($1::platform.subject[])
      ORDER BY n.id`, [versions.map((v) => v.subject)]);
  return { versions: new Map(versions.map((v) => [v.subject, v.version])), rows };
}

export interface ScopeNode { id: string; name: string }
export interface ScopeTopic { id: string; name: string; nodes: ScopeNode[] }
export interface ScopeDomain { id: string; name: string; topics: ScopeTopic[] }

/**
 * 一科已发布地图按 领域 → 主题 → 知识点 分组（考试范围选择器；纯函数）。只认 parent_id 连起来的三层：
 * 父节点读不到的主题、知识点不出现（避免把挂错层的节点给出去当可选项），没有知识点的主题、没有主题的领域也不出现。
 * 顺序按 id。
 */
export function scopeTree(rows: readonly MapRow[]): ScopeDomain[] {
  const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const domains = new Map<string, ScopeDomain>();
  const topics = new Map<string, ScopeTopic>();
  for (const r of sorted) if (r.level === 'domain') domains.set(r.id, { id: r.id, name: r.name, topics: [] });
  for (const r of sorted) {
    if (r.level !== 'topic' || r.parent_id === null) continue;
    const d = domains.get(r.parent_id);
    if (!d) continue;
    const t: ScopeTopic = { id: r.id, name: r.name, nodes: [] };
    topics.set(r.id, t);
    d.topics.push(t);
  }
  for (const r of sorted) {
    if (r.level !== 'node' || r.parent_id === null) continue;
    topics.get(r.parent_id)?.nodes.push({ id: r.id, name: r.name });
  }
  return [...domains.values()]
    .map((d) => ({ ...d, topics: d.topics.filter((t) => t.nodes.length > 0) }))
    .filter((d) => d.topics.length > 0);
}
