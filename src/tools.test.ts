import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStore } from "./store.ts";
import { memoryTools } from "./tools.ts";

/**
 * 宿主收工具时的规矩（Deskmate server/src/mcp/plugin-tools.ts 的 readPluginTools）：
 * 有一项不合，整组被拒，ctx.tools.register 抛错，插件起不来。0.1.0 就栽在说明超长上。
 */
const HOST = { tools: 32, name: /^[a-z][a-z0-9_]{0,47}$/, description: 1000, title: 40, schema: 8000 };

test("四个工具都在宿主收的范围里：名字、说明、标题、参数结构", () => {
  const tools = memoryTools(new MemoryStore({ write: async () => {} }), () => undefined);
  assert.ok(tools.length <= HOST.tools);
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length, "名字不重");
  for (const t of tools) {
    assert.match(t.name, HOST.name);
    assert.ok(t.description.length > 0 && t.description.length <= HOST.description, `${t.name} 说明 ${t.description.length} 字`);
    assert.ok((t.title ?? "").length <= HOST.title, `${t.name} 标题`);
    const schema = JSON.stringify(t.inputSchema);
    assert.ok(schema.length <= HOST.schema, `${t.name} 参数结构 ${schema.length} 字`);
    assert.ok(["read", "local", "outward"].includes(t.effect));
  }
});
