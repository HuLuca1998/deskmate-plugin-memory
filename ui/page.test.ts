import assert from "node:assert/strict";
import test from "node:test";
import { createActions } from "./actions.ts";
import { detailEffect, importRefusal, mergeChangedIds } from "./logic.ts";
import { readBundle, readChanged, readDetail, readHits, readImport, readLimits, readList, readPatch } from "./read.ts";
import { MemoryClient } from "./rpc.ts";
import { createInitialState, createNewDraft, draftChanges, draftFromRecord, hasUnsavedWork } from "./state.ts";
import { addTags, archivedReasonLabel, defaultFilter, isComposingKey, listNavIndex, scopeOptions, trapIndex } from "./logic.ts";
import { renderDetailPane, renderDiscardModal, renderImportResultModal, renderRenameTagModal } from "./render-detail.ts";
import { renderListItems } from "./render-list.ts";
import { readRecord } from "./read.ts";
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
const listOf = (...items: unknown[]) => ({ items, projects: [], tags: {}, limits: DEFAULT_LIMITS, hostProjects: [] });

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

// ---- 草稿：没保存的修改不悄悄丢、只提交改过的、别处改过时让主人选 ----

/** 一个记着调用的假后台：一条记忆 m-aaaaaa，关联着 m-bbbbbb */
function editing(patchReply?: (args: Record<string, unknown>) => unknown) {
  const calls: { method: string; args: Record<string, unknown> }[] = [];
  const mem = record("m-aaaaaa", { title: "原标题", body: "原正文", tags: ["a"], links: [{ to: "m-bbbbbb", rel: "related" }], rev: 3 });
  const p = page((method, args) => {
    calls.push({ method, args: (args ?? {}) as Record<string, unknown> });
    if (method === "memory.list") return listOf(item("m-aaaaaa"), item("m-bbbbbb"), item("m-cccccc"));
    if (method === "memory.detail") {
      const id = (args as { id: string }).id;
      return {
        memory: id === "m-aaaaaa" ? mem : record(id),
        links: id === "m-aaaaaa" ? [{ to: "m-bbbbbb", rel: "related", title: "另一条" }] : [],
        backlinks: [],
        versions: [],
      };
    }
    if (method === "memory.patch") return patchReply?.(args as Record<string, unknown>) ?? { memory: { ...mem, rev: 4 } };
    if (method === "memory.setStatus") return { memory: { ...mem, status: "archived", archivedReason: "archived by owner", rev: 4 } };
    return { memory: mem };
  });
  const sent = (method: string) => calls.filter((c) => c.method === `memory.${method}`).map((c) => c.args);
  return { ...p, calls, sent };
}

test("草稿里有没有没保存的东西：编辑看改没改；新建要真写了字才算（跟着筛选带进来的标签不算）", () => {
  const m = readRecord(record("m-aaaaaa"))!;
  const clean = draftFromRecord(m, []);
  assert.equal(hasUnsavedWork(null), false);
  assert.equal(hasUnsavedWork(clean), false);
  assert.equal(hasUnsavedWork({ ...clean, dirty: true }), true);
  const fresh = createNewDraft({ ...defaultFilter(), tags: ["dev"] }, []);
  assert.equal(fresh.dirty, true, "新建的草稿一打开保存键就亮着");
  assert.equal(hasUnsavedWork(fresh), false, "但什么都没写，换走不用问");
  assert.equal(hasUnsavedWork({ ...fresh, body: "写了一句" }), true);
  assert.equal(hasUnsavedWork({ ...fresh, title: "  " }), false);
  assert.equal(hasUnsavedWork({ ...fresh, links: [{ to: "m-bbbbbb", rel: "related" }] }), true);
});

test("编辑时只提交改过的那几项：没动的字段、首尾空白的差别不提交；带入、可对外从不跟着草稿提交", () => {
  const m = readRecord(record("m-aaaaaa", { title: "标题", hook: "摘要", body: "第一行\n第二行", tags: ["a", "b"], links: [{ to: "m-bbbbbb", rel: "related" }], scope: { type: "project", project: "pa", name: "alpha" } }))!;
  const d = draftFromRecord(m, [{ to: "m-bbbbbb", rel: "related", title: "另一条" }]);
  assert.deepEqual(draftChanges(d, m, d.scope), {});
  assert.deepEqual(draftChanges({ ...d, title: " 标题 ", body: "第一行\r\n第二行\n", autoload: true, share: "peer" }, m, d.scope), {});
  assert.deepEqual(draftChanges({ ...d, title: "新标题" }, m, d.scope), { title: "新标题" });
  assert.deepEqual(draftChanges({ ...d, hook: "" }, m, d.scope), { hook: "" });
  assert.deepEqual(draftChanges({ ...d, tags: ["b", "a"] }, m, d.scope), { tags: ["b", "a"] });
  assert.deepEqual(draftChanges({ ...d, kind: "feedback", links: [] }, m, d.scope), { kind: "feedback", links: [] });
  assert.deepEqual(
    draftChanges({ ...d, links: [{ to: "m-bbbbbb", rel: "supersedes", title: "另一条" }] }, m, d.scope),
    { links: [{ to: "m-bbbbbb", rel: "supersedes" }] },
  );
  assert.deepEqual(draftChanges(d, m, { type: "general" }), { scope: { type: "general" } });
  assert.deepEqual(draftChanges(d, m, { type: "project", project: "pa", name: "alpha" }), {});
});

test("标签输入：超长的、满了以后的说出为什么没加上；重复的、空的不出声", () => {
  assert.deepEqual(addTags("Build, #dev，build", ["x"], 8, 24), { tags: ["x", "build", "dev"], rejected: [] });
  assert.deepEqual(addTags("y".repeat(25), [], 8, 24), { tags: [], rejected: [`标签「${"y".repeat(25)}」超过 24 个字，没加上`] });
  assert.deepEqual(addTags("c d", ["a", "b"], 3, 24), { tags: ["a", "b", "c"], rejected: ["标签最多 3 个，「d」没加上"] });
  assert.deepEqual(addTags("  ,, ", ["a"], 8, 24), { tags: ["a"], rejected: [] });
});

test("没保存的修改不悄悄丢：会换掉草稿的动作先问，点了「放弃修改」才接着做；没东西可丢的直接做", async () => {
  const p = editing();
  await p.actions.selectMemory("m-aaaaaa");
  let ran = 0;
  p.actions.guardDraft(() => void ran++);
  assert.equal(ran, 1, "没改过：直接做");
  p.state.draft!.body = "写到一半的正文";
  p.state.draft!.dirty = true;
  p.actions.guardDraft(() => void p.actions.selectMemory("m-cccccc"));
  assert.deepEqual(p.state.modal, { kind: "discard", title: "原标题" });
  assert.equal(p.state.selectedId, "m-aaaaaa", "还没换");
  assert.equal(p.state.draft?.body, "写到一半的正文");
  // 主人点了「继续编辑」（弹窗关掉）：什么都不做
  p.state.modal = null;
  p.actions.confirmDiscard();
  assert.equal(p.state.selectedId, "m-aaaaaa");
  // 再来一次，这回点「放弃修改」
  p.actions.guardDraft(() => void p.actions.selectMemory("m-cccccc"));
  p.actions.confirmDiscard();
  assert.equal(p.state.modal, null);
  assert.equal(p.state.selectedId, "m-cccccc");
});

test("保存只带改过的字段和读到的版本号；别处改过时后台不写，草稿原样留着等主人选；「仍然保存我的」不带版本号再存", async () => {
  let reply: (args: Record<string, unknown>) => unknown = (a) => ({ memory: record("m-aaaaaa", { rev: 5 }), conflict: a.rev !== undefined });
  const p = editing((a) => reply(a));
  await p.actions.selectMemory("m-aaaaaa");
  p.state.draft!.title = "我改的标题";
  p.state.draft!.dirty = true;
  await p.actions.saveDraft();
  assert.deepEqual(p.sent("patch"), [{ id: "m-aaaaaa", title: "我改的标题", rev: 3, client: p.sent("patch")[0]?.client }]);
  assert.equal(p.state.conflict, true);
  assert.equal(p.state.draft?.title, "我改的标题", "草稿还在");
  assert.equal(p.state.draft?.dirty, true);
  assert.equal(p.state.saving, false);
  assert.equal(p.sent("detail").length, 1, "没有重读把草稿换掉");
  await p.actions.saveDraft(true);
  const forced = p.sent("patch")[1];
  assert.deepEqual([forced?.title, forced?.rev, "body" in (forced ?? {}), "autoload" in (forced ?? {})], ["我改的标题", undefined, false, false]);
  assert.equal(p.state.conflict, false, "存上了，横幅收掉");
  assert.deepEqual(p.toasts, ["已保存修改"]);
  // 顺带归档了谁，提示里说
  reply = () => ({ memory: record("m-aaaaaa", { rev: 6 }), superseded: [{ id: "m-bbbbbb", title: "旧的那条" }] });
  p.state.draft!.links = [{ to: "m-bbbbbb", rel: "supersedes" }];
  p.state.draft!.dirty = true;
  await p.actions.saveDraft();
  assert.equal(p.toasts.at(-1), "已保存修改；被取代的「旧的那条」已归档");
});

test("放弃修改连关联一起还原；带入开关还没回来时再点不发第二次；有没保存的修改时归档不动草稿", async () => {
  let release: (v: unknown) => void = () => {};
  let hold = false;
  const p = editing(() => (hold ? new Promise((r) => (release = r)) : { memory: record("m-aaaaaa", { autoload: true, rev: 4 }) }));
  await p.actions.selectMemory("m-aaaaaa");
  p.state.draft!.links = [];
  p.state.draft!.dirty = true;
  p.actions.discardDraft();
  assert.deepEqual(p.state.draft?.links, [{ to: "m-bbbbbb", rel: "related", title: "另一条" }]);
  assert.equal(p.state.draft?.dirty, false);

  hold = true;
  const first = p.actions.toggleAutoload();
  // 第二次点击不等它（要是真发出去了，这一次永远等不回来）：过一拍看发了几次
  void p.actions.toggleAutoload();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.sent("patch").length, 1);
  release({ memory: record("m-aaaaaa", { autoload: true, rev: 4 }) });
  await first;
  assert.equal(p.state.draft?.autoload, true);
  assert.equal(p.state.record?.rev, 4, "版本号跟上，之后保存不会被当成冲突");

  p.state.draft!.body = "还没保存的一段";
  p.state.draft!.dirty = true;
  await p.actions.toggleArchive();
  assert.equal(p.state.record?.status, "archived");
  assert.equal(p.state.draft?.body, "还没保存的一段");

  p.actions.addDraftTags(`新标签 ${"y".repeat(25)}`);
  assert.deepEqual(p.state.draft?.tags, ["a", "新标签"]);
  assert.equal(p.toasts.at(-1), `标签「${"y".repeat(25)}」超过 24 个字，没加上`);
});

// ---- 键盘、输入法、弹窗 ----

test("输入法还在组字时的回车不算提交：isComposing 或 keyCode 229 任一个都算", () => {
  assert.equal(isComposingKey({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isComposingKey({ isComposing: false, keyCode: 229 }), true, "组字结束那一下 Chromium 给的是 229");
  assert.equal(isComposingKey({ isComposing: false, keyCode: 13 }), false);
  assert.equal(isComposingKey({}), false);
});

test("弹窗里 Tab 转圈、列表里方向键换行", () => {
  assert.deepEqual([trapIndex(3, 0, false), trapIndex(3, 2, false), trapIndex(3, 0, true)], [1, 0, 2]);
  assert.deepEqual([trapIndex(3, -1, false), trapIndex(3, -1, true)], [0, 2], "焦点在弹窗外：拉进第一个 / 最后一个");
  assert.equal(trapIndex(0, -1, false), -1);
  assert.deepEqual(
    ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "a"].map((k) => listNavIndex(k, 1, 4)),
    [2, 0, 0, 3, -1, -1],
  );
  assert.deepEqual([listNavIndex("ArrowDown", 3, 4), listNavIndex("ArrowUp", 0, 4)], [3, 0], "到头不绕回去");
  assert.equal(listNavIndex("ArrowDown", 0, 0), -1);
});

test("列表只有一行在 Tab 顺序里：选中的那行；选中的不在眼前的列表里就是第一行", () => {
  const items = readList(listOf(item("m-aaaaaa"), item("m-bbbbbb"), item("m-cccccc"))).items;
  const html = (selectedId: string | null) =>
    renderListItems({ items, totalCount: 3, selectedId, filter: defaultFilter(), query: "", loading: false, error: null });
  const stops = (h: string) => [...h.matchAll(/tabindex="(-?\d)" data-select-id="(m-[a-z]+)"/g)].filter((m) => m[1] === "0").map((m) => m[2]);
  assert.deepEqual(stops(html("m-bbbbbb")), ["m-bbbbbb"]);
  assert.deepEqual(stops(html(null)), ["m-aaaaaa"]);
  assert.deepEqual(stops(html("m-zzzzzz")), ["m-aaaaaa"]);
  assert.equal((html("m-bbbbbb").match(/tabindex="-1"/g) ?? []).length, 2);
});

test("让主人拍板后果的弹窗按钮写字：标签改名说清改多少条、撤不回；放弃修改、导入结果同样", () => {
  const rename = renderRenameTagModal('旧"名', 7, 24);
  assert.match(rename, />取消<\/button>/);
  assert.match(rename, /id="confirm-rename-tag-btn">改名或合并<\/button>/);
  assert.match(rename, /<strong class="num">7<\/strong> 条记忆（含已归档的）都会改，改完撤不回/);
  assert.doesNotMatch(rename, /icon-btn/, "没有只有图标的按钮");
  assert.match(rename, /data-keep-on-backdrop="1"/, "点遮罩不关，填的字不丢");
  assert.match(rename, /value="旧&quot;名"/);
  const discard = renderDiscardModal("<b>标题</b>");
  assert.match(discard, />继续编辑<\/button>[\s\S]*id="confirm-discard-btn">放弃修改<\/button>/);
  assert.match(discard, /&lt;b&gt;标题&lt;\/b&gt;/);
  const done = renderImportResultModal(2, [], ["1 条原来设了开场带入，导入后没开，要用的话请重新打开"]);
  assert.match(done, />知道了<\/button>/);
  assert.match(done, /要用的话请重新打开/);
  assert.doesNotMatch(done, /icon-btn|modal-list/);
});

test("标签改名没成：弹窗留着、填的名字不丢；成了才关", async () => {
  let fail = true;
  const p = page((m) => {
    if (m === "memory.renameTag") {
      if (fail) throw new Error("标签「x」超过 24 个字");
      return { changed: 3 };
    }
    return m === "memory.list" ? listOf(item("m-aaaaaa", { tags: ["old"] })) : {};
  });
  p.state.modal = { kind: "renameTag", from: "old", count: 1 };
  await p.actions.confirmRenameTag("y".repeat(25));
  assert.equal(p.state.modal?.kind, "renameTag", "超长：当场说，不关");
  assert.equal(p.toasts.at(-1), "标签名最多 24 个字");
  await p.actions.confirmRenameTag("  ");
  assert.equal(p.state.modal?.kind, "renameTag");
  await p.actions.confirmRenameTag("new");
  assert.equal(p.state.modal?.kind, "renameTag", "后台没改成：不关");
  assert.equal(p.toasts.at(-1), "标签「x」超过 24 个字");
  fail = false;
  await p.actions.confirmRenameTag("new");
  assert.equal(p.state.modal, null);
  assert.equal(p.toasts.at(-1), "已更新 3 条记忆的标签");
});

// ---- 范围下拉、归档原因 ----

test("范围下拉：已有记忆的项目在前，宿主里还没有记忆的项目跟在后面，不用手填项目号；草稿指着的已移除项目也留着", () => {
  const withMem = [{ id: "pa", name: "alpha" }, { id: "pb" }];
  const host = [{ id: "pb", name: "beta" }, { id: "p_empty", name: "还没有记忆的" }, { id: "pa", name: "alpha" }];
  assert.deepEqual(scopeOptions(withMem, host), [
    { id: "pa", name: "alpha", label: "alpha" },
    { id: "pb", name: "beta", label: "beta" },
    { id: "p_empty", name: "还没有记忆的", label: "还没有记忆的" },
  ]);
  assert.deepEqual(scopeOptions(withMem, host, { id: "p_gone", name: "已移除的" })[0], { id: "p_gone", name: "已移除的", label: "已移除的" });
  assert.equal(scopeOptions(withMem, host, { id: "pa" }).length, 3, "草稿指着的就是已有的：不重复");
  assert.deepEqual(scopeOptions([], []), []);
  assert.deepEqual(readList({ ...listOf(), hostProjects: [{ id: "p1", name: "一" }, { id: "" }, 3] }).hostProjects, [{ id: "p1", name: "一" }]);
});

const detailOf = (over: Record<string, unknown>) => {
  const m = readRecord(record("m-aaaaaa", over))!;
  return (hostProjects: { id: string; name?: string }[]) =>
    renderDetailPane({
      draft: draftFromRecord(m, []),
      record: m,
      backlinks: [],
      versions: [],
      allItems: readList(listOf(item("m-aaaaaa"), item("m-bbbbbb", { title: "取代它的那条" }))).items,
      projects: [{ id: "pa", name: "alpha", count: 1 }],
      hostProjects,
      allTags: [],
      limits: DEFAULT_LIMITS,
      previewMode: false,
      listLoading: false,
      loading: false,
      detailError: null,
      saving: false,
      error: null,
      remoteStale: false,
      conflict: false,
      budget: null,
    });
};

test("详情页：宿主给了项目清单就能直接选还没有记忆的项目，不再出「自定义项目」；给不了才留着那条退路", () => {
  const render = detailOf({});
  const html = render([{ id: "pa", name: "alpha" }, { id: "p_empty", name: "空项目" }]);
  assert.match(html, /<option value="project:p_empty" >项目：空项目<\/option>/);
  assert.doesNotMatch(html, /__custom__/);
  assert.match(render([]), /<option value="__custom__" >自定义项目…<\/option>/);
});

test("归档原因给主人看中文：被取代的说出是哪条、能点过去；撤回、主人归档、导入各有说法；agent 写的原因原样", () => {
  const titleOf = (id: string) => (id === "m-bbbbbb" ? "取代它的那条" : undefined);
  assert.deepEqual(archivedReasonLabel("superseded by m-bbbbbb", titleOf), { text: "已被另一条取代", jumpId: "m-bbbbbb", jumpTitle: "取代它的那条" });
  assert.deepEqual(archivedReasonLabel("superseded by m-zzzzzz", titleOf), { text: "已被另一条取代", jumpId: "m-zzzzzz", jumpTitle: "m-zzzzzz" });
  assert.deepEqual(archivedReasonLabel("undone by owner", titleOf), { text: "你撤回了这次写入" });
  assert.deepEqual(archivedReasonLabel("archived by owner", titleOf), { text: "你归档的" });
  assert.deepEqual(archivedReasonLabel("archived on import", titleOf), { text: "导入时就是已归档的" });
  assert.deepEqual(archivedReasonLabel("结论是错的", titleOf), { text: "原因：结论是错的" });
  assert.equal(archivedReasonLabel(undefined, titleOf), null);
  assert.equal(archivedReasonLabel("superseded by <script>", titleOf)?.text, "原因：superseded by <script>");

  const html = detailOf({ status: "archived", archivedReason: "superseded by m-bbbbbb" })([]);
  assert.match(html, /已归档，agent 搜不到这条（已被另一条取代：<button type="button" class="wiki-link" data-jump-id="m-bbbbbb"[^>]*>取代它的那条<\/button>）/);
  assert.doesNotMatch(html, /superseded by/);
  assert.match(detailOf({ status: "archived", archivedReason: "<b>x</b>" })([]), /原因：&lt;b&gt;x&lt;\/b&gt;/);
});
