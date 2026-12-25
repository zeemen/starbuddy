#!/usr/bin/env bash
# 云上试用机（specs/t4-cloud-trial）：一台一次性服务器跑合成数据的试用环境，浏览器经 HTTPS + 访问口令打开。
#   构建处（GitHub Actions 的 trial-bundle，或任何装了 Docker 的 x86 机器）：
#     bash deploy/scripts/trial-cloud.sh bundle <输出文件.tar>   构建镜像，连同要用的仓库文件打成一个包
#   服务器上（root，Ubuntu 24.04，已解开上面的包）：
#     bash deploy/scripts/trial-cloud.sh install [公网 IP]       装 Docker、载入镜像、启动；结尾打印地址、口令、证书指纹
#     bash deploy/scripts/trial-cloud.sh reset                   清空试用数据，回到初始状态（地址、口令、证书不变）
#     bash deploy/scripts/trial-cloud.sh access                  再看一次地址、口令、证书指纹
#     bash deploy/scripts/trial-cloud.sh down                    停掉并清空
# 不建云资源、不需要云账号凭据；只放合成数据。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export STARBUDDY_REGISTRY=starbuddy-local STARBUDDY_IMAGE_TAG=trial
PG_LOCAL=starbuddy-local/postgres:trial
IMAGES=(learning insight knowledge review-console bff adapter-aya adapter-zhixing adapter-wenli web)
# 服务器上运行所需的仓库文件：迁移与种子、编排、两份合成夹具、内容登记脚本与它读的契约产物
FILES=(db deploy/compose deploy/scripts/trial.sh deploy/scripts/trial-cloud.sh tools/content-register
  services/learning/learning/diagnosis/fixtures services/learning/learning/practice/fixtures)
TLS="$ROOT/deploy/compose/.trial-tls"
STATE="${TRIAL_STATE_FILE:-/etc/starbuddy-trial.env}"

load() { [ -r "$STATE" ] || { echo "trial-cloud: 还没有安装（缺 $STATE）"; exit 3; }; set -a; . "$STATE"; set +a; }
up() {
  POSTGRES_IMAGE="$PG_LOCAL" TRIAL_OVERLAY=trial-cloud.yaml TRIAL_URL="https://$TRIAL_HOST" bash "$ROOT/deploy/scripts/trial.sh" up --no-build
}
access() {
  echo; echo "试用地址：  https://$TRIAL_HOST/__trial/"; echo "访问口令：  $TRIAL_PASSWORD"
  echo "证书指纹：  $(openssl x509 -in "$TLS/cert.pem" -noout -fingerprint -sha256 | cut -d= -f2)"
  echo "证书是自签的：浏览器会提示不受信任，核对指纹一致后再继续。"
}
case "${1:-}" in
  bundle)
    out="${2:?输出文件}"; [ ! -e "$out" ] || { echo "trial-cloud: $out 已存在"; exit 2; }
    [ -z "$(git -C "$ROOT" status --porcelain -- "${FILES[@]}")" ] || { echo "trial-cloud: 仓库里有未提交的改动，先提交再打包"; exit 2; }
    # 前端镜像带开发专用页面（首份报告演示），只在 test 标记的镜像里允许
    [ "${3:-}" = --no-build ] || { . <(grep -E '^export (PYTHON|NODE|POSTGRES)_IMAGE=' "$ROOT/deploy/scripts/trial.sh")
      STARBUDDY_IMAGE_ENV=test STARBUDDY_DEV_PAGES=1 bash "$ROOT/deploy/scripts/build-images.sh"; docker pull -q "$POSTGRES_IMAGE"; }
    pg="${POSTGRES_IMAGE:?}"; docker tag "$pg" "$PG_LOCAL"
    tmp="$(mktemp -d)"; trap 'rm -rf "${tmp:?}"' EXIT
    git -C "$ROOT" archive HEAD "${FILES[@]}" | tar -x -C "$tmp"
    git -C "$ROOT" rev-parse HEAD > "$tmp/COMMIT"
    docker save $(printf "$STARBUDDY_REGISTRY/starbuddy-%s:$STARBUDDY_IMAGE_TAG " "${IMAGES[@]}") "$PG_LOCAL" | gzip -1 > "$tmp/images.tar.gz"
    tar -cf "$out" -C "$tmp" .
    echo "trial-cloud: 已打包 $out（$(du -h "$out" | cut -f1)）"; sha256sum "$out" ;;
  install)
    [ "$(id -u)" = 0 ] || { echo "trial-cloud: 需要 root"; exit 2; }
    ip="${2:-$(curl -fsS -m 3 http://100.100.100.200/latest/meta-data/eipv4 2>/dev/null || curl -fsS -m 3 http://100.100.100.200/latest/meta-data/public-ipv4 2>/dev/null || true)}"
    [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || { echo "trial-cloud: 取不到公网 IP，请写在命令最后：install <公网 IP>"; exit 2; }
    if ! docker compose version >/dev/null 2>&1; then
      apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io docker-compose-v2
    fi
    docker load -q -i "$ROOT/images.tar.gz"
    if [ ! -r "$STATE" ]; then
      (umask 077; printf 'TRIAL_HOST=%s\nTRIAL_PASSWORD=%s\n' "$ip" "$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')" > "$STATE")
    else sed -i "s/^TRIAL_HOST=.*/TRIAL_HOST=$ip/" "$STATE"; fi
    load
    # 自签证书绑定公网 IP；私钥只给入口容器的用户（10001）读
    if ! openssl x509 -in "$TLS/cert.pem" -noout -checkip "$ip" 2>/dev/null | grep -q "does match"; then
      mkdir -p "$TLS"; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 90 -subj "/CN=starbuddy-trial" \
        -addext "subjectAltName=IP:$ip" -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=serverAuth" \
        -keyout "$TLS/key.pem" -out "$TLS/cert.pem" 2>/dev/null
      chown -R 10001:10001 "$TLS"; chmod 700 "$TLS"; chmod 600 "$TLS/key.pem"
    fi
    up
    # 机器重启后按依赖顺序拉起原来的容器（数据在数据卷里）
    if [ -d /run/systemd/system ]; then
      cat > /etc/systemd/system/starbuddy-trial.service <<'U'
[Unit]
Description=StarBuddy trial (synthetic data)
After=docker.service
Requires=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/bin/docker compose -p starbuddy-trial start
[Install]
WantedBy=multi-user.target
U
      systemctl daemon-reload; systemctl enable -q starbuddy-trial.service
    fi
    access ;;
  reset) load; up; access ;;
  access) load; access ;;
  down) load; POSTGRES_IMAGE="$PG_LOCAL" TRIAL_OVERLAY=trial-cloud.yaml bash "$ROOT/deploy/scripts/trial.sh" down ;;
  *) sed -n 2,11p "$0"; exit 2 ;;
esac
