# Deskmate 记忆插件

让 agent 记住主人的偏好、项目里的决定和约定。设计见 Deskmate 仓库 `docs/adr-027-记忆插件.md`。

- **agent 用四个工具**：`memory_search`、`memory_get`、`memory_save`、`memory_archive`。装的时候主人点过头，用的时候不再问（清单 `permissions.freeTools`）。
- **写入看得见、能撤回**：`memory_save`、`memory_archive` 的结果带一张回执，对话里画成「写入记忆」卡片，主人能撤回、恢复、看改动。agent 顺带做了的事也在卡片上：带入被关掉、另一条被取代归档。内容没变的更新不出卡片、不涨版本。
- **两种范围**：项目记忆只在这个项目的对话里读得到；非项目记忆在哪里都读得到。别的项目的 id 一律回「没有这条」。
- **开场带入**：主人在「记忆」页逐条打开，对话第一轮发出前带给 agent，默认不带，整段 ≤ 4000 字。
- **护栏**：
  - 尺寸：标题 ≤ 40 字、摘要 ≤ 120、正文 ≤ 1500，超了直接拒不截断；标题、摘要、归档原因只能一行。
  - 密钥：标题、摘要、正文、标签、归档原因里像密钥的拒（常见前缀、私钥头、连接串里的口令、`password: …` 这类写法，宁可误拒）。
  - 主人写的：agent 改不了、归档不了，用「取代」也归档不了（关联会存成 related，并告诉 agent 那条还活着）。
  - 开场带入：agent 改了一条设成带入的记忆，带入自动关掉，等主人看过再打开；主人撤回这次改动时带入跟着恢复。
  - 已归档的 agent 改不了；更新不能把标题、正文清空；别的项目的记忆读不到、也关联不上。
  - 频率和总量：同一个对话一分钟最多写 20 次（只数真写的）；同一范围的活跃条数到软上限的 2 倍（项目 400、非项目 600）时拒 agent 的新建，叫它先整理。主人不受这两条限制。
- **存储**：`ctx.data`（申请 16 MB），一条一个键：`m.<id>` 本体、`h.<id>` 最近 5 版、`r.<回执号>` 最近 200 张回执（只存 agent 的改动，主人自己新建、导入的不占名额），`ver` 是数据版本号。永久删除一条记忆时它的历史、回执一起删。盘上读回来的逐项查，一条坏的只丢它自己。
- **检索**：在内存里做，BM25 简化版。先按 NFKC 归一（全角当半角）；拉丁按词，下划线和驼峰另拆子词；汉字按相邻两字（查询只有一个字时才按单字）；查询以拉丁词收尾时这个词另按前缀配。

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
记忆改了（页面自己改、agent 写、回执撤回）命令就 `ctx.emit("memory.changed", { ids?, client? })`：`ids` 是改了哪几条（说不准的不列），`client` 是发起写入的页面自己报的记号。页面的写入都带上 `client`，收到自己的那次忽略；别处的改动重读列表，改到眼前这条才动详情。

回来的结果页面逐项查过再用（`ui/read.ts`）。主人看到的报错是中文：检查参数的那批函数两句都给，agent 看英文、页面看中文。

| 方法（前缀 `memory.`） | 参数 | 返回 |
| --- | --- | --- |
| `list` | — | `{ items, projects, tags, limits, hostProjects }`：所有条目的索引行（含 status、project、projectName、autoload、share、by、useCount、lastUsedAt）；`hostProjects` 是宿主里现有的项目（`ctx.projects.list()` 的 id 和名字），选范围时用，还没有记忆的项目也在里面 |
| `detail` | `{ id }` | `{ memory, links, backlinks, versions }`：`versions` 每项是这一版自己的时间和作者（作者接不上时不给） |
| `search` | `{ query }` | `{ hits: [{ id, score }] }`：所有项目、已归档的都搜，按得分排；项目、标签、种类、状态的筛选由页面在 `list` 上做 |
| `create` | `{ kind, title, hook?, body, tags?, links?, scope: { type: "general" } \| { type: "project", project, name? }, autoload?, share? }` | `{ memory, budget?, superseded? }`：关联可以跨范围；设了「取代」的旧记忆归档，列在 `superseded` |
| `patch` | `{ id, rev?, 上面任意字段 }` | `{ memory, budget?, superseded? }`：打开带入时回 `{ used, limit, dropped }`，放不下的页面按名字提示。带 `rev` 而它已经不是最新的：不写，回 `{ memory: 现在的, conflict: true }`；内容没变回 `{ memory, unchanged: true }`。页面保存只提交改过的字段 |
| `setStatus` | `{ id, status: "active" \| "archived" }` | `{ memory }`；别的值报错 |
| `remove` | `{ id }` | 只删已归档的，永久删除（历史、回执一起） |
| `revert` | `{ id, rev }` | 回退到某一版（作为新的一版写入）：只取标题、摘要、正文、种类、标签、关联，范围、状态、带入、可对外留现在的 |
| `renameTag` | `{ from, to }` | 改名或合并标签，回 `{ changed }`；新名字同样受 24 字上限 |
| `export` | — 或 `{ bundle: true }` | 不带参数：`{ files: [{ name, content }] }`，一条一个 Markdown，frontmatter 和 Claude Code 自动记忆兼容。`{ bundle: true }`：`{ name, content, count }`，全部连成一个 Markdown 文件（页面下载的是这个） |
| `import` | `{ files: [{ name, content }] }` | `{ imported, skipped, notes? }`：一条一个的文件和合集都认 |

写入的方法另收一个可选的 `client`（页面的记号，见上）。`memory.import` 的命令超时在清单里配成 300 秒，`memory.export` 120 秒。

### 导入导出

- **合集的格式**：头一行 `<!-- deskmate-memories v1 boundary=标记 count=N -->`，之后每条记忆前面一行 `<!-- 标记 file=文件名 -->`，接着就是那一条的 frontmatter 和正文。标记挑一个哪条里都没出现过的。
- **导回来认什么**：标题、摘要、正文、种类、标签、范围和项目、批内的关联；状态认「已归档」（原因记成导入时已归档）；「仅自己」认；创建时间认（不在将来的）。
- **不认什么**：开场带入、非项目记忆的可对外——这两样要主人自己重新点，结果里会说有几条；来源一律记成主人写的；使用次数、历史版本不带。
- **去重**：同一个范围里标题和正文都一样的算已经有了，跳过并报出来，同一批文件导两次不会多出一份。
- 带 BOM 的、`---` 前有空行的照常读；太大（64000 字以上）、没有 frontmatter、写的是项目记忆却没有项目号的各报各的原因。写盘失败整条命令报错并说明已经导进几条，不会当成「跳过」。

页面调用被拒绝时会显示命令抛出的错误信息。

## 开发

```bash
npm test      # 单测（src/ 和 ui/ 下的 *.test.ts）
npm run build # 编到 dist/、把工具写进清单（产物提交进仓库，Deskmate 直接装）
node scripts/test-mutations.mjs  # 变异验证：逐个改坏，测试必须失败
```

- 测试共用的假宿主在 `src/testing/`（构建只编 `src/` 顶层的文件，那里的不进 `dist/`）。
- 页面的判断尽量写成不碰 DOM 的函数（`ui/logic.ts`、`ui/format.ts`、`ui/state.ts`、`ui/read.ts`），`ui/page.test.ts` 用真的 `actions` 配一个假后台来测；`ui/events.ts`、`ui/app.ts` 里接事件的那层没有单测。
- 仓库没有装 TypeScript 编译器：测试直接跑 `.ts`，类型错误不会被测试拦下，改类型时把用到的地方都搜一遍。
