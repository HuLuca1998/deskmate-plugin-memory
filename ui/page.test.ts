import assert from "node:assert/strict";
import test from "node:test";
import { importRefusal } from "./logic.ts";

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
