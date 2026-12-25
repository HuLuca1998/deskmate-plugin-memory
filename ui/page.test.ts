import assert from "node:assert/strict";
import test from "node:test";
import { createActions } from "./actions.ts";
import { detailEffect, importRefusal, mergeChangedIds } from "./logic.ts";
import { readBundle, readChanged, readDetail, readHits, readImport, readLimits, readList, readPatch } from "./read.ts";
import { MemoryClient } from "./rpc.ts";
import { createInitialState } from "./state.ts";
import { DEFAULT_LIMITS } from "./types.ts";

/** 不碰 DOM 的页面：真的 actions + 真的 MemoryClient，后台换成一个函数 */
function page(call: (method: string, args: unknown) => unknown) {
  const state = createInitialState();
  const toasts: string[] = [];
  let renders = 0;
  const ctx = {
    call: (async (method: string, args?: unknown) => call(method, args ?? null)) as never,
    onMessage: () => () => {},
  };
  const client = new MemoryClient(ctx);
  const actions = createActions({
    state,
    getClient: () => client,
    renderList: () => void renders++,
    renderDetail: () => void renders++,
    renderModal: () => void renders++,
    toast: (msg) => void toasts.push(msg),
  });
  return { state, actions, toasts, renders: () => renders };
}

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: "user",
  title: `标题 ${id}`,
  hook: "",
  tags: [],
  scope: "general",
  updatedAt: "2026-12-01T00:00:00.000Z",
  status: "active",
  autoload: false,
  share: "private",
  by: "owner",
  useCount: 0,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...over,
});
const record = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: "user",
  title: `标题 ${id}`,
  hook: "",
  body: "正文",
  scope: { type: "general" },
  tags: [],
  links: [],
  autoload: false,
  share: "private",
  source: { by: "owner" },
  status: "active",
  rev: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  useCount: 0,
  ...over,
});
const listOf = (...items: unknown[]) => ({ items, projects: [], tags: {}, limits: DEFAULT_LIMITS });

test("导入前当场拦：选的文件太多、单个文件大得离谱，说得出原因；正常的放行", () => {
  const f = (name: string, size = 1000) => ({ name, size });
  assert.equal(importRefusal([f("a.md"), f("合集.md", 5 * 1024 * 1024)]), null);
  assert.equal(importRefusal(Array.from({ length: 2000 }, (_, i) => f(`${i}.md`))), null);
  assert.equal(
    importRefusal(Array.from({ length: 2001 }, (_, i) => f(`${i}.md`))),
    "一次最多导入 2000 个文件，这次选了 2001 个，请分几次导",
  );
  assert.equal(importRefusal([f("a.md"), f("录像.md", 33 * 1024 * 1024)]), "「录像.md」太大了（超过 32 MB），不像是记忆文件");
});

test("后台回来的列表逐项查：认不出的条目丢掉，别的字段补成能画的；整份不成形才报错", () => {
  assert.throws(() => readList(null), /后台回的记忆列表不成形/);
  assert.throws(() => readList({ items: "x" }), /不成形/);
  const got = readList({
    items: [
      item("m-good01", { scope: "project", project: "pa", projectName: "alpha", tags: ["a", 1, ""] }),
      { id: "bad" },
      null,
      { id: "m-odd001", kind: '"><img>', scope: "project", by: "someone", useCount: -3, tags: "x" },
    ],
    projects: [{ id: "pa", name: "alpha", count: 2 }, { name: "没有 id" }, null, { id: "pb", count: "很多" }],
    tags: { a: 2, b: "x" },
    limits: { title: "40", body: -1, tags: 12 },
  });
  assert.deepEqual(got.items.map((i) => i.id), ["m-good01", "m-odd001"]);
  assert.deepEqual(got.items[0]?.tags, ["a"]);
  const odd = got.items[1];
  assert.deepEqual(
    [odd?.kind, odd?.scope, odd?.project, odd?.by, odd?.useCount, odd?.title, odd?.status, odd?.share],
    ["reference", "general", undefined, "agent", 0, "", "active", "private"],
    "种类不认当参考；写着项目却没有项目号的按非项目画",
  );
  assert.deepEqual(got.projects, [{ id: "pa", name: "alpha", count: 2 }, { id: "pb", count: 0 }]);
  assert.deepEqual(got.tags, { a: 2, b: 0 });
  assert.deepEqual(readLimits({ title: "40", body: -1, tags: 12 }), { ...DEFAULT_LIMITS, tags: 12 });
  assert.deepEqual(readLimits(undefined), DEFAULT_LIMITS);
});

test("后台回来的详情、保存结果、搜索、导入、导出逐项查", () => {
  assert.throws(() => readDetail({ memory: { id: "m-aaaaaa", body: "b" } }), /后台回的记忆详情不成形/);
  const d = readDetail({
    memory: record("m-aaaaaa", { links: [{ to: "m-bbbbbb", rel: "x" }, { to: 7 }], archivedReason: "不该有", rev: "3" }),
    links: [{ to: "m-bbbbbb", rel: "supersedes", title: "旧的" }, { to: "nope" }, null],
    backlinks: [{ id: "m-cccccc" }, { id: 1 }],
    versions: [{ rev: 1, at: "2026-12-01T00:00:00.000Z", by: "agent", title: "t" }, { rev: "2" }, { rev: 3, by: "robot" }],
  });
  assert.deepEqual(d.memory.links, [{ to: "m-bbbbbb", rel: "related" }]);
  assert.equal(d.memory.archivedReason, undefined, "没归档就没有归档原因");
  assert.equal(d.memory.rev, 1);
  assert.deepEqual(d.links, [{ to: "m-bbbbbb", rel: "supersedes", title: "旧的" }]);
  assert.deepEqual(d.backlinks, [{ id: "m-cccccc", title: "m-cccccc" }]);
  assert.deepEqual(d.versions, [
    { rev: 1, at: "2026-12-01T00:00:00.000Z", by: "agent", title: "t" },
    { rev: 3, at: "", title: "" },
  ]);

  assert.throws(() => readPatch({}), /后台回的保存结果不成形/);
  const p = readPatch({
    memory: record("m-aaaaaa"),
    budget: { used: 10, limit: 4000, dropped: [{ id: "m-bbbbbb", title: "放不下的" }, "x"] },
    superseded: [{ id: "m-cccccc", title: "旧的" }, { id: "bad" }],
    conflict: true,
    unchanged: "yes",
  });
  assert.deepEqual(p.budget, { used: 10, limit: 4000, dropped: [{ id: "m-bbbbbb", title: "放不下的" }] });
  assert.deepEqual(p.superseded, [{ id: "m-cccccc", title: "旧的" }]);
  assert.deepEqual([p.conflict, p.unchanged], [true, undefined]);
  assert.equal(readPatch({ memory: record("m-aaaaaa"), budget: { used: "x" } }).budget, undefined);

  assert.deepEqual(readHits({ hits: [{ id: "m-aaaaaa", score: 1.5 }, { id: "m-bbbbbb" }, { id: "x", score: 1 }, null] }), [
    { id: "m-aaaaaa", score: 1.5 },
  ]);
  assert.deepEqual(readHits({ hits: "x" }), []);
  assert.deepEqual(readImport({ imported: 2, skipped: [{ name: "a.md", reason: "坏的" }, 3], notes: ["一句", 4, ""] }), {
    imported: 2,
    skipped: [{ name: "a.md", reason: "坏的" }],
    notes: ["一句"],
  });
  assert.deepEqual(readImport({ imported: "x", skipped: null }), { imported: 0, skipped: [] });
  assert.throws(() => readBundle({ name: "a.md", content: 1 }), /后台回的导出文件不成形/);
  assert.deepEqual(readBundle({ content: "x", count: 3 }), { name: "deskmate-memories.md", content: "x", count: 3 });
});

test("列表读坏了：页面显示成读取失败，不是停在骨架上；读好的照常进状态", async () => {
  const bad = page(() => ({ items: "不是数组" }));
  await bad.actions.loadList(true);
  assert.equal(bad.state.listError, "后台回的记忆列表不成形");
  assert.equal(bad.state.listLoading, false);
  const ok = page((m) => (m === "memory.list" ? listOf(item("m-aaaaaa"), { id: "坏的" }) : { memory: record("m-aaaaaa") }));
  await ok.actions.loadList(false);
  assert.deepEqual(ok.state.items.map((i) => i.id), ["m-aaaaaa"]);
  assert.equal(ok.state.listError, null);
});

test("列表两次叠着读：先发的后回来，不盖掉后发的那次", async () => {
  let release: (v: unknown) => void = () => {};
  const slow = new Promise((resolve) => {
    release = resolve;
  });
  let n = 0;
  const p = page((m) => {
    if (m !== "memory.list") return {};
    return ++n === 1 ? slow : listOf(item("m-new001"), item("m-new002"));
  });
  const first = p.actions.loadList(false);
  await p.actions.loadList(false);
  release(listOf(item("m-old001")));
  await first;
  assert.deepEqual(p.state.items.map((i) => i.id), ["m-new001", "m-new002"]);
});

test("搜索没搜成：不接着用上一个词的命中，退回本地匹配并提示", async () => {
  let fail = false;
  const p = page((m) => {
    if (m !== "memory.search") return {};
    if (fail) throw new Error("搜索超时");
    return { hits: [{ id: "m-aaaaaa", score: 2 }] };
  });
  await p.actions.runSearch("部署");
  assert.deepEqual(p.state.searchHits, [{ id: "m-aaaaaa", score: 2 }]);
  fail = true;
  await p.actions.runSearch("部署流程");
  assert.equal(p.state.searchHits, null);
  assert.deepEqual(p.toasts, ["搜索超时"]);
});

test("memory.changed：认得出是不是自己发起的写入；改了哪几条读不出来就当说不准", () => {
  assert.deepEqual(readChanged({ ids: ["m-aaaaaa", "x", 7], client: "me" }, "me"), { ids: ["m-aaaaaa"], own: true });
  assert.deepEqual(readChanged({ ids: ["m-aaaaaa"], client: "别的窗口" }, "me"), { ids: ["m-aaaaaa"], own: false });
  assert.deepEqual(readChanged({ ids: ["m-aaaaaa"] }, "me"), { ids: ["m-aaaaaa"], own: false }, "agent 写的没有记号");
  for (const odd of [{}, null, "x", { ids: [] }, { ids: "m-aaaaaa" }, { client: 7 }])
    assert.deepEqual(readChanged(odd, "me"), { ids: null, own: false });
});

test("页面的写入都带上自己的记号；收到 memory.changed 时把读好的事件交出去", async () => {
  const calls: { method: string; args: unknown }[] = [];
  let push: (data: unknown) => void = () => {};
  const client = new MemoryClient(
    {
      call: (async (method: string, args?: unknown) => {
        calls.push({ method, args });
        return { memory: record("m-aaaaaa"), changed: 1, imported: 0, skipped: [], items: [], hits: [] };
      }) as never,
      onMessage: (_topic, fn) => {
        push = fn;
        return () => {};
      },
    },
    "tok-1",
  );
  await client.create({ kind: "user", title: "t", body: "b", scope: { type: "general" } });
  await client.patch({ id: "m-aaaaaa", body: "b2" });
  await client.setStatus("m-aaaaaa", "archived");
  await client.revert("m-aaaaaa", 1);
  await client.renameTag("a", "b");
  await client.importFiles([]);
  await client.remove("m-aaaaaa");
  assert.deepEqual(calls.map((c) => (c.args as { client?: string }).client), Array(7).fill("tok-1"));
  await client.list();
  await client.search("x");
  assert.deepEqual(calls.slice(7).map((c) => c.args), [undefined, { query: "x" }], "只读的不带");
  const seen: unknown[] = [];
  client.onChanged((e) => seen.push(e));
  push({ ids: ["m-aaaaaa"], client: "tok-1" });
  push({ ids: ["m-bbbbbb"] });
  assert.deepEqual(seen, [
    { ids: ["m-aaaaaa"], own: true },
    { ids: ["m-bbbbbb"], own: false },
  ]);
  assert.notEqual(new MemoryClient({ call: (async () => ({})) as never, onMessage: () => () => {} }).token, "", "不给就自己生成一个");
});

test("别处改了记忆：改的不是眼前这条就不动详情；是这条、没在改就换成最新的；有没保存的修改只出横幅", () => {
  const view = { selectedId: "m-aaaaaa", editing: true, dirty: false };
  assert.equal(detailEffect(["m-bbbbbb"], view), "none", "agent 写了别的一条");
  assert.equal(detailEffect(["m-bbbbbb", "m-aaaaaa"], view), "reload");
  assert.equal(detailEffect(null, view), "reload", "说不准改了谁：当成可能改了它");
  assert.equal(detailEffect(["m-aaaaaa"], { ...view, dirty: true }), "stale");
  assert.equal(detailEffect(["m-bbbbbb"], { ...view, dirty: true }), "none");
  assert.equal(detailEffect(["m-aaaaaa"], { ...view, editing: false }), "none", "在新建，没有眼前这条");
  assert.equal(detailEffect(null, { selectedId: null, editing: false, dirty: false }), "none");
  // 80 毫秒里攒着的几次合成一次
  assert.deepEqual(mergeChangedIds(undefined, { ids: ["m-aaaaaa"] }), { ids: ["m-aaaaaa"] });
  assert.deepEqual(mergeChangedIds({ ids: ["m-aaaaaa"] }, { ids: ["m-bbbbbb", "m-aaaaaa"] }), { ids: ["m-aaaaaa", "m-bbbbbb"] });
  assert.deepEqual(mergeChangedIds({ ids: ["m-aaaaaa"] }, { ids: null }), { ids: null });
  assert.deepEqual(mergeChangedIds({ ids: null }, { ids: ["m-aaaaaa"] }), { ids: null });
});
