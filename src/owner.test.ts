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
  assert.match(r.skipped[1]?.reason ?? "", /^正文超过 1500 字/);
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
