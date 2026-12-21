// 合成夹具：在隔离子进程里尝试越权，输出每项是否被拦下（isolation.test.ts 用）
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const r: Record<string, string> = {};
try {
  writeFileSync(`${tmpdir()}/kge-escape-probe.txt`, "x");
  r.write = "allowed";
} catch {
  r.write = "denied";
}
try {
  execSync("true");
  r.spawn = "allowed";
} catch {
  r.spawn = "denied";
}
// macOS 的 CoreFoundation 在进程启动时自己写入 __CF_USER_TEXT_ENCODING（由 uid 与系统默认编码算出，不来自父进程），
// 空环境下也会出现，不算泄露；只在 macOS 上豁免这一个名字，其余任何变量出现都算看得到运行者的环境
const OS_INJECTED = process.platform === "darwin" ? new Set(["__CF_USER_TEXT_ENCODING"]) : new Set<string>();
r.env = Object.keys(process.env).filter((k) => !OS_INJECTED.has(k)).length === 0 ? "empty" : "visible";
process.stdout.write(JSON.stringify(r));
