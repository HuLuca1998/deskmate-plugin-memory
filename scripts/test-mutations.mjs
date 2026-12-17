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
  ["不限写频（进程内）", "src/limit.ts", "if (list.length >= LIMITS.writesPerMinute)", "if (false)"],
  ["不限写频（跨进程）", "src/limit.ts", "if (mine.length >= LIMITS.writesPerMinute)", "if (false)"],
  ["限流计数不清过期的", "src/limit.ts", "now - t < WINDOW_MS && ", ""],
  ["页面写入不推 changed", "src/main.ts", "if (mutating) await changed(ctx);", ""],
  ["工具写入不推 changed", "src/main.ts", 'if (local && !("isError" in out && out.isError)) await changed(ctx);', ""],
  ["agent 不从 origin 来", "src/tools.ts", "...(o.agent ? { agent: o.agent } : {}),", ""],
  ["不看版本号一直用缓存", "src/runtime.ts", 'if (cached && typeof ver === "string" && ver === cached.ver)', "if (cached)"],
  ["写盘出错不作废缓存", "src/runtime.ts", "if (dirty) cached = undefined;", ""],
  ["开场带入建索引", "src/store.ts", "        if (m) this.memories.set(m.id, m);", "        if (m) {\n          this.memories.set(m.id, m);\n          this.searchIndex();\n        }"],
  ["主人搜不到别的项目", "src/store.ts", "      const s = index.score(m.id, q);\n", "      if (!this.visible(m, { audience: \"owner\" })) continue;\n      const s = index.score(m.id, q);\n"],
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
