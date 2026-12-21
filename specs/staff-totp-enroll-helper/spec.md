# 员工 TOTP 注册助手（审核台 staff 凭据）· 规格

状态：2026-12-21 起草并确认——方案 A；二维码引入 `qrcode` 库；口令用 psql `\prompt`；其余按推荐。

## 一、来源与问题

- 来源：`specs/release-gate-sprint4/lessons.md` PR 4 待人确认 1——“staging 上首批 staff 凭据由谁建、TOTP 密钥怎么交付（设计待人确认 #4 默认当面交付；
  命令行生成二维码工具未做）”；`docs/gates/w13-debt-and-decisions.md` 第 431 行；设计 `specs/release-gate-sprint4/pr4-staff-login.md` 待人确认 4。
- 现状：凭据只能由人在库里调用 `platform.staff_enroll(account, login, password, totp_secret)` / `staff_reset(account, password, totp_secret)`
  （迁移 0020，不授任何应用角色；执行者须是超级用户或 BYPASSRLS）。迁移注释给的步骤全靠手工：
  1. 关本会话语句日志、用 `HISTFILE=/dev/null` 的 psql；
  2. `SELECT encode(gen_random_bytes(20), 'hex')` 生成密钥——密钥经过了数据库会话；
  3. 自己把十六进制换成 base32 交给验证器 App（没有现成工具，容易抄错）；
  4. 把口令、密钥明文拼进 `SELECT platform.staff_enroll(...)`。
  没有“教研的 App 算出的码与库里一致”的当场核对，抄错要等登录失败才发现（还会计失败次数）。

## 二、关键约束

1. **不改迁移、不改库函数、不连任何数据库**：助手只在执行人本机生成密钥、输出给人看的内容与一份 psql 脚本；SQL 由人自己在 staging 执行（规则 9：不接触生产）。
2. **依赖**（规则 10）：TOTP、base32、脚本全用 Python 标准库（`secrets`、`base64`、`hmac`、`hashlib`、`struct`）。二维码按第六节 3 的决定引入 `qrcode`：
   锁定 `qrcode==8.2`（2025-05-01 发布；BSD-3-Clause，2026-12-21 经 PyPI 元数据核对；Linux / macOS 无运行时依赖，Windows 上依赖 colorama（BSD-3-Clause）；
   不装 pillow / pypng 扩展，只在终端用字符画）；8.3.x 发布不足两周，不用。工具自带 `requirements.lock`（带哈希），装在 `tools/staff-enroll/.venv`，
   不进任何服务的运行依赖。没装 qrcode 时 `new` 照常工作、提示“二维码不可用，请手动录入”；测试在严格模式下要求已装。
   二维码里就是密钥：只画在终端上当面扫，不写图片文件、不进脚本以外的任何文件。
3. **口令不经助手**：口令由教研本人当面输入（psql `\prompt`），不进助手的输入、输出、文件；助手只处理 TOTP 密钥。
   注意 psql 的 `\prompt` 会回显输入，口令输入时屏幕上可见，见第六节 5。
4. **密钥不落普通输出、不进日志**：密钥只在两处出现——终端上给验证器 App 的 base32 与 `otpauth://` 链接（当面展示），以及权限 0600 的 psql 脚本；
   脚本用完由人删除（助手提示，`--shred` 可选）。不写 shell 历史以外的任何地方，不打印十六进制以外的调试信息。
5. **与库里的算法逐字一致**：TOTP 参数与 `platform.staff_totp` 相同（HMAC-SHA1、30 秒、6 位、前后各容 1 步）；用 RFC 6238 测试向量与一次性库里的函数对拍。
6. 只用合成数据测试（规则 8）：测试里的登录名、账号、密钥都是合成的。

## 三、方案

- **A 命令行助手（推荐）**：新工具 `tools/staff-enroll/`，三个子命令：
  - `new --login <登录名> --account <staff 账号 UUID> --out <脚本路径>`：生成 20 字节随机密钥；终端显示 base32 密钥（四个一组）、
    `otpauth://totp/StarBuddy-staging:<登录名>?secret=…&issuer=StarBuddy-staging&algorithm=SHA1&digits=6&period=30`；
    写出 0600 的 psql 脚本：先关本会话日志（迁移 0020 注释里的三条 SET），再 `\prompt` 让教研输入口令（两次一致才继续），
    最后 `SELECT platform.staff_enroll(:'account', :'login', :'password', decode(:'secret', 'hex'))`，结束 `\unset password`。
  - `reset --account <UUID> --out <脚本路径>`：同上，脚本调用 `staff_reset`（重置口令与密钥，清锁定与已用时间步）。
  - `check --script <脚本路径>`：读脚本里的密钥，让教研输入 App 上的 6 位码，按前后各容 1 步核对，只回“一致 / 不一致”，不显示正确码。
    建议在执行 SQL 之前核对，确认 App 录入无误再建凭据（不计失败次数）。
- **B 只写手册**：把手工步骤写成 `docs/` 下的操作手册，附 base32 转换的一行命令。缺点：仍手工拼 SQL，口令与密钥明文进命令行。
- **C 维持现状**：迁移注释为准，不做工具。

## 四、方案 A 的范围

1. `tools/staff-enroll/staff_enroll.py`（标准库）与 `README.md`（中文用法、安全注意：本机运行、当面展示、脚本用完删除、HISTFILE、谁能执行）。
2. 测试 `tools/staff-enroll/test_staff_enroll.py`：
   - RFC 6238 向量（与 `db/tests/79c_staff_auth.sql` 同两条：T = 59 → 287082，T = 1111111109 → 081804）；
   - base32 与 `otpauth://` 链接格式（登录名 URL 编码、无填充 `=`）；
   - 脚本文件权限 0600、已存在不覆盖（除非 `--force`）、脚本里没有口令、有关日志的三条 SET 与 `\unset`；
   - `check` 前后各 1 步内一致、2 步外不一致、格式不对拒绝；
   - 输出里不出现十六进制密钥（只在脚本文件里）。
3. **库上对拍**（`db-test` 组，一次性库）：助手生成的脚本在 psql 里以合成口令执行（测试用 `-v` 预置变量跳过 `\prompt`），
   然后用助手算出的当前码调 `platform.staff_login` 得到令牌；同一码第二次登录失败（码不能重用）。证明助手与库函数算法一致、脚本能用。
4. Makefile 目标 `staff-enroll-test` 并入 `check`（与其他 tools 的测试同组）；变异 3–5 条（改步长、改位数、去掉 0600、脚本里漏关日志），全部被发现。
5. 文档：`services/learning/README.md` 部署要求一节改为指向助手；`specs/release-gate-sprint4/lessons.md` 待人确认 1 记“工具已做，谁建凭据、何时发放仍由人定”；
   `docs/security/attack-surface.md` 若列了凭据建立路径则补一行；本任务 lessons。

## 五、不做

- 不改迁移 0020 及任何库函数、权限；不给应用角色授 `staff_enroll` / `staff_reset`；不做网页上的自助注册。
- 不连接 staging 或任何数据库；不发放真实凭据（谁建、何时发由人定）。
- 不做 TOTP 密钥应用层加密（设计待人确认 6，维持明文存在只有属主能读的表里）。

## 六、待人确认（2026-12-21 已确认：1 选 A；2 先 check；3 引入 qrcode 库；4 StarBuddy-staging；5 psql \prompt；6 不标 NEEDS-HUMAN、PR 前跑安全审查）

1. **方案**：A 命令行助手（推荐）/ B 只写手册 / C 维持现状。
2. **密钥核对时机**：推荐“先 `check` 再执行 SQL”（App 录错不会计失败次数）；或执行后用审核台登录页直接试。
3. **二维码**：推荐不出二维码，只给 base32 与 `otpauth://` 链接（验证器 App 都支持手动录入，零依赖）；
   或检测到系统有 `qrencode` 时用它在终端画二维码（不引入 Python 依赖，但多一个外部程序）；或引入 `qrcode` 库（BSD，需过许可证核对）。
4. **发行方名称**：推荐 `StarBuddy-staging`（App 里能区分环境）；或 `魁星点斗`。
5. **口令输入方式**：推荐 psql `\prompt`（回显，执行人回避屏幕、当面由教研输入，零依赖）；或由助手用 `getpass` 不回显读入口令、
   写进 0600 脚本（不回显，但口令进了文件，用完必须删除）。
6. **是否标 [NEEDS-HUMAN]**：本任务不改迁移、权限与计量，按规则不需要；但它处理认证凭据，推荐 PR 前跑一次 security-reviewer 子代理并在 PR 描述附审查结论。
