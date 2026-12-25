/**
 * 后台命令回来的东西逐项查（Deskmate 硬规矩 4：跨进程来的当 unknown）。
 * 认不出是哪条的丢掉，别的字段坏了补默认值；整份都不成形的抛错（页面显示成「读取失败，重试」），
 * 不让一条坏数据把渲染弄崩、页面停在骨架上。
 */
import {
  DEFAULT_LIMITS,
  KINDS,
  type Backlink,
  type BudgetInfo,
  type DetailResponse,
  type ExportBundle,
  type ImportResponse,
  type Kind,
  type Limits,
  type LinkWithTitle,
  type ListResponse,
  type MemoryListItem,
  type MemoryRecord,
  type MemoryRef,
  type PatchResponse,
  type ProjectSummary,
  type Scope,
  type SearchHit,
  type Source,
  type VersionSummary,
} from "./types.ts";

type Rec = Record<string, unknown>;

const rec = (v: unknown): Rec | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : undefined;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const count = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;

const MEMORY_ID = /^m-[0-9a-z]{6}$/;
const memoryId = (v: unknown): string | undefined => (typeof v === "string" && MEMORY_ID.test(v) ? v : undefined);
const kindOf = (v: unknown): Kind => KINDS.find((k) => k === v) ?? "reference";
const tagsOf = (v: unknown): string[] => list(v).filter((t): t is string => typeof t === "string" && t !== "");
const shareOf = (v: unknown): "private" | "peer" => (v === "peer" ? "peer" : "private");
const statusOf = (v: unknown): "active" | "archived" => (v === "archived" ? "archived" : "active");

function refs(v: unknown): MemoryRef[] {
  return list(v).flatMap((x): MemoryRef[] => {
    const r = rec(x);
    const id = memoryId(r?.id);
    return id ? [{ id, title: str(r?.title, id) }] : [];
  });
}

export function readListItem(v: unknown): MemoryListItem | undefined {
  const r = rec(v);
  const id = memoryId(r?.id);
  if (!r || !id) return undefined;
  const project = optStr(r.project);
  const scope = r.scope === "project" && project ? "project" : "general";
  const updatedAt = str(r.updatedAt);
  return {
    id,
    kind: kindOf(r.kind),
    title: str(r.title),
    hook: str(r.hook),
    tags: tagsOf(r.tags),
    scope,
    updatedAt,
    status: statusOf(r.status),
    ...(typeof r.archived === "string" || r.archived === true ? { archived: r.archived } : {}),
    ...(scope === "project" && project ? { project } : {}),
    ...(scope === "project" && optStr(r.projectName) ? { projectName: str(r.projectName) } : {}),
    autoload: r.autoload === true,
    share: shareOf(r.share),
    by: r.by === "owner" ? "owner" : "agent",
    useCount: count(r.useCount),
    ...(optStr(r.lastUsedAt) ? { lastUsedAt: str(r.lastUsedAt) } : {}),
    createdAt: str(r.createdAt, updatedAt),
  };
}

function readProjects(v: unknown): ProjectSummary[] {
  return list(v).flatMap((x): ProjectSummary[] => {
    const r = rec(x);
    const id = optStr(r?.id);
    if (!r || !id) return [];
    const name = optStr(r.name);
    return [{ id, ...(name ? { name } : {}), count: count(r.count) }];
  });
}

export function readLimits(v: unknown): Limits {
  const r = rec(v) ?? {};
  const out: Limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof Limits)[]) {
    const n = r[key];
    if (typeof n === "number" && Number.isFinite(n) && n > 0) out[key] = Math.floor(n);
  }
  return out;
}

export function readList(v: unknown): ListResponse {
  const r = rec(v);
  if (!r || !Array.isArray(r.items)) throw new Error("后台回的记忆列表不成形");
  const tags: Record<string, number> = {};
  for (const [t, n] of Object.entries(rec(r.tags) ?? {})) if (t) tags[t] = count(n);
  return {
    items: r.items.flatMap((x) => readListItem(x) ?? []),
    projects: readProjects(r.projects),
    tags,
    limits: readLimits(r.limits),
    hostProjects: readProjects(r.hostProjects).map((p) => ({ id: p.id, ...(p.name ? { name: p.name } : {}) })),
  };
}

function readScope(v: unknown): Scope {
  const r = rec(v);
  const project = optStr(r?.project);
  if (r?.type !== "project" || !project) return { type: "general" };
  const name = optStr(r.name);
  return { type: "project", project, ...(name ? { name } : {}) };
}

function readSource(v: unknown): Source {
  const r = rec(v);
  if (r?.by === "owner") return { by: "owner" };
  const agent = optStr(r?.agent);
  return { by: "agent", ...(agent ? { agent } : {}) };
}

function readLinks(v: unknown): LinkWithTitle[] {
  return list(v).flatMap((x): LinkWithTitle[] => {
    const r = rec(x);
    const to = memoryId(r?.to);
    if (!r || !to) return [];
    const title = optStr(r.title);
    return [{ to, rel: r.rel === "supersedes" ? "supersedes" : "related", ...(title ? { title } : {}) }];
  });
}

export function readRecord(v: unknown): MemoryRecord | undefined {
  const r = rec(v);
  const id = memoryId(r?.id);
  if (!r || !id || typeof r.title !== "string" || typeof r.body !== "string") return undefined;
  const status = statusOf(r.status);
  const updatedAt = str(r.updatedAt);
  const reason = optStr(r.archivedReason);
  const lastUsedAt = optStr(r.lastUsedAt);
  return {
    id,
    kind: kindOf(r.kind),
    title: r.title,
    hook: str(r.hook),
    body: r.body,
    scope: readScope(r.scope),
    tags: tagsOf(r.tags),
    links: readLinks(r.links).map((l) => ({ to: l.to, rel: l.rel })),
    autoload: r.autoload === true,
    share: shareOf(r.share),
    source: readSource(r.source),
    status,
    ...(status === "archived" && reason ? { archivedReason: reason } : {}),
    rev: count(r.rev, 1),
    createdAt: str(r.createdAt, updatedAt),
    updatedAt,
    ...(lastUsedAt ? { lastUsedAt } : {}),
    useCount: count(r.useCount),
  };
}

function mustRecord(v: unknown, what: string): MemoryRecord {
  const m = readRecord(v);
  if (!m) throw new Error(`后台回的${what}不成形`);
  return m;
}

function readVersions(v: unknown): VersionSummary[] {
  return list(v).flatMap((x): VersionSummary[] => {
    const r = rec(x);
    if (!r || typeof r.rev !== "number" || !Number.isFinite(r.rev)) return [];
    return [
      {
        rev: r.rev,
        at: str(r.at),
        ...(r.by === "owner" || r.by === "agent" ? { by: r.by } : {}),
        title: str(r.title),
      },
    ];
  });
}

export function readDetail(v: unknown): DetailResponse {
  const r = rec(v);
  return {
    memory: mustRecord(r?.memory, "记忆详情"),
    links: readLinks(r?.links),
    backlinks: refs(r?.backlinks) as Backlink[],
    versions: readVersions(r?.versions),
  };
}

export function readHits(v: unknown): SearchHit[] {
  return list(rec(v)?.hits).flatMap((x): SearchHit[] => {
    const r = rec(x);
    const id = memoryId(r?.id);
    return id && typeof r?.score === "number" && Number.isFinite(r.score) ? [{ id, score: r.score }] : [];
  });
}

function readBudget(v: unknown): BudgetInfo | undefined {
  const r = rec(v);
  if (!r || typeof r.used !== "number" || typeof r.limit !== "number") return undefined;
  return { used: count(r.used), limit: count(r.limit, DEFAULT_LIMITS.autoload), dropped: refs(r.dropped) };
}

export function readPatch(v: unknown): PatchResponse {
  const r = rec(v);
  const budget = readBudget(r?.budget);
  const superseded = refs(r?.superseded);
  return {
    memory: mustRecord(r?.memory, "保存结果"),
    ...(budget ? { budget } : {}),
    ...(superseded.length ? { superseded } : {}),
    ...(r?.conflict === true ? { conflict: true as const } : {}),
    ...(r?.unchanged === true ? { unchanged: true as const } : {}),
  };
}

export function readImport(v: unknown): ImportResponse {
  const r = rec(v);
  if (!r) throw new Error("后台回的导入结果不成形");
  const notes = list(r.notes).filter((n): n is string => typeof n === "string" && n !== "");
  return {
    imported: count(r.imported),
    skipped: list(r.skipped).flatMap((x) => {
      const s = rec(x);
      return s ? [{ name: str(s.name, "?"), reason: str(s.reason) }] : [];
    }),
    ...(notes.length ? { notes } : {}),
  };
}

/** memory.changed 带来的：改了哪几条（null 是说不准），是不是这个页面自己发起的那次写入 */
export interface ChangeEvent {
  ids: string[] | null;
  own: boolean;
}

export function readChanged(v: unknown, me: string): ChangeEvent {
  const r = rec(v);
  const ids = Array.isArray(r?.ids) ? r.ids.flatMap((x) => memoryId(x) ?? []) : null;
  return { ids: ids?.length ? ids : null, own: typeof r?.client === "string" && r.client === me };
}

export function readBundle(v: unknown): ExportBundle {
  const r = rec(v);
  if (!r || typeof r.content !== "string") throw new Error("后台回的导出文件不成形");
  return { name: optStr(r.name) ?? "deskmate-memories.md", content: r.content, count: count(r.count) };
}
