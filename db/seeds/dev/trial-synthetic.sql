-- 试用环境的补充种子（specs/t2-trial-data）：只由 deploy/scripts/trial.sh 起的一次性库执行，不由迁移执行，不能用于 pilot 或生产（规则 8、9）。
-- 端到端（apps/web/scripts/e2e.sh）不执行它：那里的用例按“（合成）知识点 001”这类名称断言。
-- 前提：seed-synthetic.sh all 的其余种子都已执行；题库与讲评课见 deploy/compose/trial-content/（阿鸦适配器以替代内容包加载）。
-- 内容（全部合成）：① 合成数学地图换成可读名称，补“二次函数专题”（与诊断夹具同一组节点）；② 自编题登记、准入、打标，诊断用的真题只挂知识点；
--   ③ 错题再练的家庭（+99900000109）三个孩子各有错题，P1 另有一条到期复测；④ 首份报告的家庭（+99900000108）R1 有掌握判断；
--   ⑤ 四个家庭的一个孩子开通试点会员，宵禁挪到凌晨一分钟（试用环境走真实时钟，夜里也要能试；P2 留着宵禁做演示）；
--   ⑥ 审核台的合成教研 T1、T2 有转介跟进权限（specs/trial-review-console）。
BEGIN;
DO $$
BEGIN
  IF coalesce(current_setting('starbuddy.allow_synthetic_seed', true), '') <> 'on' OR current_database() <> 'starbuddy_test_local' THEN
    RAISE EXCEPTION '试用种子只能用于试用环境的一次性库 starbuddy_test_local，并显式设置 starbuddy.allow_synthetic_seed=on';
  END IF;
  IF EXISTS (SELECT 1 FROM platform.item WHERE item_id = 'SYNP-0001') THEN
    RAISE EXCEPTION '试用种子已经执行过（只能执行一次）';
  END IF;
END $$;

-- ---------- ① 地图与 ② 题目：发布与准入守卫只允许各自的闸门，一次性库里直接写（同 star-map-v1-synthetic.sql） ----------
SET LOCAL session_replication_role = replica;
UPDATE kge.knowledge_node n SET name = v.name
  FROM (VALUES ('MATH.SV1A', '数与代数'), ('MATH.SV1B', '图形与几何'), ('MATH.SV1C', '统计与概率'),
    ('MATH.SV1A.T1', '有理数与实数'), ('MATH.SV1A.T2', '整式与分式'), ('MATH.SV1A.T3', '方程与不等式'), ('MATH.SV1A.T4', '一次函数与反比例函数'),
    ('MATH.SV1B.T1', '线与角'), ('MATH.SV1B.T2', '三角形'), ('MATH.SV1B.T3', '四边形与圆'), ('MATH.SV1B.T4', '图形的变化'),
    ('MATH.SV1C.T1', '数据的收集与整理'), ('MATH.SV1C.T2', '数据的分析'), ('MATH.SV1C.T3', '概率'), ('MATH.SV1C.T4', '综合与实践')) v (id, name)
 WHERE n.map_version_id = '5e000000-0000-4000-8000-0000000000e1' AND n.id = v.id;
UPDATE kge.knowledge_node n SET name = v.name
  FROM unnest(ARRAY[
    '正数与负数', '数轴', '相反数', '绝对值', '有理数加减', '有理数乘除', '乘方', '科学记数法', '平方根', '实数的大小比较',
    '列代数式', '合并同类项', '整式乘法', '乘法公式', '提公因式', '公式法分解因式', '分式的意义', '分式加减', '分式乘除', '二次根式',
    '一元一次方程', '二元一次方程组', '分式方程', '一元二次方程的概念', '根的判别式', '根与系数的关系', '一元一次不等式', '不等式组', '列方程解应用题', '列不等式解应用题',
    '平面直角坐标系', '函数的概念', '函数的图象', '正比例函数', '一次函数的图象', '求一次函数的表达式', '一次函数与方程', '反比例函数的图象', '反比例函数的应用', '函数的实际应用',
    '线段与射线', '角的度量', '余角与补角', '对顶角', '垂线', '平行线的判定', '平行线的性质', '点到直线的距离', '尺规作图', '命题与证明',
    '三角形的三边关系', '三角形内角和', '全等三角形的判定', '全等三角形的性质', '等腰三角形', '直角三角形', '勾股定理', '角平分线', '相似三角形的判定', '锐角三角函数',
    '平行四边形', '矩形', '菱形', '正方形', '多边形内角和', '圆的基本性质', '圆周角', '切线的判定', '切线的性质', '弧长与扇形面积',
    '平移', '旋转', '轴对称', '中心对称', '位似', '图形与坐标', '三视图', '展开图', '最短路径', '图案设计',
    '普查与抽样', '总体与样本', '频数与频率', '条形统计图', '折线统计图', '扇形统计图', '频数分布直方图', '统计表', '选择合适的统计图', '数据的整理',
    '平均数', '加权平均数', '中位数', '众数', '极差', '方差', '用样本估计总体', '数据的比较', '箱线图', '根据数据作判断',
    '确定事件与随机事件', '可能性的大小', '概率的意义', '列举法求概率', '画树状图', '列表法', '用频率估计概率', '几何概率', '游戏是否公平', '概率的应用',
    '测量旗杆高度', '设计包装盒', '制订购物方案', '规划路线', '研究绳结规律', '分析用水量', '估算建筑高度', '设计调查问卷', '撰写小报告'
  ]) WITH ORDINALITY v (name, i)
 WHERE n.map_version_id = '5e000000-0000-4000-8000-0000000000e1' AND n.level = 'node' AND right(n.id, 5) = '.N' || lpad(v.i::text, 3, '0');
INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name, cognitive_levels)
SELECT '5e000000-0000-4000-8000-0000000000e1', v.id, v.lv, v.p, CASE v.lv WHEN 'node' THEN 'kp' END, v.name,
       CASE v.lv WHEN 'node' THEN '{apply}'::text[] ELSE '{}' END
  FROM (VALUES ('MATH.SYN', 'domain', NULL, '二次函数专题'),
    ('MATH.SYN.BASIC', 'topic', 'MATH.SYN', '坐标与图象'), ('MATH.SYN.EXPR', 'topic', 'MATH.SYN', '式的变形'),
    ('MATH.SYN.EQ', 'topic', 'MATH.SYN', '一元二次方程'), ('MATH.SYN.QUAD', 'topic', 'MATH.SYN', '二次函数'),
    ('MATH.SYN.BASIC.COORD', 'node', 'MATH.SYN.BASIC', '平面直角坐标系'), ('MATH.SYN.EXPR.COMPLETE_SQ', 'node', 'MATH.SYN.EXPR', '配方'),
    ('MATH.SYN.EQ.QUAD_SOLVE', 'node', 'MATH.SYN.EQ', '解一元二次方程'), ('MATH.SYN.QUAD.CONCEPT', 'node', 'MATH.SYN.QUAD', '二次函数的概念'),
    ('MATH.SYN.QUAD.GRAPH_BASIC', 'node', 'MATH.SYN.QUAD', 'y=ax² 的图象'), ('MATH.SYN.QUAD.VERTEX_FORM', 'node', 'MATH.SYN.QUAD', '顶点式'),
    ('MATH.SYN.QUAD.AXIS', 'node', 'MATH.SYN.QUAD', '对称轴与顶点'), ('MATH.SYN.QUAD.GENERAL_FORM', 'node', 'MATH.SYN.QUAD', '一般式与配方'),
    ('MATH.SYN.QUAD.COEF_SIGN', 'node', 'MATH.SYN.QUAD', '系数与图象位置'), ('MATH.SYN.QUAD.ROOTS', 'node', 'MATH.SYN.QUAD', '与一元二次方程的关系'),
    ('MATH.SYN.QUAD.INEQ', 'node', 'MATH.SYN.QUAD', '与一元二次不等式'), ('MATH.SYN.QUAD.EXTREMUM', 'node', 'MATH.SYN.QUAD', '最值'),
    ('MATH.SYN.QUAD.APPLY', 'node', 'MATH.SYN.QUAD', '实际问题'), ('MATH.SYN.QUAD.ANALYTIC', 'node', 'MATH.SYN.QUAD', '求解析式'),
    -- 其余种子的判断引用、但地图里没有的节点：默认模板要写名称，取不到名称的判断整句不显示
    ('MATH.FUNC', 'domain', NULL, '函数图象专题'), ('MATH.FUNC.QUAD', 'topic', 'MATH.FUNC', '抛物线的图象'), ('MATH.SYN.R1', 'topic', 'MATH.SYN', '抛物线的性质'),
    ('MATH.FUNC.QUAD.GRAPH', 'node', 'MATH.FUNC.QUAD', '二次函数的图象'), ('MATH.FUNC.QUAD.AXIS', 'node', 'MATH.FUNC.QUAD', '对称轴'),
    ('MATH.FUNC.QUAD.ROOTS', 'node', 'MATH.FUNC.QUAD', '图象与 x 轴的交点'), ('MATH.FUNC.QUAD.VERTEX', 'node', 'MATH.FUNC.QUAD', '顶点坐标'),
    ('MATH.FUNC.QUAD.SHIFT', 'node', 'MATH.FUNC.QUAD', '图象的平移'), ('MATH.FUNC.QUAD.DOMAIN', 'node', 'MATH.FUNC.QUAD', '自变量的取值范围'),
    ('MATH.SYN.R1.N1', 'node', 'MATH.SYN.R1', '开口方向'), ('MATH.SYN.R1.N2', 'node', 'MATH.SYN.R1', '增减性'),
    ('MATH.SYN.R1.N3', 'node', 'MATH.SYN.R1', '图象的对称性')
  ) v (id, lv, p, name);
-- 数学内容版本改指这张已发布的地图：作答按内容版本绑定的地图记版本，打标才对得上
UPDATE platform.curriculum_version SET map_version_id = '5e000000-0000-4000-8000-0000000000e1' WHERE subject = 'aya' AND textbook_version = 'suke-2024';

CREATE TEMP TABLE trial_item (item_id text, node_id text, skill text) ON COMMIT DROP;
INSERT INTO trial_item VALUES
  ('SYNP-FUN-U01-T-002', 'MATH.SYN.EQ.QUAD_SOLVE', 'C-FUN-0909'),
  ('SYNP-FUN-U07-P-004', 'MATH.SYN.EQ.QUAD_SOLVE', 'K-EQU-0913'),
  ('SYNP-FUN-U03-L-003', 'MATH.SYN.QUAD.CONCEPT', 'P-FUN-0917'),
  ('SYNP-FUN-U10-D-001', 'MATH.SYN.QUAD.CONCEPT', 'S-FUN-0952'),
  ('SYNP-FUN-U11-D-001', 'MATH.SYN.QUAD.CONCEPT', 'S-FUN-0964'),
  ('SYNP-FUN-U03-P-002', 'MATH.SYN.QUAD.GRAPH_BASIC', 'P-FUN-0915'),
  ('SYNP-FUN-U11-R-001', 'MATH.SYN.QUAD.GRAPH_BASIC', 'S-FUN-0964'),
  ('SYNP-FUN-U04-D-001', 'MATH.SYN.QUAD.VERTEX_FORM', 'K-FUN-0920'),
  ('SYNP-FUN-U13-D-001', 'MATH.SYN.QUAD.VERTEX_FORM', 'MD-FUN-0980'),
  ('SYNP-FUN-U13-L-002', 'MATH.SYN.QUAD.VERTEX_FORM', 'MD-FUN-0982'),
  ('SYNP-FUN-U05-P-003', 'MATH.SYN.QUAD.AXIS', 'P-FUN-0927'),
  ('SYNP-FUN-U13-R-001', 'MATH.SYN.QUAD.AXIS', 'MD-FUN-0980'),
  ('SYNP-FUN-U06-D-001', 'MATH.SYN.QUAD.GENERAL_FORM', 'S-FUN-0934'),
  ('SYNP-FUN-U13-T-003', 'MATH.SYN.QUAD.GENERAL_FORM', 'C-FUN-OPT'),
  ('SYNP-FUN-U14-D-001', 'MATH.SYN.QUAD.GENERAL_FORM', 'C-FUN-GEO'),
  ('SYNP-FUN-U06-R-001', 'MATH.SYN.QUAD.COEF_SIGN', 'S-FUN-0934'),
  ('SYNP-SPR-DP-C1', 'MATH.SYN.QUAD.COEF_SIGN', 'MD-FUN-0983'),
  ('SYNP-SPR-DP-S1', 'MATH.SYN.QUAD.COEF_SIGN', 'S-FUN-0964'),
  ('SYNP-FUN-U06-T-002', 'MATH.SYN.QUAD.ROOTS', 'C-FUN-0936'),
  ('SYNP-SPR-DP-S4', 'MATH.SYN.QUAD.ROOTS', 'P-FUN-0918'),
  ('SYNP-FUN-U07-D-001', 'MATH.SYN.QUAD.EXTREMUM', 'S-FUN-0941'),
  ('SYNP-SPR-DP-V1', 'MATH.SYN.QUAD.EXTREMUM', 'MD-FUN-0983'),
  ('SYNP-SPR-QF-C1', 'MATH.SYN.QUAD.EXTREMUM', 'C-FUN-0936'),
  ('SYNP-FUN-U07-R-001', 'MATH.SYN.QUAD.APPLY', 'S-FUN-0941'),
  ('SYNP-SPR-QF-S1', 'MATH.SYN.QUAD.APPLY', 'P-FUN-0961'),
  ('SYNP-SPR-QF-S3', 'MATH.SYN.QUAD.APPLY', 'P-FUN-0918'),
  ('SYNP-FUN-U09-P-002', 'MATH.SYN.QUAD.ANALYTIC', 'S-FUN-0951'),
  ('SYNP-SPR-QF-V1', 'MATH.SYN.QUAD.ANALYTIC', 'C-FUN-0936'),
  ('SYNP-0001', 'MATH.SYN.QUAD.AXIS', 'P-FUN-0927'),
  ('SYNP-0002', 'MATH.SYN.QUAD.AXIS', 'P-FUN-0927'),
  ('SYNP-0003', 'MATH.SYN.QUAD.AXIS', 'P-FUN-0927'),
  ('SYNP-0004', 'MATH.SYN.QUAD.AXIS', 'P-FUN-0927'),
  ('SYNP-0005', 'MATH.SYN.EQ.QUAD_SOLVE', 'K-EQU-0913'),
  ('SYNP-0006', 'MATH.SYN.EQ.QUAD_SOLVE', 'K-EQU-0913'),
  ('SYNP-0007', 'MATH.SYN.EQ.QUAD_SOLVE', 'K-EQU-0913'),
  ('SYNP-0008', 'MATH.SYN.EQ.QUAD_SOLVE', 'K-EQU-0913'),
  ('SYNP-0009', 'MATH.SYN.QUAD.EXTREMUM', 'S-FUN-0941'),
  ('SYNP-0010', 'MATH.SYN.QUAD.EXTREMUM', 'S-FUN-0941'),
  ('SYNP-0011', 'MATH.SYN.QUAD.EXTREMUM', 'S-FUN-0941'),
  ('SYNP-0012', 'MATH.SYN.QUAD.EXTREMUM', 'S-FUN-0941'),
  ('SYNP-0014', 'MATH.SYN.QUAD.VERTEX_FORM', 'K-FUN-0920'),
  ('SYNP-0015', 'MATH.SYN.QUAD.VERTEX_FORM', 'K-FUN-0920');
INSERT INTO platform.item (subject, item_id, curriculum_version_id, skill_local_id, admission, admitted_at, source_ref, source_type, license_status, item_type)
SELECT 'aya', t.item_id, cv.id, t.skill, 'admitted', now(), 'SYN-TRIAL-ITEMS', 'self_authored', 'cleared',
  -- 题型同内容包（0093；adapters/aya/tests/trial-content.test.ts 逐题核对）：掌握的“稳定”门槛要两种题型
  CASE WHEN t.item_id IN (
    'SYNP-FUN-U01-T-002', 'SYNP-FUN-U03-L-003', 'SYNP-FUN-U03-P-002', 'SYNP-FUN-U04-D-001', 'SYNP-FUN-U05-P-003', 'SYNP-FUN-U06-D-001',
    'SYNP-FUN-U06-R-001', 'SYNP-FUN-U06-T-002', 'SYNP-FUN-U07-D-001', 'SYNP-FUN-U07-R-001', 'SYNP-FUN-U09-P-002', 'SYNP-0011') THEN 'single_choice' ELSE 'fill_blank' END
  FROM trial_item t, platform.curriculum_version cv WHERE cv.subject = 'aya' AND cv.textbook_version = 'suke-2024';
-- 每题自成一族（再练与复测优先出不同族的题）
INSERT INTO kge.item_tag (map_version_id, subject, item_id, main_node_id, cognitive_level, source_kind, license_state, tag_review_status)
SELECT '5e000000-0000-4000-8000-0000000000e1', 'aya', item_id, node_id, 'apply', 'original', 'original', 'approved' FROM trial_item;
-- 诊断用的真题（specs/trial-real-items，与 deploy/compose/trial-content/real-items.json 逐条一致）：题目已由内容登记写入，来源与准入照旧是
-- “未核实”，这里不改。只在这张试用地图里挂上知识点，好让做错的题在复核后进错题再练；没准入的题不会被再练、复测选中。打标写“已审”是因为
-- 知识服务只认已审的打标，不代表教研审过
INSERT INTO kge.item_tag (map_version_id, subject, item_id, main_node_id, cognitive_level, source_kind, license_state, tag_review_status)
SELECT '5e000000-0000-4000-8000-0000000000e1', 'aya', v.item_id, v.node_id, 'apply', 'third_party', 'unverified', 'approved' FROM (VALUES
  ('Q-CRD-U02-D-002', 'MATH.SYN.BASIC.COORD'), ('Q-CRD-U03-D-001', 'MATH.SYN.BASIC.COORD'), ('Q-CRD-U04-D-001', 'MATH.SYN.BASIC.COORD'),
  ('Q-EQU-U04-D-001', 'MATH.SYN.EXPR.COMPLETE_SQ'), ('Q-EQU-U04-L-002', 'MATH.SYN.EXPR.COMPLETE_SQ'), ('Q-FUN-U07-P-004', 'MATH.SYN.EXPR.COMPLETE_SQ'),
  ('Q-EQU-U03-D-001', 'MATH.SYN.EQ.QUAD_SOLVE'), ('Q-EQU-U05-D-001', 'MATH.SYN.EQ.QUAD_SOLVE'), ('Q-EQU-U07-D-001', 'MATH.SYN.EQ.QUAD_SOLVE'), ('Q-EQU-U07-P-002', 'MATH.SYN.EQ.QUAD_SOLVE'),
  ('Q-FUN-U01-D-001', 'MATH.SYN.QUAD.CONCEPT'), ('Q-FUN-U01-T-002', 'MATH.SYN.QUAD.CONCEPT'),
  ('Q-FUN-U03-L-003', 'MATH.SYN.QUAD.GRAPH_BASIC'), ('Q-FUN-U03-P-002', 'MATH.SYN.QUAD.GRAPH_BASIC'),
  ('Q-FUN-U04-D-001', 'MATH.SYN.QUAD.VERTEX_FORM'), ('Q-FUN-U06-D-001', 'MATH.SYN.QUAD.VERTEX_FORM'),
  ('Q-FUN-U05-P-003', 'MATH.SYN.QUAD.AXIS'), ('Q-FUN-U06-R-001', 'MATH.SYN.QUAD.AXIS'),
  ('Q-FUN-U07-D-001', 'MATH.SYN.QUAD.GENERAL_FORM'), ('Q-FUN-U07-R-001', 'MATH.SYN.QUAD.GENERAL_FORM'),
  ('Q-EQU-U06-T-004', 'MATH.SYN.QUAD.ROOTS'), ('Q-FUN-U11-D-001', 'MATH.SYN.QUAD.ROOTS'), ('Q-FUN-U11-P-002', 'MATH.SYN.QUAD.ROOTS'), ('Q-FUN-U12-T-002', 'MATH.SYN.QUAD.ROOTS'),
  ('Q-FUN-U12-D-001', 'MATH.SYN.QUAD.INEQ'),
  ('Q-FUN-U14-D-001', 'MATH.SYN.QUAD.EXTREMUM'), ('Q-SPR-DP-C1', 'MATH.SYN.QUAD.EXTREMUM'), ('Q-SPR-QF-C1', 'MATH.SYN.QUAD.EXTREMUM'),
  ('Q-FUN-U13-D-001', 'MATH.SYN.QUAD.APPLY'), ('Q-FUN-U13-L-002', 'MATH.SYN.QUAD.APPLY'), ('Q-FUN-U13-T-003', 'MATH.SYN.QUAD.APPLY'),
  ('Q-FUN-U06-T-002', 'MATH.SYN.QUAD.ANALYTIC'), ('Q-FUN-U09-P-002', 'MATH.SYN.QUAD.ANALYTIC'), ('Q-FUN-U10-D-001', 'MATH.SYN.QUAD.ANALYTIC')
) v (item_id, node_id);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM kge.item_tag t LEFT JOIN platform.item i ON i.subject = t.subject AND i.item_id = t.item_id
              WHERE t.map_version_id = '5e000000-0000-4000-8000-0000000000e1' AND t.license_state = 'unverified'
                AND i.admission IS DISTINCT FROM 'source_unverified') THEN
    RAISE EXCEPTION '试用种子：有真题没登记，或准入状态不是“来源未核实”';
  END IF;
END $$;
SET LOCAL session_replication_role = origin;

-- ---------- ③ 作答与判分（以学习服务身份写；答案与判分和题库一致） ----------
CREATE TEMP TABLE trial_try ON COMMIT DROP AS
SELECT row_number() OVER () AS n, ('59000000-0000-4000-8000-0000000000' || v.kid)::uuid AS student, v.item, v.answer, v.verdict,
       now() - make_interval(hours => v.h) AS at
  FROM (VALUES ('c1', 'SYNP-0001', '-3', 'incorrect', 30), ('c1', 'SYNP-0005', '3', 'incorrect', 29), ('c1', 'SYNP-0009', '9', 'incorrect', 28),
               ('c1', 'SYNP-0014', '5', 'correct', 27), ('c2', 'SYNP-0001', '6', 'incorrect', 26), ('c3', 'SYNP-0009', '2', 'incorrect', 25)
       ) v (kid, item, answer, verdict, h);
GRANT SELECT ON trial_try TO starbuddy_learning;
SET LOCAL ROLE starbuddy_learning;
INSERT INTO platform.evidence_event (evidence_id, occurred_at, recorded_at, student_id, subject, kind, item_id, admission, payload, source_method,
                                     request_id, request_idempotency_key, evidence_kind, evidence_level, channel, map_version_id)
SELECT ('59000000-0000-4000-8000-0000000004' || lpad(n::text, 2, '0'))::uuid, at, at, student, 'aya', 'response_text', item, 'admitted',
       jsonb_build_object('text', answer), 'grade', ('59000000-0000-4000-8000-0000000005' || lpad(n::text, 2, '0'))::uuid,
       'syn-trial-attempt-' || n, 'independent', 'B', 'keypad', '5e000000-0000-4000-8000-0000000000e1' FROM trial_try;
INSERT INTO platform.attempt (attempt_id, occurred_at, recorded_at, student_id, subject, item_id, response_evidence_id, hint_level_used, elapsed_sec,
                              request_idempotency_key, evidence_kind, evidence_level, channel, map_version_id)
SELECT ('59000000-0000-4000-8000-0000000006' || lpad(n::text, 2, '0'))::uuid, at, at, student, 'aya', item,
       ('59000000-0000-4000-8000-0000000004' || lpad(n::text, 2, '0'))::uuid, 0, 60, 'syn-trial-attempt-' || n, 'independent', 'B', 'keypad',
       '5e000000-0000-4000-8000-0000000000e1' FROM trial_try;
INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total, max_total, calibrated,
                                   confidence, source_version, model_version, verifier_id, verifier_version, human_review_required, semantics,
                                   evidence_ids, source_request_id, created_at)
SELECT student, 'aya', ('59000000-0000-4000-8000-0000000006' || lpad(n::text, 2, '0'))::uuid, at, verdict, 'aya-symbolic-ts@0.1.0',
       CASE verdict WHEN 'correct' THEN 1 ELSE 0 END, 1, false, 0.95, 'items:aya-trial@0.1.0', 'algo:aya-symbolic-ts@0.1.0', 'aya-symbolic-ts', '0.1.0',
       false, 'formal', ARRAY[('59000000-0000-4000-8000-0000000004' || lpad(n::text, 2, '0'))::uuid],
       ('59000000-0000-4000-8000-0000000005' || lpad(n::text, 2, '0'))::uuid, at FROM trial_try;
INSERT INTO platform.retest_task (student_id, subject, node_id, cognitive_level, reason, due_at)
VALUES ('59000000-0000-4000-8000-0000000000c1', 'aya', 'MATH.SYN.QUAD.VERTEX_FORM', 'apply', 'decay', now() - interval '1 hour');

-- ---------- ④ R1 的掌握行与判断（同 star-map-v1-synthetic.sql 的说明：证据 ID 是随机合成的，不能当作证据链样例） ----------
INSERT INTO platform.mastery_estimate (id, student_id, subject, node_id, cognitive_level, map_version_id, state, p_mastery, confidence,
                                       algorithm_version, evidence_ids)
SELECT ('5c000000-0000-4000-8000-0000000003' || lpad(n::text, 2, '0'))::uuid, '5c000000-0000-4000-8000-0000000000c1', 'aya',
       'MATH.SV1A.T' || t || '.N' || lpad(n::text, 3, '0'), 'understand', '5e000000-0000-4000-8000-0000000000e1', s::platform.mastery_state, 0.5, 0.6,
       'syn-mastery@0.1.0', ARRAY[gen_random_uuid()]
  FROM (VALUES (1, 1, 'transfer'), (4, 1, 'stable'), (12, 2, 'execute'), (21, 3, 'understand')) v (n, t, s);
RESET ROLE;
SET LOCAL ROLE starbuddy_insight;
INSERT INTO insight.claim (student_id, subject, target_type, target_id, template_key, template_version, value, confidence, source_type, status,
                           change_reason, visibility, expires_at, basis_kind, basis_id, model_version, evidence_ids)
SELECT '5c000000-0000-4000-8000-0000000000c1', 'aya', 'node', 'MATH.SV1A.T' || t || '.N' || lpad(n::text, 3, '0'), k, 1,
       jsonb_build_object('level', 'understand', 'gate', g), c, 'inferred', st::insight.claim_status, 'created', '{agent,student,guardian}',
       now() + interval '30 days', 'mastery_estimate', ('5c000000-0000-4000-8000-0000000003' || lpad(n::text, 2, '0'))::uuid,
       'algo:sie-claims@0.1.0', ARRAY[gen_random_uuid()]
  FROM (VALUES (1, 1, 'syn.math.node_mastery', 'transfer', 0.8, 'established'), (1, 1, 'syn.math.node_transfer', 'transfer', 0.7, 'established'),
               (4, 1, 'syn.math.node_mastery', 'stable', 0.7, 'established'), (12, 2, 'syn.math.node_mastery', 'execute', 0.5, 'hypothesis'),
               (21, 3, 'syn.math.node_mastery', 'understand', 0.5, 'hypothesis')) v (n, t, k, g, c, st);
RESET ROLE;

-- ---------- ④b 判断句换成默认模板的文字（T3；与 deploy/signed-config/defaults/claim-templates.default.json 逐字一致，部署测试核对） ----------
-- 其余种子的“【占位模板”前缀留着：端到端靠它认出“陈述必须带判断编号”（apps/web/e2e/claim-binding.ts）。周报存的是生成时的文字，守卫不许改，一次性库里直接换
UPDATE insight.claim_template SET text_template = '“{node_name}”：已有做对的作答记录' WHERE template_key LIKE 'syn.%.node_mastery';
UPDATE insight.claim_template SET text_template = '“{node_name}”：变式题也已独立做对' WHERE template_key LIKE 'syn.%.node_transfer';
UPDATE insight.claim_template SET text_template = '这次考试的成绩已经和考前的估算核对过' WHERE template_key = 'syn.exam.reconcile';
SET LOCAL session_replication_role = replica;
UPDATE insight.weekly_report w SET sentences = (
  SELECT jsonb_agg(CASE WHEN n.name IS NULL THEN e.s ELSE jsonb_set(e.s, '{text}', to_jsonb(replace(t.text_template, '{node_name}', n.name))) END ORDER BY e.i)
    FROM jsonb_array_elements(w.sentences) WITH ORDINALITY e (s, i)
    JOIN insight.claim c ON c.id = (e.s ->> 'claim_id')::uuid
    JOIN insight.claim_template t ON t.template_key = c.template_key AND t.version = c.template_version
    LEFT JOIN kge.knowledge_node n ON n.id = c.target_id AND n.map_version_id = '5e000000-0000-4000-8000-0000000000e1')
 WHERE jsonb_array_length(w.sentences) > 0;
SET LOCAL session_replication_role = origin;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM insight.weekly_report WHERE sentences::text LIKE '%占位模板%')
     OR EXISTS (SELECT 1 FROM insight.claim_template WHERE text_template LIKE '%占位模板%')
     OR EXISTS (SELECT 1 FROM insight.claim c WHERE c.target_type = 'node' AND NOT EXISTS (
          SELECT 1 FROM kge.knowledge_node n WHERE n.id = c.target_id AND n.map_version_id = '5e000000-0000-4000-8000-0000000000e1')) THEN
    RAISE EXCEPTION '试用种子：还有占位判断句，或判断引用的知识点不在试用地图里';
  END IF;
END $$;

-- ---------- ⑤ 会员、在读与宵禁 ----------
INSERT INTO platform.subject_enrollment (student_id, subject, status) VALUES
  ('5c000000-0000-4000-8000-0000000000c1', 'aya', 'active'), ('5d000000-0000-4000-8000-0000000000c1', 'aya', 'active');
DO $$
DECLARE r record; v jsonb;
BEGIN
  FOR r IN SELECT l.guardian_account_id AS g, l.student_id AS s, p.household_id AS h
             FROM platform.guardian_student_link l JOIN platform.student_profile p ON p.id = l.student_id
            WHERE l.student_id IN ('5a000000-0000-4000-8000-0000000000c1', '5c000000-0000-4000-8000-0000000000c1',
                                   '5e000000-0000-4000-8000-0000000000c1', '57530000-0000-4000-8000-0000000000c8') LOOP
    INSERT INTO platform.pilot_household (household_id, cohort_code) VALUES (r.h, 'dev_synthetic');
    PERFORM set_config('app.account_id', r.g::text, true);
    v := platform.meter_open_subscription(r.s, 'pilot_virtual');
    IF v ->> 'outcome' <> 'opened' THEN RAISE EXCEPTION '合成试点会员没有开通：%', v; END IF;
  END LOOP;
  PERFORM set_config('app.account_id', '', true);
END $$;
INSERT INTO platform.student_time_guard (student_id, daily_cap_minutes, curfew_start, curfew_end, updated_at, updated_by)
SELECT DISTINCT ON (l.student_id) l.student_id, NULL::smallint, time '04:00', time '04:01', now(), l.guardian_account_id
  FROM platform.guardian_student_link l ORDER BY l.student_id, l.guardian_account_id
ON CONFLICT (student_id) DO NOTHING;

-- ---------- ⑥ 转介跟进权限（正式环境只由 DBA 授予；登录名与口令见 deploy/compose/trial-staff.tsv） ----------
INSERT INTO platform.staff_permission (staff_id, permission, granted_by) VALUES
  ('5f0e0000-0000-4000-8000-0000000000e1', 'referral_followup', 'synthetic-trial'),
  ('5f0e0000-0000-4000-8000-0000000000e2', 'referral_followup', 'synthetic-trial');
COMMIT;
