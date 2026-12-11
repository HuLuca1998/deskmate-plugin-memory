import assert from "node:assert/strict";
import test from "node:test";
import {
  applySearchAndSort,
  buildActiveFilterChips,
  charCount,
  computeFacetCounts,
  computeOrganizeNotice,
  defaultFilter,
  deriveProjects,
  esc,
  filterItems,
  filterProjectsForSidebar,
  filterTagsForSidebar,
  formatAbsoluteTime,
  formatBudgetNotice,
  formatRelativeTime,
  hasActiveFilters,
  highlightText,
  isStaleItem,
  normalizeTag,
  parseSearchQuery,
  parseTagInput,
  projectDisplayName,
  removeQueryTag,
  renderMarkdownPreview,
  selectVisibleItems,
  STALE_DAYS,
} from "./logic.ts";
import { MemoryClient } from "./rpc.ts";
import { DEFAULT_LIMITS, type MemoryListItem, type PageContext } from "./types.ts";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const DAY = 86_400_000;

function makeItem(over: Partial<MemoryListItem> = {}): MemoryListItem {
  return {
    id: "m-aaaaaa",
    kind: "feedback",
    title: "测试标题",
    hook: "测试摘要",
    tags: ["dev"],
    scope: "general",
    updatedAt: new Date(NOW - 3_600_000).toISOString(),
    status: "active",
    autoload: false,
    share: "private",
    by: "owner",
    useCount: 2,
    lastUsedAt: new Date(NOW - 2 * DAY).toISOString(),
    createdAt: new Date(NOW - 10 * DAY).toISOString(),
    ...over,
  };
}

test("charCount 按码点计字、esc 正确转义", () => {
  assert.equal(charCount("你好ab"), 4);
  assert.equal(charCount("🚀测试"), 3);
  assert.equal(esc('<script>"&\'</script>'), "&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;");
});

test("projectDisplayName：优先 projectName，无名时取 id 末段", () => {
  assert.equal(projectDisplayName("/Users/luca/work/deskmate", "Deskmate"), "Deskmate");
  assert.equal(projectDisplayName("/Users/luca/work/live-relay/"), "live-relay");
  assert.equal(projectDisplayName("C:\\repo\\billing-svc"), "billing-svc");
  assert.equal(projectDisplayName("ws:alpha:payments"), "payments");
  assert.equal(projectDisplayName("550e8400-e29b-41d4-a716-446655440000"), "55440000");
  assert.equal(projectDisplayName("p_desk"), "p_desk");
});

test("标签归一化与解析：去 #、小写、去重、受上限约束", () => {
  assert.equal(normalizeTag("  #Release_V1! "), "release_v1");
  assert.equal(normalizeTag("中文 标签"), "中文-标签");
  const parsed = parseTagInput("#Dev, UI，  #dev  release  超长标签名称一二三四五六七八九十", ["dev"], 3, 12);
  assert.deepEqual(parsed, ["dev", "ui", "release"]);
});

test("搜索框 #标签 解析与移除", () => {
  assert.deepEqual(parseSearchQuery("#Release #dev 正式版 #DEV pkill"), {
    text: "正式版 pkill",
    tags: ["release", "dev"],
    terms: ["正式版", "pkill"],
  });
  assert.deepEqual(parseSearchQuery("#billing"), {
    text: "",
    tags: ["billing"],
    terms: [],
  });
  // 非词首的 # 不误当标签
  assert.deepEqual(parseSearchQuery("issue#123 #api"), {
    text: "issue#123",
    tags: ["api"],
    terms: ["issue#123"],
  });
  assert.equal(removeQueryTag("#dev 正式版 #release", "dev"), "正式版 #release");
  assert.equal(removeQueryTag("#Release", "release"), "");
});

test("命中高亮：支持英文大小写、中文切词、重叠合并与 XSS 转义", () => {
  assert.equal(
    highlightText("别关正式版 Deskmate <tag>", "deskmate 正式版"),
    '别关<mark class="hl">正式版</mark> <mark class="hl">Deskmate</mark> &lt;tag&gt;',
  );
  // 重叠关键词合并，不嵌套 mark
  assert.equal(
    highlightText("Deskmate 插件", "Desk kmate"),
    '<mark class="hl">Deskmate</mark> 插件',
  );
  // 中文词组非连续出现时按两字切词高亮
  assert.equal(
    highlightText("结算对账流程与补单脚本", "对账脚本"),
    '结算<mark class="hl">对账</mark>流程与补单<mark class="hl">脚本</mark>',
  );
  assert.equal(highlightText("<b>原始</b>", ""), "&lt;b&gt;原始&lt;/b&gt;");
});

test("90 天久未用判定：归档不算久未用，无 lastUsedAt 回退到 updatedAt", () => {
  const recent = makeItem({ lastUsedAt: new Date(NOW - 30 * DAY).toISOString() });
  const stale = makeItem({ lastUsedAt: new Date(NOW - (STALE_DAYS + 1) * DAY).toISOString() });
  const staleFallback = makeItem({
    lastUsedAt: undefined,
    updatedAt: new Date(NOW - 95 * DAY).toISOString(),
  });
  const archivedOld = makeItem({
    status: "archived",
    lastUsedAt: new Date(NOW - 200 * DAY).toISOString(),
  });

  assert.equal(isStaleItem(recent, NOW), false);
  assert.equal(isStaleItem(stale, NOW), true);
  assert.equal(isStaleItem(staleFallback, NOW), true);
  assert.equal(isStaleItem(archivedOld, NOW), false);
});

test("分面计数与多维度叠加筛选（范围 × 状态 × 种类 × 来源 × 多选标签 × 搜索交集）", () => {
  const items: MemoryListItem[] = [
    makeItem({
      id: "m-000001",
      kind: "user",
      scope: "general",
      by: "owner",
      tags: ["style", "workflow"],
      share: "private",
      updatedAt: "2026-12-09T10:00:00.000Z",
    }),
    makeItem({
      id: "m-000002",
      kind: "project",
      scope: "project",
      project: "p_desk",
      projectName: "Deskmate",
      by: "agent",
      tags: ["release", "style"],
      share: "peer",
      updatedAt: "2026-12-08T10:00:00.000Z",
    }),
    makeItem({
      id: "m-000003",
      kind: "reference",
      scope: "project",
      project: "p_desk",
      projectName: "Deskmate",
      by: "agent",
      tags: ["docs", "release"],
      share: "peer",
      lastUsedAt: new Date(NOW - 100 * DAY).toISOString(),
      updatedAt: "2026-12-07T10:00:00.000Z",
    }),
    makeItem({
      id: "m-000004",
      kind: "feedback",
      scope: "project",
      project: "p_old",
      projectName: "OldRepo",
      status: "archived",
      tags: ["legacy", "release"],
      share: "private",
      updatedAt: "2026-12-06T10:00:00.000Z",
    }),
  ];
  const projects = deriveProjects(items, [{ id: "p_desk", name: "Deskmate", count: 2 }]);
  assert.deepEqual(
    projects.map((p) => `${p.id}:${p.name}:${p.count}`),
    ["p_desk:Deskmate:2", "p_old:OldRepo:0"],
  );

  // 默认态分面计数
  const base = defaultFilter();
  assert.equal(hasActiveFilters(base), false);
  const f0 = computeFacetCounts(items, projects, base, "", null, NOW);
  assert.equal(f0.scopeAll, 3);
  assert.equal(f0.scopeGeneral, 1);
  assert.equal(f0.byProject.p_desk, 2);
  assert.equal(f0.byProject.p_old, 0);
  assert.equal(f0.status.active, 3);
  assert.equal(f0.status.archived, 1);
  assert.equal(f0.status.stale, 1);
  assert.equal(f0.peerOnly, 2);
  assert.equal(f0.bySource.owner, 1);
  assert.equal(f0.bySource.agent, 2);

  // 选中项目 p_desk 后：种类、来源、状态、标签计数只算 p_desk，但范围自身计数仍反映其它条件下的各项目
  const projFilter = { ...base, scope: { type: "project" as const, project: "p_desk" } };
  const fProj = computeFacetCounts(items, projects, projFilter, "", null, NOW);
  assert.equal(fProj.scopeAll, 3);
  assert.equal(fProj.scopeGeneral, 1);
  assert.equal(fProj.byProject.p_desk, 2);
  assert.equal(fProj.kindAll, 2);
  assert.equal(fProj.byKind.user, 0);
  assert.equal(fProj.byKind.project, 1);
  assert.equal(fProj.byKind.reference, 1);
  assert.equal(fProj.bySource.owner, 0);
  assert.equal(fProj.bySource.agent, 2);

  // 标签多选 AND + 选中标签排最前
  const tagFilter = { ...base, tags: ["release", "style"] };
  assert.deepEqual(
    filterItems(items, tagFilter, NOW).map((x) => x.id),
    ["m-000002"],
  );
  const fTag = computeFacetCounts(items, projects, tagFilter, "", null, NOW);
  assert.deepEqual(
    fTag.tags.slice(0, 2).map((t) => `${t.tag}:${t.selected}:${t.count}`),
    ["release:true:1", "style:true:1"],
  );
  assert.equal(fTag.tags.find((t) => t.tag === "docs")?.count, 0);

  // 搜索框里的 #tag 与左栏筛选叠加，并和后端 search hits 取交集按得分排
  const hits = [
    { id: "m-000003", score: 5.0 },
    { id: "m-000002", score: 2.0 },
    { id: "m-000004", score: 9.0 },
  ];
  const res1 = selectVisibleItems(items, base, "#release 规范", hits, NOW);
  assert.deepEqual(res1.map((x) => x.id), ["m-000003", "m-000002"]);

  // 切到已归档状态时，同一批 hits 命中已归档条目
  const resArchived = selectVisibleItems(
    items,
    { ...base, status: "archived" },
    "#release 规范",
    hits,
    NOW,
  );
  assert.deepEqual(resArchived.map((x) => x.id), ["m-000004"]);

  // 生效筛选小标签包含左栏和搜索框的 #tag
  const chips = buildActiveFilterChips(
    { ...base, scope: { type: "project", project: "p_desk" }, kind: "project", tags: ["style"] },
    projects,
    "#release 规范",
  );
  assert.deepEqual(
    chips.map((c) => `${c.kind}:${c.label}`),
    ["scope:Deskmate", "kind:项目约定", "tag:#style", "tag:#release"],
  );
});

test("左栏项目过滤与折叠（>6 折叠、始终保留选中项目、支持搜索）", () => {
  const projects = Array.from({ length: 10 }, (_, i) => ({
    id: `/work/proj-${i + 1}`,
    name: i === 9 ? undefined : `Project ${i + 1}`,
    count: 10 - i,
  }));
  const counts: Record<string, number> = {};
  for (const p of projects) counts[p.id] = p.count;

  const collapsed = filterProjectsForSidebar(projects, counts, "", "/work/proj-10", false, 6);
  assert.equal(collapsed.showSearch, true);
  assert.equal(collapsed.visible.length, 6);
  assert.equal(collapsed.hiddenCount, 4);
  assert.ok(collapsed.visible.some((p) => p.id === "/work/proj-10"), "选中项目不被折叠隐藏");

  const searched = filterProjectsForSidebar(projects, counts, "proj-10", null, false, 6);
  assert.deepEqual(searched.visible.map((p) => p.id), ["/work/proj-10"]);
  assert.equal(searched.hiddenCount, 0);

  const expanded = filterProjectsForSidebar(projects, counts, "", null, true, 6);
  assert.equal(expanded.visible.length, 10);
  assert.equal(expanded.hiddenCount, 0);
});

test("左栏标签搜索与折叠：选中项始终排前面", () => {
  const tags = Array.from({ length: 16 }, (_, i) => ({
    tag: `tag-${String(i).padStart(2, "0")}`,
    count: 16 - i,
    selected: i === 0 || i === 1,
  }));
  const view = filterTagsForSidebar(tags, "", false, 6);
  assert.equal(view.visible.length, 6);
  assert.equal(view.hiddenCount, 10);
  assert.deepEqual(
    view.visible.slice(0, 2).map((t) => t.tag),
    ["tag-00", "tag-01"],
  );

  const searched = filterTagsForSidebar(tags, "#tag-15", false, 6);
  assert.deepEqual(searched.visible.map((t) => t.tag), ["tag-15"]);
});

test("搜索合并与排序：按分数降序，未搜索按 updatedAt 降序，无 hits 时回退本地匹配", () => {
  const a = makeItem({ id: "m-00000a", title: "早一点", updatedAt: "2026-12-01T00:00:00.000Z" });
  const b = makeItem({ id: "m-00000b", title: "晚一点", updatedAt: "2026-12-09T00:00:00.000Z" });

  assert.deepEqual(
    applySearchAndSort([a, b], "", null).map((x) => x.id),
    ["m-00000b", "m-00000a"],
  );

  const hits = [
    { id: a.id, score: 4.5 },
    { id: b.id, score: 1.2 },
  ];
  assert.deepEqual(
    applySearchAndSort([a, b], "早", hits).map((x) => x.id),
    ["m-00000a", "m-00000b"],
  );

  assert.deepEqual(
    applySearchAndSort([a, b], "早一点", null).map((x) => x.id),
    ["m-00000a"],
  );
});

test("整理提示：软上限优先于久未用，已在久未用视图不重复提示", () => {
  const stale = makeItem({ lastUsedAt: new Date(NOW - 100 * DAY).toISOString() });
  const notice1 = computeOrganizeNotice([stale], [], DEFAULT_LIMITS, defaultFilter(), NOW);
  assert.equal(notice1?.kind, "stale");

  const notice2 = computeOrganizeNotice(
    [stale],
    [],
    DEFAULT_LIMITS,
    { ...defaultFilter(), status: "stale" },
    NOW,
  );
  assert.equal(notice2, null);

  const notice3 = computeOrganizeNotice(
    [stale],
    [{ id: "p_big", name: "Big", count: 205 }],
    DEFAULT_LIMITS,
    defaultFilter(),
    NOW,
  );
  assert.equal(notice3?.kind, "softLimit");
  assert.deepEqual(notice3?.targetScope, { type: "project", project: "p_big" });
});

test("时间格式化与预算提示", () => {
  assert.equal(formatRelativeTime(undefined, NOW), "从未");
  assert.equal(formatRelativeTime(new Date(NOW - 20_000).toISOString(), NOW), "刚刚");
  assert.equal(formatRelativeTime(new Date(NOW - 5 * 60_000).toISOString(), NOW), "5 分钟前");
  assert.equal(formatRelativeTime(new Date(NOW - 3 * 3_600_000).toISOString(), NOW), "3 小时前");
  assert.equal(formatRelativeTime(new Date(NOW - DAY).toISOString(), NOW), "昨天");
  assert.equal(formatRelativeTime(new Date(NOW - 12 * DAY).toISOString(), NOW), "12 天前");
  assert.equal(formatRelativeTime(new Date(NOW - 65 * DAY).toISOString(), NOW), "2 个月前");
  assert.match(formatRelativeTime("2024-05-01T00:00:00.000Z", NOW), /^2024-05-01$/);
  assert.match(formatAbsoluteTime("2026-12-10T08:05:00.000Z"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

  assert.equal(formatBudgetNotice({ used: 1200, limit: 4000 }).level, "ok");
  assert.equal(formatBudgetNotice({ used: 3850, limit: 4000 }).level, "warn");
  assert.equal(formatBudgetNotice({ used: 4200, limit: 4000 }).level, "danger");
});

test("Markdown 预览渲染：转义 HTML 并把 [[m-xxxxxx]] 渲染成可点击标题按钮", () => {
  const html = renderMarkdownPreview(
    "## 规则\n\n- 不要执行 `<script>`\n- 参考 **[[m-abc123]]** 和 `make verify`",
    (id) => (id === "m-abc123" ? "别关正式版" : undefined),
  );
  assert.match(html, /<h4>规则<\/h4>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /data-jump-id="m-abc123"/);
  assert.match(html, /别关正式版/);
});

test("MemoryClient RPC：回环请求、新 search 协议、错误透传、memory.changed 通知", async () => {
  const listeners = new Map<string, Set<(d: unknown) => void>>();
  const emit = (topic: string, data: unknown) => {
    for (const fn of listeners.get(topic) ?? []) fn(data);
  };
  let lastSearchArgs: unknown = null;
  const mockCtx: PageContext = {
    async broadcast(topic, data) {
      if (topic === "memory.req") {
        const req = data as { id: string; op: string; args?: { fail?: boolean; query?: string } };
        if (req.op === "search") {
          lastSearchArgs = req.args;
          emit("memory.res", {
            id: req.id,
            ok: true,
            data: { hits: [{ id: "m-000001", score: 3.14 }] },
          });
        } else if (req.args?.fail) {
          emit("memory.res", { id: req.id, ok: false, error: "像密钥一样的内容被拦截" });
        } else {
          emit("memory.res", { id: req.id, ok: true, data: { echo: req.op } });
        }
      }
    },
    onMessage(topic, fn) {
      const set = listeners.get(topic) ?? new Set();
      set.add(fn);
      listeners.set(topic, set);
      return () => set.delete(fn);
    },
  };

  const client = new MemoryClient(mockCtx);
  const ok = await client.call<{ echo: string }>("list");
  assert.equal(ok.echo, "list");

  const searchRes = await client.search("正式版");
  assert.deepEqual(lastSearchArgs, { query: "正式版" });
  assert.deepEqual(searchRes, { hits: [{ id: "m-000001", score: 3.14 }] });

  await assert.rejects(() => client.call("create", { fail: true }), /像密钥一样的内容被拦截/);

  let changedCount = 0;
  const off = client.onChanged(() => changedCount++);
  emit("memory.changed", {});
  assert.equal(changedCount, 1);
  off();
  emit("memory.changed", {});
  assert.equal(changedCount, 1);
  client.dispose();
});
