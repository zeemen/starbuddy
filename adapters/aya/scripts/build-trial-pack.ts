// 试用环境的内容（specs/trial-real-items）：诊断出真题，再练、复测仍出自编题。
//   npm run build:trial-pack            写 deploy/compose/trial-content/ 下的 aya-pack.trial.json 与 diagnosis.trial.json
// 输入：正式内容包（真题照搬、去掉正式准入，来源一律标“未核实”）、自编题库 aya-pack.synthetic.json、对应表 real-items.json。
// 自编题里有 28 道借用了真题的题号，这里换成 SYNP- 开头，同一题号不再对应两份内容。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_PACK_PATH, type ContentPack, type PackItem } from "../src/content.ts";
import { hintTexts } from "../src/pack/hint-scan.ts";
import { applyAdmissionDecisions, serializePack } from "../src/pack/admission.ts";

const ROOT = new URL("../../../", import.meta.url);
export const TRIAL_DIR = new URL("deploy/compose/trial-content/", ROOT);
const FIXTURE = new URL("services/learning/learning/diagnosis/fixtures/quad-synthetic.json", ROOT);
const read = (u: URL) => JSON.parse(readFileSync(u, "utf8"));

export interface RealItems { targets: Record<string, string[]>; nodes: Record<string, string[]> }
export const trialId = (id: string) => id.replace(/^Q-/, "SYNP-");

export function buildTrial(): { pack: string; diagnosis: string } {
  // 试用环境的库里没有真题的签字，去掉正式内容包里的准入，免得把正式依据带进试用环境
  const real = applyAdmissionDecisions(read(DEFAULT_PACK_PATH) as ContentPack, null);
  const own: ContentPack = read(new URL("aya-pack.synthetic.json", TRIAL_DIR));
  const map: RealItems = read(new URL("real-items.json", TRIAL_DIR));
  const fixture = read(FIXTURE);
  const byId = new Map(real.items.map((i) => [i.id, i]));
  const ownNode = new Map<string, string>(fixture.items.map((f: { item_id: string; node_id: string }) => [f.item_id, f.node_id]));

  const picked = Object.values(map.nodes).flat().map((id): PackItem => {
    const it = byId.get(id);
    if (!it) throw new Error(`正式内容包里没有 ${id}`);
    return it;
  });
  // 再练按“同一个阿鸦节点”挑题：给自编题补上同一知识点下真题的节点，做错真题后才接得到它
  const skillsAt = (node: string | undefined) => (node ? (map.nodes[node] ?? []).flatMap((id) => byId.get(id)!.mainNodes) : []);
  const renamed = own.items.map((it): PackItem => ({
    ...it, id: trialId(it.id), mainNodes: [...new Set([...it.mainNodes, ...skillsAt(ownNode.get(it.id))])],
  }));
  const items = [...picked, ...renamed].sort((a, b) => (a.id < b.id ? -1 : 1));
  const used = new Set(items.flatMap((i) => i.mainNodes));
  const pack: ContentPack = {
    ...real, pack_name: own.pack_name, pack_version: own.pack_version, admission_decisions: own.admission_decisions,
    nodes: real.nodes.filter((n) => used.has(n.id)), items,
  };
  pack.hint_scan = { ...real.hint_scan, texts: hintTexts(pack).length };

  const diagnosis = {
    format: fixture.format, subject: fixture.subject, map_version: fixture.map_version,
    note: "试用诊断：知识点与前置关系同合成夹具，题目换成真题（只有题号与题型，题面由适配器给）。由 build:trial-pack 生成，不要手改",
    nodes: fixture.nodes, edges: fixture.edges, targets: map.targets,
    items: Object.entries(map.nodes).flatMap(([node_id, ids]) => ids.map((item_id) => ({ item_id, node_id, format: byId.get(item_id)!.format }))),
  };
  return { pack: serializePack(pack), diagnosis: JSON.stringify(diagnosis, null, 1) + "\n" };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = buildTrial();
  writeFileSync(new URL("aya-pack.trial.json", TRIAL_DIR), out.pack);
  writeFileSync(new URL("diagnosis.trial.json", TRIAL_DIR), out.diagnosis);
  console.log("已写 aya-pack.trial.json、diagnosis.trial.json");
}
