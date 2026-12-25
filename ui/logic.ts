/**
 * 「记忆」页筛选与搜索纯逻辑：#标签解析、命中高亮、多维度交集筛选、分面计数、项目/标签折叠过滤与排序。
 * 不依赖 DOM，直接由 ui/logic.test.ts 覆盖测试。
 */
import {
  computeOrganizeNotice as computeOrganizeNoticeByStatus,
  esc,
  isStaleItem,
  KIND_LABELS,
  normalizeTag,
  type OrganizeNotice,
  projectDisplayName,
} from "./format.ts";
import {
  type FilterState,
  type Kind,
  type Limits,
  type MemoryListItem,
  type ProjectSummary,
  type SearchHit,
} from "./types.ts";

export {
  addTags,
  archivedReasonLabel,
  charCount,
  deriveProjects,
  esc,
  formatAbsoluteTime,
  formatBudgetNotice,
  formatRelativeTime,
  importRefusal,
  isStaleItem,
  KIND_LABELS,
  KIND_SHORT,
  normalizeTag,
  type OrganizeNotice,
  parseTagInput,
  projectDisplayName,
  renderMarkdownPreview,
  scopeOptions,
  STALE_DAYS,
} from "./format.ts";

export const PROJECT_COLLAPSE_LIMIT = 6;
export const TAG_COLLAPSE_LIMIT = 12;
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export interface ParsedSearchQuery {
  text: string;
  tags: string[];
  terms: string[];
}

/** 从搜索框输入里拆出 #标签 筛选和剩余搜索词 */
export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const tags: string[] = [];
  const stripped = raw.replace(/(^|\s)#([^\s#,，]+)/gu, (full, lead: string, token: string) => {
    const norm = normalizeTag(token);
    if (!norm) return full;
    if (!tags.includes(norm)) tags.push(norm);
    return lead;
  });
  const text = stripped.replace(/\s+/g, " ").trim();
  const terms = text ? text.split(" ").filter(Boolean) : [];
  return { text, tags, terms };
}

/** 从原始搜索串中移除指定的 #标签 片段 */
export function removeQueryTag(raw: string, tag: string): string {
  const target = normalizeTag(tag);
  if (!target) return raw;
  return raw
    .replace(/(^|\s)#([^\s#,，]+)/gu, (full, lead: string, token: string) =>
      normalizeTag(token) === target ? lead : full,
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** 安全高亮命中词：先算命中区间并合并重叠，再逐段转义包裹 <mark class="hl"> */
export function highlightText(raw: string, queryText: string): string {
  const q = queryText.trim();
  if (!raw || !q) return esc(raw);
  const terms = [...new Set(q.split(/\s+/).filter(Boolean))];
  if (terms.length === 0) return esc(raw);

  const lowerRaw = raw.toLowerCase();
  const spans: [number, number][] = [];

  const collectMatches = (needle: string): boolean => {
    if (!needle) return false;
    const lowerNeedle = needle.toLowerCase();
    let idx = 0;
    let found = false;
    while (idx <= lowerRaw.length - lowerNeedle.length) {
      const hit = lowerRaw.indexOf(lowerNeedle, idx);
      if (hit === -1) break;
      spans.push([hit, hit + lowerNeedle.length]);
      found = true;
      idx = hit + Math.max(1, lowerNeedle.length);
    }
    return found;
  };

  for (const term of terms) {
    if (collectMatches(term)) continue;
    if (CJK_RE.test(term)) {
      const chars = [...term];
      let matchedBigram = false;
      for (let i = 0; i + 1 < chars.length; i++) {
        if (CJK_RE.test(chars[i]!) && CJK_RE.test(chars[i + 1]!)) {
          if (collectMatches(`${chars[i]}${chars[i + 1]}`)) matchedBigram = true;
        }
      }
      if (!matchedBigram) {
        for (const ch of chars) {
          if (CJK_RE.test(ch)) collectMatches(ch);
        }
      }
    }
  }

  if (spans.length === 0) return esc(raw);
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [spans[0]!];
  for (let i = 1; i < spans.length; i++) {
    const cur = spans[i]!;
    const prev = merged[merged.length - 1]!;
    if (cur[0] <= prev[1]) prev[1] = Math.max(prev[1], cur[1]);
    else merged.push([cur[0], cur[1]]);
  }

  let out = "";
  let pos = 0;
  for (const [start, end] of merged) {
    if (start > pos) out += esc(raw.slice(pos, start));
    out += `<mark class="hl">${esc(raw.slice(start, end))}</mark>`;
    pos = end;
  }
  if (pos < raw.length) out += esc(raw.slice(pos));
  return out;
}

/** 合并左栏已选标签与搜索框 #标签 */
export function effectiveTags(filter: FilterState, queryTags: string[] = []): string[] {
  const out: string[] = [];
  for (const t of filter.tags) {
    if (!out.includes(t)) out.push(t);
  }
  for (const t of queryTags) {
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/** 本地兜底匹配（后端 search 还没回来时的轻量过滤） */
export function matchesSearchLocal(item: MemoryListItem, queryText: string): boolean {
  const terms = queryText.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const hay = [item.title, item.hook, item.id, item.projectName ?? "", item.project ?? "", ...item.tags]
    .join(" ")
    .toLowerCase();
  return terms.every((t) => hay.includes(t));
}

function searchPool(
  items: MemoryListItem[],
  queryText: string,
  searchHits: SearchHit[] | null,
): MemoryListItem[] {
  if (!queryText) return items;
  if (searchHits !== null) {
    const ids = new Set(searchHits.map((h) => h.id));
    return items.filter((item) => ids.has(item.id));
  }
  return items.filter((item) => matchesSearchLocal(item, queryText));
}

type Dim = "scope" | "status" | "kind" | "source" | "peerOnly" | "tags";

function matchesFilter(
  item: MemoryListItem,
  filter: FilterState,
  tags: string[],
  nowMs: number,
  skip?: Dim,
): boolean {
  if (skip !== "status") {
    if (filter.status === "archived") {
      if (item.status !== "archived") return false;
    } else if (filter.status === "stale") {
      if (!isStaleItem(item, nowMs)) return false;
    } else if (item.status !== "active") {
      return false;
    }
  }
  if (skip !== "scope") {
    if (filter.scope.type === "general") {
      if (item.scope !== "general") return false;
    } else if (filter.scope.type === "project") {
      if (item.scope !== "project" || item.project !== filter.scope.project) return false;
    }
  }
  if (skip !== "kind" && filter.kind !== "all" && item.kind !== filter.kind) return false;
  if (skip !== "source" && filter.source !== "all" && item.by !== filter.source) return false;
  if (skip !== "peerOnly" && filter.peerOnly && item.share !== "peer") return false;
  if (skip !== "tags" && tags.length > 0 && !tags.every((t) => item.tags.includes(t))) return false;
  return true;
}

export interface FacetTag {
  tag: string;
  count: number;
  selected: boolean;
}

/** 分面计数：每个维度的数目按其它筛选（及搜索命中）生效后的结果算 */
export interface FacetCounts {
  scopeAll: number;
  scopeGeneral: number;
  byProject: Record<string, number>;
  peerOnly: number;
  status: { active: number; archived: number; stale: number };
  kindAll: number;
  byKind: Record<Kind, number>;
  sourceAll: number;
  bySource: { owner: number; agent: number };
  tags: FacetTag[];
}

export function computeFacetCounts(
  items: MemoryListItem[],
  projects: ProjectSummary[],
  filter: FilterState,
  query = "",
  searchHits: SearchHit[] | null = null,
  nowMs = Date.now(),
): FacetCounts {
  const parsed = parseSearchQuery(query);
  const tags = effectiveTags(filter, parsed.tags);
  const pool = searchPool(items, parsed.text, searchHits);

  const byProject: Record<string, number> = {};
  for (const p of projects) byProject[p.id] = 0;

  let scopeAll = 0;
  let scopeGeneral = 0;
  let peerOnly = 0;
  const status = { active: 0, archived: 0, stale: 0 };
  let kindAll = 0;
  const byKind: Record<Kind, number> = { user: 0, feedback: 0, project: 0, reference: 0, person: 0 };
  let sourceAll = 0;
  const bySource = { owner: 0, agent: 0 };

  const allKnownTags = new Set<string>(tags);
  for (const item of items) {
    for (const t of item.tags) allKnownTags.add(t);
  }
  const tagCounts = new Map<string, number>();

  for (const item of pool) {
    if (matchesFilter(item, filter, tags, nowMs, "scope")) {
      scopeAll++;
      if (item.scope === "general") scopeGeneral++;
      else if (item.project) byProject[item.project] = (byProject[item.project] ?? 0) + 1;
    }
    if (matchesFilter(item, filter, tags, nowMs, "peerOnly") && item.share === "peer") peerOnly++;
    if (matchesFilter(item, filter, tags, nowMs, "status")) {
      if (item.status === "archived") status.archived++;
      else {
        status.active++;
        if (isStaleItem(item, nowMs)) status.stale++;
      }
    }
    if (matchesFilter(item, filter, tags, nowMs, "kind")) {
      kindAll++;
      byKind[item.kind]++;
    }
    if (matchesFilter(item, filter, tags, nowMs, "source")) {
      sourceAll++;
      if (item.by === "owner") bySource.owner++;
      else bySource.agent++;
    }
    if (matchesFilter(item, filter, tags, nowMs)) {
      for (const t of item.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
    }
  }

  const selectedSet = new Set(tags);
  const tagList: FacetTag[] = [...allKnownTags]
    .map((tag) => ({ tag, count: tagCounts.get(tag) ?? 0, selected: selectedSet.has(tag) }))
    .sort((a, b) => {
      if (a.selected !== b.selected) return a.selected ? -1 : 1;
      return b.count - a.count || a.tag.localeCompare(b.tag);
    });

  return { scopeAll, scopeGeneral, byProject, peerOnly, status, kindAll, byKind, sourceAll, bySource, tags: tagList };
}

/** 按筛选条件过滤条目（多标签取交集） */
export function filterItems(
  items: MemoryListItem[],
  filter: FilterState,
  nowMs = Date.now(),
  extraTags: string[] = [],
): MemoryListItem[] {
  const tags = effectiveTags(filter, extraTags);
  return items.filter((item) => matchesFilter(item, filter, tags, nowMs));
}

/** 排序：有搜索词且有命中时按搜索分数降序，否则按 updatedAt 降序 */
export function applySearchAndSort(
  filtered: MemoryListItem[],
  queryText: string,
  searchHits: SearchHit[] | null,
): MemoryListItem[] {
  const q = queryText.trim();
  if (!q) return [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (searchHits !== null) {
    const scoreById = new Map<string, number>();
    for (const h of searchHits) {
      const prev = scoreById.get(h.id);
      if (prev === undefined || h.score > prev) scoreById.set(h.id, h.score);
    }
    return filtered
      .filter((item) => scoreById.has(item.id))
      .sort(
        (a, b) =>
          (scoreById.get(b.id) ?? 0) - (scoreById.get(a.id) ?? 0) ||
          b.updatedAt.localeCompare(a.updatedAt),
      );
  }
  return filtered
    .filter((item) => matchesSearchLocal(item, q))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** 一步完成：解析 #标签 + 左栏筛选 + 搜索命中交集 + 排序 */
export function selectVisibleItems(
  items: MemoryListItem[],
  filter: FilterState,
  query: string,
  searchHits: SearchHit[] | null,
  nowMs = Date.now(),
): MemoryListItem[] {
  const parsed = parseSearchQuery(query);
  const filtered = filterItems(items, filter, nowMs, parsed.tags);
  return applySearchAndSort(filtered, parsed.text, searchHits);
}

export interface SidebarProjectsView {
  visible: ProjectSummary[];
  total: number;
  hiddenCount: number;
  showSearch: boolean;
}

/** 左栏项目列表：按分面数目排序、支持小搜索框过滤、>6 时折叠（始终保留当前选中项目） */
export function filterProjectsForSidebar(
  projects: ProjectSummary[],
  byProjectCount: Record<string, number>,
  projectQuery: string,
  selectedProjectId: string | null,
  expanded: boolean,
  limit = PROJECT_COLLAPSE_LIMIT,
): SidebarProjectsView {
  const sorted = [...projects].sort((a, b) => {
    const ca = byProjectCount[a.id] ?? 0;
    const cb = byProjectCount[b.id] ?? 0;
    return cb - ca || projectDisplayName(a.id, a.name).localeCompare(projectDisplayName(b.id, b.name));
  });
  const q = projectQuery.trim().toLowerCase();
  const matched = q
    ? sorted.filter((p) => {
        const label = projectDisplayName(p.id, p.name).toLowerCase();
        return label.includes(q) || p.id.toLowerCase().includes(q);
      })
    : sorted;

  const showSearch = projects.length > limit;
  if (q || expanded || matched.length <= limit) {
    return { visible: matched, total: matched.length, hiddenCount: 0, showSearch };
  }
  const visible = matched.slice(0, limit);
  if (selectedProjectId && !visible.some((p) => p.id === selectedProjectId)) {
    const sel = matched.find((p) => p.id === selectedProjectId);
    if (sel) visible[limit - 1] = sel;
  }
  return { visible, total: matched.length, hiddenCount: Math.max(0, matched.length - visible.length), showSearch };
}

export interface SidebarTagsView {
  visible: FacetTag[];
  total: number;
  hiddenCount: number;
}

/** 左栏标签列表：选中项排最前、支持小搜索框过滤、超长时折叠 */
export function filterTagsForSidebar(
  tags: FacetTag[],
  tagQuery: string,
  expanded: boolean,
  limit = TAG_COLLAPSE_LIMIT,
): SidebarTagsView {
  const q = tagQuery.trim().replace(/^#+/, "").toLowerCase();
  const matched = q ? tags.filter((t) => t.tag.toLowerCase().includes(q)) : tags;
  if (q || expanded || matched.length <= limit) {
    return { visible: matched, total: matched.length, hiddenCount: 0 };
  }
  const selected = matched.filter((t) => t.selected);
  const rest = matched.filter((t) => !t.selected);
  const visible = [...selected, ...rest.slice(0, Math.max(0, limit - selected.length))];
  return { visible, total: matched.length, hiddenCount: Math.max(0, matched.length - visible.length) };
}

export interface ActiveFilterChip {
  kind: "scope" | "status" | "kind" | "source" | "peerOnly" | "tag";
  value: string;
  label: string;
}

/** 列表上方当前生效的筛选小标签清单（每项可单独移除） */
export function buildActiveFilterChips(
  filter: FilterState,
  projects: ProjectSummary[],
  query = "",
): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];
  if (filter.scope.type === "general") {
    chips.push({ kind: "scope", value: "general", label: "非项目" });
  } else if (filter.scope.type === "project") {
    const projectId = filter.scope.project;
    const p = projects.find((x) => x.id === projectId);
    chips.push({ kind: "scope", value: projectId, label: projectDisplayName(projectId, p?.name) });
  }
  if (filter.status === "archived") chips.push({ kind: "status", value: "archived", label: "已归档" });
  else if (filter.status === "stale") chips.push({ kind: "status", value: "stale", label: "90 天没用过" });
  if (filter.kind !== "all") chips.push({ kind: "kind", value: filter.kind, label: KIND_LABELS[filter.kind] });
  if (filter.source === "owner") chips.push({ kind: "source", value: "owner", label: "我写的" });
  else if (filter.source === "agent") chips.push({ kind: "source", value: "agent", label: "AI 写的" });
  if (filter.peerOnly) chips.push({ kind: "peerOnly", value: "1", label: "可对外" });
  const parsed = parseSearchQuery(query);
  for (const t of effectiveTags(filter, parsed.tags)) {
    chips.push({ kind: "tag", value: t, label: `#${t}` });
  }
  return chips;
}

export function computeOrganizeNotice(
  items: MemoryListItem[],
  projects: ProjectSummary[],
  limits: Limits,
  filter: FilterState,
  nowMs = Date.now(),
): OrganizeNotice | null {
  return computeOrganizeNoticeByStatus(items, projects, limits, filter.status, nowMs);
}

/** 是否有激活的非默认筛选 */
export function hasActiveFilters(filter: FilterState, queryTags: string[] = []): boolean {
  return (
    filter.scope.type !== "all" ||
    filter.kind !== "all" ||
    filter.tags.length > 0 ||
    queryTags.length > 0 ||
    filter.source !== "all" ||
    filter.status !== "active" ||
    filter.peerOnly
  );
}

export function defaultFilter(): FilterState {
  return { scope: { type: "all" }, kind: "all", tags: [], source: "all", status: "active", peerOnly: false };
}

/** 攒着的几次 memory.changed 合成一次：改了哪几条（null 是说不准，有一次说不准就都说不准） */
export function mergeChangedIds(
  pending: { ids: string[] | null } | undefined,
  next: { ids: string[] | null },
): { ids: string[] | null } {
  if (!pending) return { ids: next.ids };
  if (pending.ids === null || next.ids === null) return { ids: null };
  return { ids: [...new Set([...pending.ids, ...next.ids])] };
}

/**
 * 别处改了记忆之后，右边正开着的这条详情怎么办：
 * - none：改的不是它（agent 写了别的一条），不动——不然预览被切回编辑、标签框里没回车的字没了、滚动回顶；
 * - reload：改的是它、主人没在改，换成最新的；
 * - stale：改的是它、主人有没保存的修改，只出横幅，不动草稿。
 */
export function detailEffect(
  ids: string[] | null,
  view: { selectedId: string | null; editing: boolean; dirty: boolean },
): "none" | "reload" | "stale" {
  if (!view.selectedId || !view.editing) return "none";
  if (ids !== null && !ids.includes(view.selectedId)) return "none";
  return view.dirty ? "stale" : "reload";
}

/**
 * 这次按键是不是输入法在用（中文输入法里用回车确认拼音上屏）：是的话不能当成「提交」。
 * isComposing 在大多数情况下够用；Chromium 下组字结束那一下的 keydown 有时 isComposing 已经是 false，keyCode 仍是 229。
 */
export function isComposingKey(ev: { isComposing?: boolean; keyCode?: number }): boolean {
  return ev.isComposing === true || ev.keyCode === 229;
}

/** 弹窗里按 Tab：焦点在弹窗里的几个控件之间转圈，不走到背后的页面去。current 是 -1（焦点在弹窗外）时进第一个 / 最后一个 */
export function trapIndex(count: number, current: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (current < 0) return backwards ? count - 1 : 0;
  return (current + (backwards ? -1 : 1) + count) % count;
}

/** 列表里按方向键、Home、End 该到第几行；不是这几个键回 -1 */
export function listNavIndex(key: string, current: number, count: number): number {
  if (count <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return Math.min(count - 1, current + 1);
  if (key === "ArrowUp") return Math.max(0, current < 0 ? 0 : current - 1);
  return -1;
}
