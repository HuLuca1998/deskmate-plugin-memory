import assert from "node:assert/strict";
import { test } from "node:test";
import { importFiles } from "./io.ts";
import { commands } from "./main.ts";
import { cachedStore, forgetCache } from "./runtime.ts";
import { MemoryStore } from "./store.ts";

const file = (name: string, body: string, extra = "") => ({
  name: `${name}.md`,
  content: `---\nname: ${JSON.stringify(name)}\nmetadata:\n  type: reference\n${extra}---\n\n${body}\n`,
});

test("导入时写盘失败：不当成「跳过」吞掉，整条命令抛错并说明导进了几条；缓存作废，下一条按盘上的来", async () => {
  // 直接调：第 2 条起本体写不进去
  let writes = 0;
  const store = new MemoryStore({
    write: async (k) => {
      if (k.startsWith("m.") && ++writes > 1) throw new Error("quota");
    },
  });
  await assert.rejects(
    importFiles(store, [file("一", "正文一"), file("二", "正文二"), file("三", "正文三")]),
    /前面 1 条已导入.*quota/,
  );

  // 经命令走：命令抛了，runtime 才会作废缓存
  forgetCache();
  const disk: Record<string, unknown> = {};
  let n = 0;
  const ctx = {
    data: {
      get: async () => structuredClone(disk),
      read: async (k: string) => structuredClone(disk[k] ?? null),
      write: async (k: string, v: unknown) => {
        if (k.startsWith("m.") && ++n > 1) throw new Error("quota");
        if (v === null) delete disk[k];
        else disk[k] = structuredClone(v);
      },
    },
    cache: { read: async () => null, write: async () => {} },
    origin: null,
    emit: async () => {},
  };
  const run = commands["memory.import"];
  assert.ok(run);
  await assert.rejects(run({ files: [file("一", "正文一"), file("二", "正文二")] }, ctx as never), /quota/);
  assert.equal(cachedStore(), undefined, "内存里多出来的那条不能留着");
  const list = commands["memory.list"];
  assert.ok(list);
  const got = (await list(null, ctx as never)) as { items: { title: string }[] };
  assert.deepEqual(got.items.map((i) => i.title), ["一"], "列表和盘上一致");
});

test("导入：文件本身不合格的照旧跳过并报原因，不影响别的", async () => {
  const store = new MemoryStore({ write: async () => {} });
  const r = await importFiles(store, [file("好的", "正文"), file("太长", "字".repeat(1501))]);
  assert.equal(r.imported, 1);
  assert.deepEqual(r.skipped.map((s) => s.name), ["太长.md"]);
});

// ---- 导入的坏输入、导出再导入 ----

import { exportFiles, parseFile } from "./io.ts";
import * as owner from "./owner.ts";
import type { Memory } from "./types.ts";

const fresh = () => new MemoryStore({ write: async () => {} }, () => Date.parse("2026-12-10T00:00:00Z"));
const AGENT = { by: "agent" as const, agent: "codex", session: "s1" };
const byTitle = (store: MemoryStore, title: string): Memory | undefined =>
  [...store.memories.values()].find((m) => m.title === title);

test("导出再导入：已归档的还是归档的、设成仅自己的项目记忆还是仅自己、创建时间留着；带入不认并说一声", async () => {
  const a = new MemoryStore({ write: async () => {} }, () => Date.parse("2026-11-01T00:00:00Z"));
  const pa = { audience: "owner" as const, project: "pa", projectName: "alpha" };
  const wrong = await a.save({ title: "错的结论", body: "别再用了" }, pa, AGENT);
  await a.archive({ id: wrong.memory.id, reason: "错的" }, pa, AGENT);
  const mine = await owner.create(a, {
    kind: "project",
    title: "只给自己看",
    body: "内部口径",
    scope: { type: "project", project: "pa", name: "alpha" },
    share: "private",
    autoload: true,
  });
  await owner.create(a, { kind: "user", title: "通用的", body: "b", scope: { type: "general" }, share: "peer" });
  const b = fresh();
  const r = await importFiles(b, exportFiles(a));
  assert.equal(r.imported, 3);
  assert.deepEqual(r.notes, [
    "1 条原来设了开场带入，导入后没开，要用的话请重新打开",
    "1 条非项目记忆原来可对外，导入后是仅自己可用",
  ]);
  const w = byTitle(b, "错的结论");
  assert.deepEqual([w?.status, w?.archivedReason], ["archived", "archived on import"], "不会复活");
  assert.equal(b.search({ query: "结论" }, pa).total, 0, "agent 搜不到");
  const m = byTitle(b, "只给自己看");
  assert.deepEqual([m?.share, m?.autoload, m?.status], ["private", false, "active"]);
  assert.deepEqual(m?.scope, { type: "project", project: "pa", name: "alpha" });
  assert.equal(m?.createdAt, mine.memory.createdAt);
  assert.equal(b.versions(m?.id ?? "").length, 0, "补这几项不另占一版历史");
  assert.equal(byTitle(b, "通用的")?.share, "private", "非项目的不替主人打开可对外");
  for (const x of b.memories.values()) assert.equal(x.source.by, "owner");
});

test("导入去重：同一批文件导两次不多出一份；批内两个一样的只进一条；别的文件指向它的关联接到已有的那条", async () => {
  const a = fresh();
  const o = { audience: "owner" as const };
  const x = await a.save({ title: "别关正式版", body: "只停开发态", scope: "general" }, o, { by: "owner" });
  await a.save({ title: "发布", body: `看 [[${x.memory.id}]]`, scope: "general" }, o, { by: "owner" });
  const files = exportFiles(a);
  const b = fresh();
  assert.equal((await importFiles(b, files)).imported, 2);
  const second = await importFiles(b, files);
  assert.equal(second.imported, 0);
  assert.equal(second.skipped.length, 2);
  assert.match(second.skipped[0]?.reason ?? "", /^已经有了（和 m-[0-9a-z]{6} 一样）$/);
  assert.equal(b.memories.size, 2);
  // 导回原来的库也一样
  assert.equal((await importFiles(a, files)).imported, 0);
  assert.equal(a.memories.size, 2);
  // 批内重复；新文件指向一条库里已有的（按旧 id）
  const c = fresh();
  await importFiles(c, [files[0]!]);
  const target = byTitle(c, "别关正式版");
  const extra = { name: "新的.md", content: `---\nname: 新的\nmetadata:\n  links: ["related:${x.memory.id}"]\n---\n\n正文\n` };
  const r = await importFiles(c, [files[0]!, extra, { ...extra, name: "新的-副本.md" }]);
  assert.equal(r.imported, 1);
  assert.deepEqual(r.skipped.map((s) => s.name), [files[0]!.name, "新的-副本.md"]);
  assert.deepEqual(byTitle(c, "新的")?.links, [{ to: target?.id, rel: "related" }]);
});

test("导入的坏输入各说各的原因：带 BOM、--- 前有空行的照常读；超大、读不出来、没有 frontmatter 分开报", async () => {
  const store = fresh();
  const ok = "---\nname: 带 BOM 的\n---\n\n正文\n";
  const r = await importFiles(store, [
    { name: "bom.md", content: `\uFEFF${ok}` },
    { name: "blank.md", content: `\n\n  \n${ok.replace("带 BOM 的", "前面有空行")}` },
    { name: "crlf.md", content: ok.replace("带 BOM 的", "回车换行").replace(/\n/g, "\r\n") },
    { name: "big.md", content: `---\nname: 大\n---\n\n${"字".repeat(64_000)}` },
    { name: "none.md", content: "就是一段普通的 Markdown" },
    { name: "bin.md", content: 42 },
    null,
  ]);
  assert.equal(r.imported, 3);
  assert.deepEqual(new Set([...store.memories.values()].map((m) => m.title)), new Set(["带 BOM 的", "前面有空行", "回车换行"]));
  assert.deepEqual(r.skipped, [
    { name: "big.md", reason: "文件太大（超过 64000 字）" },
    { name: "none.md", reason: "没有 frontmatter（开头要有用 --- 包起来的那一段）" },
    { name: "bin.md", reason: "文件内容读不出来" },
    { name: "?", reason: "文件内容读不出来" },
  ]);
});

test("frontmatter：数组里引号内的逗号、转义的引号不拆；超长的一行不读；.markdown 的文件名、没加引号带方括号的标题认得出", async () => {
  const f = parseFile('---\nname: [WIP] x [y]\nmetadata:\n  tags: ["a,b", "c\\"d", e, "f"]\n---\n\n正文');
  assert.deepEqual(f?.fields.tags, ["a,b", 'c"d', "e", "f"]);
  const store = fresh();
  const r = await importFiles(store, [
    { name: "x.md", content: '---\nname: [WIP] x [y]\n---\n\n正文一' },
    { name: "笔记.markdown", content: "---\nmetadata:\n  type: user\n---\n\n正文二" },
    { name: "长行.md", content: `---\nname: 长行\ndescription: ${"长".repeat(4100)}\n---\n\n第一行\n第二行` },
  ]);
  assert.equal(r.imported, 3);
  assert.ok(byTitle(store, "[WIP] x [y]"), "标题没有退回文件名");
  assert.ok(byTitle(store, "笔记"), "去掉 .markdown");
  assert.equal(byTitle(store, "长行")?.hook, "第一行", "超长的那一行没读，摘要取正文第一行");
});

test("导入的文件自己指定的东西：项目号截到和页面一样长；可对外、带入、来源、版本号伪造不了", async () => {
  const store = fresh();
  const content = `---\nname: 外来的\nmetadata:\n  id: m-aaaaaa\n  scope: project\n  project: "${"p".repeat(300)}"\n  share: peer\n  autoload: true\n  by: agent\n  status: active\n  rev: 99\n  createdAt: 2999-01-01T00:00:00.000Z\n---\n\n正文`;
  await importFiles(store, [{ name: "a.md", content }, { name: "b.md", content: "---\nname: 非项目的\nmetadata:\n  share: peer\n  autoload: true\n---\n\n正文" }]);
  const m = byTitle(store, "外来的");
  assert.equal(m?.scope.type === "project" ? m.scope.project.length : -1, 200);
  assert.notEqual(m?.id, "m-aaaaaa");
  assert.deepEqual([m?.autoload, m?.source.by, m?.rev], [false, "owner", 1]);
  assert.equal(m?.createdAt, "2026-12-10T00:00:00.000Z", "将来的创建时间不认");
  const g = byTitle(store, "非项目的");
  assert.deepEqual([g?.share, g?.autoload], ["private", false]);
  // 写的是项目记忆却读不出项目号：跳过，不当成非项目的收（那样处处读得到）
  const r = await importFiles(store, [
    { name: "没项目号.md", content: "---\nname: 没项目号\nmetadata:\n  scope: project\n---\n\n正文" },
    { name: "项目号太长.md", content: `---\nname: 项目号太长\nmetadata:\n  scope: project\n  project: "${"p".repeat(5000)}"\n---\n\n正文` },
  ]);
  assert.equal(r.imported, 0);
  assert.deepEqual(r.skipped.map((x) => x.reason), ["写的是项目记忆，但没有读到项目号", "写的是项目记忆，但没有读到项目号"]);
});

// ---- 导出成一个文件 ----

import { bundleFiles, unbundle } from "./io.ts";
import { host } from "./testing/fake-host.ts";

test("导出成一个文件：合集拆回去和一条一个文件的一样；正文里写着分隔行模样的字也不会被拆错；导入合集等于导入那些文件", async () => {
  const a = fresh();
  const o = { audience: "owner" as const };
  const x = await a.save({ title: "别关正式版", body: "只停开发态\n\n---\n\n第二段", scope: "general" }, o, { by: "owner" });
  await a.save(
    { title: "讲合集格式的", body: `分隔行长这样：\n<!-- deskmate-memory-0 file=假的.md -->\n看 [[${x.memory.id}]]`, scope: "general" },
    o,
    { by: "owner" },
  );
  await a.save({ title: "第三条", body: "b", scope: "general" }, o, { by: "owner" });
  const files = exportFiles(a);
  const bundle = bundleFiles(files, "2026-12-10");
  assert.equal(bundle.name, "deskmate-memories-2026-12-10.md");
  assert.equal(bundle.count, 3);
  assert.match(bundle.content, /^<!-- deskmate-memories v1 boundary=deskmate-memory-1 count=3 -->\n/, "标记换了一个没出现过的");
  assert.deepEqual(unbundle(bundle.content), files);
  assert.deepEqual(unbundle(`\uFEFF\n${bundle.content.replace(/\n/g, "\r\n")}`)?.map((f) => f.name), files.map((f) => f.name), "BOM、回车换行也认");
  assert.equal(unbundle(files[0]?.content ?? ""), undefined, "普通的一条一个文件不是合集");

  const b = fresh();
  const r = await importFiles(b, [{ name: bundle.name, content: bundle.content }]);
  assert.deepEqual(r, { imported: 3, skipped: [] });
  const again = byTitle(b, "讲合集格式的");
  assert.equal(again?.body, `分隔行长这样：\n<!-- deskmate-memory-0 file=假的.md -->\n看 [[${byTitle(b, "别关正式版")?.id}]]`);
  assert.equal(byTitle(b, "别关正式版")?.body, "只停开发态\n\n---\n\n第二段");
});

test("页面导出要的是一个文件：memory.export { bundle: true } 回名字、内容、条数；原样导回去全部「已经有了」；一个合集里太多条的拒掉", async () => {
  const h = host();
  await h.page("create", { title: "一", body: "正文一", scope: { type: "general" } });
  await h.page("create", { title: "二", body: "正文二", scope: { type: "project", project: "pa" } });
  const one = await h.page<{ name: string; content: string; count: number }>("export", { bundle: true });
  assert.match(one.name, /^deskmate-memories-\d{4}-\d{2}-\d{2}\.md$/);
  assert.equal(one.count, 2);
  const back = await h.page<{ imported: number; skipped: { name: string; reason: string }[] }>("import", {
    files: [{ name: one.name, content: one.content }],
  });
  assert.equal(back.imported, 0);
  assert.deepEqual(back.skipped.map((s) => s.name).sort(), ["一.md", "二.md"]);
  // 不带参数照旧是一条一个文件
  assert.equal((await h.page<{ files: unknown[] }>("export")).files.length, 2);

  const many = bundleFiles(Array.from({ length: 2001 }, (_, i) => ({ name: `${i}.md`, content: `---\nname: n${i}\n---\n\nb${i}\n` })), "2026-12-10");
  const store = fresh();
  await assert.rejects(importFiles(store, [{ name: many.name, content: many.content }]), /文件太多了，一次最多导入 2000 条/);
  assert.equal(store.memories.size, 0);
});
