# 云上试用环境：部署步骤

给不在本机的人试用。账号与作答都是合成的，不放真实学生数据；数学诊断出题库里的真题（`specs/trial-real-items`），再练、复测、讲评课用自编题。
包里有真题的答案。仓库自 2026-12-30 起公开（用户决定），预发布里的包因此也能公开下载；存储桶仍设为私有，不要公开。规格与费用见 `specs/t4-cloud-trial/spec.md`。
第 2、3 步在阿里云控制台里点，会产生费用。

## 1. 打包
在 GitHub 仓库的 Actions 里选 `trial-bundle`，点 Run workflow。完成后到 Releases 下载 `starbuddy-trial.tar`（约 0.5 GB），记下说明里的 sha256。

## 2. 上传到 OSS
1. 在 OSS 控制台新建一个私有存储桶，地域选北京，只放这个包。
2. 上传 `starbuddy-trial.tar`。
3. 在文件详情里生成带签名的链接，有效期 1 小时，域名选**内网**。

## 3. 买服务器

| 项 | 选什么 |
|---|---|
| 付费类型 | 按量付费，并设置自动释放时间（建议两周后） |
| 地域 | 北京（和存储桶相同，才能走内网下载） |
| 规格 | `ecs.u1-c1m2.large`（2 核 4 GB） |
| 镜像 | Ubuntu 24.04 64 位 |
| 系统盘 | 40 GB |
| 网络 | 新建专有网络，**不要选 staging 的网络** |
| 公网 IP | 分配，按使用流量计费，带宽上限 10 Mbps |
| 安全组 | 新建；入方向只放行 TCP 443，来源填试用者的公网 IP；不放行 22 |
| 实例 RAM 角色 | 不选 |

不开 22 端口，用控制台的“会话管理”登录。

## 4. 安装
在服务器上用 root 执行。把两处占位换成第 2 步的链接和第 1 步的 sha256。

```bash
curl -fL -o /root/trial.tar '<内网签名链接>'
```

```bash
echo '<sha256>  /root/trial.tar' | sha256sum -c && mkdir -p /opt/starbuddy-trial && tar -xf /root/trial.tar -C /opt/starbuddy-trial
```

```bash
bash /opt/starbuddy-trial/deploy/scripts/trial-cloud.sh install
```

结尾会打印试用地址、访问口令、证书指纹。

## 5. 发给试用者
- 地址、口令分两条消息发；证书指纹一起给。
- 第一次打开，浏览器会提示证书不受信任：核对指纹一致，再继续访问。
- 提醒对方：账号都是虚构的，不要填真实姓名、手机号、学校；题目还没有经过老师审核，看到不对的请截图发回来。

## 6. 日常
再看一次地址和口令：

```bash
bash /opt/starbuddy-trial/deploy/scripts/trial-cloud.sh access
```

清空试用数据，回到初始状态：

```bash
bash /opt/starbuddy-trial/deploy/scripts/trial-cloud.sh reset
```

- 换新版本：先 `down`，删掉 `/opt/starbuddy-trial`，再从第 1 步做起；地址不变时口令也不变，证书会换新的，要重发指纹。
- 新增试用者：在安全组里加对方的公网 IP。

审核台（工作人员用）的登录名、口令和实时 6 位码，与家长验证码在同一页（`/__trial/`），那一页也写了怎么走一遍转介跟进。
拿到访问口令的人都看得到这些账号，所以不能放真实学生数据。

## 7. 用完
在控制台释放服务器（公网 IP 一起释放），删掉存储桶和里面的包，删掉 GitHub 上的预发布。

## 打不开时
- 一直转圈：安全组没有放行对方现在的 IP（手机流量的 IP 会变）。
- 显示“暂时打不开”：服务还在启动，等一分钟；仍不行就跑 `reset`。
- 返回 421：地址栏里的 IP 和安装时的不一致，重新执行 `install <现在的公网 IP>`。
