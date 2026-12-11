# Deskmate 记忆插件

让 agent 记住主人的偏好、项目里的决定和约定。设计见 Deskmate 仓库 `docs/adr-027-记忆插件.md`。

- **agent 用四个工具**：`memory_search`、`memory_get`、`memory_save`、`memory_archive`。装的时候主人点过头，用的时候不再问（清单 `permissions.freeTools`）。
- **写入看得见、能撤回**：`memory_save`、`memory_archive` 的结果带一张回执，对话里画成「写入记忆」卡片，主人能撤回、恢复、看改动。
- **两种范围**：项目记忆只在这个项目的对话里读得到；非项目记忆在哪里都读得到。别的项目的 id 一律回「没有这条」。
- **开场带入**：主人在「记忆」页逐条打开，对话第一轮发出前带给 agent，默认不带，整段 ≤ 4000 字。
- **护栏**：标题 ≤ 40 字、摘要 ≤ 120、正文 ≤ 1500，超了直接拒不截断；像密钥的拒；agent 改不了主人写的；同一个对话一分钟最多写 20 次。
- **存储**：`ctx.data`（申请 16 MB），一条一个键：`m.<id>` 本体、`h.<id>` 最近 5 版、`r.<回执号>` 最近 200 张回执。检索在内存里做（拉丁按词、汉字按两字，BM25 简化版）。

需要 Deskmate 插件接口 2.0（`engines.deskmate: ^2.0`）。清单声明工具、开场带入、免问工具和数据配额。

## 「记忆」页和后台怎么说话

页面在 sandbox iframe 中用 `ctx.call("memory.<方法>", params)` 调用 Node 后台。后台用 `ctx.handle` 登记方法，直接返回结果，失败时抛出错误。
改动后后台广播 `memory.changed`，后台（重新）启动后广播 `memory.ready`。页面收到任一通知会重新调用 `memory.list`。

| 方法（前缀 `memory.`） | 参数 | 返回 |
| --- | --- | --- |
| `list` | — | `{ items, projects, tags, limits }`：所有条目的索引行（含 status、project、projectName、autoload、share、by、useCount、lastUsedAt） |
| `detail` | `{ id }` | `{ memory, links, backlinks, versions }` |
| `search` | `{ query }` | `{ hits: [{ id, score }] }`：所有项目、已归档的都搜，按得分排；项目、标签、种类、状态的筛选由页面在 `list` 上做 |
| `create` | `{ kind, title, hook?, body, tags?, links?, scope: { type: "general" } \| { type: "project", project, name? }, autoload?, share? }` | `{ memory }` |
| `patch` | `{ id, 上面任意字段 }` | `{ memory, budget? }`：打开带入时回 `{ used, limit }`，超了页面当场提示 |
| `setStatus` | `{ id, status: "active" \| "archived" }` | `{ memory }` |
| `remove` | `{ id }` | 只删已归档的，永久删除 |
| `revert` | `{ id, rev }` | 回退到某一版（作为新的一版写入） |
| `renameTag` | `{ from, to }` | 改名或合并标签 |
| `export` | — | `{ files: [{ name, content }] }`：一条一个 Markdown，frontmatter 和 Claude Code 自动记忆兼容 |
| `import` | `{ files: [{ name, content }] }` | `{ imported, skipped }` |

页面调用被拒绝时会显示后台抛出的错误信息。

## 开发

```bash
npm test               # 单测
node scripts/build.mjs # 编到 dist/（产物提交进仓库，Deskmate 直接装）
```
