import assert from "node:assert/strict";
import test from "node:test";
import {
  applySearchAndSort,
  charCount,
  computeCounts,
  computeOrganizeNotice,
  defaultFilter,
  deriveProjects,
  esc,
  filterItems,
  formatAbsoluteTime,
  formatBudgetNotice,
  formatRelativeTime,
  hasActiveFilters,
  isStaleItem,
  normalizeTag,
  parseTagInput,
  renderMarkdownPreview,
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

test("标签归一化与解析：去 #、小写、去重、受上限约束", () => {
  assert.equal(normalizeTag("  #Release_V1! "), "release_v1");
  assert.equal(normalizeTag("中文 标签"), "中文-标签");
  const parsed = parseTagInput("#Dev, UI，  #dev  release  超长标签名称一二三四五六七八九十", ["dev"], 3, 12);
  assert.deepEqual(parsed, ["dev", "ui", "release"]);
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

test("筛选与分组统计：范围、种类、标签、来源、状态、仅看可对外", () => {
  const items: MemoryListItem[] = [
    makeItem({
      id: "m-000001",
      kind: "user",
      scope: "general",
      by: "owner",
      tags: ["style"],
      share: "private",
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
    }),
    makeItem({
      id: "m-000003",
      kind: "reference",
      scope: "project",
      project: "p_desk",
      projectName: "Deskmate",
      by: "agent",
      tags: ["docs"],
      share: "peer",
      lastUsedAt: new Date(NOW - 100 * DAY).toISOString(),
    }),
    makeItem({
      id: "m-000004",
      kind: "feedback",
      scope: "project",
      project: "p_old",
      projectName: "OldRepo",
      status: "archived",
      tags: ["legacy"],
      share: "private",
    }),
  ];

  const counts = computeCounts(items, NOW);
  assert.equal(counts.allActive, 3);
  assert.equal(counts.generalActive, 1);
  assert.equal(counts.archived, 1);
  assert.equal(counts.stale, 1);
  assert.equal(counts.peerActive, 2);
  assert.equal(counts.bySource.owner, 1);
  assert.equal(counts.bySource.agent, 2);
  assert.equal(counts.byKind.user, 1);
  assert.equal(counts.byKind.project, 1);
  assert.equal(counts.byKind.reference, 1);
  assert.deepEqual(
    counts.tags.map((t) => `${t.tag}:${t.count}`),
    ["style:2", "docs:1", "release:1"],
  );

  // deriveProjects 保留只有归档条目的项目，且活跃条数准确
  const projects = deriveProjects(items, [{ id: "p_desk", name: "Deskmate", count: 2 }]);
  assert.deepEqual(
    projects.map((p) => `${p.id}:${p.name}:${p.count}`),
    ["p_desk:Deskmate:2", "p_old:OldRepo:0"],
  );

  const base = defaultFilter();
  assert.equal(hasActiveFilters(base), false);
  assert.equal(filterItems(items, base, NOW).length, 3);

  const projPeer = filterItems(
    items,
    { ...base, scope: { type: "project", project: "p_desk" }, peerOnly: true },
    NOW,
  );
  assert.deepEqual(projPeer.map((i) => i.id), ["m-000002", "m-000003"]);

  const staleOnly = filterItems(items, { ...base, status: "stale" }, NOW);
  assert.deepEqual(staleOnly.map((i) => i.id), ["m-000003"]);

  const archivedOnly = filterItems(items, { ...base, status: "archived" }, NOW);
  assert.deepEqual(archivedOnly.map((i) => i.id), ["m-000004"]);

  const tagAndAgent = filterItems(items, { ...base, tag: "style", source: "agent" }, NOW);
  assert.deepEqual(tagAndAgent.map((i) => i.id), ["m-000002"]);
  assert.equal(hasActiveFilters({ ...base, tag: "style" }), true);
});

test("搜索合并与排序：按分数降序，未搜索按 updatedAt 降序，无 hits 时回退本地匹配", () => {
  const a = makeItem({ id: "m-00000a", title: "早一点", updatedAt: "2026-12-01T00:00:00.000Z" });
  const b = makeItem({ id: "m-00000b", title: "晚一点", updatedAt: "2026-12-09T00:00:00.000Z" });

  assert.deepEqual(
    applySearchAndSort([a, b], "", null).map((x) => x.id),
    ["m-00000b", "m-00000a"],
  );

  const hits = [
    { ...a, score: 4.5 },
    { ...b, score: 1.2 },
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

test("MemoryClient RPC：回环请求、错误透传、memory.changed 通知", async () => {
  const listeners = new Map<string, Set<(d: unknown) => void>>();
  const emit = (topic: string, data: unknown) => {
    for (const fn of listeners.get(topic) ?? []) fn(data);
  };
  const mockCtx: PageContext = {
    async broadcast(topic, data) {
      if (topic === "memory.req") {
        const req = data as { id: string; op: string; args?: { fail?: boolean } };
        if (req.args?.fail) {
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
