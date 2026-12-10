/**
 * 「记忆」页纯逻辑模块：筛选、分组统计、90 天久未用判定、软上限提示、搜索合并、时间格式化、标签与文本工具。
 * 不依赖 DOM，直接由 ui/logic.test.ts 覆盖测试。
 */
import {
  type BudgetInfo,
  type FilterState,
  KINDS,
  type Kind,
  type Limits,
  type MemoryListItem,
  type ProjectSummary,
  type SearchHit,
} from "./types.ts";

export const STALE_DAYS = 90;
const DAY_MS = 86_400_000;

export const KIND_LABELS: Record<Kind, string> = {
  user: "主人偏好",
  feedback: "做法纠正",
  project: "项目约定",
  reference: "外部参考",
  person: "同事分工",
};

export const KIND_SHORT: Record<Kind, string> = {
  user: "偏好",
  feedback: "纠正",
  project: "项目",
  reference: "参考",
  person: "同事",
};

/** HTML 文本转义，防 XSS */
export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 字符数（按码点算，一个汉字和一个字母都是 1，与 src/validate.ts 对齐） */
export function charCount(s: string): number {
  return [...s].length;
}

/** 标签归一化：小写、去 #、去首尾空白，只留字母、数字、汉字、-、_ */
export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

/** 拆逗号/空格输入的多个标签并去重 */
export function parseTagInput(raw: string, existing: string[], maxTags: number, maxLen: number): string[] {
  const out = [...existing];
  const parts = raw.split(/[,，\s]+/);
  for (const part of parts) {
    const tag = normalizeTag(part);
    if (!tag || charCount(tag) > maxLen) continue;
    if (!out.includes(tag) && out.length < maxTags) out.push(tag);
  }
  return out;
}

/** 判定一条活跃记忆是否已 90 天没用过（无 lastUsedAt 时回退到 updatedAt / createdAt） */
export function isStaleItem(item: MemoryListItem, nowMs = Date.now()): boolean {
  if (item.status !== "active") return false;
  const ref = item.lastUsedAt ?? item.updatedAt ?? item.createdAt;
  const ts = Date.parse(ref);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts >= STALE_DAYS * DAY_MS;
}

/** 合并后台返回的 projects 与 items 中出现的所有项目（包括只有归档条目的项目），按条数降序 */
export function deriveProjects(
  items: MemoryListItem[],
  reported: ProjectSummary[] = [],
): ProjectSummary[] {
  const map = new Map<string, ProjectSummary>();
  for (const p of reported) {
    map.set(p.id, { id: p.id, ...(p.name ? { name: p.name } : {}), count: 0 });
  }
  for (const item of items) {
    if (item.scope !== "project" || !item.project) continue;
    const prev = map.get(item.project) ?? {
      id: item.project,
      ...(item.projectName ? { name: item.projectName } : {}),
      count: 0,
    };
    if (!prev.name && item.projectName) prev.name = item.projectName;
    if (item.status === "active") prev.count++;
    map.set(item.project, prev);
  }
  return [...map.values()].sort(
    (a, b) => b.count - a.count || (a.name ?? a.id).localeCompare(b.name ?? b.id),
  );
}

/** 左侧栏各维度的实时统计 */
export interface SidebarCounts {
  allActive: number;
  generalActive: number;
  archived: number;
  stale: number;
  byKind: Record<Kind, number>;
  bySource: { owner: number; agent: number };
  peerActive: number;
  tags: { tag: string; count: number }[];
}

export function computeCounts(items: MemoryListItem[], nowMs = Date.now()): SidebarCounts {
  const byKind: Record<Kind, number> = {
    user: 0,
    feedback: 0,
    project: 0,
    reference: 0,
    person: 0,
  };
  const bySource = { owner: 0, agent: 0 };
  const tagMap = new Map<string, number>();
  let allActive = 0;
  let generalActive = 0;
  let archived = 0;
  let stale = 0;
  let peerActive = 0;

  for (const item of items) {
    if (item.status === "archived") {
      archived++;
      continue;
    }
    allActive++;
    if (item.scope === "general") generalActive++;
    if (isStaleItem(item, nowMs)) stale++;
    if (item.share === "peer") peerActive++;
    byKind[item.kind]++;
    if (item.by === "owner") bySource.owner++;
    else bySource.agent++;
    for (const t of item.tags) tagMap.set(t, (tagMap.get(t) ?? 0) + 1);
  }

  const tags = [...tagMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag, count]) => ({ tag, count }));

  return {
    allActive,
    generalActive,
    archived,
    stale,
    byKind,
    bySource,
    peerActive,
    tags,
  };
}

/** 按筛选条件过滤条目 */
export function filterItems(
  items: MemoryListItem[],
  filter: FilterState,
  nowMs = Date.now(),
): MemoryListItem[] {
  return items.filter((item) => {
    if (filter.status === "archived") {
      if (item.status !== "archived") return false;
    } else if (filter.status === "stale") {
      if (!isStaleItem(item, nowMs)) return false;
    } else {
      if (item.status !== "active") return false;
    }

    if (filter.scope.type === "general") {
      if (item.scope !== "general") return false;
    } else if (filter.scope.type === "project") {
      if (item.scope !== "project" || item.project !== filter.scope.project) return false;
    }

    if (filter.kind !== "all" && item.kind !== filter.kind) return false;
    if (filter.source !== "all" && item.by !== filter.source) return false;
    if (filter.tag && !item.tags.includes(filter.tag)) return false;
    if (filter.peerOnly && item.share !== "peer") return false;

    return true;
  });
}

/** 排序：有搜索结果时按搜索分数降序，否则按 updatedAt 降序 */
export function applySearchAndSort(
  filtered: MemoryListItem[],
  query: string,
  searchHits: SearchHit[] | null,
): MemoryListItem[] {
  const q = query.trim();
  if (!q) {
    return [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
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
  // 归档筛选等后端 search 不涵盖时的轻量回退匹配
  const lower = q.toLowerCase();
  return filtered
    .filter(
      (item) =>
        item.title.toLowerCase().includes(lower) ||
        item.hook.toLowerCase().includes(lower) ||
        item.tags.some((t) => t.toLowerCase().includes(lower)) ||
        item.id.toLowerCase().includes(lower),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export interface OrganizeNotice {
  kind: "stale" | "softLimit";
  message: string;
  actionLabel: string;
  targetScope?: { type: "general" } | { type: "project"; project: string };
}

/** 检查整理提示（软上限或 90 天久未用，adr-027 §7） */
export function computeOrganizeNotice(
  items: MemoryListItem[],
  projects: ProjectSummary[],
  limits: Limits,
  filter: FilterState,
  nowMs = Date.now(),
): OrganizeNotice | null {
  const generalActive = items.filter((i) => i.status === "active" && i.scope === "general").length;
  if (generalActive > limits.softGeneral) {
    return {
      kind: "softLimit",
      message: `非项目记忆已有 ${generalActive} 条（建议 ≤ ${limits.softGeneral} 条），可以归档或合并一部分`,
      actionLabel: "查看非项目",
      targetScope: { type: "general" },
    };
  }
  const overProject = projects.find((p) => p.count > limits.softProject);
  if (overProject) {
    return {
      kind: "softLimit",
      message: `「${overProject.name ?? overProject.id}」已有 ${overProject.count} 条活跃记忆（建议 ≤ ${limits.softProject} 条）`,
      actionLabel: "查看该项目",
      targetScope: { type: "project", project: overProject.id },
    };
  }
  if (filter.status !== "stale") {
    const staleCount = items.filter((i) => isStaleItem(i, nowMs)).length;
    if (staleCount > 0) {
      return {
        kind: "stale",
        message: `有 ${staleCount} 条活跃记忆已超过 ${STALE_DAYS} 天没用过`,
        actionLabel: "筛出整理",
      };
    }
  }
  return null;
}

/** 格式化相对时间（中文短句） */
export function formatRelativeTime(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "从未";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.floor((nowMs - ts) / 1000);
  if (diffSec < 0) return "刚刚";
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return "昨天";
  if (diffDay < 30) return `${diffDay} 天前`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth} 个月前`;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 格式化完整时间戳（用于悬停提示与版本历史） */
export function formatAbsoluteTime(iso: string | undefined): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 评估开场带入预算提示（adr-027 §5.1） */
export function formatBudgetNotice(
  budget: BudgetInfo,
  memoryChars = 0,
): { level: "ok" | "warn" | "danger"; text: string } {
  const remaining = Math.max(0, budget.limit - budget.used);
  if (budget.used > budget.limit) {
    return {
      level: "danger",
      text: `开场带入已超出上限（已用 ${budget.used} / ${budget.limit} 字，剩余 0 字），超出部分对话开头不会带入`,
    };
  }
  // 后台 context.ts 留 200 字给末尾计数行，超限条目会被跳过
  if (remaining < 220 || (memoryChars > 0 && budget.used + memoryChars > budget.limit)) {
    return {
      level: "warn",
      text: `开场带入接近上限（已用 ${budget.used} / ${budget.limit} 字，还剩 ${remaining} 字），再开可能带不下`,
    };
  }
  return {
    level: "ok",
    text: `已开启开场带入 · 当前预算 ${budget.used} / ${budget.limit} 字（还剩 ${remaining} 字）`,
  };
}

/** 轻量安全 Markdown 预览渲染：支持标题、粗体、行内代码、列表、代码块、[[m-xxxxxx]] 跳转链接 */
export function renderMarkdownPreview(
  body: string,
  titleLookup: (id: string) => string | undefined,
): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false;
  let inList = false;

  const inline = (raw: string): string => {
    let s = esc(raw);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\[\[(m-[0-9a-z]{6})\]\]/g, (_all, id: string) => {
      const title = titleLookup(id);
      const label = title ? esc(title) : id;
      return `<button type="button" class="wiki-link" data-jump-id="${id}" title="跳转到 ${id}">${label}</button>`;
    });
    return s;
  };

  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      if (!inCode) {
        out.push("<pre><code>");
        inCode = true;
      } else {
        out.push("</code></pre>");
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      out.push(`${esc(line)}\n`);
      continue;
    }
    const listMatch = /^\s*[-*]\s+(.*)$/.exec(line);
    if (listMatch) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(listMatch[1] ?? "")}</li>`);
      continue;
    }
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    const hMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (hMatch) {
      const lvl = Math.min(4, (hMatch[1]?.length ?? 1) + 2);
      out.push(`<h${lvl}>${inline(hMatch[2] ?? "")}</h${lvl}>`);
      continue;
    }
    if (!line.trim()) {
      out.push('<div class="md-gap"></div>');
      continue;
    }
    out.push(`<p>${inline(line)}</p>`);
  }
  if (inList) out.push("</ul>");
  if (inCode) out.push("</code></pre>");
  return out.join("");
}

/** 是否有激活的非默认筛选 */
export function hasActiveFilters(filter: FilterState): boolean {
  return (
    filter.scope.type !== "all" ||
    filter.kind !== "all" ||
    filter.tag !== null ||
    filter.source !== "all" ||
    filter.status !== "active" ||
    filter.peerOnly
  );
}

export function defaultFilter(): FilterState {
  return {
    scope: { type: "all" },
    kind: "all",
    tag: null,
    source: "all",
    status: "active",
    peerOnly: false,
  };
}

export { KINDS };
