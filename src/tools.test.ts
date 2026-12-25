import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { TOOL_SPECS } from "./tools.ts";

/**
 * 宿主收工具时的规矩（Deskmate server/src/mcp/plugin-tools.ts 的 readPluginTools）：
 * 插件接口 3.0 工具写在清单里（contract/plugins/commands.ts 的 readToolSpec）：有一项不合，清单装不上。0.1.0 就栽在说明超长上。
 */
const HOST = { tools: 32, name: /^[a-z][a-z0-9_]{0,47}$/, description: 1000, title: 40, schema: 8000 };

test("四个工具都在宿主收的范围里：名字、说明、标题、参数结构", () => {
  const tools = TOOL_SPECS;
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

test("清单：tools 和源码里的 TOOL_SPECS 一样（构建生成的，别手改）；接口 3.0；免问的都是自己的工具", () => {
  const m = JSON.parse(fs.readFileSync(new URL("../deskmate-plugin.json", import.meta.url), "utf8"));
  assert.deepEqual(m.tools, JSON.parse(JSON.stringify(TOOL_SPECS)), "清单的 tools 过期了：跑 npm run build");
  assert.equal(m.engines.deskmate, "^3.0");
  assert.equal(m.permissions.tools, true);
  assert.equal(m.permissions.context, true);
  for (const name of m.permissions.freeTools) assert.ok(TOOL_SPECS.some((t) => t.name === name), name);
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(m.version, pkg.version);
});

test("命令：每个工具都有同名命令，约定的 context、receipt 也在", async () => {
  const { commands } = await import("./main.ts");
  for (const t of TOOL_SPECS) assert.equal(typeof commands[t.name], "function", t.name);
  assert.equal(typeof commands.context, "function");
  assert.equal(typeof commands.receipt, "function");
  for (const op of ["list", "detail", "search", "create", "patch", "setStatus", "remove", "revert", "renameTag", "export", "import"])
    assert.equal(typeof commands[`memory.${op}`], "function", op);
});

test("清单：导入、导出配了比默认 30 秒长的命令超时，名字对得上真有的命令，在宿主收的 1～600 秒里", async () => {
  const m = JSON.parse(fs.readFileSync(new URL("../deskmate-plugin.json", import.meta.url), "utf8"));
  const { commands } = await import("./main.ts");
  const timeouts = m.commands as Record<string, { timeout: number }>;
  assert.ok(timeouts["memory.import"].timeout >= 120, "大批量导入");
  assert.ok(timeouts["memory.export"].timeout > 30);
  for (const [name, opts] of Object.entries(timeouts)) {
    assert.equal(typeof commands[name], "function", name);
    assert.match(name, /^[a-z][a-zA-Z0-9._-]{0,63}$/);
    assert.ok(Number.isInteger(opts.timeout) && opts.timeout >= 1 && opts.timeout <= 600, name);
    assert.deepEqual(Object.keys(opts), ["timeout"]);
  }
});

test("工具的参数说明里写着默认值和新建必填的那几项：agent 不用从报错里学", () => {
  const props = (name: string) =>
    (TOOL_SPECS.find((t) => t.name === name)?.inputSchema as { properties: Record<string, { description?: string }> }).properties;
  const save = props("memory_save");
  assert.match(save.title?.description ?? "", /Required when creating/);
  assert.match(save.body?.description ?? "", /Required when creating/);
  assert.match(save.hook?.description ?? "", /Default: the first line of body/);
  assert.match(save.kind?.description ?? "", /Default project/);
  assert.match(props("memory_search").limit?.description ?? "", /Default 10/);
});
