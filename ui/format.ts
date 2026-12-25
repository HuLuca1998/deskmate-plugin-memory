/**
 * 「记忆」页通用文本、时间、标签归一化、预算提示与轻量安全 Markdown 预览工具。
 */
import type { BudgetInfo, Kind, Limits, MemoryListItem, ProjectSummary } from "./types.ts";

export const STALE_DAYS = 90;
const DAY_MS = 86_400_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/** 项目显示名：优先 projectName，缺失时取 id 末段 */
export function projectDisplayName(id: string, name?: string): string {
  const trimmed = name?.trim();
  if (trimmed) return trimmed;
  const parts = id.split(/[/\\:]+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? id;
  if (UUID_RE.test(last)) return last.slice(-8);
  return last;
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
  return addTags(raw, existing, maxTags, maxLen).tags;
}

/** 同上，另外说出哪几个没加上、为什么：以前超长的、满了以后的回车没有任何反应 */
export function addTags(
  raw: string,
  existing: string[],
  maxTags: number,
  maxLen: number,
): { tags: string[]; rejected: string[] } {
  const tags = [...existing];
  const rejected: string[] = [];
  for (const part of raw.split(/[,，\s]+/)) {
    const tag = normalizeTag(part);
    if (!tag || tags.includes(tag)) continue;
    if (charCount(tag) > maxLen) rejected.push(`标签「${tag}」超过 ${maxLen} 个字，没加上`);
    else if (tags.length >= maxTags) rejected.push(`标签最多 ${maxTags} 个，「${tag}」没加上`);
    else tags.push(tag);
  }
  return { tags, rejected };
}

/** 判定一条活跃记忆是否已 90 天没用过（无 lastUsedAt 时回退到 updatedAt / createdAt） */
export function isStaleItem(item: MemoryListItem, nowMs = Date.now()): boolean {
  if (item.status !== "active") return false;
  const ref = item.lastUsedAt ?? item.updatedAt ?? item.createdAt;
  const ts = Date.parse(ref);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts >= STALE_DAYS * DAY_MS;
}

/** 合并后台返回的 projects 与 items 中出现的所有项目（包括只有归档条目的项目），按活跃条数降序 */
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
    (a, b) =>
      b.count - a.count ||
      projectDisplayName(a.id, a.name).localeCompare(projectDisplayName(b.id, b.name)),
  );
}

/** 格式化相对时间（中文短句） */
export function formatRelativeTime(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "从未";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.floor((nowMs - ts) / 1000);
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
  const dropped = Array.isArray(budget.dropped) ? budget.dropped : [];
  if (dropped.length > 0) {
    // 说清是哪几条带不进：以前只比两个数，放不下的被悄悄跳过，页面还显示「已开启」
    const names = dropped
      .slice(0, 3)
      .map((d) => `「${String(d?.title ?? "").slice(0, 24)}」`)
      .join("");
    const more = dropped.length > 3 ? ` 等 ${dropped.length} 条` : "";
    return {
      level: "danger",
      text: `开场带入放不下了（上限 ${budget.limit} 字）：${names}${more}对话开头不会带入，关掉别的或把正文写短些`,
    };
  }
  if (budget.used > budget.limit) {
    return {
      level: "danger",
      text: `开场带入已超出上限（已用 ${budget.used} / ${budget.limit} 字，剩余 0 字），超出部分对话开头不会带入`,
    };
  }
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

export interface ScopeOption {
  id: string;
  name?: string;
  label: string;
}

/**
 * 「范围」下拉里能选的项目：已经有记忆的在前，宿主里现有、还没有记忆的跟在后面（以前这些只能点「自定义项目」
 * 手填项目号，而主人没有地方能看到项目号）；草稿当前指着的项目不在这两份里（项目已从宿主移除）也留着。
 */
export function scopeOptions(
  withMemories: { id: string; name?: string }[],
  host: { id: string; name?: string }[],
  current?: { id: string; name?: string },
): ScopeOption[] {
  const out: ScopeOption[] = [];
  const add = (p: { id: string; name?: string } | undefined, fallbackName?: string) => {
    if (!p || !p.id || out.some((x) => x.id === p.id)) return;
    const name = p.name ?? fallbackName;
    out.push({ id: p.id, ...(name ? { name } : {}), label: projectDisplayName(p.id, name) });
  };
  const hostName = (id: string) => host.find((h) => h.id === id)?.name;
  add(current, current ? hostName(current.id) : undefined);
  for (const p of withMemories) add(p, hostName(p.id));
  for (const p of host) add(p);
  return out;
}

/**
 * 归档原因给主人看的说法。存的是几种固定的英文写法（撤回、被取代、主人归档、导入），别的是 agent 归档时自己写的原话。
 * 被取代的带上取代它的那条的 id，页面做成能点的。
 */
export function archivedReasonLabel(
  reason: string | undefined,
  titleOf: (id: string) => string | undefined,
): { text: string; jumpId?: string; jumpTitle?: string } | null {
  if (!reason) return null;
  const by = /^superseded by (m-[0-9a-z]{6})$/.exec(reason);
  if (by?.[1]) return { text: "已被另一条取代", jumpId: by[1], jumpTitle: titleOf(by[1]) ?? by[1] };
  if (reason === "undone by owner") return { text: "你撤回了这次写入" };
  if (reason === "archived by owner") return { text: "你归档的" };
  if (reason === "archived on import") return { text: "导入时就是已归档的" };
  return { text: `原因：${reason}` };
}

/** 一次最多选多少个文件、一个文件最大多少字节（和后台 io.ts 的上限对着：2000 个；合集可以很大，单个封顶 32 MB） */
export const IMPORT_MAX_FILES = 2000;
export const IMPORT_MAX_BYTES = 32 * 1024 * 1024;

/** 选的这批文件能不能导：不能的话回一句给主人看的原因（当场说，不等读完、传给后台再被拒） */
export function importRefusal(files: { name: string; size: number }[]): string | null {
  if (files.length > IMPORT_MAX_FILES)
    return `一次最多导入 ${IMPORT_MAX_FILES} 个文件，这次选了 ${files.length} 个，请分几次导`;
  const big = files.find((f) => f.size > IMPORT_MAX_BYTES);
  if (big) return `「${big.name}」太大了（超过 32 MB），不像是记忆文件`;
  return null;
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
  status: string,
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
      message: `「${projectDisplayName(overProject.id, overProject.name)}」已有 ${overProject.count} 条活跃记忆（建议 ≤ ${limits.softProject} 条）`,
      actionLabel: "查看该项目",
      targetScope: { type: "project", project: overProject.id },
    };
  }
  if (status !== "stale") {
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
      out.push(inCode ? "</code></pre>" : "<pre><code>");
      inCode = !inCode;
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
