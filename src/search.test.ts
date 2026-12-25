import assert from "node:assert/strict";
import { test } from "node:test";
import { queryTerms, recencyBoost, tokenize } from "./search.ts";
import { MemoryStore } from "./store.ts";
import type { Memory, Origin } from "./types.ts";

const A: Origin = { audience: "owner", session: "s1", project: "pa" };
const OWNER = { by: "owner" as const };

async function library(items: { title: string; body?: string; hook?: string; tags?: string[] }[]) {
  const store = new MemoryStore({ write: async () => {} }, () => Date.parse("2026-12-10T00:00:00Z"));
  for (const it of items) await store.save({ body: "正文", ...it }, A, OWNER);
  const titles = (query: string) => store.search({ query, limit: 20 }, A).hits.map((h) => h.title);
  return { store, titles };
}

test("切词：索引里拉丁词另拆子词、全角当半角；查询里连着的汉字只用两字词、以拉丁词收尾的带前缀", () => {
  assert.deepEqual(tokenize("memorySave foo_bar ＡＰＩ HTTPServer"), [
    "memorysave",
    "memory",
    "save",
    "foo_bar",
    "foo",
    "bar",
    "api",
    "httpserver",
    "http",
    "server",
  ]);
  assert.deepEqual(queryTerms("部署流程 deplo"), { terms: ["部署", "署流", "流程", "deplo"], prefix: "deplo" });
  assert.deepEqual(queryTerms("流"), { terms: ["流"] }, "孤零零一个汉字才用单字");
  assert.deepEqual(queryTerms("deploy 流程"), { terms: ["deploy", "流程"] }, "以汉字收尾就没有前缀");
  assert.deepEqual(queryTerms("foo_bar"), { terms: ["foo_bar"], prefix: "foo_bar" }, "查询不拆子词");
  assert.deepEqual(queryTerms("，。！🙂"), { terms: [] });
});

test("中文搜索：搜「部署流程」只中沾得上两字词的，不把只沾一个「流」「程」字的全带出来", async () => {
  const { store, titles } = await library([
    { title: "部署流程", body: "先合 main 再发布" },
    { title: "交流群", body: "有事在群里说" },
    { title: "工程规范", body: "提交前跑检查" },
  ]);
  assert.deepEqual(titles("部署流程"), ["部署流程"]);
  assert.equal(store.search({ query: "部署流程" }, A).total, 1, "总数不虚高");
  assert.deepEqual(store.rank("部署流程").length, 1, "主人在页面上搜也一样");
  assert.deepEqual(new Set(titles("流")), new Set(["部署流程", "交流群"]), "单个字照旧按单字搜");
  assert.deepEqual(titles("流程"), ["部署流程"]);
});

test("拉丁词：全角、下划线和驼峰拆出的子词、词的前半截都搜得到；整词相等的排在只配上前缀的前面", async () => {
  const { store, titles } = await library([
    { title: "API foo_bar deployment", body: "memorySave 在 HTTPServer 里" },
    { title: "deploy checklist", body: "上线前逐项过" },
    { title: "无关", body: "memory 另一回事" },
  ]);
  const first = "API foo_bar deployment";
  assert.deepEqual(titles("ＡＰＩ"), [first], "全角");
  assert.deepEqual(titles("foo"), [first], "下划线拆出的子词");
  assert.deepEqual(titles("bar"), [first]);
  assert.deepEqual(titles("save"), [first], "驼峰拆出的子词");
  assert.deepEqual(titles("server"), [first]);
  assert.deepEqual(titles("foo_bar"), [first], "整词照旧");
  assert.deepEqual(new Set(titles("deplo")), new Set(["deploy checklist", first]), "打到一半也有结果");
  assert.deepEqual(titles("deploy"), ["deploy checklist", first], "整词相等的在前");
  assert.deepEqual(store.rank("deplo").length, 2, "主人边打边搜");
  assert.deepEqual(titles("memory_save"), [], "查询不拆子词：不会把只带 memory 的带出来");
  assert.deepEqual(new Set(titles("memory")), new Set([first, "无关"]));
  assert.deepEqual(titles("xyz"), []);
  assert.deepEqual(titles("ploy"), [], "只配前缀，不配中间");
});

test("查询词每次搜索只切一遍，不是每条记忆切一遍", async () => {
  const { store } = await library(Array.from({ length: 60 }, (_, i) => ({ title: `第 ${i} 条`, body: "部署流程说明" })));
  store.rank("预热");
  const real = String.prototype.normalize;
  let calls = 0;
  String.prototype.normalize = function (this: string, ...args: [string?]) {
    calls++;
    return real.apply(this, args);
  } as typeof real;
  try {
    assert.equal(store.rank("部署流程 说明").length, 60);
    assert.equal(calls, 1, "主人搜");
    calls = 0;
    assert.equal(store.search({ query: "部署流程 说明" }, A).total, 60);
    assert.equal(calls, 1, "agent 搜");
  } finally {
    String.prototype.normalize = real;
  }
});

test("最近用过的加分有上限：上次使用时间在将来（改过系统时间）也只按刚用过算", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");
  const used = (iso: string) => recencyBoost({ lastUsedAt: iso } as Memory, now);
  assert.equal(used("2027-12-10T00:00:00Z"), 1.1);
  assert.equal(used("2026-12-10T00:00:00Z"), 1.1);
  assert.ok(Math.abs(used("2026-11-25T00:00:00Z") - 1.05) < 1e-9);
  assert.equal(used("2026-10-01T00:00:00Z"), 1);
  assert.equal(used("不是时间"), 1);
  assert.equal(recencyBoost({} as Memory, now), 1);
});
