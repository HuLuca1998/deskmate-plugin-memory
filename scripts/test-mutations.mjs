import fs from "node:fs";
import { spawnSync } from "node:child_process";

/** 变异验证：每次改坏一处，对应的测试必须失败；无论结果都还原源码 */
// 改坏以后测试可能卡住不退：两分钟没跑完就杀掉，算失败
const run = () =>
  spawnSync(process.execPath, ["--test", "src/*.test.ts", "ui/*.test.ts"], {
    encoding: "utf8",
    timeout: 120_000,
    killSignal: "SIGKILL",
  });
if (run().status !== 0) throw new Error("基础测试没过，不做变异");
const mutations = [
  // ---- 读的边界 ----
  ["别的项目也读得到", "src/store.ts", 'return typeof p === "string" && p !== "" && p === o.project;', "return true;"],
  ["同事读得到仅自己的", "src/store.ts", '    if (o.audience === "peer" && m.share !== "peer") return false;\n', ""],
  ["关联能指向看不见的", "src/store.ts", 'return t !== undefined && (by.by === "owner" || this.visible(t, o));', "return t !== undefined;"],
  ["主人搜不到别的项目", "src/store.ts", "      const s = index.score(m.id, q);\n", "      if (!this.visible(m, { audience: \"owner\" })) continue;\n      const s = index.score(m.id, q);\n"],
  // ---- 写的护栏 ----
  ["不拦密钥", "src/validate.ts", "    if (parts.some((p) => p && looksSecret(p)))", "    if (false)"],
  ["agent 能改主人写的", "src/store.ts", 'if (before && by.by === "agent" && before.source.by === "owner")', "if (false)"],
  ["agent 能归档主人写的", "src/store.ts", '    if (by.by === "agent" && before.source.by === "owner")\n', "    if (false)\n"],
  ["agent 借取代归档主人写的", "src/store.ts", 'if (by.by === "agent" && (!this.visible(old, o) || old.source.by === "owner")) continue;', 'if (by.by === "agent" && !this.visible(old, o)) continue;'],
  ["版本号对不上也写", "src/store.ts", "    if (before && r.rev !== before.rev)\n", "    if (false)\n"],
  ["agent 改了带入的不关带入", "src/store.ts", 'const autoloadOff = before !== undefined && before.autoload && by.by === "agent";', "const autoloadOff = false;"],
  ["更新能清空标题", "src/store.ts", '    if (!title) throw new InputError("title must not be empty.", "标题不能为空");\n', ""],
  ["agent 能改归档的", "src/store.ts", 'if (before?.status === "archived" && by.by === "agent")', "if (false)"],
  ["同事能写", "src/tools.ts", '  if (o.audience === "peer")\n    throw', '  if (false)\n    throw'],
  ["不限写频（进程内）", "src/limit.ts", "if (list.length >= LIMITS.writesPerMinute)", "if (false)"],
  ["不限写频（跨进程）", "src/limit.ts", "if (mine.length >= LIMITS.writesPerMinute)", "if (false)"],
  ["限流计数不清过期的", "src/limit.ts", "now - t < WINDOW_MS && ", ""],
  ["agent 不从 origin 来", "src/tools.ts", "...(o.agent ? { agent: o.agent } : {}),", ""],
  // ---- 撤回、取代、删除 ----
  ["撤回回到改之后", "src/store.ts", 'action === "redo"\n        ? r.after', 'action === "undo"\n        ? r.after'],
  ["supersedes 不归档旧的", "src/store.ts", 'if (l.rel !== "supersedes" || had.has(l.to)) continue;', "continue;"],
  ["每次保存都重跑全部取代", "src/store.ts", 'if (l.rel !== "supersedes" || had.has(l.to)) continue;', 'if (l.rel !== "supersedes") continue;'],
  ["永久删除留着回执", "src/store.ts", "        await this.data.write(`r.${rid}`, null);\n", ""],
  // ---- 开场带入、导入、存盘 ----
  ["没设的也带入", "src/context.ts", ".filter((m) => m.autoload)", ".filter(() => true)"],
  ["开场带入建索引", "src/store.ts", "        if (m && m.id === key.slice(2)) this.memories.set(m.id, m);", "        if (m && m.id === key.slice(2)) {\n          this.memories.set(m.id, m);\n          this.searchIndex();\n        }"],
  ["导入不换旧 id", "src/io.ts", "return to ? `[[${to}]]` : all;", "return all;"],
  ["导入时写盘失败当成跳过", "src/io.ts", "      if (!(e instanceof InputError))\n        throw new Error(", "      if (false)\n        throw new Error("],
  ["读回来的记忆不补来源", "src/read.ts", "    source: readSource(r.source),", "    source: r.source as never,"],
  ["不看版本号一直用缓存", "src/runtime.ts", 'if (cached && typeof ver === "string" && ver === cached.ver)', "if (cached)"],
  ["写盘出错不作废缓存", "src/runtime.ts", "if (dirty) cached = undefined;", ""],
  // ---- 命令 ----
  ["页面写入不推 changed", "src/main.ts", "    if (mutating && wrote(out)) {", "    if (false) {"],
  ["工具写入不推 changed", "src/main.ts", 'if (local && !("isError" in out && out.isError) && s?.unchanged !== true)', "if (false)"],
  ["页面报错不换成中文", "src/main.ts", "const forOwner = (e: unknown): unknown => (e instanceof InputError ? new Error(ownerText(e)) : e);", "const forOwner = (e: unknown): unknown => e;"],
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
