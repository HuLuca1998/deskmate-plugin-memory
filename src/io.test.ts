import assert from "node:assert/strict";
import { test } from "node:test";
import { importFiles } from "./io.ts";
import { commands } from "./main.ts";
import { cachedStore, forgetCache } from "./runtime.ts";
import { MemoryStore } from "./store.ts";

const file = (name: string, body: string, extra = "") => ({
  name: `${name}.md`,
  content: `---\nname: ${JSON.stringify(name)}\nmetadata:\n  type: reference\n${extra}---\n\n${body}\n`,
});

test("导入时写盘失败：不当成「跳过」吞掉，整条命令抛错并说明导进了几条；缓存作废，下一条按盘上的来", async () => {
  // 直接调：第 2 条起本体写不进去
  let writes = 0;
  const store = new MemoryStore({
    write: async (k) => {
      if (k.startsWith("m.") && ++writes > 1) throw new Error("quota");
    },
  });
  await assert.rejects(
    importFiles(store, [file("一", "正文一"), file("二", "正文二"), file("三", "正文三")]),
    /前面 1 条已导入.*quota/,
  );

  // 经命令走：命令抛了，runtime 才会作废缓存
  forgetCache();
  const disk: Record<string, unknown> = {};
  let n = 0;
  const ctx = {
    data: {
      get: async () => structuredClone(disk),
      read: async (k: string) => structuredClone(disk[k] ?? null),
      write: async (k: string, v: unknown) => {
        if (k.startsWith("m.") && ++n > 1) throw new Error("quota");
        if (v === null) delete disk[k];
        else disk[k] = structuredClone(v);
      },
    },
    cache: { read: async () => null, write: async () => {} },
    origin: null,
    emit: async () => {},
  };
  const run = commands["memory.import"];
  assert.ok(run);
  await assert.rejects(run({ files: [file("一", "正文一"), file("二", "正文二")] }, ctx as never), /quota/);
  assert.equal(cachedStore(), undefined, "内存里多出来的那条不能留着");
  const list = commands["memory.list"];
  assert.ok(list);
  const got = (await list(null, ctx as never)) as { items: { title: string }[] };
  assert.deepEqual(got.items.map((i) => i.title), ["一"], "列表和盘上一致");
});

test("导入：文件本身不合格的照旧跳过并报原因，不影响别的", async () => {
  const store = new MemoryStore({ write: async () => {} });
  const r = await importFiles(store, [file("好的", "正文"), file("太长", "字".repeat(1501))]);
  assert.equal(r.imported, 1);
  assert.deepEqual(r.skipped.map((s) => s.name), ["太长.md"]);
});
