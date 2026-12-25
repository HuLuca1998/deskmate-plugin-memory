import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "./store.ts";
import { receiptView, runTool } from "./tools.ts";
import type { Origin } from "./types.ts";

/** 取代（supersedes）和撤回：谁被归档、撤回时谁回来、主人的决定不被 agent 悄悄推翻 */

function setup() {
  const data = new Map<string, unknown>();
  let t = Date.parse("2026-12-10T00:00:00Z");
  let r = 0;
  const port = {
    write: async (k: string, v: unknown) => {
      if (v === null) data.delete(k);
      else data.set(k, structuredClone(v));
    },
  };
  const clock = () => (t += 1);
  const store = new MemoryStore(port, clock, () => ((r = (r * 9301 + 49297) % 233280), r / 233280));
  /** 另起一个进程：从盘上重新读 */
  const reload = () => {
    const next = new MemoryStore(port, clock);
    next.load(Object.fromEntries(data));
    return next;
  };
  return { store, data, reload };
}

const A: Origin = { audience: "owner", session: "s1", project: "pa", projectName: "alpha" };
const AGENT = { by: "agent" as const, agent: "codex", session: "s1" };
const OWNER = { by: "owner" as const };
const status = (store: MemoryStore, id: string) => store.memories.get(id)?.status;

test("修改时加的取代：旧的归档；撤回这次修改旧的一起回来、关联也清掉；恢复再归档回去", async () => {
  const { store } = setup();
  const old = await store.save({ title: "旧流程", body: "先合 main" }, A, AGENT);
  const neu = await store.save({ title: "新流程", body: "先开分支" }, A, AGENT);
  const up = await store.save(
    { id: neu.memory.id, rev: 1, links: [{ to: old.memory.id, rel: "supersedes" }] },
    A,
    AGENT,
  );
  assert.deepEqual(up.superseded, [{ id: old.memory.id, title: "旧流程" }]);
  assert.equal(status(store, old.memory.id), "archived");
  await store.undo(up.receipt!.id, "undo");
  assert.equal(status(store, old.memory.id), "active", "撤回修改，旧的回来");
  assert.equal(store.memories.get(old.memory.id)?.archivedReason, undefined);
  assert.deepEqual(store.memories.get(neu.memory.id)?.links, []);
  await store.undo(up.receipt!.id, "redo");
  assert.equal(status(store, old.memory.id), "archived", "恢复后照样取代");
  assert.deepEqual(store.memories.get(neu.memory.id)?.links, [{ to: old.memory.id, rel: "supersedes" }]);
});

test("只对这次新加的取代归档：主人恢复了旧记忆，agent 再改新的（只改摘要）不会又把它归档", async () => {
  const { store } = setup();
  const old = await store.save({ title: "旧流程", body: "先合 main" }, A, AGENT);
  const neu = await store.save(
    { title: "新流程", body: "先开分支", links: [{ to: old.memory.id, rel: "supersedes" }] },
    A,
    AGENT,
  );
  assert.equal(status(store, old.memory.id), "archived");
  // 主人在页面上把旧的恢复成活跃
  const archived = store.memories.get(old.memory.id)!;
  const back = { ...archived, status: "active" as const, rev: archived.rev + 1 };
  delete back.archivedReason;
  await store.put(back, archived, OWNER);
  const up = await store.save({ id: neu.memory.id, rev: 1, hook: "换个摘要" }, A, AGENT);
  assert.equal(status(store, old.memory.id), "active", "主人的决定不被无关的修改推翻");
  assert.deepEqual(up.superseded, []);
  assert.deepEqual(up.memory.links, [{ to: old.memory.id, rel: "supersedes" }], "原有的关联还在");
});

test("取代指向主人写的：不归档，关联存成 related，结果里告诉 agent 旧的还活着", async () => {
  const { store } = setup();
  const mine = await store.save({ title: "主人定的流程", body: "先合 main 再发布" }, A, OWNER);
  const res = (await runTool(
    store,
    "memory_save",
    { title: "流程 v2", body: "新的", links: [{ to: mine.memory.id, rel: "supersedes" }] },
    { ...A, agent: "codex" },
  )) as unknown as { content: { text: string }[]; structuredContent: { id: string; stillActive?: string[] } };
  assert.equal(status(store, mine.memory.id), "active");
  assert.deepEqual(store.memories.get(res.structuredContent.id)?.links, [{ to: mine.memory.id, rel: "related" }]);
  assert.deepEqual(res.structuredContent.stillActive, [mine.memory.id]);
  assert.match(res.content[0]?.text ?? "", /written by the owner and stays active/);
  // 归档那一步自己也守着这条（不只靠前面把关联降级）：直接拿一条带取代关联的记忆去跑，主人写的照样不动
  const forged = { ...store.memories.get(res.structuredContent.id)!, links: [{ to: mine.memory.id, rel: "supersedes" as const }] };
  assert.deepEqual(await store.supersede(forged, null, A, AGENT), []);
  assert.equal(status(store, mine.memory.id), "active");
  // 主人自己设「取代」不受这条限制
  const own = await store.save(
    { title: "主人的 v3", body: "更新的", links: [{ to: mine.memory.id, rel: "supersedes" }] },
    A,
    OWNER,
  );
  assert.deepEqual(own.keptActive, []);
  assert.equal(status(store, mine.memory.id), "archived");
});

test("撤回不带范围：主人后来把记忆挪到非项目，撤回更早的修改，范围留在主人挪到的地方", async () => {
  const { store } = setup();
  const c = await store.save({ title: "约定", body: "b1" }, A, AGENT);
  const u = await store.save({ id: c.memory.id, rev: 1, body: "b2" }, A, AGENT);
  const cur = store.memories.get(c.memory.id)!;
  await store.put({ ...cur, scope: { type: "general" }, rev: cur.rev + 1 }, cur, OWNER);
  const back = await store.undo(u.receipt!.id, "undo");
  assert.equal(back.body, "b1");
  assert.deepEqual(back.scope, { type: "general" });
  assert.deepEqual((await store.undo(u.receipt!.id, "redo")).scope, { type: "general" });
});

test("回执把带入关掉的那次：撤回开回来，恢复照样再关上", async () => {
  const { store } = setup();
  const a = await store.save({ title: "约定", body: "用 pnpm" }, A, AGENT);
  const on = { ...store.memories.get(a.memory.id)!, autoload: true, rev: 2 };
  await store.put(on, store.memories.get(a.memory.id)!, OWNER);
  const up = await store.save({ id: a.memory.id, rev: 2, body: "别的内容" }, A, AGENT);
  await store.undo(up.receipt!.id, "undo");
  assert.equal(store.memories.get(a.memory.id)?.autoload, true);
  const again = await store.undo(up.receipt!.id, "redo");
  assert.equal(again.body, "别的内容");
  assert.equal(again.autoload, false, "恢复的是 agent 的内容，带入要主人看过再开");
});

test("回执卡片：带入被关、同时归档了谁都列出来；标题按字符截，不切出半个 emoji", async () => {
  const { store } = setup();
  const old = await store.save({ title: "旧流程", body: "先合 main" }, A, AGENT);
  const neu = await store.save({ title: "新流程", body: "先开分支" }, A, AGENT);
  const on = { ...store.memories.get(neu.memory.id)!, autoload: true, rev: 2 };
  await store.put(on, store.memories.get(neu.memory.id)!, OWNER);
  const up = await store.save(
    { id: neu.memory.id, rev: 2, links: [{ to: old.memory.id, rel: "supersedes" }] },
    A,
    AGENT,
  );
  type View = { summary: string; receipt: { title: string; changes: { label: string; before?: string; after?: string }[] } };
  const v = receiptView(up.receipt!) as View;
  assert.deepEqual(
    v.receipt.changes.find((x) => x.label === "开场带入"),
    { label: "开场带入", before: "开", after: "关（内容改过了，要你看过再打开）" },
  );
  assert.deepEqual(
    v.receipt.changes.find((x) => x.label === "同时归档"),
    { label: "同时归档", after: `「旧流程」（${old.memory.id}）` },
  );
  assert.equal(v.receipt.changes.find((x) => x.label === "关联")?.after, `取代 ${old.memory.id}`);

  const emoji = await store.save({ title: "😀".repeat(40), body: "b", scope: "general" }, A, AGENT);
  const w = receiptView(emoji.receipt!) as View;
  assert.doesNotMatch(w.summary, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "没有落单的半个字");
  assert.equal([...w.summary].length, 45, "「写入记忆：」加 40 个 emoji 一个不少");
});

test("老回执没有取代名单：新建的按当时的取代关联认，撤回时旧的照样回来", async () => {
  const { store, data, reload } = setup();
  const old = await store.save({ title: "旧流程", body: "先合 main" }, A, AGENT);
  const neu = await store.save(
    { title: "新流程", body: "先开分支", links: [{ to: old.memory.id, rel: "supersedes" }] },
    A,
    AGENT,
  );
  // 0.3.3 写下的回执没有 superseded 这一项
  const key = `r.${neu.receipt!.id}`;
  const legacy = structuredClone(data.get(key)) as Record<string, unknown>;
  delete legacy.superseded;
  data.set(key, legacy);
  const cold = reload();
  await cold.undo(neu.receipt!.id, "undo");
  assert.equal(status(cold, old.memory.id), "active");
  await cold.undo(neu.receipt!.id, "redo");
  assert.equal(status(cold, old.memory.id), "archived");
  // 新写的回执带名单，另起进程读回来也认
  const again = reload();
  const up = await again.save({ title: "再新", body: "x", links: [{ to: neu.memory.id, rel: "supersedes" }] }, A, AGENT);
  const third = reload();
  await third.undo(up.receipt!.id, "undo");
  assert.equal(status(third, neu.memory.id), "active");
});
