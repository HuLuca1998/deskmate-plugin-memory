import fs from "node:fs";
import { spawnSync } from "node:child_process";

/** 变异验证：每次改坏一处，对应的测试必须失败；无论结果都还原源码 */
const run = () => spawnSync(process.execPath, ["--test", "src/*.test.ts", "ui/*.test.ts"], { encoding: "utf8" });
if (run().status !== 0) throw new Error("基础测试没过，不做变异");
const mutations = [
  ["别的项目也读得到", "src/store.ts", 'return m.scope.type === "general" || m.scope.project === o.project;', "return true;"],
  ["不拦密钥", "src/validate.ts", "  if (fields.some((f) => f && looksSecret(f)))", "  if (false)"],
  ["agent 能改主人写的", "src/store.ts", 'if (before && by.by === "agent" && before.source.by === "owner")', "if (false)"],
  ["撤回回到改之后", "src/store.ts", 'action === "redo"\n        ? r.after', 'action === "undo"\n        ? r.after'],
  ["没设的也带入", "src/context.ts", ".filter((m) => m.autoload)", ".filter(() => true)"],
  ["同事能写", "src/tools.ts", '  if (o.audience === "peer")\n    throw', '  if (false)\n    throw'],
  ["导入不换旧 id", "src/io.ts", "return to ? `[[${to}]]` : all;", "return all;"],
  ["不限写频", "src/store.ts", "if (recent.length >= LIMITS.writesPerMinute)", "if (false)"],
  ["页面不重发", "ui/rpc.ts", "const retry = setInterval(() => void send(), retryMs);", "const retry = setInterval(() => {}, retryMs);"],
  ["后台不去重", "src/main.ts", "    if (running.has(id)) return;\n", ""],
  ["重发不回", "src/main.ts", "    if (done) return reply(id, done);", "    if (done) return;"],
  ["主人搜不到别的项目", "src/store.ts", "      const s = this.index.score(m.id, q);\n", "      if (!this.visible(m, { audience: \"owner\" })) continue;\n      const s = this.index.score(m.id, q);\n"],
  ["supersedes 不归档旧的", "src/store.ts", 'if (l.rel !== "supersedes") continue;', "continue;"],
];
let bad = 0;
for (const [name, file, from, to] of mutations) {
  const src = fs.readFileSync(file, "utf8");
  if (src.split(from).length !== 2) throw new Error(`找不到变异点：${name}`);
  fs.writeFileSync(file, src.replace(from, to));
  try {
    const r = run();
    if (r.status === 0) {
      bad++;
      console.log(`FAIL ${name}：改坏了测试还是过`);
    } else console.log(`PASS ${name}`);
  } finally {
    fs.writeFileSync(file, src);
  }
}
if (bad) process.exit(1);
