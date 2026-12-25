import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "./main.ts";
import { forgetCache } from "./runtime.ts";
import { MemoryStore } from "./store.ts";
import type { Memory, Origin } from "./types.ts";

/** agent 写入的护栏：清不空、改不了归档的、没变不算一版、看不见的关联不丢、限流只数真写的、条数有硬上限 */

function setup() {
  const data = new Map<string, unknown>();
  let writes = 0;
  let t = Date.parse("2026-12-10T00:00:00Z");
  let r = 0;
  const store = new MemoryStore(
    {
      write: async (k, v) => {
        writes++;
        if (v === null) data.delete(k);
        else data.set(k, structuredClone(v));
      },
    },
    () => (t += 1),
    () => ((r = (r * 9301 + 49297) % 233280), r / 233280),
  );
  return { store, data, writes: () => writes };
}

const A: Origin = { audience: "owner", session: "s1", project: "pa", projectName: "alpha" };
const B: Origin = { audience: "owner", session: "s2", project: "pb" };
const AGENT = { by: "agent" as const, agent: "codex", session: "s1" };
const OWNER = { by: "owner" as const };

test("更新时给了空白的标题、正文：拒掉，原来的不被清空", async () => {
  const { store } = setup();
  const c = await store.save({ title: "用 pnpm", body: "装依赖用 pnpm" }, A, AGENT);
  await assert.rejects(store.save({ id: c.memory.id, rev: 1, title: "   " }, A, AGENT), /title must not be empty/);
  await assert.rejects(store.save({ id: c.memory.id, rev: 1, body: "" }, A, AGENT), /body must not be empty/);
  const m = store.memories.get(c.memory.id);
  assert.deepEqual([m?.title, m?.body, m?.rev], ["用 pnpm", "装依赖用 pnpm", 1]);
});

test("已归档的记忆 agent 改不了：回错误、带上归档原因，不是悄悄写进一条没人读得到的", async () => {
  const { store } = setup();
  const c = await store.save({ title: "t", body: "b" }, A, AGENT);
  await store.undo(c.receipt!.id, "undo");
  const cur = store.memories.get(c.memory.id)!;
  await assert.rejects(
    store.save({ id: cur.id, rev: cur.rev, body: "再写一遍" }, A, AGENT),
    /is archived \(undone by owner\) and cannot be changed/,
  );
  assert.equal(store.memories.get(c.memory.id)?.body, "b");
});

test("内容一点没变的更新：不涨版本、不占历史、不出回执、不写盘", async () => {
  const { store, data, writes } = setup();
  const c = await store.save({ title: "t", body: "b", tags: ["x"] }, A, AGENT);
  const n = writes();
  for (let i = 0; i < 6; i++) {
    const again = await store.save({ id: c.memory.id, rev: 1, body: "b", tags: ["X"] }, A, AGENT);
    assert.equal(again.unchanged, true);
    assert.equal(again.receipt, undefined);
    assert.equal(again.memory.rev, 1);
  }
  assert.equal(writes(), n, "盘没动");
  assert.equal(store.versions(c.memory.id).length, 0);
  assert.equal([...data.keys()].filter((k) => k.startsWith("r.")).length, 1, "只有新建那一张回执");
  // 真改了照常
  const up = await store.save({ id: c.memory.id, rev: 1, body: "b2" }, A, AGENT);
  assert.equal(up.memory.rev, 2);
  assert.ok(up.receipt);
});

test("内容没变的 memory_save：告诉 agent 没变，不出卡片，不推 changed", async () => {
  forgetCache();
  const data: Record<string, unknown> = {};
  const cache: Record<string, unknown> = {};
  let pushed = 0;
  const port = (bag: Record<string, unknown>) => ({
    get: async () => structuredClone(bag),
    read: async (k: string) => structuredClone(bag[k] ?? null),
    write: async (k: string, v: unknown) => {
      if (v === null) delete bag[k];
      else bag[k] = structuredClone(v);
    },
  });
  const ctx = {
    data: port(data),
    cache: port(cache),
    origin: { session: "s1", project: "pa", agent: "codex", audience: "owner" },
    emit: async () => {
      pushed++;
    },
  };
  const save = commands.memory_save;
  assert.ok(save);
  type Out = { content: { text: string }[]; structuredContent: { id: string; unchanged?: boolean }; view?: unknown };
  const first = (await save({ title: "t", body: "b" }, ctx as never)) as Out;
  assert.equal(pushed, 1);
  const again = (await save({ id: first.structuredContent.id, rev: 1, body: "b" }, ctx as never)) as Out;
  assert.equal(again.structuredContent.unchanged, true);
  assert.equal(again.view, undefined);
  assert.match(again.content[0]?.text ?? "", /Nothing changed/);
  assert.equal(pushed, 1);
});

test("在 A 项目里改一条非项目记忆：它指向 B 项目记忆的关联原样留着，A 这边看不到也删不掉", async () => {
  const { store } = setup();
  const g = await store.save({ kind: "user", title: "通用约定", body: "正文" }, B, AGENT);
  const b1 = await store.save({ title: "B 的细节", body: "只在 B" }, B, AGENT);
  const a1 = await store.save({ title: "A 的细节", body: "只在 A" }, A, AGENT);
  await store.save({ id: g.memory.id, rev: 1, links: [{ to: b1.memory.id }] }, B, AGENT);
  // A 项目的对话只改摘要
  const up = await store.save({ id: g.memory.id, rev: 2, hook: "换个摘要" }, A, AGENT);
  assert.deepEqual(up.memory.links, [{ to: b1.memory.id, rel: "related" }]);
  // A 项目的对话整份给关联：给的生效，看不见的那条还在
  const set = await store.save({ id: g.memory.id, rev: 3, links: [{ to: a1.memory.id }] }, A, AGENT);
  assert.deepEqual(set.memory.links, [
    { to: a1.memory.id, rel: "related" },
    { to: b1.memory.id, rel: "related" },
  ]);
  assert.deepEqual(store.get([g.memory.id], A)[0]?.links.map((l) => l.to), [a1.memory.id], "A 读的时候照旧看不到 B 的");
  // 别的项目的 id 照旧不能自己加
  await assert.rejects(store.save({ id: g.memory.id, rev: 4, links: [{ to: b1.memory.id }] }, A, AGENT), /links: no memory/);
});

test("限流只数真写的：不合格的调用、没变化的更新不占名额", async () => {
  const { store } = setup();
  for (let i = 0; i < 25; i++)
    await assert.rejects(store.save({ title: "", body: "b" }, A, AGENT), /title must not be empty/, `第 ${i + 1} 次`);
  await assert.rejects(store.archive({ id: "m-000000", reason: "x" }, A, AGENT), /No memory/);
  const first = await store.save({ title: "t0", body: "b" }, A, AGENT);
  for (let i = 0; i < 25; i++) await store.save({ id: first.memory.id, rev: 1, body: "b" }, A, AGENT);
  for (let i = 1; i < 20; i++) await store.save({ title: `t${i}`, body: "b" }, A, AGENT);
  await assert.rejects(store.save({ title: "t21", body: "b" }, A, AGENT), /Too many/);
});

test("条数硬上限：活跃条数到软上限的两倍，agent 的新建被拒并叫它先整理；主人写的、agent 的修改、别的范围不受限", async () => {
  const { store } = setup();
  const seed = await store.save({ title: "种子", body: "b" }, A, AGENT);
  const base = seed.memory;
  for (let i = 0; i < 399; i++) {
    const id = `m-${String(i).padStart(6, "0")}`;
    const m: Memory = { ...base, id, title: `第 ${i} 条` };
    store.memories.set(id, m);
  }
  await assert.rejects(
    store.save({ title: "再来一条", body: "b" }, { ...A, session: "s9" }, { ...AGENT, session: "s9" }),
    /already 400 active memories in this project \(limit 400\)/,
  );
  await store.save({ title: "主人写的", body: "b" }, A, OWNER);
  const up = await store.save({ id: base.id, rev: 1, body: "改一下" }, { ...A, session: "s9" }, AGENT);
  assert.equal(up.memory.rev, 2);
  await store.save({ kind: "user", title: "非项目的", body: "b" }, { ...A, session: "s9" }, AGENT);
  await store.save({ title: "B 项目的", body: "b" }, B, AGENT);
  // 归档掉的不算
  store.memories.set("m-000000", { ...store.memories.get("m-000000")!, status: "archived" });
  store.memories.set("m-000001", { ...store.memories.get("m-000001")!, status: "archived" });
  await store.save({ title: "腾出来了", body: "b" }, { ...A, session: "s9" }, AGENT);
});

test("memory_get 一批里有一个看不到：整批失败，前面几条不记「用到」", async () => {
  const { store } = setup();
  const a = await store.save({ title: "A 的", body: "b" }, A, AGENT);
  const b = await store.save({ title: "B 的", body: "b" }, B, AGENT);
  assert.throws(() => store.get([a.memory.id, b.memory.id], A), /No memory/);
  assert.equal(store.memories.get(a.memory.id)?.useCount, 0);
  store.get([a.memory.id], A);
  assert.equal(store.memories.get(a.memory.id)?.useCount, 1);
});

test("读的边界：同事来问只读得到可对外的，一条仅自己的回「没有这条」；检索的标签、种类、范围、条数各自生效", async () => {
  const { store } = setup();
  const peer: Origin = { ...A, audience: "peer" };
  const open = await store.save({ title: "对外的约定", body: "b", tags: ["x", "y"] }, A, AGENT);
  const mine = await store.save({ kind: "user", title: "只给自己的偏好", body: "b", tags: ["x"] }, A, AGENT);
  assert.equal(mine.memory.share, "private");
  assert.equal(store.get([open.memory.id], peer)[0]?.title, "对外的约定");
  assert.throws(() => store.get([mine.memory.id], peer), /^Error: No memory m-[0-9a-z]{6}\.$|No memory/);
  assert.deepEqual(store.search({}, peer).hits.map((h) => h.title), ["对外的约定"]);
  assert.equal(store.topTags(peer).includes("y"), true);
  // 筛选
  const titles = (input: Parameters<typeof store.search>[0]) => store.search(input, A).hits.map((h) => h.title).sort();
  assert.deepEqual(titles({ tags: ["x"] }), ["只给自己的偏好", "对外的约定"]);
  assert.deepEqual(titles({ tags: ["x", "y"] }), ["对外的约定"], "标签要全有");
  assert.deepEqual(titles({ kind: "user" }), ["只给自己的偏好"]);
  assert.deepEqual(titles({ scope: "project" }), ["对外的约定"]);
  assert.deepEqual(titles({ scope: "general" }), ["只给自己的偏好"]);
  const one = store.search({ limit: 1 }, A);
  assert.deepEqual([one.total, one.hits.length], [2, 1], "条数只截显示的，总数照实");
  assert.equal(store.search({ limit: 999 }, A).hits.length, 2);
  await store.archive({ id: open.memory.id, reason: "过时" }, A, AGENT);
  assert.deepEqual(titles({}), ["只给自己的偏好"], "归档的搜不到");
  assert.deepEqual(titles({ archived: true }), ["对外的约定"]);
});

test("agent 不能归档主人写的记忆：memory_archive 拒掉，记忆照旧活跃", async () => {
  const { store } = setup();
  const mine = await store.save({ title: "主人定的", body: "b" }, A, OWNER);
  await assert.rejects(store.archive({ id: mine.memory.id, reason: "过时" }, A, AGENT), /agents cannot archive it/);
  assert.equal(store.memories.get(mine.memory.id)?.status, "active");
  // 主人自己（经页面）当然可以
  await store.archive({ id: mine.memory.id, reason: "过时" }, A, OWNER);
  assert.equal(store.memories.get(mine.memory.id)?.status, "archived");
});
