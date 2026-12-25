import assert from "node:assert/strict";
import { test } from "node:test";
import { host, message } from "./testing/fake-host.ts";
import { importFiles } from "./io.ts";
import { MemoryStore } from "./store.ts";

test("主人在页面上看到的报错是中文，说得出是哪一项；agent 那边同一批检查照旧是英文", async () => {
  const h = host();
  const { memory } = await h.page("create", { kind: "user", title: "用中文", body: "回复用中文", scope: { type: "general" } });
  const id = memory.id;
  const cases: [string, unknown, RegExp][] = [
    ["patch", { id, body: "字".repeat(1501) }, /^正文有 1501 个字，上限 1500 个字/],
    ["patch", { id, hook: "字".repeat(121) }, /^摘要有 121 个字/],
    ["patch", { id, tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }, /^标签有 9 个，最多 8 个/],
    ["patch", { id, tags: ["y".repeat(25)] }, /^标签「y{25}」超过 24 个字/],
    ["patch", { id, kind: "nope" }, /^种类不对/],
    ["patch", { id, links: [{ to: "nope" }] }, /^记忆的编号不对/],
    ["patch", { id, body: `pass${"word"}: hunter2hunter2` }, /^正文里有一段像密钥、令牌或密码的内容/],
    ["patch", { id, tags: [`AK${"IA"}ABCDEFGHIJKLMNOP`] }, /^标签里有一段像密钥/],
    ["patch", { id, title: "两\n行" }, /^标题只能写一行/],
    ["create", { title: "", body: "b", scope: { type: "general" } }, /^标题不能为空/],
    ["create", { title: "t", body: "  ", scope: { type: "general" } }, /^正文不能为空/],
    ["create", { title: "t", body: "b", scope: { type: "general" }, links: [{ to: "m-zzzzzz" }] }, /^要关联的记忆 m-zzzzzz 不存在/],
    ["detail", { id: "bad" }, /^记忆的编号不对/],
  ];
  for (const [op, args, re] of cases) {
    const said = await message(h.page(op, args));
    assert.match(said, re, `${op} ${JSON.stringify(args).slice(0, 60)}`);
    assert.doesNotMatch(said, /[A-Za-z]{4,} (is|must|looks)/, `${op} 不夹英文：${said}`);
  }

  const long = await h.tool("memory_save", { title: "t", body: "字".repeat(1501) });
  assert.equal(long.isError, true);
  assert.match(long.content[0]?.text ?? "", /^body is 1501 characters; the limit is 1500/);
  const secret = await h.tool("memory_save", { title: "t", body: `pass${"word"}: hunter2hunter2` });
  assert.match(secret.content[0]?.text ?? "", /^The body looks like it contains a secret/);
});

test("导入结果里的跳过原因也是中文", async () => {
  const store = new MemoryStore({ write: async () => {} });
  const file = (name: string, body: string) => ({ name, content: `---\nname: ${name}\n---\n\n${body}\n` });
  const r = await importFiles(store, [
    file("带密钥", `api_${"key"} = ${"s"}k-abcdefghijklmnopqrstu`),
    file("标题太长".repeat(1), "b"),
    file("太长", "字".repeat(1501)),
  ]);
  assert.equal(r.imported, 1);
  assert.match(r.skipped[0]?.reason ?? "", /^正文里有一段像密钥/);
  assert.match(r.skipped[1]?.reason ?? "", /^正文有 1501 个字，上限 1500 个字/);
});

test("撤回失败的话是中文、说清两种可能；回执对着的记忆已经没了的单说", async () => {
  const h = host();
  assert.equal(
    await message(h.run("receipt", { action: "undo", receipt: "zzz" })),
    "这次改动已经撤不回了：太早了，或者这条记忆已经被永久删除",
  );
  // 直接看 store：回执还在、记忆没了（0.3.2 以前永久删除留下的）
  const store = new MemoryStore({ write: async () => {} });
  const c = await store.save({ title: "t", body: "b" }, { audience: "owner", project: "pa" }, { by: "agent" });
  store.memories.delete(c.memory.id);
  await store.undo(c.receipt!.id, "undo").then(
    () => assert.fail("该抛"),
    (e: { zh?: string }) => assert.equal(e.zh, "这条记忆已经被永久删除，撤不回了"),
  );
});

// ---- 主人在页面上的增删改 ----

import * as owner from "./owner.ts";
import type { Memory, Origin } from "./types.ts";

function library() {
  let t = Date.parse("2026-12-10T00:00:00Z");
  let r = 0;
  const store = new MemoryStore(
    { write: async () => {} },
    () => (t += 1000),
    () => ((r = (r * 9301 + 49297) % 233280), r / 233280),
  );
  return store;
}
const PA: Origin = { audience: "owner", session: "s1", project: "pa" };
const PB: Origin = { audience: "owner", session: "s2", project: "pb" };
const AGENT = { by: "agent" as const, agent: "codex", session: "s1" };
const get = (store: MemoryStore, id: string): Memory => store.memories.get(id)!;

test("主人新建时跨范围关联：非项目的关联项目记忆、项目 A 的关联项目 B 的都成；正文里写 [[id]] 也建上", async () => {
  const store = library();
  const a = await store.save({ title: "A 的约定", body: "只在 A" }, PA, AGENT);
  const b = await store.save({ title: "B 的约定", body: "只在 B" }, PB, AGENT);
  const g = await owner.create(store, {
    kind: "user",
    title: "通用的",
    body: `看 [[${b.memory.id}]]`,
    scope: { type: "general" },
    links: [{ to: a.memory.id, rel: "related" }],
  });
  assert.deepEqual(g.memory.links, [
    { to: a.memory.id, rel: "related" },
    { to: b.memory.id, rel: "related" },
  ]);
  const inA = await owner.create(store, {
    title: "A 的新记忆",
    body: "b",
    scope: { type: "project", project: "pa" },
    links: [{ to: b.memory.id }],
  });
  assert.deepEqual(inA.memory.links, [{ to: b.memory.id, rel: "related" }]);
  // agent 那边照旧只能关联自己看得见的
  await assert.rejects(store.save({ title: "x", body: "y", links: [{ to: b.memory.id }] }, PA, AGENT), /links: no memory/);
  // 新建的参数里夹带别的记忆的 id、rev：不认，照样是新建，那一条不被改
  const sneaky = await owner.create(store, { id: a.memory.id, rev: 1, title: "夹带 id 的", body: "新的", scope: { type: "general" } });
  assert.notEqual(sneaky.memory.id, a.memory.id);
  assert.equal(get(store, a.memory.id).title, "A 的约定");
});

test("主人把关联设成「取代」：新建、编辑都会归档旧的，结果里说归档了谁；主人能取代主人写的；之后再保存不重复归档", async () => {
  const store = library();
  const old1 = await owner.create(store, { title: "旧一", body: "b", scope: { type: "general" } });
  const old2 = await store.save({ kind: "user", title: "旧二", body: "b" }, PA, AGENT);
  const neu = await owner.create(store, {
    title: "新的",
    body: "b",
    scope: { type: "general" },
    links: [{ to: old1.memory.id, rel: "supersedes" }],
  });
  assert.deepEqual(neu.superseded, [{ id: old1.memory.id, title: "旧一" }]);
  assert.equal(get(store, old1.memory.id).status, "archived");
  const edited = await owner.patch(store, {
    id: neu.memory.id,
    links: [
      { to: old1.memory.id, rel: "supersedes" },
      { to: old2.memory.id, rel: "supersedes" },
    ],
  });
  assert.deepEqual("superseded" in edited ? edited.superseded : undefined, [{ id: old2.memory.id, title: "旧二" }]);
  assert.equal(get(store, old2.memory.id).status, "archived");
  assert.equal(get(store, old2.memory.id).archivedReason, `superseded by ${neu.memory.id}`);
  // 主人把旧二恢复，再随便改一下新的：旧二不会又被归档
  await owner.setStatus(store, { id: old2.memory.id, status: "active" });
  const again = await owner.patch(store, { id: neu.memory.id, hook: "换个摘要" });
  assert.equal("superseded" in again, false);
  assert.equal(get(store, old2.memory.id).status, "active");
});

test("标签改名：新名字超长的拒掉（不然这条记忆以后保存不了）；改成同一个名字什么都不动", async () => {
  const store = library();
  const m = await owner.create(store, { title: "t", body: "b", tags: ["build"], scope: { type: "general" } });
  assert.equal(await message(owner.renameTag(store, { from: "build", to: "y".repeat(25) })), "标签「yyyyyyyyyyyyyyyyyyyyyyyyy」超过 24 个字");
  assert.deepEqual(get(store, m.memory.id).tags, ["build"]);
  assert.deepEqual(await owner.renameTag(store, { from: "build", to: "#Build" }), { changed: 0 });
  assert.equal(get(store, m.memory.id).rev, m.memory.rev, "没改就不多一版");
  assert.deepEqual(await owner.renameTag(store, { from: "build", to: "y".repeat(24) }), { changed: 1 });
  // 改完以后这条记忆照常能保存
  await owner.patch(store, { id: m.memory.id, tags: get(store, m.memory.id).tags, body: "b2" });
});

test("状态只认 active / archived：传错一个字不会把记忆归档", async () => {
  const store = library();
  const m = await owner.create(store, { title: "t", body: "b", scope: { type: "general" } });
  assert.equal(await message(owner.setStatus(store, { id: m.memory.id, status: "foo" })), "状态不对");
  assert.equal(await message(owner.setStatus(store, { id: m.memory.id })), "状态不对");
  assert.equal(get(store, m.memory.id).status, "active");
});

test("回退历史版本只取内容：范围、状态、带入、可对外、用过几次都留现在的", async () => {
  const store = library();
  const a = await store.save({ title: "t1", body: "b1", tags: ["x"] }, PA, AGENT);
  const id = a.memory.id;
  await owner.patch(store, { id, title: "t2", body: "b2", tags: ["y"], scope: { type: "general" }, autoload: true, share: "private" });
  store.get([id], { audience: "owner" });
  await owner.setStatus(store, { id, status: "archived" });
  const cur = get(store, id);
  const back = (await owner.revert(store, { id, rev: 1 })).memory;
  assert.deepEqual([back.title, back.body, back.tags], ["t1", "b1", ["x"]]);
  assert.deepEqual(back.scope, { type: "general" }, "范围留在主人挪到的地方");
  assert.equal(back.status, "archived", "状态不跟着回去");
  assert.equal(back.archivedReason, "archived by owner");
  assert.deepEqual([back.autoload, back.share, back.useCount, back.lastUsedAt], [true, "private", 1, cur.lastUsedAt]);
  assert.equal(back.rev, cur.rev + 1);
});

test("历史版本标的是这一版自己的作者和时间：AI 写的不会因为后来是主人改掉的就标成「我」", async () => {
  const store = library();
  const a = await store.save({ title: "t", body: "v1" }, PA, AGENT);
  const id = a.memory.id;
  await store.save({ id, rev: 1, body: "v2" }, PA, AGENT);
  const v2at = get(store, id).updatedAt;
  await owner.patch(store, { id, body: "v3" });
  await owner.patch(store, { id, body: "v4" });
  const vs = owner.detail(store, id).versions;
  assert.deepEqual(vs.map((v) => [v.rev, v.by]), [[1, "agent"], [2, "agent"], [3, "owner"]]);
  assert.equal(vs[0]?.at, a.memory.updatedAt, "时间是这一版写下的时间，不是被改掉的时间");
  assert.equal(vs[1]?.at, v2at);
  // 历史只留 5 版：最早那版的上一版已经不在了，作者就是不知道，不乱标
  for (const b of ["v5", "v6", "v7", "v8"]) await owner.patch(store, { id, body: b });
  const kept = owner.detail(store, id).versions;
  assert.deepEqual(kept.map((v) => v.rev), [3, 4, 5, 6, 7]);
  assert.equal(kept[0]?.by, undefined);
  assert.equal(kept[1]?.by, "owner");
});

test("保存带上读到的版本号：对不上就不写、回 conflict 和现在的样子；对得上或不带的照写；没变化、没写的不推 changed", async () => {
  const h = host();
  // 页面读到的是 rev 1
  const first = await h.tool("memory_save", { title: "约定", body: "v1" });
  const id = first.structuredContent.id;
  // 主人还在改标题，agent 这时又改了正文
  const up = await h.tool("memory_save", { id, rev: 1, body: "agent 改的" });
  assert.equal(up.isError, undefined);
  const pushed = h.sent.length;
  const stale = await h.page<{ conflict?: boolean; memory: { rev: number; body: string } }>("patch", { id, rev: 1, title: "我改标题" });
  assert.equal(stale.conflict, true);
  assert.deepEqual([stale.memory.rev, stale.memory.body], [2, "agent 改的"]);
  assert.equal((h.data[`m.${id}`] as { title: string }).title, "约定", "没写");
  assert.equal(h.sent.length, pushed, "没写就不推");
  const ok = await h.page<{ conflict?: boolean; memory: { rev: number; title: string; body: string } }>("patch", { id, rev: 2, title: "我改标题" });
  assert.deepEqual([ok.conflict, ok.memory.rev, ok.memory.title, ok.memory.body], [undefined, 3, "我改标题", "agent 改的"]);
  assert.equal(h.sent.length, pushed + 1);
  // 不带版本号（主人选了「用我的」、开关带入）照写
  const forced = await h.page<{ memory: { rev: number } }>("patch", { id, body: "用我的" });
  assert.equal(forced.memory.rev, 4);
  // 内容没变：不多一版、不推
  const n = h.sent.length;
  const same = await h.page<{ unchanged?: boolean; memory: { rev: number } }>("patch", { id, rev: 4, body: "用我的" });
  assert.deepEqual([same.unchanged, same.memory.rev], [true, 4]);
  assert.deepEqual(await h.page("renameTag", { from: "nope", to: "other" }), { changed: 0 });
  assert.deepEqual((await h.page<{ unchanged?: boolean }>("setStatus", { id, status: "active" })).unchanged, true);
  assert.equal(h.sent.length, n);
});

test("主人保存时，指向已经不存在的记忆的关联自己掉，不挡着保存；时间用 store 的钟", async () => {
  const store = library();
  const gone = await owner.create(store, { title: "要删的", body: "b", scope: { type: "general" } });
  const m = await owner.create(store, {
    title: "留着的",
    body: "b",
    scope: { type: "general" },
    links: [{ to: gone.memory.id }],
  });
  await owner.setStatus(store, { id: gone.memory.id, status: "archived" });
  await owner.remove(store, { id: gone.memory.id });
  const saved = await owner.patch(store, { id: m.memory.id, body: "b2", links: [{ to: gone.memory.id, rel: "related" }] });
  assert.deepEqual(saved.memory.links, []);
  assert.match(saved.memory.updatedAt, /^2026-12-10T00:00:\d\d\.000Z$/, "不是墙上的钟");
});

test("memory.changed 带上改了哪几条、是哪个页面发起的：页面认得出自己的写入，别处的改动知道动没动到眼前这条", async () => {
  const h = host();
  const last = () => h.sent.at(-1);
  const a = await h.page("create", { title: "t", body: "b", scope: { type: "general" }, client: "page-1" });
  const id = a.memory.id;
  assert.deepEqual(last(), { topic: "memory.changed", data: { ids: [id], client: "page-1" } });
  await h.page("patch", { id, body: "b2", client: "page-1" });
  assert.deepEqual(last()?.data, { ids: [id], client: "page-1" });
  await h.page("patch", { id, body: "b3" });
  assert.deepEqual(last()?.data, { ids: [id] }, "没报记号的就不带");
  await h.page("patch", { id, body: "b4", client: "x".repeat(65) });
  assert.deepEqual(last()?.data, { ids: [id] }, "记号太长的不带");

  const old = await h.tool("memory_save", { title: "agent 的旧", body: "b" });
  assert.deepEqual(last()?.data, { ids: [old.structuredContent.id] });
  const neu = await h.tool("memory_save", {
    title: "agent 的新",
    body: "b",
    links: [{ to: old.structuredContent.id, rel: "supersedes" }],
  });
  assert.deepEqual(last()?.data, { ids: [neu.structuredContent.id, old.structuredContent.id] }, "顺带归档的那条也算改了");
  await h.run("receipt", { action: "undo", receipt: neu.view?.receipt.id });
  assert.deepEqual(last()?.data, {}, "撤回牵连几条说不准：不列，页面当成都可能变了");

  await h.page("renameTag", { from: "nope", to: "x", client: "page-1" });
  await h.page("patch", { id, tags: ["a"], client: "page-1" });
  await h.page("renameTag", { from: "a", to: "b", client: "page-1" });
  assert.deepEqual(last()?.data, { client: "page-1" }, "一批改的不列 id");
  await h.page("setStatus", { id, status: "archived", client: "page-1" });
  await h.page("remove", { id, client: "page-1" });
  assert.deepEqual(last()?.data, { ids: [id], client: "page-1" });
});

test("列表带上宿主里现有的项目（含还没有记忆的）：逐项查；宿主给不了、调用出错都当没有", async () => {
  const h = host();
  await h.page("create", { title: "t", body: "b", scope: { type: "project", project: "pa", name: "alpha" } });
  type List = { items: unknown[]; hostProjects: { id: string; name?: string }[] };
  const withHost = (list: unknown) => h.run("memory.list", null, null, { projects: { list } }) as Promise<List>;
  const got = await withHost(async () => [
    { id: "pa", name: "alpha", path: "/x/alpha" },
    { id: "p_empty", name: "还没有记忆的", path: "/x/empty" },
    { id: "pa", name: "重复的" },
    { id: "", name: "没有 id" },
    { id: 7 },
    null,
    { id: "p_noname" },
    { id: "x".repeat(201) },
  ]);
  assert.deepEqual(got.hostProjects, [
    { id: "pa", name: "alpha" },
    { id: "p_empty", name: "还没有记忆的" },
    { id: "p_noname" },
  ]);
  assert.equal(got.items.length, 1);
  assert.deepEqual((await (h.page("list") as unknown as Promise<List>)).hostProjects, [], "老宿主没有 ctx.projects");
  assert.deepEqual((await withHost(async () => { throw new Error("boom"); })).hostProjects, []);
  assert.deepEqual((await withHost(async () => "不是数组")).hostProjects, []);
  assert.deepEqual((await withHost("不是函数")).hostProjects, []);
  await assert.rejects(h.run("memory.list", { surplus: true }, null, { projects: { list: async () => [] } }), /列表不接受参数/);
});
