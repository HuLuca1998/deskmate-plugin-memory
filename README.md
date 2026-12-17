# Deskmate 记忆插件

让 agent 记住主人的偏好、项目里的决定和约定。设计见 Deskmate 仓库 `docs/adr-027-记忆插件.md`。

- **agent 用四个工具**：`memory_search`、`memory_get`、`memory_save`、`memory_archive`。装的时候主人点过头，用的时候不再问（清单 `permissions.freeTools`）。
- **写入看得见、能撤回**：`memory_save`、`memory_archive` 的结果带一张回执，对话里画成「写入记忆」卡片，主人能撤回、恢复、看改动。
- **两种范围**：项目记忆只在这个项目的对话里读得到；非项目记忆在哪里都读得到。别的项目的 id 一律回「没有这条」。
- **开场带入**：主人在「记忆」页逐条打开，对话第一轮发出前带给 agent，默认不带，整段 ≤ 4000 字。
- **护栏**：标题 ≤ 40 字、摘要 ≤ 120、正文 ≤ 1500，超了直接拒不截断；像密钥的拒；agent 改不了主人写的；同一个对话一分钟最多写 20 次。
- **存储**：`ctx.data`（申请 16 MB），一条一个键：`m.<id>` 本体、`h.<id>` 最近 5 版、`r.<回执号>` 最近 200 张回执，`ver` 是数据版本号。检索在内存里做（拉丁按词、汉字按两字，BM25 简化版）。

需要 Deskmate 插件接口 3.0（`engines.deskmate: ^3.0`）。清单声明工具（构建时从 `src/tools.ts` 的 `TOOL_SPECS` 生成，别手改）、开场带入、免问工具和数据配额。

## 插件接口 3.0：一组命令，没有常驻进程

`dist/main.js` 导出 `commands`。有调用时 Deskmate 才起插件进程跑一条命令，跑完留 30 秒给紧跟着的调用，没人调就退，所以每条命令在新进程里也跑得对：

| 命令 | 谁调 | 做什么 |
| --- | --- | --- |
| `memory_search` / `memory_get` / `memory_save` / `memory_archive` | agent 调工具 | 来处、哪家 agent 从 `ctx.origin` 拿；写入的结果带回执视图 |
| `receipt` | 主人点回执的撤回 / 恢复 | 参数 `{ action: "undo" \| "redo", receipt }` |
| `context` | 对话开场带入（限时 800 毫秒） | 回 `{ text, items }`，一条没设回 `null` |
| `memory.<方法>` | 「记忆」页 `ctx.call` | 见下一节 |

- **记忆从哪来**：真源是 `ctx.data`。进程里留一份从它建的缓存，每条命令先读一下 `ver`，和缓存对不上（别的进程写过、主人清过数据）就整份重读；写过数据的命令收尾换一个新 `ver`；命令出错时动过的缓存直接丢掉。检索索引头一次搜时才建，开场带入、列表用不着它。
- **限流**：每个对话最近一分钟的写入时间戳存在 `ctx.cache` 的 `writes` 键，跨进程也数得对，过了一分钟的顺手清掉。
- **冷起要多久**（本机 Node 25、宿主的 runner）：开场带入 300 条记忆（含历史、回执约 2 MB）约 100 ms，1000 条（约 6 MB）约 185 ms，其中起进程 + 载入约 60 ms；保温中再调约 1 ms。

## 「记忆」页和命令怎么说话

页面在 sandbox iframe 中用 `ctx.call("memory.<方法>", params)` 跑插件的同名命令，命令直接返回结果，失败时抛出错误。
记忆改了（页面自己改、agent 写、回执撤回）命令就 `ctx.emit("memory.changed")`，页面收到后重新调用 `memory.list`。

| 方法（前缀 `memory.`） | 参数 | 返回 |
| --- | --- | --- |
| `list` | — | `{ items, projects, tags, limits }`：所有条目的索引行（含 status、project、projectName、autoload、share、by、useCount、lastUsedAt） |
| `detail` | `{ id }` | `{ memory, links, backlinks, versions }` |
| `search` | `{ query }` | `{ hits: [{ id, score }] }`：所有项目、已归档的都搜，按得分排；项目、标签、种类、状态的筛选由页面在 `list` 上做 |
| `create` | `{ kind, title, hook?, body, tags?, links?, scope: { type: "general" } \| { type: "project", project, name? }, autoload?, share? }` | `{ memory, budget? }` |
| `patch` | `{ id, 上面任意字段 }` | `{ memory, budget? }`：打开带入时回 `{ used, limit }`，超了页面当场提示 |
| `setStatus` | `{ id, status: "active" \| "archived" }` | `{ memory }` |
| `remove` | `{ id }` | 只删已归档的，永久删除 |
| `revert` | `{ id, rev }` | 回退到某一版（作为新的一版写入） |
| `renameTag` | `{ from, to }` | 改名或合并标签 |
| `export` | — | `{ files: [{ name, content }] }`：一条一个 Markdown，frontmatter 和 Claude Code 自动记忆兼容 |
| `import` | `{ files: [{ name, content }] }` | `{ imported, skipped }` |

页面调用被拒绝时会显示命令抛出的错误信息。

## 开发

```bash
npm test      # 单测
npm run build # 编到 dist/、把工具写进清单（产物提交进仓库，Deskmate 直接装）
node scripts/test-mutations.mjs  # 变异验证：逐个改坏，测试必须失败
```
