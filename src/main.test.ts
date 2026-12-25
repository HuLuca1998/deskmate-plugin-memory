import assert from "node:assert/strict";
import { test } from "node:test";
import { exportFiles, importFiles, parseFile } from "./io.ts";
import { commands } from "./main.ts";
import * as owner from "./owner.ts";
import { cachedStore, forgetCache } from "./runtime.ts";
import { MemoryStore } from "./store.ts";

/**
 * 假宿主：ctx.data、ctx.cache 在内存里，记下 ctx.emit 推了什么。
 * 插件接口 3.0 每条命令都可能在新进程里跑：cold() 丢掉模块里的缓存，等于下一条在新进程里。
 */
function host() {
  const data: Record<string, unknown> = {};
  const cache: Record<string, unknown> = {};
  const sent: { topic: string; data: unknown }[] = [];
  const port = (bag: Record<string, unknown>) => ({
    get: async () => structuredClone(bag),
    read: async (k: string) => structuredClone(bag[k] ?? null),
    write: async (k: string, v: unknown) => {
      if (v === null) delete bag[k];
      else bag[k] = structuredClone(v);
    },
  });
  const ctx = (origin: unknown = null) => ({
    data: port(data),
    cache: port(cache),
    origin,
    emit: async (topic: string, d?: unknown) => {
      sent.push({ topic, data: d ?? null });
    },
  });
  const run = (name: string, params: unknown = null, origin: unknown = null) => {
    const fn = commands[name];
    assert.ok(fn, `missing command ${name}`);
    return fn(params, ctx(origin) as never);
  };
  const tool = (name: string, args: unknown, origin: unknown = O1) => run(name, args, origin);
  const page = (op: string, args?: unknown) => run(`memory.${op}`, args ?? null);
  const changes = () => sent.filter((s) => s.topic === "memory.changed").length;
  return { data, cache, sent, run, tool, page, changes };
}

const cold = () => forgetCache();

const O1 = { session: "s1", project: "pa", projectName: "alpha", agent: "codex", audience: "owner" };

type Saved = {
  content: { text: string }[];
  isError?: boolean;
  structuredContent: { id: string; rev: number };
  view: { kind: string; receipt: { id: string; title: string } };
};

test("命令：四个工具、写入带回执视图、agent 来自 origin；撤回走 receipt；开场带入只给主人设了的；改了推 changed", async () => {
  cold();
  const h = host();
  assert.equal(
    await h.run("context", { session: "s1", project: "pa", agent: "codex", audience: "owner" }),
    null,
    "一条没设就不带",
  );
  cold();
  const saved = (await h.tool("memory_save", { title: "用 pnpm", body: "装依赖用 pnpm" })) as Saved;
  assert.equal(saved.view.kind, "receipt");
  assert.equal(saved.view.receipt.title, "写入记忆：用 pnpm");
  const id = saved.structuredContent.id;
  assert.equal((h.data[`m.${id}`] as { source: { agent?: string } }).source.agent, "codex", "来源记下是哪家 agent");
  assert.equal(h.changes(), 1);

  const bad = (await h.tool("memory_save", { title: "", body: "b" })) as Saved;
  assert.equal(bad.isError, true, "参数错回错误结果，不抛");
  assert.equal(h.changes(), 1, "没写成不推");

  cold();
  assert.equal(await h.run("receipt", { action: "undo", receipt: saved.view.receipt.id }), "ok");
  assert.equal((h.data[`m.${id}`] as { status: string }).status, "archived");
  await assert.rejects(h.run("receipt", { action: "undo", receipt: "zzz" }), /撤不回/);
  await assert.rejects(h.run("receipt", { action: "drop", receipt: "zzz" }), /回执不对/);
  cold();
  await h.run("receipt", { action: "redo", receipt: saved.view.receipt.id });
  assert.equal((h.data[`m.${id}`] as { status: string }).status, "active");

  const set = await h.page("patch", { id, autoload: true });
  assert.deepEqual((set as { budget?: { limit: number } }).budget?.limit, 4000);
  cold();
  const got = (await h.run("context", { session: "s9", project: "pa", agent: "agy", audience: "owner" })) as {
    text: string;
    items: { id: string }[];
  };
  assert.deepEqual(got.items.map((i) => i.id), [id]);
  assert.match(got.text, /装依赖用 pnpm/);
  assert.equal(
    await h.run("context", { session: "s9", project: "pb", agent: "agy", audience: "owner" }),
    null,
    "别的项目不带",
  );
  const list = await h.page("list");
  assert.equal((list as { items: unknown[] }).items.length, 1);
  await assert.rejects(h.page("remove", { id }), /先归档/);
});

test("同事来问：只读，写的工具拒掉", async () => {
  cold();
  const h = host();
  const r = (await h.tool("memory_save", { title: "t", body: "b" }, { session: "x", project: "pa", audience: "peer" })) as Saved;
  assert.equal(r.isError, true);
  assert.match(r.content[0]?.text ?? "", /read-only/);
});

test("限流跨进程：同一个对话每条写都落在新进程里，一分钟第 21 次照样拒；别的对话不受影响；计数只在缓存里", async () => {
  cold();
  const h = host();
  for (let i = 0; i < 20; i++) {
    cold();
    const r = (await h.tool("memory_save", { title: `t${i}`, body: "b", scope: "general" })) as Saved;
    assert.notEqual(r.isError, true, `第 ${i + 1} 次`);
  }
  cold();
  const over = (await h.tool("memory_save", { title: "t21", body: "b", scope: "general" })) as Saved;
  assert.equal(over.isError, true);
  assert.match(over.content[0]?.text ?? "", /Too many/);
  cold();
  const other = (await h.tool("memory_save", { title: "s2", body: "b", scope: "general" }, { ...O1, session: "s2" })) as Saved;
  assert.notEqual(other.isError, true);
  assert.equal((h.cache.writes as Record<string, number[]>).s1?.length, 20);
  assert.equal(Object.keys(h.data).filter((k) => k.startsWith("w")).length, 0, "限流不写进数据");
});

test("缓存：数据没变就复用、不重建；别的进程写过（版本号变了）、主人清了数据都会重读重建索引", async () => {
  cold();
  const h = host();
  const { memory } = (await h.page("create", { kind: "project", title: "发布流程", body: "先合 main", scope: { type: "general" } })) as {
    memory: { id: string };
  };
  cold();
  await h.page("list");
  const first = cachedStore();
  assert.ok(first);
  assert.equal(first.indexed, false, "列表用不着索引");
  assert.equal((await h.page("search", { query: "发布" }) as { hits: unknown[] }).hits.length, 1);
  assert.equal(cachedStore(), first, "没变就用同一份");
  assert.equal(first.indexed, true);
  assert.equal(typeof h.data.ver, "string", "写过就有版本号");

  // 另一个进程写了一条、换了版本号；这个进程还热着
  const copy = structuredClone(h.data[`m.${memory.id}`]) as Record<string, unknown>;
  h.data["m.m-zzzzzz"] = { ...copy, id: "m-zzzzzz", title: "发布节奏", body: "每周一次" };
  h.data.ver = "from-another-process";
  const hits = (await h.page("search", { query: "发布" })) as { hits: { id: string }[] };
  assert.notEqual(cachedStore(), first, "版本号变了就重建");
  assert.deepEqual(new Set(hits.hits.map((x) => x.id)), new Set([memory.id, "m-zzzzzz"]), "新写的那条搜得到");

  // 主人清了数据（键全没了，版本号也没了）
  for (const k of Object.keys(h.data)) delete h.data[k];
  assert.deepEqual(((await h.page("search", { query: "发布" })) as { hits: unknown[] }).hits, []);
  assert.equal(((await h.page("list")) as { items: unknown[] }).items.length, 0);
});

test("开场带入冷起不建检索索引", async () => {
  cold();
  const h = host();
  const { memory } = (await h.page("create", { kind: "user", title: "用中文", body: "回复用中文", scope: { type: "general" }, autoload: true })) as {
    memory: { id: string };
  };
  cold();
  const got = (await h.run("context", { session: "s", project: "pa", agent: "codex", audience: "owner" })) as {
    items: { id: string }[];
  };
  assert.deepEqual(got.items.map((i) => i.id), [memory.id]);
  assert.equal(cachedStore()?.indexed, false);
});

test("写盘失败：内存里的缓存作废，下一条按盘上的重建", async () => {
  cold();
  const h = host();
  await h.page("create", { title: "a", body: "b", scope: { type: "general" } });
  const before = Object.keys(h.data).filter((k) => k.startsWith("m.")).length;
  // 换一个写会失败的 ctx 跑一次新建
  const fn = commands["memory.create"];
  assert.ok(fn);
  const ctx = {
    data: {
      get: async () => structuredClone(h.data),
      read: async (k: string) => structuredClone(h.data[k] ?? null),
      write: async (k: string) => {
        if (k.startsWith("m.")) throw new Error("quota");
      },
    },
    cache: { read: async () => null, write: async () => {} },
    origin: null,
    emit: async () => {},
  };
  await assert.rejects(fn({ title: "c", body: "d", scope: { type: "general" } }, ctx as never), /quota/);
  assert.equal(cachedStore(), undefined);
  const list = (await h.page("list")) as { items: unknown[] };
  assert.equal(list.items.length, before, "没写成的那条不在");
});

test("主人：挪范围 share 不跟着变、回退历史版本、标签改名合并、只删已归档的", async () => {
  const store = new MemoryStore({ write: async () => {} });
  const { memory } = await store.save(
    { title: "用 pnpm", body: "b1", tags: ["build"] },
    { audience: "owner", project: "pa" },
    { by: "agent" },
  );
  await owner.patch(store, { id: memory.id, scope: { type: "general" }, body: "b2" });
  const moved = store.memories.get(memory.id);
  assert.equal(moved?.scope.type, "general");
  assert.equal(moved?.share, "peer");
  await owner.revert(store, { id: memory.id, rev: 1 });
  assert.equal(store.memories.get(memory.id)?.body, "b1");
  await owner.renameTag(store, { from: "build", to: "#Tooling" });
  assert.deepEqual(store.memories.get(memory.id)?.tags, ["tooling"]);
  await assert.rejects(owner.remove(store, { id: memory.id }), /先归档/);
  await owner.setStatus(store, { id: memory.id, status: "archived" });
  await owner.remove(store, { id: memory.id });
  assert.equal(store.memories.size, 0);
});

test("导出导入：frontmatter 跟 Claude Code 的写法兼容，批内关联换成新 id，坏的跳过", async () => {
  const a = new MemoryStore({ write: async () => {} });
  const o = { audience: "owner" as const };
  const x = await a.save({ kind: "feedback", title: "别关正式版", hook: "开发时用", body: "只停开发态", tags: ["dev"], scope: "general" }, o, { by: "owner" });
  await a.save({ title: "发布", body: "看 [[" + x.memory.id + "]]", scope: "general" }, o, { by: "owner" });
  const files = exportFiles(a);
  assert.equal(files.length, 2);
  const f = parseFile(files[0]?.content ?? "");
  assert.equal(f?.fields.name, "别关正式版");
  assert.equal(f?.fields.type, "feedback");
  assert.deepEqual(f?.fields.tags, ["dev"]);
  const claude = "---\nname: user-facing-chinese\ndescription: 回复用中文\nmetadata:\n  type: feedback\n---\n\n回复、汇报都用中文\n";
  const b = new MemoryStore({ write: async () => {} });
  const r = await importFiles(b, [...files, { name: "c.md", content: claude }, { name: "bad.md", content: "no front" }]);
  assert.equal(r.imported, 3);
  assert.deepEqual(r.skipped.map((s) => s.name), ["bad.md"]);
  const release = [...b.memories.values()].find((m) => m.title === "发布");
  const target = [...b.memories.values()].find((m) => m.title === "别关正式版");
  assert.deepEqual(release?.links, [{ to: target?.id, rel: "related" }]);
  assert.equal(release?.body, `看 [[${target?.id}]]`, "正文里的旧 id 换成新的");
  assert.equal([...b.memories.values()].find((m) => m.title === "user-facing-chinese")?.hook, "回复用中文");
});

test("主人搜：别的项目的、已归档的也搜得到，只回 id 和得分", async () => {
  cold();
  const h = host();
  const a = (await h.page("create", { kind: "project", title: "发布流程", body: "先合 main", scope: { type: "project", project: "pa", name: "alpha" } })) as { memory: { id: string } };
  const b = (await h.page("create", { kind: "project", title: "发布节奏", body: "每周一次", scope: { type: "project", project: "pb" } })) as { memory: { id: string } };
  await h.page("create", { kind: "user", title: "无关", body: "别的", scope: { type: "general" } });
  await h.page("setStatus", { id: b.memory.id, status: "archived" });
  cold();
  const r = (await h.page("search", { query: "发布" })) as { hits: { id: string; score: number }[] };
  assert.deepEqual(new Set(r.hits.map((x) => x.id)), new Set([a.memory.id, b.memory.id]));
  assert.ok(r.hits.every((x) => x.score > 0));
  assert.deepEqual(((await h.page("search", { query: "  " })) as { hits: unknown[] }).hits, []);
});

test("页面命令：每个方法直接返回结果或抛错，成功写入才推 changed；不再推 memory.ready", async () => {
  cold();
  const h = host();
  const payload = { title: "用 pnpm", body: "初版", tags: ["build"] };
  const { memory: { id, rev } } = await h.page("create", payload) as { memory: { id: string; rev: number } };
  assert.equal(h.changes(), 1);

  const cases = [
    ["list", { surplus: true }, /列表不接受参数/],
    ["detail", { id: "m-000000" }, /没有这条记忆/],
    ["create", { ...payload, scope: { type: "unknown" } }, /范围不对/],
    ["patch", { id, title: "" }, /标题不能为空/],
    ["setStatus", { id: "m-000000", status: "archived" }, /没有这条记忆/],
    ["remove", { id }, /先归档/],
    ["revert", { id, rev: -1 }, /没有这一版/],
    ["renameTag", { from: "build", to: "" }, /标签不能为空/],
    ["search", { query: 7 }, /搜索词不对/],
    ["export", { surplus: true }, /导出的参数不对/],
    ["export", { bundle: "yes" }, /导出的参数不对/],
    ["import", { files: null }, /文件不对/],
  ] as const;
  for (const [op, args, error] of cases) {
    await assert.rejects(h.page(op, args), error, op);
  }
  assert.equal(h.changes(), 1);

  assert.equal((await h.page("list") as { items: unknown[] }).items.length, 1);
  assert.equal((await h.page("detail", { id }) as { memory: { body: string } }).memory.body, "初版");
  cold();
  assert.equal((await h.page("patch", { id, body: "新版" }) as { memory: { body: string } }).memory.body, "新版");
  cold();
  assert.equal((await h.page("revert", { id, rev }) as { memory: { body: string } }).memory.body, "初版", "历史版本跨进程还在");
  assert.deepEqual(await h.page("renameTag", { from: "build", to: "tooling" }), { changed: 1 });
  assert.equal((await h.page("search", { query: "pnpm" }) as { hits: { id: string }[] }).hits[0]?.id, id);
  const { files } = await h.page("export") as { files: { name: string; content: string }[] };
  assert.equal(files.length, 1);
  assert.match(files[0]?.content ?? "", /初版/);
  // 原样导回原来的库：已经有了，不多出一份，也不推 changed
  const again = (await h.page("import", { files })) as { imported: number; skipped: { reason: string }[] };
  assert.equal(again.imported, 0);
  assert.match(again.skipped[0]?.reason ?? "", /已经有了/);
  const other = files.map((f) => ({ ...f, content: f.content.replaceAll("初版", "另一份") }));
  assert.deepEqual(await h.page("import", { files: other }), { imported: 1, skipped: [] });
  assert.equal((await h.page("setStatus", { id, status: "archived" }) as { memory: { status: string } }).memory.status, "archived");
  assert.deepEqual(await h.page("remove", { id }), { removed: id });
  assert.equal(h.changes(), 7);
  assert.ok(h.sent.every((s) => s.topic === "memory.changed"), "只推 memory.changed");
});
