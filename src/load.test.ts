import assert from "node:assert/strict";
import { test } from "node:test";
import { autoloadFor } from "./context.ts";
import * as owner from "./owner.ts";
import { readMemory } from "./read.ts";
import { MemoryStore } from "./store.ts";
import type { Memory, Origin } from "./types.ts";

/** 盘上读回来的东西（硬规矩 4）：一条坏的只丢它自己，别的照常能用 */

const NONE: Origin = { audience: "owner" };
const PA: Origin = { audience: "owner", project: "pa" };
const AGENT = { by: "agent" as const, agent: "codex", session: "s1" };

const good = (over: Partial<Memory> = {}): Memory => ({
  id: "m-good01",
  kind: "user",
  title: "好的一条",
  hook: "摘要",
  body: "正文",
  scope: { type: "general" },
  tags: ["a"],
  links: [],
  autoload: true,
  share: "private",
  source: { by: "owner" },
  status: "active",
  rev: 2,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  useCount: 3,
  ...over,
});

function loaded(all: Record<string, unknown>) {
  const disk = new Map<string, unknown>(Object.entries(all));
  const store = new MemoryStore(
    {
      write: async (k, v) => {
        if (v === null) disk.delete(k);
        else disk.set(k, structuredClone(v));
      },
    },
    () => Date.parse("2026-12-10T00:00:00Z"),
  );
  store.load(all);
  return { store, disk };
}

test("读回坏数据：缺来源、缺时间、种类不认、标签和关联里混着别的，都补成能用的；列表、搜索、详情、开场带入不抛", async () => {
  const { store } = loaded({
    "m.m-good01": good(),
    "m.m-nosrc1": {
      id: "m-nosrc1",
      title: "没有来源的",
      body: "部署流程",
      rev: 1.9,
      scope: { type: "general" },
      kind: "nope",
      tags: [1, "x", null, "x", ""],
      links: [null, { to: "bad" }, { to: "m-good01" }, { to: "m-good01", rel: "weird" }, { to: "m-good01", rel: "supersedes" }],
      autoload: "yes",
      useCount: -4,
      lastUsedAt: "不是时间",
    },
    "m.m-broken": "一段字符串",
    "m.m-notitl": { id: "m-notitl", body: "b", rev: 1, scope: { type: "general" }, tags: [], links: [] },
  });
  assert.deepEqual([...store.memories.keys()].sort(), ["m-good01", "m-nosrc1"]);
  const m = store.memories.get("m-nosrc1");
  assert.deepEqual(m?.source, { by: "agent" }, "来源缺了当 agent 写的");
  assert.equal(m?.kind, "reference");
  assert.deepEqual(m?.tags, ["x"]);
  assert.deepEqual(m?.links, [
    { to: "m-good01", rel: "related" },
    { to: "m-good01", rel: "supersedes" },
  ]);
  assert.equal(m?.autoload, false);
  assert.equal(m?.useCount, 0);
  assert.equal(m?.rev, 1);
  assert.equal(m?.lastUsedAt, undefined);
  assert.equal(m?.createdAt, "2026-12-10T00:00:00.000Z", "时间缺了补现在");
  assert.equal(m?.updatedAt, "2026-12-10T00:00:00.000Z");

  const list = owner.list(store);
  assert.deepEqual(list.items.map((i) => i.by).sort(), ["agent", "owner"]);
  assert.equal(store.search({}, NONE).total, 2, "空查询按更新时间排也不抛");
  assert.equal(store.search({ query: "部署" }, NONE).hits[0]?.id, "m-nosrc1");
  assert.equal(store.get(["m-nosrc1"], NONE)[0]?.links.length, 2);
  assert.deepEqual(autoloadFor(store, NONE, false)?.items.map((i) => i.id), ["m-good01"]);
  assert.equal(owner.detail(store, "m-nosrc1").memory.title, "没有来源的");
});

test("读回坏数据：范围不成形的整条丢，不猜成非项目；键名和里面的 id 对不上的不要", () => {
  const { store } = loaded({
    "m.m-noproj": good({ id: "m-noproj", scope: { type: "project" } as never }),
    "m.m-empty1": good({ id: "m-empty1", scope: { type: "project", project: "" } }),
    "m.m-nosco1": { ...good({ id: "m-nosco1" }), scope: "general" },
    "m.m-aaaaaa": good({ id: "m-bbbbbb" }),
    "m.m-inproj": good({ id: "m-inproj", scope: { type: "project", project: "pa", name: 7 as never } }),
  });
  assert.deepEqual([...store.memories.keys()], ["m-inproj"]);
  assert.deepEqual(store.memories.get("m-inproj")?.scope, { type: "project", project: "pa" });
  assert.equal(store.search({}, NONE).total, 0, "没有项目的来处读不到项目记忆");
  assert.equal(store.search({}, PA).total, 1);
  assert.equal(readMemory({ ...good(), id: "m-TOOBAD" }), undefined, "id 格式不对");
});

test("可见范围：项目记忆缺了项目号，没有项目的来处也读不到（不能是 undefined === undefined）", () => {
  const { store } = loaded({});
  const odd = good({ id: "m-oddone", scope: { type: "project" } as never });
  assert.equal(store.visible(odd, NONE), false);
  assert.equal(store.visible(good({ scope: { type: "project", project: "pa" } }), PA), true);
  assert.equal(store.visible(good(), NONE), true);
});

test("读回坏数据：历史里坏的那版丢掉、别的记忆的不要；回执前后认不出的丢掉，撤回它等于「太早了」", async () => {
  const a = good({ id: "m-good01", source: { by: "agent" } });
  const { store } = loaded({
    "m.m-good01": a,
    "h.m-good01": [
      null,
      { rev: 1, at: "2026-12-01T00:00:00.000Z", by: { by: "owner" }, memory: good({ rev: 1, body: "旧正文" }) },
      { rev: 1, at: "x", by: null, memory: good({ id: "m-other1" }) },
      { rev: 1, memory: { id: "m-good01" } },
    ],
    "h.m-bad001": "不是数组",
    "r.rok": { id: "rok", memory: "m-good01", action: "update", before: good({ rev: 1, body: "旧正文" }), after: a, at: "2026-12-02T00:00:00.000Z" },
    "r.rbad": { id: "rbad", memory: "m-good01", action: "update", before: null, after: { id: "m-good01" }, at: "x" },
    "r.rwho": { id: "rwho", memory: "m-zzzzzz", action: "create", before: null, after: a, at: "x" },
    "r.rkey": { id: "another", memory: "m-good01", action: "create", before: null, after: a, at: "x" },
    "r.ract": { id: "ract", memory: "m-good01", action: "drop", before: null, after: a, at: "x" },
  });
  const vs = store.versions("m-good01");
  assert.equal(vs.length, 1);
  assert.equal(vs[0]?.memory.body, "旧正文");
  assert.equal(owner.detail(store, "m-good01").versions.length, 1);
  for (const bad of ["rbad", "rwho", "rkey", "another", "ract"])
    await assert.rejects(store.undo(bad, "undo"), /too old/, bad);
  const back = await store.undo("rok", "undo");
  assert.equal(back.body, "旧正文");
});

test("回执只留最近 200 张：冷起后按回执自己的时间挤掉最早的，不看宿主给键的顺序", async () => {
  const a = good({ id: "m-good01", source: { by: "agent" }, scope: { type: "project", project: "pa" } });
  const all: Record<string, unknown> = { "m.m-good01": a };
  // 键的顺序故意倒着：最新的排最前，最早的（r000）排最后
  for (let i = 199; i >= 0; i--) {
    const id = `r${String(i).padStart(3, "0")}`;
    all[`r.${id}`] = {
      id,
      memory: a.id,
      action: "create",
      before: null,
      after: a,
      at: new Date(Date.parse("2026-12-01T00:00:00Z") + i * 1000).toISOString(),
    };
  }
  const { store, disk } = loaded(all);
  await store.save({ title: "新的一条", body: "b" }, PA, AGENT);
  assert.equal([...disk.keys()].filter((k) => k.startsWith("r.")).length, 200);
  assert.equal(disk.has("r.r000"), false, "最早的那张被挤掉");
  assert.equal(disk.has("r.r199"), true, "最新的还在");
});

test("老版本「永久删除」留在盘上的回执和历史：下一条命令冷起时清掉，盘上再搜不到那段正文；还在的记忆的不动", async () => {
  const { host } = await import("./testing/fake-host.ts");
  const h = host();
  const kept = good({ id: "m-good01", source: { by: "agent" } });
  const gone = good({ id: "m-gone01", body: "不想留的内容XYZ", source: { by: "agent" } });
  Object.assign(h.data, {
    "m.m-good01": kept,
    "r.rkeep": { id: "rkeep", memory: "m-good01", action: "create", before: null, after: kept, at: "2026-12-01T00:00:00.000Z" },
    "h.m-good01": [{ rev: 1, at: "2026-12-01T00:00:00.000Z", by: { by: "agent" }, memory: good({ rev: 1 }) }],
    // m.m-gone01 已经被 0.3.1 的「永久删除」删了，这两样留着
    "r.rgone": { id: "rgone", memory: "m-gone01", action: "update", before: gone, after: gone, at: "2026-12-01T00:00:00.000Z" },
    "h.m-gone01": [{ rev: 1, at: "2026-12-01T00:00:00.000Z", by: { by: "agent" }, memory: gone }],
    // 记忆还在盘上、只是读不出来（坏了）：它的回执不算没人要的
    "m.m-bad001": { id: "m-bad001", title: 7 },
    "r.rbad": { id: "rbad", memory: "m-bad001", action: "create", before: null, after: good({ id: "m-bad001" }), at: "x" },
    ver: "v0",
  });
  assert.match(JSON.stringify(h.data), /不想留的内容XYZ/);
  await h.page("list");
  assert.doesNotMatch(JSON.stringify(h.data), /不想留的内容XYZ/);
  assert.deepEqual(
    Object.keys(h.data).filter((k) => k !== "ver").sort(),
    ["h.m-good01", "m.m-bad001", "m.m-good01", "r.rbad", "r.rkeep"],
  );
  assert.notEqual(h.data.ver, "v0", "写过就换版本号");
});
