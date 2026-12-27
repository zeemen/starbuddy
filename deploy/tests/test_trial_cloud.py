"""云上试用机（specs/t4-cloud-trial）：叠加配置的边界，入口网关（真实进程，上游用本地桩）的口令、转发与来源校验。"""
from __future__ import annotations

import hmac
import http.client
import http.server
import json
import re
import shutil
import ssl
import subprocess
import threading
import time
from urllib.parse import urlencode

import pytest
import yaml

from conftest import DEPLOY, ROOT

HOST, PASSWORD, ORIGIN = "192.0.2.7", "syn-trial-password-0001", "https://192.0.2.7"
STAFF_TSV = DEPLOY / "compose/trial-staff.tsv"
HTML = {"accept": "text/html"}
SCRIPT = (DEPLOY / "scripts/trial-cloud.sh").read_text(encoding="utf-8")


class _Loader(yaml.SafeLoader):
    pass


_Loader.add_constructor("!override", lambda ld, node: ld.construct_sequence(node, deep=True))


def test_overlay_only_changes_entry_and_storage():
    doc = yaml.load((DEPLOY / "compose/trial-cloud.yaml").read_text(encoding="utf-8"), Loader=_Loader)  # noqa: S506（SafeLoader 子类）
    assert set(doc["services"]) == {"db", "gateway", "web", "bff"}, "其余服务与本机试用完全相同"
    assert doc["services"]["web"] == {"environment": {"WEB_TRUST_CLIENT_IP": "1"}}
    assert doc["services"]["bff"] == {"environment": {"BFF_TRUST_CLIENT_IP": "1"}}
    db, gw = doc["services"]["db"], doc["services"]["gateway"]
    assert db["ports"] == ["443:3443"], "只发布入口；数据库、前端仍只监听回环"
    assert set(db) == {"ports", "tmpfs", "volumes"} and db["volumes"] == ["trial-db:/var/lib/postgresql/data"]
    assert set(gw) == {"restart", "mem_limit", "entrypoint", "volumes", "environment", "healthcheck"}, "不改加固项"
    assert all(v.endswith(":ro") for v in gw["volumes"])
    assert gw["environment"]["TRIAL_PASSWORD"].startswith("${TRIAL_PASSWORD:?"), "口令只经注入"


def test_gateway_has_real_healthcheck():
    """up --wait 时，Ubuntu 24.04 自带的 compose 2.40.3 遇到关掉健康检查的容器直接报错退出（更新的版本放行），所以每个服务都要有真检查"""
    port = {"trial.yaml": "3080", "trial-cloud.yaml": "3443"}  # 与各自入口进程监听的端口一致
    assert '?? 3443)' in (DEPLOY / "compose/trial-cloud/gateway.mjs").read_text(encoding="utf-8")
    for f in ("local-test.yaml", "trial.yaml", "trial-cloud.yaml"):
        text = (DEPLOY / "compose" / f).read_text(encoding="utf-8")
        doc = yaml.load(text, Loader=_Loader)  # noqa: S506（SafeLoader 子类）
        for name, s in doc["services"].items():
            hc = s.get("healthcheck") or {}
            if name != "scheduler":  # 试用不起调度器
                assert not hc.get("disable") and hc.get("test") != ["NONE"], f"{f} {name}：不能关掉健康检查"
        if f in port:
            assert f"connect({port[f]}," in doc["services"]["gateway"]["healthcheck"]["test"][-1], f


def test_bundle_lists_real_files_and_all_images():
    files = re.search(r"^FILES=\(([^)]*)\)", SCRIPT, re.M).group(1).split()
    assert all((ROOT / f).exists() for f in files)
    images = set(re.search(r"^IMAGES=\(([^)]*)\)", SCRIPT, re.M).group(1).split())
    used = set()
    for f in ("local-test.yaml", "trial.yaml"):
        doc = yaml.safe_load((DEPLOY / "compose" / f).read_text(encoding="utf-8"))
        used |= {m.group(1) for n, s in doc["services"].items() if n != "scheduler"  # 试用不起调度器
                 for m in [re.search(r"/starbuddy-([a-z-]+):", s.get("image", ""))] if m}
    assert images == used


def test_workflow_is_manual_only():
    wf = yaml.safe_load((ROOT / ".github/workflows/trial-bundle.yml").read_text(encoding="utf-8"))
    assert list(wf[True]) == ["workflow_dispatch"] and wf["permissions"] == {"contents": "write"}
    assert "secrets." not in (ROOT / ".github/workflows/trial-bundle.yml").read_text(encoding="utf-8")


# ── 入口网关 ─────────────────────────────────────────────────────────────
class _App(http.server.BaseHTTPRequestHandler):
    seen: list[dict] = []

    def _any(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0)).decode()
        _App.seen.append({"method": self.command, "path": self.path, "body": body, **{k.lower(): v for k, v in self.headers.items()}})
        self.send_response(303 if self.path == "/go" else 200)
        if self.path == "/go":
            self.send_header("location", "http://127.0.0.1:3000/family")
        self.send_header("set-cookie", "sb_session=abc; Path=/; HttpOnly")
        self.send_header("content-length", "3")
        self.end_headers()
        self.wfile.write(b"app")

    do_GET = do_POST = _any

    def log_message(self, *a):
        pass


@pytest.fixture(scope="module")
def gateway(tmp_path_factory):
    node, openssl = shutil.which("node"), shutil.which("openssl")
    if node is None or openssl is None:
        pytest.skip("缺 node 或 openssl")
    d = tmp_path_factory.mktemp("gw")
    subprocess.run([openssl, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1", "-subj", "/CN=syn",
                    "-keyout", str(d / "key.pem"), "-out", str(d / "cert.pem")], check=True, capture_output=True)
    app = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _App)
    threading.Thread(target=app.serve_forever, daemon=True).start()
    p = subprocess.Popen([node, str(DEPLOY / "compose/trial-cloud/gateway.mjs")], stdout=subprocess.PIPE, text=True, env={
        "TRIAL_HOST": HOST, "TRIAL_PASSWORD": PASSWORD, "TRIAL_CERT_FILE": str(d / "cert.pem"), "TRIAL_KEY_FILE": str(d / "key.pem"),
        "TRIAL_ACCOUNTS_FILE": str(DEPLOY / "compose/trial-accounts.tsv"), "TRIAL_STAFF_FILE": str(DEPLOY / "compose/trial-staff.tsv"),
        "TRIAL_CODES_FILE": str(d / "codes.jsonl"),
        "TRIAL_PORT": "0", "TRIAL_LISTEN": "127.0.0.1", "TRIAL_UPSTREAM_PORT": str(app.server_port)})
    port = int(p.stdout.readline().rsplit(" ", 1)[1])
    ctx = ssl.create_default_context()
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE

    def req(method, path, headers=None, body=None, host=HOST):
        c = http.client.HTTPSConnection("127.0.0.1", port, context=ctx, timeout=10)
        c.request(method, path, body=body, headers={"host": host, **(headers or {})})
        r = c.getresponse()
        text = r.read().decode()
        c.close()
        return r.status, r.headers, text

    req.dir = d
    yield req
    p.terminate()
    p.wait(5)
    app.shutdown()


def _enter(req, password=PASSWORD, origin=ORIGIN):
    return req("POST", "/__trial/login", {"origin": origin, "content-type": "application/x-www-form-urlencoded"}, urlencode({"password": password}))


@pytest.fixture(scope="module")
def cookie(gateway):
    status, h, _ = _enter(gateway)
    assert status == 303 and h["location"] == "/__trial/"
    c = h["set-cookie"]
    assert c.startswith("__Host-sb_trial=") and all(x in c for x in ("; Secure", "; HttpOnly", "; SameSite=Lax", "; Path=/"))
    return c.split(";")[0]


def test_nothing_reaches_app_without_password(gateway, cookie):
    _App.seen.clear()
    exp, mac = cookie.split("=", 1)[1].split(".")
    forged = ["", "__Host-sb_trial=", "__Host-sb_trial=9999999999.AAAA", f"__Host-sb_trial={int(exp) + 1}.{mac}", f"__Host-sb_trial=1.{mac}",
              f"x__Host-sb_trial={exp}.{mac}", f"__Host-sb_trial={exp}"]
    for c in forged:
        for path in ("/", "/login", "//login", "/__trial/login/../../family", "/__trial/", "/__trial/loginx", "/_next/static/x.js"):
            assert gateway("GET", path, {"cookie": c, **HTML})[:1] == (303,), (c, path)
            assert gateway("POST", path, {"cookie": c, "origin": ORIGIN}, "x=1")[0] == 401, (c, path)
    assert _App.seen == []


def test_password_checks(gateway):
    assert _enter(gateway, "wrong")[0] == 401
    assert _enter(gateway, "")[0] == 401
    assert _enter(gateway, origin="https://evil.example")[0] == 403
    assert "set-cookie" not in _enter(gateway, "wrong")[1]
    assert _enter(gateway, f" {PASSWORD}\n")[0] == 303, "复制粘贴带上的空白不算错"


def test_other_hostnames_are_refused(gateway, cookie):
    _App.seen.clear()
    assert gateway("GET", "/login", {"cookie": cookie}, host="evil.example")[0] == 421
    assert _App.seen == []


def test_forward_rewrites_only_what_the_app_needs(gateway, cookie):
    _App.seen.clear()
    status, h, text = gateway("POST", "/login?a=1", {"cookie": f"{cookie}; sb_session=s1", "origin": ORIGIN, "x-forwarded-for": "1.1.1.1",
                                                    "x-forwarded-host": "evil.example", "x-real-ip": "1.1.1.1", "forwarded": "for=1.1.1.1"}, "k=v")
    got = _App.seen[-1]
    assert (status, text, got["method"], got["path"], got["body"]) == (200, "app", "POST", "/login?a=1", "k=v")
    assert got["origin"] == "http://127.0.0.1:3000" and got["x-real-ip"] == "127.0.0.1"
    assert got["cookie"] == "sb_session=s1", "入口自己的 cookie 不给应用"
    assert not [k for k in got if k.startswith("x-forwarded") or k == "forwarded"]
    assert h["set-cookie"].endswith("; Secure") and "noindex" in h["x-robots-tag"]
    assert gateway("GET", "/go", {"cookie": cookie})[1]["location"] == "/family"


def test_foreign_origin_is_left_for_the_app_to_refuse(gateway, cookie):
    for o in ("https://evil.example", "http://192.0.2.7", "null"):
        gateway("POST", "/login", {"cookie": cookie, "origin": o}, "")
        assert _App.seen[-1]["origin"] == o


def test_codes_page(gateway, cookie):
    f = gateway.dir / "codes.jsonl"
    f.unlink(missing_ok=True)
    assert gateway("GET", "/__trial/", {"cookie": cookie})[0] == 200, "还没有人取过码"
    f.write_text("".join(json.dumps(x) + "\n" for x in (
        {"phone": "+99900000101", "code": "111111"}, {"phone": "+99900000101", "code": "222222"}, {"phone": "+99900000199", "code": "333333"})) + '{"phone": "+999')
    status, h, text = gateway("GET", "/__trial/", {"cookie": cookie})
    assert status == 200 and h["cache-control"] == "no-store" and h["refresh"] == "5"
    assert "222222" in text and "111111" not in text and "333333" not in text, "每个试用号码只显示最近一次；名单外的号码不显示"
    assert text.count("<td><code>+99900000") == 8


def _totp(secret: bytes, step: int) -> str:
    """RFC 6238 的 6 位码（测试方独立实现）"""
    h = hmac.new(secret, step.to_bytes(8, "big"), "sha1").digest()
    return str((int.from_bytes(h[(o := h[19] & 15):o + 4], "big") & 0x7FFFFFFF) % 1_000_000).zfill(6)


def test_staff_codes_page(gateway, cookie):
    """审核台账号：没有口令看不到（test_nothing_reaches_app_without_password）；页上的 6 位码与独立实现一致，密钥不出现"""
    before = int(time.time() // 30)
    text = gateway("GET", "/__trial/", {"cookie": cookie})[2]
    steps = {before, int(time.time() // 30)}
    rows = [line.split("\t") for line in STAFF_TSV.read_text(encoding="utf-8").splitlines()]
    assert [x[0] for x in rows] == ["teacher.t1", "teacher.t2"]
    for login, password, secret, _ in rows:
        row = next(x for x in text.split("<tr>") if f"<code>{login}</code>" in x)
        assert password in row and secret not in text
        assert any(_totp(bytes.fromhex(secret), s) in row for s in steps)
    assert 'href="/review/login"' in text


def test_staff_accounts_match_seed():
    """登录名、口令、密钥与种子一致，且都有转介跟进权限"""
    seed = (ROOT / "db/seeds/dev/review-synthetic.sql").read_text(encoding="utf-8")
    trial = (ROOT / "db/seeds/dev/trial-synthetic.sql").read_text(encoding="utf-8")
    enrolled = {m[1]: (m[0], m[2], m[3]) for m in re.findall(r"staff_enroll\('([^']+)', '([^']+)', '([^']+)', '\\x([0-9a-f]+)'", seed)}
    for line in STAFF_TSV.read_text(encoding="utf-8").splitlines():
        login, password, secret, _ = line.split("\t")
        account, *want = enrolled[login]
        assert want == [password, secret], login
        assert f"('{account}', 'referral_followup'," in trial, login


def test_refuses_weak_password(gateway):
    r = subprocess.run([shutil.which("node"), str(DEPLOY / "compose/trial-cloud/gateway.mjs")], env={"TRIAL_HOST": HOST, "TRIAL_PASSWORD": "short"},
                       capture_output=True, text=True, timeout=20)
    assert r.returncode != 0 and "至少 16 位" in r.stderr
