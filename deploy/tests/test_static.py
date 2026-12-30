"""镜像与编排的静态校验（LT-01 范围第 1、3、6 条；本机拉不到基础镜像时这是镜像规则的主要验证）：
Dockerfile：基础镜像只经无缺省值的 ARG 给出（由构建脚本强制 @sha256）；没有 ADD、没有远程下载；没有构建期密钥（ARG / ENV 不带
  TOKEN、SECRET、PASSWORD、KEY 一类的名字，构建命令不带 --secret 之外的凭据）；pip 只按带哈希的锁或 --no-deps 装本地包；npm 只用 npm ci；
  最后一个阶段以数字 uid 10001 运行；有 HEALTHCHECK；同名 .dockerignore 是白名单、排除 .env / 测试 / 夹具 / legacy，COPY 的来源都在白名单里。
编排：除一次性数据库外每个容器只读根文件系统、非 root、去掉全部 capability、禁止提权；不用 host 网络、不开特权；staging 的地址都在合成内网段；
  不出现真实域名（只允许 .invalid 等保留名）。
清单：每个容器非 root、只读根文件系统、禁止提权、去掉 capability、有资源请求与上限、有探针；镜像以摘要占位；密钥只经 secretKeyRef；
  不挂 ServiceAccount 令牌；有默认拒绝出网的 NetworkPolicy。
LT-03：k8s 与 compose 探针改 HTTP（/readyz 就绪、/healthz 存活；适配器不改代码，exec TCP 回环 + 启动探针）；镜像来自 ACR 占位；ACK 云盘存储类（KMS 加密）；
  唯一入口是私网负载均衡（白名单访问控制、HTTPS）；连库的容器挂 RDS CA；Dockerfile 的 HEALTHCHECK 也走 HTTP。"""
from __future__ import annotations

import ipaddress
import re
from pathlib import Path

import pytest
import yaml

from conftest import DEPLOY, ROOT

DOCKERFILES = [ROOT / "services/learning/Dockerfile", *sorted((DEPLOY / "docker").glob("*.Dockerfile"))]
SECRETISH = re.compile(r"(TOKEN|SECRET|PASSW|PASSWD|PRIVATE|CREDENTIAL|HMAC|API_?KEY|_KEY\b)", re.I)
ADAPTERS = ("aya", "zhixing", "wenli")


def instructions(path: Path) -> list[tuple[str, str]]:
    """(指令, 参数)；续行合并、去注释"""
    out, buf = [], ""
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not buf and (not line or line.startswith("#")):
            continue
        buf += (" " if buf else "") + line.rstrip("\\").strip()
        if line.endswith("\\"):
            continue
        parts = buf.split(None, 1)
        out.append((parts[0].upper(), parts[1] if len(parts) > 1 else ""))
        buf = ""
    return out


def stages(ins):
    cur = []
    allst = [cur]
    for op, arg in ins:
        if op == "FROM":
            cur = [(op, arg)]
            allst.append(cur)
        else:
            cur.append((op, arg))
    return [s for s in allst if s]


@pytest.mark.parametrize("path", DOCKERFILES, ids=lambda p: p.name)
def test_dockerfile_rules(path):
    ins = instructions(path)
    image_args = {a.split("=", 1)[0] for op, a in ins if op == "ARG" and a.split("=", 1)[0].endswith("_IMAGE")}
    for op, arg in ins:
        if op == "ARG" and arg.split("=", 1)[0].endswith("_IMAGE"):
            assert "=" not in arg, f"{path.name}：基础镜像 ARG 不能有缺省值（必须由构建脚本以摘要给出）"
        if op in ("ARG", "ENV"):
            for name in re.findall(r"([A-Z_][A-Z0-9_]*)=", arg) + ([arg.split("=")[0].strip()] if op == "ARG" else []):
                assert not SECRETISH.search(name), f"{path.name}：构建期不能有密钥类变量 {name}"
        assert op != "ADD", f"{path.name}：不用 ADD（远程下载与自动解压）"
        if op == "RUN":
            assert not re.search(r"\b(curl|wget)\b|https?://", arg), f"{path.name}：RUN 里不能下载远程内容"
            assert "--secret" not in arg or "type=secret" in arg
            if "pip install" in arg:
                for seg in arg.split("&&"):
                    if "pip install" in seg:
                        assert "--require-hashes" in seg or ("--no-deps" in seg and "./packages/" in seg), f"{path.name}：pip 只能按哈希锁或 --no-deps 装本地包"
            if re.search(r"\bnpm\b", arg):
                assert re.search(r"\bnpm ci\b", arg) and "--ignore-scripts" in arg, f"{path.name}：npm 只能 npm ci --ignore-scripts"
                assert "npm install" not in arg
    for op, arg in ins:
        if op == "FROM":
            base = arg.split()[0]
            m = re.fullmatch(r"\$\{([A-Z_]+)\}", base)
            assert m and m.group(1) in image_args, f"{path.name}：FROM 必须用无缺省值的 *_IMAGE ARG（得到 {base}）"
    final = stages(ins)[-1]
    users = [a for op, a in final if op == "USER"]
    assert users and users[-1].split(":")[0] == "10001", f"{path.name}：最后阶段必须以 uid 10001 运行"
    assert any(op == "HEALTHCHECK" for op, _ in final), f"{path.name}：缺 HEALTHCHECK"
    assert any(op == "ENV" and "STARBUDDY_IMAGE_ENV=${STARBUDDY_IMAGE_ENV}" in a for op, a in final), f"{path.name}：缺镜像环境标记（S10）"
    assert any(op == "RUN" and "STARBUDDY_IMAGE_ENV" in a and "staging|test" in a for op, a in final), f"{path.name}：镜像环境标记须核对取值"
    assert any(op in ("CMD", "ENTRYPOINT") for op, _ in final)


def ignore_rules(path: Path) -> list[str]:
    return [ln.strip() for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.strip().startswith("#")]


@pytest.mark.parametrize("path", DOCKERFILES, ids=lambda p: p.name)
def test_dockerignore_whitelist_covers_copies(path):
    ign = path.with_name(path.name + ".dockerignore")
    assert ign.is_file(), f"{path.name} 缺同名 .dockerignore"
    rules = ignore_rules(ign)
    assert rules[0] == "*", f"{ign.name}：必须以 * 开头（白名单）"
    for must in ("**/.env*",):
        assert must in rules, f"{ign.name}：缺 {must}"
    assert "legacy" in rules and ("**/tests" in rules or "**/fixtures" in rules), f"{ign.name}：须再次排除 legacy 与测试 / 夹具"
    allow = [r[1:] for r in rules if r.startswith("!")]
    assert not any(a.startswith(("legacy", ".env")) or "/.env" in a or a.endswith("/tests") for a in allow)
    for op, arg in instructions(path):
        if op != "COPY" or "--from=" in arg:
            continue
        srcs = [s for s in arg.split() if not s.startswith("--")][:-1]
        for s in srcs:
            cands = [s.replace("${ADAPTER}", a) for a in ADAPTERS] if "${ADAPTER}" in s else [s]
            for c in cands:
                c = c.rstrip("/")
                assert any(c == a or c.startswith(a + "/") for a in allow), f"{path.name}：COPY 来源 {c} 不在白名单里"


def test_build_script_enforces_digest():
    text = (DEPLOY / "scripts/build-images.sh").read_text(encoding="utf-8")
    assert "@sha256:" in text and "ALLOW_TAG" in text and '--build-arg STARBUDDY_IMAGE_ENV="$IMAGE_ENV"' in text
    for df in DOCKERFILES:
        assert str(df.relative_to(ROOT)) in text, f"构建脚本没有覆盖 {df.relative_to(ROOT)}"


def _all_strings(o):
    if isinstance(o, dict):
        for v in o.values():
            yield from _all_strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from _all_strings(v)
    elif isinstance(o, str):
        yield o


DOMAIN = re.compile(r"\b(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|cloud|xyz|top|aliyuncs\.com|myqcloud\.com)\b", re.I)


@pytest.mark.parametrize("name", ["staging", "local-test"])
def test_compose_hardening(name, compose_staging, compose_local):
    doc = compose_staging if name == "staging" else compose_local
    for svc, spec in doc["services"].items():
        assert not spec.get("privileged") and spec.get("network_mode") != "host", svc
        if svc == "db":
            continue
        assert spec.get("read_only") is True, f"{svc}：只读根文件系统"
        assert str(spec.get("user", "")).split(":")[0] == "10001", f"{svc}：非 root"
        assert spec.get("cap_drop") == ["ALL"] and "no-new-privileges:true" in spec.get("security_opt", []), svc
        img = spec["image"]
        assert img.startswith("${STARBUDDY_REGISTRY:?") and ":${STARBUDDY_IMAGE_TAG:?" in img, f"{svc}：镜像必须由运行者显式给出"
    for s in _all_strings(doc):
        assert not DOMAIN.search(s), f"{name}：出现了真实域名样式的取值 {s[:60]}"
    if name == "staging":
        assert doc["services"]["bff"]["environment"]["BFF_TRUST_CLIENT_IP"] == "0", "S5：网关核对之前不信任转交的客户端 IP"
        assert doc["services"]["web"]["environment"]["WEB_TRUST_CLIENT_IP"] == "0", "S5（T46）：网关核对之前前端不转交客户端 IP"
        net = ipaddress.ip_network(doc["networks"]["sbnet"]["ipam"]["config"][0]["subnet"])
        assert net.is_private
        for svc, spec in doc["services"].items():
            if "networks" in spec:
                ip = ipaddress.ip_address(spec["networks"]["sbnet"]["ipv4_address"])
                assert ip in net, svc
            else:
                assert spec.get("network_mode") == "service:learning" and svc.startswith("adapter-"), f"{svc}：只有适配器与学习服务共用网络命名空间"
            assert "ports" not in spec or all(str(p).startswith("127.0.0.1:") for p in spec["ports"]), f"{svc}：只发布到本机回环"
    else:
        assert doc["networks"]["sblocal"].get("internal") is True
        for svc, spec in doc["services"].items():
            assert "ports" not in spec, f"local-test {svc}：不发布端口"
            if svc != "db":
                assert spec["network_mode"] == "service:db"



def test_trial_overlay(compose_local):
    """试用环境只叠加在 local-test 上：仍是 test 模式，只在本机回环发布一个端口，转发容器不放宽加固。"""
    doc = yaml.safe_load((ROOT / "deploy" / "compose" / "trial.yaml").read_text(encoding="utf-8"))
    ports = {svc: spec["ports"] for svc, spec in doc["services"].items() if "ports" in spec}
    assert ports == {"db": ["127.0.0.1:3000:3080"]}
    new = set(doc["services"]) - set(compose_local["services"])
    assert new == {"gateway", "review-replace"}
    for name in new:
        gw = doc["services"][name]
        assert gw["read_only"] is True and gw["user"].startswith("10001") and gw["cap_drop"] == ["ALL"], name
        assert "no-new-privileges:true" in gw["security_opt"] and gw["network_mode"] == "service:db", name
    # 判分写回与学习服务同一个库、同一份掌握配置（specs/trial-real-items）；启动脚本要把它拉起来
    job, base = doc["services"]["review-replace"]["environment"], compose_local["services"]["learning"]["environment"]
    assert job == {"LEARNING_ENV": base["LEARNING_ENV"], "LEARNING_DATABASE_URL": base["LEARNING_DATABASE_URL"],
                   "LEARNING_MASTERY_CONFIG_AYA": doc["services"]["learning"]["environment"]["LEARNING_MASTERY_CONFIG_AYA"]}
    assert " review-replace " in (ROOT / "deploy/scripts/trial.sh").read_text(encoding="utf-8")
    for svc, spec in doc["services"].items():
        assert all(str(v).endswith(":ro") for v in spec.get("volumes", [])), f"{svc}：只读挂载"
        if svc in compose_local["services"]:
            assert not any(k.endswith("_ENV") for k in spec.get("environment", {})), f"{svc}：不改运行模式"
    for s in _all_strings(doc):
        assert not DOMAIN.search(s), s[:60]


def test_trial_shows_real_items_only_in_diagnosis(compose_local):
    """试用的诊断出真题、再练出自编题（specs/trial-real-items）：题面都经适配器取；放行只写在叠加文件里，不影响冒烟环境"""
    doc = yaml.safe_load((ROOT / "deploy/compose/trial.yaml").read_text(encoding="utf-8"))["services"]
    env = doc["learning"]["environment"]
    assert env["LEARNING_PRESENT_ITEM_SOURCE"] == env["LEARNING_DIAGNOSIS_PRESENTER"] == env["LEARNING_PRACTICE_PRESENTER"] == "adapter"
    assert env["LEARNING_SHOW_UNVERIFIED_SUBJECTS"] == "aya"
    assert "LEARNING_SHOW_UNVERIFIED_SUBJECTS" not in compose_local["services"]["learning"]["environment"]
    sources = [v.split(":")[0] for v in doc["learning"]["volumes"]]
    assert sources[-1] == "./trial-content/diagnosis.trial.json", "真题的诊断题单要盖在合成夹具上面，顺序不能反"
    assert all((ROOT / "deploy/compose" / v).exists() for v in sources)
    assert doc["adapter-aya"]["environment"]["AYA_CONTENT_PACK"].endswith("/aya-pack.trial.json")


def test_trial_entry_never_reaches_a_model(compose_local):
    """试用打开点点入口：三处开关一致；test 路由的每个假供应商都有地址（缺了学习服务起不来），且都是回环"""
    env = {s: v.get("environment", {}) for s, v in yaml.safe_load((ROOT / "deploy/compose/trial.yaml").read_text(encoding="utf-8"))["services"].items()}
    assert env["learning"]["LEARNING_ENTRY_INTENT"] == "1"
    assert env["bff"]["STARBUDDY_ENTRY_INTENT"] == env["web"]["STARBUDDY_ENTRY_INTENT"] == "entry_intent"
    vendors = yaml.safe_load((ROOT / "services/learning/config/model_routes.yaml").read_text(encoding="utf-8"))["environments"]["test"]["vendors"]
    want = {v["base_url_env"] for v in vendors.values()}
    assert want == {k for k in env["learning"] if k.startswith("MODEL_")}
    assert {env["learning"][k] for k in want} == {"http://127.0.0.1:9"}


def test_synthetic_db_name(compose_local):
    """合成种子只认 starbuddy_dev* / starbuddy_test*；库名不符时冒烟会在灌种子这一步失败。"""
    name = compose_local["services"]["db"]["environment"]["POSTGRES_DB"]
    assert re.fullmatch(r"starbuddy_(dev|test)(_[a-z0-9_]+)?", name)
    seed = (ROOT / "deploy" / "compose" / "local-init" / "seed-synthetic.sh").read_text(encoding="utf-8")
    assert f"-d {name} " in seed


def test_k8s_rules(k8s_docs):
    deployments = [d for d in k8s_docs if d["kind"] == "Deployment"]
    assert {d["metadata"]["name"] for d in deployments} == {"learning", "knowledge", "insight", "review-console", "bff", "web", "scheduler"}
    for d in deployments:
        pod = d["spec"]["template"]["spec"]
        assert pod.get("automountServiceAccountToken") is False, d["metadata"]["name"]
        sc = pod["securityContext"]
        assert sc["runAsNonRoot"] is True and sc["runAsUser"] == 10001 and sc["seccompProfile"]["type"] == "RuntimeDefault"
        for c in pod["containers"]:
            where = f"{d['metadata']['name']}/{c['name']}"
            csc = c["securityContext"]
            assert csc["readOnlyRootFilesystem"] is True and csc["allowPrivilegeEscalation"] is False and csc["capabilities"]["drop"] == ["ALL"], where
            assert c["resources"]["requests"] and c["resources"]["limits"], where
            assert c.get("readinessProbe") or c.get("livenessProbe"), where
            # LT-03：镜像只按摘要、来自 ACR 企业版（ACR_REGISTRY 占位 = VPC 端点 + 命名空间 starbuddy）
            assert re.fullmatch(r"ACR_REGISTRY/starbuddy/starbuddy-[a-z-]+@sha256:DIGEST", c["image"]), where
            for e in c.get("env", []):
                if SECRETISH.search(e["name"]) or e["name"].endswith("DATABASE_URL"):
                    assert "valueFrom" in e and "secretKeyRef" in e["valueFrom"], f"{where}：{e['name']} 必须经 secretKeyRef"
    bff = next(d for d in deployments if d["metadata"]["name"] == "bff")
    benv = {e["name"]: e.get("value") for e in bff["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert benv["BFF_TRUST_CLIENT_IP"] == "0", "S5：网关核对之前不信任转交的客户端 IP"
    web = next(d for d in deployments if d["metadata"]["name"] == "web")
    wenv = {e["name"]: e.get("value") for e in web["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert wenv["WEB_TRUST_CLIENT_IP"] == "0", "S5（T46）：网关核对之前前端不转交客户端 IP"
    services = {d["metadata"]["name"]: d for d in k8s_docs if d["kind"] == "Service"}
    for name, svc in services.items():
        if "clusterIP" in svc["spec"]:
            assert ipaddress.ip_address(svc["spec"]["clusterIP"]).is_private, name
    pols = [d for d in k8s_docs if d["kind"] == "NetworkPolicy"]
    assert any("Egress" in p["spec"]["policyTypes"] and p["spec"]["podSelector"] == {} for p in pols), "缺默认拒绝出网的 NetworkPolicy"
    assert not any(d["kind"] == "Secret" for d in k8s_docs), "仓库里不提交 Secret"
    for s in _all_strings(k8s_docs):
        if re.fullmatch(r"[a-z.]*k8s\.io/v1", s) or s in VENDOR_IDS:  # Kubernetes API 组名、云厂商组件名，不是部署地址
            continue
        assert not DOMAIN.search(s), f"清单里出现了真实域名样式的取值 {s[:60]}"


# 厂商组件的标识（不是部署地址）：ACK 云盘 CSI 驱动名
VENDOR_IDS = {"diskplugin.csi.alibabacloud.com"}
APP_PORTS = {"learning": 8788, "knowledge": 8790, "insight": 8791, "review-console": 8792, "bff": 8787, "web": 3000, "scheduler": 8793}


def _deployments(k8s_docs):
    return {d["metadata"]["name"]: d for d in k8s_docs if d["kind"] == "Deployment"}


def test_k8s_http_probes(k8s_docs):
    """LT-03 范围第 4 条：探针由 TCP 改 HTTP——就绪 /readyz、存活 /healthz，端口是容器端口；只监听回环的适配器用 exec TCP 连接（不改代码）"""
    for name, d in _deployments(k8s_docs).items():
        for c in d["spec"]["template"]["spec"]["containers"]:
            where = f"{name}/{c['name']}"
            text = repr(c.get("readinessProbe")) + repr(c.get("livenessProbe"))
            assert "tcpSocket" not in text, f"{where}：探针不再用 TCP"
            if c["name"].startswith("adapter-"):
                # 决定记录（续）第 4 条：适配器不改代码，exec TCP 连接回环端口；存活探针有启动探针兜底、周期拉长
                for p in ("startupProbe", "readinessProbe", "livenessProbe"):
                    cmd = " ".join(c[p]["exec"]["command"])
                    assert "require('node:net').connect(Number(process.env.PORT),'127.0.0.1')" in cmd and "/healthz" not in cmd, where
                assert c["livenessProbe"]["initialDelaySeconds"] >= 30 and c["livenessProbe"]["periodSeconds"] >= 30, where
                assert c["startupProbe"]["failureThreshold"] * c["startupProbe"]["periodSeconds"] >= 60, where
                continue
            port = APP_PORTS[c["name"]]
            # LT-05 决定记录（续）第 5 条：后端另有一个只服务 /metrics 的指标端口（端口名 metrics，deploy/tests/test_observability.py 核对）
            assert [p["containerPort"] for p in c["ports"] if p.get("name") != "metrics"] == [port], where
            assert c["readinessProbe"]["httpGet"] == {"path": "/readyz", "port": port}, where
            assert c["livenessProbe"]["httpGet"] == {"path": "/healthz", "port": port}, where
    sched = _deployments(k8s_docs)["scheduler"]["spec"]["template"]["spec"]["containers"][0]
    env = {e["name"]: e for e in sched["env"]}
    assert env["SCHEDULER_HEALTH_PORT"]["value"] == str(APP_PORTS["scheduler"])
    assert env["SCHEDULER_HOST"]["valueFrom"]["fieldRef"]["fieldPath"] == "status.podIP"


def test_compose_and_dockerfile_http_healthchecks(compose_staging):
    """compose（staging）与镜像自带的健康检查也改 HTTP：服务 GET /readyz（监听地址 + 端口与环境一致）；适配器不改（TCP 回环）"""
    for svc, spec in compose_staging["services"].items():
        if svc.startswith("adapter-"):
            assert "healthcheck" not in spec, f"{svc}：用镜像自带的 TCP 检查"
            continue
        test = " ".join(spec["healthcheck"]["test"])
        env = spec["environment"]
        host = env.get("LEARNING_HOST") or env.get("KNOWLEDGE_HOST") or env.get("INSIGHT_HOST") or env.get("REVIEW_CONSOLE_HOST") \
            or env.get("BFF_HOST") or env.get("WEB_HOST") or env.get("SCHEDULER_HOST")
        port = APP_PORTS[svc]
        assert "/readyz" in test and "socket" not in test and "node:net" not in test, svc
        assert f"'{host}'" in test and str(port) in test, f"{svc}：健康检查的地址端口与监听不一致"
    assert compose_staging["services"]["scheduler"]["environment"]["SCHEDULER_HEALTH_PORT"] == str(APP_PORTS["scheduler"])
    for df in DOCKERFILES:
        hc = [a for op, a in instructions(df) if op == "HEALTHCHECK"][-1]
        if df.name == "adapter.Dockerfile":  # 适配器不改代码，仍是 TCP 回环（决定记录（续）第 4 条）
            assert "node:net" in hc and "127.0.0.1" in hc and "/healthz" not in hc
            continue
        assert "socket" not in hc and "node:net" not in hc, df.name
        assert "/readyz" in hc and "http" in hc, df.name


def test_k8s_rds_tls_ca_mounted_for_db_clients(k8s_docs):
    """RDS 只给主机名：连接串带 sslmode=verify-full&sslrootcert=/run/rds-ca/ca.pem，所以每个连库的容器都只读挂载 CA，并带 db-client 标签
    （rds-egress 策略据此放行 5432）；不连库的不挂、不带标签"""
    for name, d in _deployments(k8s_docs).items():
        pod = d["spec"]["template"]
        for c in pod["spec"]["containers"]:
            uses_db = any(e["name"].endswith("DATABASE_URL") for e in c.get("env", []))
            mounts = {m["name"]: m for m in c.get("volumeMounts", [])}
            if uses_db:
                assert mounts.get("rds-ca", {}).get("mountPath") == "/run/rds-ca" and mounts["rds-ca"].get("readOnly") is True, f"{name}/{c['name']}"
            else:
                assert "rds-ca" not in mounts, f"{name}/{c['name']}"
        any_db = any(e["name"].endswith("DATABASE_URL") for c in pod["spec"]["containers"] for e in c.get("env", []))
        assert (pod["metadata"]["labels"].get("starbuddy/db-client") == "true") is any_db, name
        vols = {v["name"]: v for v in pod["spec"].get("volumes", [])}
        if any_db:
            assert vols["rds-ca"] == {"name": "rds-ca", "configMap": {"name": "starbuddy-rds-ca"}}, name


def test_knowledge_without_page_snapshot(k8s_docs, compose_staging):
    """首次部署先不放页面快照（核对表 D8）：设了快照变量而目录是空的，知识服务拒绝启动，所以变量与挂载都不能出现。
    以后放页面时连同真实内容一起加，并改 D8 与这条测试（specs/knowledge-service-staging 第五节）"""
    pod = _deployments(k8s_docs)["knowledge"]["spec"]["template"]["spec"]
    (c,) = pod["containers"]
    assert not [e["name"] for e in c["env"] if "SNAPSHOT" in e["name"]]
    assert {v["name"] for v in pod["volumes"]} == {m["name"] for m in c["volumeMounts"]} == {"rds-ca", "tmp"}
    svc = compose_staging["services"]["knowledge"]
    assert not [k for k in svc["environment"] if "SNAPSHOT" in k]
    assert not [v for v in svc.get("volumes", []) if "snapshot" in str(v)]


def test_k8s_storage_and_internal_lb(k8s_docs):
    """ACK 云盘存储类（ESSD、加密、保留）；唯一的负载均衡是前端的私网负载均衡（白名单访问控制、HTTPS）；没有 Ingress、NodePort"""
    sc = [d for d in k8s_docs if d["kind"] == "StorageClass"]
    assert len(sc) == 1
    sc = sc[0]
    assert sc["provisioner"] == "diskplugin.csi.alibabacloud.com" and sc["parameters"]["encrypted"] == "true"
    # 不买 KMS 实例（LT-03 决定记录第 15 条）：不指定 kmsKeyId，用 ECS 云盘服务密钥加密
    assert "kmsKeyId" not in sc["parameters"] and sc["reclaimPolicy"] == "Retain"
    pvcs = [d for d in k8s_docs if d["kind"] == "PersistentVolumeClaim"]
    claimed = {v["persistentVolumeClaim"]["claimName"] for d in _deployments(k8s_docs).values()
               for v in d["spec"]["template"]["spec"].get("volumes", []) if "persistentVolumeClaim" in v}
    assert {p["metadata"]["name"] for p in pvcs} == claimed and all(p["spec"]["storageClassName"] == sc["metadata"]["name"] for p in pvcs)
    assert not any(d["kind"] == "Ingress" for d in k8s_docs)
    lbs = [d for d in k8s_docs if d["kind"] == "Service" and d["spec"].get("type") in ("LoadBalancer", "NodePort")]
    assert [d["metadata"]["name"] for d in lbs] == ["web"] and lbs[0]["spec"]["type"] == "LoadBalancer"
    ann = lbs[0]["metadata"]["annotations"]
    pre = "service.beta.kubernetes.io/alibaba-cloud-loadbalancer-"
    assert ann[pre + "address-type"] == "intranet", "只建私网负载均衡"
    assert ann[pre + "acl-status"] == "on" and ann[pre + "acl-type"] == "white" and ann[pre + "acl-id"].startswith("<由人填写")
    assert ann[pre + "protocol-port"] == "https:443" and ann[pre + "cert-id"].startswith("<由人填写")
    assert ann[pre + "health-check-uri"] == "/readyz"
    assert lbs[0]["spec"]["ports"] == [{"name": "https", "port": 443, "targetPort": 3000}]


# ---------------------------------------------------------------- 镜像里的相对导入（specs/stage-lesson-staging PR 0）
# 反方向的核对：上面一条只管“拷进镜像的都在白名单里”，这里管“镜像里的 TS / JS 源码以相对路径导入的东西都拷进了同一阶段”。
# 起因：阿鸦自 ③a 起导入 packages/stage，适配器镜像没拷，按镜像结构启动报 ERR_MODULE_NOT_FOUND，而镜像构建不在 CI 里。
# 做法：逐个阶段把 COPY 换算成“仓库里的来源 → 镜像里的位置”（镜像里的仓库根是 /srv/starbuddy）；扫描拷进来的 .ts / .tsx / .mjs / .js
# （跳过 node_modules 与测试），把相对导入按镜像里的位置解析，目标必须落在这个阶段拷进来的东西里，并且在仓库里真有其文件。
# COPY --from 来的（依赖、构建产物）只算“在镜像里”，不扫描、不核对文件。
IMAGE_ROOT = "/srv/starbuddy"
SOURCE_EXT = (".ts", ".tsx", ".mjs", ".js")
REL_IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'](\.{1,2}/[^"']+)["']""", re.M)


def image_stages(path: Path) -> list[tuple[str, list[tuple[str | None, str]]]]:
    """每个阶段（按适配器展开 ${ADAPTER}）：(名字, [(仓库里的来源或 None（--from）, 镜像里相对仓库根的位置)])"""
    import posixpath
    text_ins = instructions(path)
    variants = ADAPTERS if any("${ADAPTER}" in a for _, a in text_ins) else (None,)
    out = []
    for adapter in variants:
        sub = (lambda s: s.replace("${ADAPTER}", adapter)) if adapter else (lambda s: s)
        for i, st in enumerate(stages(text_ins)):
            workdir, copies = "/", []
            for op, arg in st:
                arg = sub(arg)
                if op == "WORKDIR":
                    workdir = posixpath.join(workdir, arg)
                if op != "COPY":
                    continue
                parts = [p for p in arg.split() if not p.startswith("--")]
                from_stage = "--from=" in arg
                *srcs, dest = parts
                dest_abs = dest if dest.startswith("/") else posixpath.join(workdir, dest)
                for s in srcs:
                    d = posixpath.join(dest_abs, posixpath.basename(s.rstrip("/"))) if (dest.endswith("/") or len(srcs) > 1) else dest_abs
                    d = posixpath.normpath(d)
                    if not d.startswith(IMAGE_ROOT + "/"):
                        continue
                    copies.append((None if from_stage else s.rstrip("/"), d[len(IMAGE_ROOT) + 1:]))
            out.append((f"{path.name}{'[' + adapter + ']' if adapter else ''}#{i}", copies))
    return out


def missing_relative_imports(copies: list[tuple[str | None, str]], root: Path = ROOT) -> list[str]:
    """拷进来的源码里，相对导入的目标不在这个阶段的镜像里、或仓库里没有这个文件的，逐条列出"""
    import posixpath
    def in_image(p: str) -> Path | None | bool:
        for src, dst in copies:
            if p == dst or p.startswith(dst + "/"):
                if src is None:
                    return True  # --from 来的：在镜像里，不核对文件
                return root / (src + p[len(dst):])
        return None
    bad = []
    for src, dst in copies:
        if src is None:
            continue
        base = root / src
        files = [base] if base.is_file() else sorted(base.rglob("*")) if base.is_dir() else []
        for f in files:
            rel_parts = f.relative_to(root).parts
            if not f.is_file() or f.suffix not in SOURCE_EXT or "node_modules" in rel_parts or "tests" in rel_parts:
                continue
            img = dst + f.as_posix()[len(base.as_posix()):]
            for spec in REL_IMPORT.findall(f.read_text(encoding="utf-8")):
                target = posixpath.normpath(posixpath.join(posixpath.dirname(img), spec))
                hit = in_image(target)
                if hit is None or (hit is not True and not hit.is_file()):
                    bad.append(f"{f.relative_to(root)} → {spec}（镜像里 {target} 不存在）")
    return bad


@pytest.mark.parametrize("path", DOCKERFILES, ids=lambda p: p.name)
def test_image_relative_imports_are_copied(path):
    problems = []
    for name, copies in image_stages(path):
        problems += [f"{name}：{b}" for b in missing_relative_imports(copies)]
    assert problems == [], "\n".join(problems)


def test_image_relative_imports_check_catches_missing_package():
    """反例：去掉适配器镜像里 packages/stage 的拷贝，阿鸦的导入要被报出来；web 构建阶段去掉它也一样"""
    adapter = DEPLOY / "docker" / "adapter.Dockerfile"
    aya = [c for n, c in image_stages(adapter) if n.startswith("adapter.Dockerfile[aya]")][-1]
    assert missing_relative_imports(aya) == []
    cut = [(s, d) for s, d in aya if not (d.startswith("packages/stage") and s is not None)]
    bad = missing_relative_imports(cut)
    assert any("adapters/aya/src/lessons.ts" in b and "packages/stage/src/index.ts" in b for b in bad), bad
    web_build = next(c for _, c in image_stages(DEPLOY / "docker" / "web.Dockerfile") if any(d == "apps/web/src" for _, d in c))
    assert missing_relative_imports(web_build) == []
    bad = missing_relative_imports([(s, d) for s, d in web_build if not d.startswith("packages/stage/src")])
    assert any("apps/web/src/lesson/LessonPlayer.tsx" in b for b in bad), bad
    # 拷了 package.json 却漏了 src，同样报出
    only_pkg = [(s, d) for s, d in aya if d != "packages/stage/src"]
    assert any("packages/stage/src/index.ts" in b for b in missing_relative_imports(only_pkg))


# 调度器任务声明的附加变量（时间表 jobs.*.env）必须在调度器容器里设好：子进程只继承声明过且有值的变量，
# 没设时周报等子命令退回仓库里的合成配置，而合成配置在 staging 被拒绝（2026-12-03 发现周报未接线）
SCHEDULES = [ROOT / "services/scheduler/config/schedule.synthetic.yaml", DEPLOY / "signed-config/schedule.skeleton.yaml"]


def _declared_job_env() -> set[str]:
    out: set[str] = set()
    for p in SCHEDULES:
        for job in yaml.safe_load(p.read_text(encoding="utf-8"))["jobs"].values():
            out.update(job.get("env", []))
    return out


# 学习服务的地址与令牌（specs/profile-page-weekly-compile）：不是签字配置文件，是可选的服务间连接——没设时周报不编译档案页、
# 异议清理只结案（子命令照常跑，不退回合成配置）。staging 是否给调度器配它们（令牌经密钥注入）由人决定，这里不要求
OPTIONAL_JOB_ENV = frozenset({"INSIGHT_LEARNING_URL", "INSIGHT_LEARNING_TOKEN"})


def _missing_job_env(env: dict[str, str]) -> list[str]:
    """声明了却没设（或没指向 /run/config 下签字文件）的变量；通配声明至少要有一个匹配的变量；可选的服务间连接变量不算"""
    bad = []
    for name in sorted(_declared_job_env() - OPTIONAL_JOB_ENV):
        if name.endswith("*"):
            if not any(k.startswith(name[:-1]) and str(v).startswith("/run/config/") for k, v in env.items()):
                bad.append(name)
        elif not str(env.get(name, "")).startswith("/run/config/"):
            bad.append(name)
    return bad


def test_scheduler_sets_job_env(k8s_docs, compose_staging):
    sched = _deployments(k8s_docs)["scheduler"]["spec"]["template"]["spec"]["containers"][0]
    k8s_env = {e["name"]: e.get("value") for e in sched["env"]}
    compose_env = compose_staging["services"]["scheduler"]["environment"]
    assert {"INSIGHT_WEEKLY_POLICY", "INSIGHT_WEEKLY_CHECK", "INSIGHT_SIE03"} <= _declared_job_env()  # 周报、考试预测、考后对账与触发规则评估
    assert _missing_job_env(k8s_env) == [], "k8s 调度器缺少任务声明的变量"
    assert _missing_job_env(compose_env) == [], "compose 调度器缺少任务声明的变量"
    assert {k: v for k, v in k8s_env.items() if k in _declared_job_env()} == \
        {k: v for k, v in compose_env.items() if k in _declared_job_env()}, "k8s 与 compose 的签字配置路径不一致"
    # 反例：去掉周报的两个变量要被报出来
    cut = {k: v for k, v in k8s_env.items() if not k.startswith("INSIGHT_WEEKLY_")}
    assert _missing_job_env(cut) == ["INSIGHT_WEEKLY_CHECK", "INSIGHT_WEEKLY_POLICY"]


SIGNED_PATTERNS = ("*.signed.json", "*.signed.yaml", "*.signed.yml")


def test_no_signed_config_in_repo():
    """签字配置只存 OOS 加密参数，仓库不留签字版（核对表 D5）：没有被跟踪的签字版文件，忽略规则还在。"""
    import subprocess
    if not (ROOT / ".git").exists():
        pytest.skip("不是 git 工作区")
    tracked = subprocess.run(["git", "ls-files", "-z", "--", *SIGNED_PATTERNS, *(f"**/{p}" for p in SIGNED_PATTERNS)],
                             cwd=ROOT, capture_output=True, check=True).stdout.decode().split("\0")
    assert [f for f in tracked if f] == []
    for probe in ("deploy/signed-config/claims.signed.json", "deploy/signed-config/schedule.signed.yaml",
                  "services/learning/config/mastery/aya.signed.json"):
        r = subprocess.run(["git", "check-ignore", "-q", "--no-index", probe], cwd=ROOT)
        assert r.returncode == 0, f"{probe} 没有被 .gitignore 忽略"
    for skeleton in sorted((DEPLOY / "signed-config").glob("*.skeleton.*")):
        r = subprocess.run(["git", "check-ignore", "-q", "--no-index", str(skeleton.relative_to(ROOT))], cwd=ROOT)
        assert r.returncode == 1, f"骨架 {skeleton.name} 不应被忽略"
