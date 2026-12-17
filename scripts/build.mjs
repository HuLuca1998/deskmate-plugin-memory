#!/usr/bin/env node
/**
 * 零依赖构建脚本：用 Node 25 原生 stripTypeScriptTypes 把 src/*.ts 和 ui/*.ts 编成干净 ESM 产物落入 dist/，
 * 并复制 HTML/CSS 静态资源。产物提交进仓库供 Deskmate 直接热安装（docs/rules/16-plugins.md）。
 * 插件接口 3.0 的工具静态写在清单里：从编好的 dist/tools.js 取 TOOL_SPECS 写进 deskmate-plugin.json 的 tools，不手抄。
 */
import fs from "node:fs";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const DIST_UI = path.join(DIST, "ui");

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST_UI, { recursive: true });

function compileTs(srcPath, outPath) {
  const code = fs.readFileSync(srcPath, "utf8");
  const stripped = stripTypeScriptTypes(code, { mode: "transform" })
    // 把相对引用里的 .ts 后缀改写成 .js，让浏览器与沙箱宿主页面直接加载 ESM
    .replace(/(from\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2")
    .replace(/(import\s+["']\.[^"']+)\.ts(["'])/g, "$1.js$2");
  fs.writeFileSync(outPath, stripped);
}

for (const file of fs.readdirSync(path.join(ROOT, "src"))) {
  if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
  compileTs(
    path.join(ROOT, "src", file),
    path.join(DIST, file.replace(/\.ts$/, ".js")),
  );
}

for (const file of fs.readdirSync(path.join(ROOT, "ui"))) {
  const srcPath = path.join(ROOT, "ui", file);
  if (file.endsWith(".ts") && !file.endsWith(".test.ts")) {
    compileTs(srcPath, path.join(DIST_UI, file.replace(/\.ts$/, ".js")));
  } else if (file.endsWith(".html") || file.endsWith(".css")) {
    fs.copyFileSync(srcPath, path.join(DIST_UI, file));
  }
}

const MANIFEST = path.join(ROOT, "deskmate-plugin.json");
const { TOOL_SPECS } = await import(pathToFileURL(path.join(DIST, "tools.js")).href);
const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
const next = {};
// tools 放在 permissions 后面，别的键原样保序
for (const [key, value] of Object.entries(manifest)) {
  if (key === "tools") continue;
  next[key] = value;
  if (key === "permissions") next.tools = TOOL_SPECS;
}
if (!("tools" in next)) next.tools = TOOL_SPECS;
fs.writeFileSync(MANIFEST, `${JSON.stringify(next, null, 2)}\n`);

console.log("Built deskmate-plugin-memory into dist/ and tools into deskmate-plugin.json");
