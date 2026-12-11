import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { exportFiles, importFiles, parseFile } from "./io.ts";
import { activate } from "./main.ts";
import * as owner from "./owner.ts";
import { MemoryStore } from "./store.ts";
import type { ToolSpec } from "./tools.ts";

/** 假宿主：data 在内存里，broadcast 回给订了这个主题的 */
function host() {
  const data: Record<string, unknown> = {};
  const subs = new Map<string, ((d: unknown) => void)[]>();
  const sent: { topic: string; data: unknown }[] = [];
  let tools: ToolSpec[] = [];
  let receipt: ((r: { action: "undo" | "redo"; receipt: string }) => unknown) | undefined;
  let context: ((r: Record<string, unknown>) => unknown) | undefined;
  const ctx = {
    broadcast: async (topic: string, d: unknown) => {
      sent.push({ topic, data: d });
    },
    onMessage: (topic: string, fn: (d: unknown) => void) => {
      subs.set(topic, [...(subs.get(topic) ?? []), fn]);
      return () => {};
    },
    data: {
      get: async () => structuredClone(data),
      write: async (k: string, v: unknown) => {
        if (v === null) delete data[k];
        else data[k] = structuredClone(v);
      },
    },
    tools: {
      register: async (t: ToolSpec[]) => {
        tools = t;
      },
    },
    receipts: {
      handle: (fn: typeof receipt) => {
        receipt = fn;
        return () => {};
      },
    },
    context: {
      provide: (fn: typeof context) => {
        context = fn;
        return () => {};
      },
    },
  };
  const tool = (name: string) => tools.find((t) => t.name === name);
  const page = async (op: string, args?: unknown) => {
    const id = `q${sent.length}`;
    for (const fn of subs.get("memory.req") ?? []) fn({ id, op, args });
    for (let i = 0; i < 20; i++) {
      await tick();
      const res = sent.find((s) => s.topic === "memory.res" && (s.data as { id: string }).id === id);
      if (res) return res.data as { ok: boolean; data?: unknown; error?: string };
    }
    throw new Error("no reply");
  };
  const emit = (topic: string, d: unknown) => {
    for (const fn of subs.get(topic) ?? []) fn(d);
  };
  return { ctx, data, sent, tool, page, emit, receipt: () => receipt, context: () => context };
}

const origin = { origin: { session: "s1", project: "pa", projectName: "alpha", audience: "owner" } };

test("后台：四个工具、写入带回执视图；撤回经 receipts；开场带入只给主人设了的；页面请求有回音、改了推 changed", async () => {
  const h = host();
  await activate(h.ctx as never);
  const ctxFn = h.context();
  assert.equal(
    ctxFn?.({ session: "s1", project: "pa", agent: "codex", audience: "owner" }),
    undefined,
    "一条没设就不带",
  );
  const saved = (await h.tool("memory_save")?.run({ title: "用 pnpm", body: "装依赖用 pnpm" }, origin)) as {
    content: { text: string }[];
    structuredContent: { id: string };
    view: { kind: string; receipt: { id: string; title: string } };
  };
  assert.equal(saved.view.kind, "receipt");
  assert.equal(saved.view.receipt.title, "写入记忆：用 pnpm");
  const id = saved.structuredContent.id;
  assert.equal((h.data[`m.${id}`] as { source: { agent?: string } }).source.agent, "codex", "开场时记下了是哪家 agent");
  assert.ok(h.sent.some((s) => s.topic === "memory.changed"));

  const bad = (await h.tool("memory_save")?.run({ title: "", body: "b" }, origin)) as { isError?: boolean };
  assert.equal(bad.isError, true, "参数错回错误结果，不抛");

  await h.receipt()?.({ action: "undo", receipt: saved.view.receipt.id });
  assert.equal((h.data[`m.${id}`] as { status: string }).status, "archived");
  await assert.rejects(Promise.resolve(h.receipt()?.({ action: "undo", receipt: "zzz" })), /撤不回/);
  await h.receipt()?.({ action: "redo", receipt: saved.view.receipt.id });

  const set = await h.page("patch", { id, autoload: true });
  assert.equal(set.ok, true);
  assert.deepEqual((set.data as { budget?: { limit: number } }).budget?.limit, 4000);
  const got = ctxFn?.({ session: "s9", project: "pa", agent: "agy", audience: "owner" }) as { items: { id: string }[] };
  assert.deepEqual(got.items.map((i) => i.id), [id]);
  assert.equal(
    ctxFn?.({ session: "s9", project: "pb", agent: "agy", audience: "owner" }),
    undefined,
    "别的项目不带",
  );
  const list = await h.page("list");
  assert.equal((list.data as { items: unknown[] }).items.length, 1);
  assert.equal((await h.page("nope")).ok, false);
  assert.match((await h.page("remove", { id })).error ?? "", /先归档/);
});

test("同事来问：只读，写的工具拒掉", async () => {
  const h = host();
  await activate(h.ctx as never);
  const r = (await h.tool("memory_save")?.run(
    { title: "t", body: "b" },
    { origin: { session: "x", project: "pa", audience: "peer" } },
  )) as { isError?: boolean; content: { text: string }[] };
  assert.equal(r.isError, true);
  assert.match(r.content[0]?.text ?? "", /read-only/);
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

test("页面重发同一个请求：新建只做一次，两次都有回音；启动好了推 memory.ready", async () => {
  const h = host();
  await activate(h.ctx as never);
  assert.ok(h.sent.some((s) => s.topic === "memory.ready"));
  const req = { id: "dup1", op: "create", args: { kind: "user", title: "t", body: "b", scope: { type: "general" } } };
  h.emit("memory.req", req);
  h.emit("memory.req", req); // 还在办：不理
  for (let k = 0; k < 10; k++) await tick();
  h.emit("memory.req", req); // 办完了：原样再回
  for (let k = 0; k < 10; k++) await tick();
  const res = h.sent.filter((s) => s.topic === "memory.res" && (s.data as { id: string }).id === "dup1");
  assert.equal(res.length, 2);
  assert.ok(res.every((r) => (r.data as { ok: boolean }).ok));
  const list = await h.page("list");
  assert.equal((list.data as { items: unknown[] }).items.length, 1, "只建了一条");
});

test("主人搜：别的项目的、已归档的也搜得到，只回 id 和得分", async () => {
  const h = host();
  await activate(h.ctx as never);
  const a = (await h.page("create", { kind: "project", title: "发布流程", body: "先合 main", scope: { type: "project", project: "pa", name: "alpha" } })).data as { memory: { id: string } };
  const b = (await h.page("create", { kind: "project", title: "发布节奏", body: "每周一次", scope: { type: "project", project: "pb" } })).data as { memory: { id: string } };
  await h.page("create", { kind: "user", title: "无关", body: "别的", scope: { type: "general" } });
  await h.page("setStatus", { id: b.memory.id, status: "archived" });
  const r = (await h.page("search", { query: "发布" })).data as { hits: { id: string; score: number }[] };
  assert.deepEqual(new Set(r.hits.map((x) => x.id)), new Set([a.memory.id, b.memory.id]));
  assert.ok(r.hits.every((x) => x.score > 0));
  assert.deepEqual(((await h.page("search", { query: "  " })).data as { hits: unknown[] }).hits, []);
});
