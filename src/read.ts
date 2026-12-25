import { KINDS, LIMITS, type Link, type Memory, type MemoryRef, type ReceiptRecord, type Scope, type Source, type Version } from "./types.ts";
import { MEMORY_ID, rec } from "./validate.ts";

/**
 * 盘上读回来的记忆、历史、回执逐项查（Deskmate 硬规矩 4）：旧版本留下的、写到一半的、主人手改过的都可能在里面。
 * 一条坏的只丢它自己，不能让整页打不开。
 */

const isoOr = (v: unknown, fallback: string): string =>
  typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : fallback;

function readScope(v: unknown): Scope | undefined {
  const r = rec(v);
  if (!r) return undefined;
  if (r.type === "general") return { type: "general" };
  if (r.type !== "project" || typeof r.project !== "string" || !r.project) return undefined;
  return {
    type: "project",
    project: r.project,
    ...(typeof r.path === "string" && r.path ? { path: r.path } : {}),
    ...(typeof r.name === "string" && r.name ? { name: r.name } : {}),
  };
}

function readSource(v: unknown): Source {
  const r = rec(v);
  if (r?.by === "owner") return { by: "owner" };
  // 来源缺了、认不出的当 agent 写的：不能凭空算成「主人写的」
  return {
    by: "agent",
    ...(typeof r?.agent === "string" && r.agent ? { agent: r.agent } : {}),
    ...(typeof r?.session === "string" && r.session ? { session: r.session } : {}),
  };
}

function readLinks(v: unknown): Link[] {
  if (!Array.isArray(v)) return [];
  const out: Link[] = [];
  for (const x of v) {
    const l = rec(x);
    if (!l || typeof l.to !== "string" || !MEMORY_ID.test(l.to)) continue;
    const rel = l.rel === "supersedes" ? "supersedes" : "related";
    if (!out.some((o) => o.to === l.to && o.rel === rel)) out.push({ to: l.to, rel });
  }
  return out;
}

/**
 * 存盘读回来的也逐项查（硬规矩 4）。认不出是哪条（id、标题、正文、版本号）、范围不成形的整条丢；
 * 别的字段坏了补默认值——来源缺了当 agent 写的，时间缺了补 fallback，种类不认当 reference。
 * 范围不成形不能猜：猜成非项目就处处读得到了。
 */
export function readMemory(v: unknown, fallback: string = new Date().toISOString()): Memory | undefined {
  const r = rec(v);
  if (!r) return undefined;
  if (typeof r.id !== "string" || !MEMORY_ID.test(r.id)) return undefined;
  if (typeof r.title !== "string" || typeof r.body !== "string") return undefined;
  if (typeof r.rev !== "number" || !Number.isFinite(r.rev)) return undefined;
  const scope = readScope(r.scope);
  if (!scope) return undefined;
  const updatedAt = isoOr(r.updatedAt, isoOr(r.createdAt, fallback));
  const status = r.status === "archived" ? "archived" : "active";
  return {
    id: r.id,
    kind: KINDS.find((k) => k === r.kind) ?? "reference",
    title: r.title,
    hook: typeof r.hook === "string" ? r.hook : "",
    body: r.body,
    scope,
    tags: Array.isArray(r.tags)
      ? [...new Set(r.tags.filter((t): t is string => typeof t === "string" && t !== ""))]
      : [],
    links: readLinks(r.links),
    autoload: r.autoload === true,
    share: r.share === "peer" ? "peer" : "private",
    source: readSource(r.source),
    status,
    ...(status === "archived" && typeof r.archivedReason === "string" ? { archivedReason: r.archivedReason } : {}),
    rev: Math.max(1, Math.floor(r.rev)),
    createdAt: isoOr(r.createdAt, updatedAt),
    updatedAt,
    ...(typeof r.lastUsedAt === "string" && Number.isFinite(Date.parse(r.lastUsedAt))
      ? { lastUsedAt: r.lastUsedAt }
      : {}),
    useCount: typeof r.useCount === "number" && Number.isFinite(r.useCount) && r.useCount > 0 ? Math.floor(r.useCount) : 0,
  };
}

/** 一条记忆的历史：每一版里的记忆同样查，坏的那版丢掉；不是这条记忆的也不要 */
export function readHistory(v: unknown, id: string, fallback: string): Version[] {
  if (!Array.isArray(v)) return [];
  const out: Version[] = [];
  for (const x of v) {
    const r = rec(x);
    const memory = readMemory(r?.memory, fallback);
    if (!r || !memory || memory.id !== id) continue;
    out.push({
      rev: typeof r.rev === "number" && Number.isFinite(r.rev) ? r.rev : memory.rev,
      at: isoOr(r.at, memory.updatedAt),
      by: readSource(r.by),
      memory,
    });
  }
  return out.slice(-LIMITS.history);
}

/** 一张回执：前后两份记忆都要认得出，而且是同一条 */
export function readReceipt(v: unknown, fallback: string): ReceiptRecord | undefined {
  const r = rec(v);
  if (!r || typeof r.id !== "string" || !r.id) return undefined;
  if (r.action !== "create" && r.action !== "update" && r.action !== "archive") return undefined;
  const after = readMemory(r.after, fallback);
  if (!after || r.memory !== after.id) return undefined;
  const before = r.before == null ? null : readMemory(r.before, fallback);
  if (before === undefined || (before && before.id !== after.id)) return undefined;
  // 取代名单：老回执没有这一项（留着 undefined，撤回时按当时的取代关联认）；有的话每项都要是一个 id
  const superseded = Array.isArray(r.superseded)
    ? r.superseded.flatMap((x): MemoryRef[] => {
        const s = rec(x);
        return s && typeof s.id === "string" && MEMORY_ID.test(s.id)
          ? [{ id: s.id, title: typeof s.title === "string" ? s.title : s.id }]
          : [];
      })
    : undefined;
  return {
    id: r.id,
    memory: after.id,
    action: r.action,
    before,
    after,
    at: isoOr(r.at, after.updatedAt),
    ...(superseded ? { superseded } : {}),
  };
}
