import { autoloadBudget } from "./context.ts";
import { indexLine, type MemoryStore } from "./store.ts";
import { LIMITS, type Memory, type Origin, type Scope } from "./types.ts";
import {
  InputError,
  kindOf,
  linksOf,
  memoryId,
  mergeLinks,
  normalizeTag,
  rec,
  rejectSecrets,
  tagsOf,
  text,
} from "./validate.ts";

/**
 * 主人在「记忆」页上的增删改查（adr-027 §7）。主人看得到所有范围的；页面经 ctx.broadcast 发请求，后台回。
 * 页面来的也当 unknown 逐项查。主人能做 agent 不能做的：设带入、设可对外、挪范围、永久删除、回退历史版本。
 */

const OWNER = { by: "owner" as const };
const ALL: Origin = { audience: "owner" };

/** 主人能看到所有项目的：拿某条自己的项目当来处 */
const originFor = (m: Memory): Origin =>
  m.scope.type === "project"
    ? { audience: "owner", project: m.scope.project }
    : ALL;

function mustGet(store: MemoryStore, id: unknown): Memory {
  const m = store.memories.get(memoryId(id));
  if (!m) throw new InputError("没有这条记忆");
  return m;
}

function scopeOf(raw: unknown, current?: Scope): Scope {
  const r = rec(raw);
  if (!r) return current ?? { type: "general" };
  if (r.type === "general") return { type: "general" };
  if (r.type === "project" && typeof r.project === "string" && r.project) {
    const name = typeof r.name === "string" ? r.name.slice(0, 200) : undefined;
    return {
      type: "project",
      project: r.project.slice(0, 128),
      ...(name ? { name } : {}),
    };
  }
  throw new InputError("范围不对");
}

/** 列表：所有条目的索引行 + 主人才看的几项；左栏用的项目、标签、计数 */
export function list(store: MemoryStore) {
  const items = [...store.memories.values()].map((m) => ({
    ...indexLine(m),
    status: m.status,
    project: m.scope.type === "project" ? m.scope.project : undefined,
    projectName: m.scope.type === "project" ? m.scope.name : undefined,
    autoload: m.autoload,
    share: m.share,
    by: m.source.by,
    useCount: m.useCount,
    lastUsedAt: m.lastUsedAt,
    createdAt: m.createdAt,
  }));
  const projects = new Map<string, { id: string; name?: string; count: number }>();
  const tags = new Map<string, number>();
  for (const m of store.memories.values()) {
    if (m.status !== "active") continue;
    if (m.scope.type === "project") {
      const p = projects.get(m.scope.project) ?? {
        id: m.scope.project,
        ...(m.scope.name ? { name: m.scope.name } : {}),
        count: 0,
      };
      p.count++;
      projects.set(p.id, p);
    }
    for (const t of m.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
  }
  return {
    items,
    projects: [...projects.values()],
    tags: Object.fromEntries([...tags].sort((a, b) => b[1] - a[1])),
    limits: LIMITS,
  };
}

/** 详情：全文、关联（带标题）、被谁关联、历史版本 */
export function detail(store: MemoryStore, id: unknown) {
  const m = mustGet(store, id);
  const titleOf = (to: string) => store.memories.get(to)?.title;
  return {
    memory: m,
    links: m.links.map((l) => ({ ...l, title: titleOf(l.to) })),
    backlinks: [...store.memories.values()]
      .filter((x) => x.links.some((l) => l.to === m.id))
      .map((x) => ({ id: x.id, title: x.title })),
    versions: store.versions(m.id).map((v) => ({
      rev: v.rev,
      at: v.at,
      by: v.by.by,
      title: v.memory.title,
    })),
  };
}

/** 新建（主人写的）：字段同 agent，范围由主人选 */
export async function create(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const scope = scopeOf(r.scope);
  const o: Origin =
    scope.type === "project"
      ? {
          audience: "owner",
          project: scope.project,
          ...(scope.name ? { projectName: scope.name } : {}),
        }
      : ALL;
  const { memory } = await store.save(
    { ...r, scope: scope.type, autoload: undefined },
    o,
    OWNER,
  );
  return patch(store, { id: memory.id, autoload: r.autoload, share: r.share });
}

/**
 * 改：标题、摘要、正文、种类、标签、关联、范围、开场带入、可对外。
 * 主人改动不比 rev（页面上只有一个人在改），但存一版历史。
 */
export async function patch(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const before = mustGet(store, r.id);
  const body = text(r.body, "正文", LIMITS.body) ?? before.body;
  const title = text(r.title, "标题", LIMITS.title) ?? before.title;
  const hook = text(r.hook, "摘要", LIMITS.hook) ?? before.hook;
  if (!title) throw new InputError("标题不能为空");
  rejectSecrets(title, hook, body);
  const scope = r.scope === undefined ? before.scope : scopeOf(r.scope, before.scope);
  const next: Memory = {
    ...before,
    kind: kindOf(r.kind) ?? before.kind,
    title,
    hook,
    body,
    tags: tagsOf(r.tags) ?? before.tags,
    links: mergeLinks(linksOf(r.links) ?? before.links, body, before.id),
    scope,
    autoload: typeof r.autoload === "boolean" ? r.autoload : before.autoload,
    // 挪范围时 share 不跟着变（adr-027 §5.4）
    share: r.share === "peer" || r.share === "private" ? r.share : before.share,
    rev: before.rev + 1,
    updatedAt: new Date().toISOString(),
  };
  if (JSON.stringify({ ...next, rev: 0, updatedAt: "" }) === JSON.stringify({ ...before, rev: 0, updatedAt: "" }))
    return { memory: before };
  await store.put(next, before, OWNER);
  const budget =
    next.autoload && !before.autoload
      ? autoloadBudget(store, next.scope.type === "project" ? next.scope.project : undefined)
      : undefined;
  return { memory: next, ...(budget ? { budget } : {}) };
}

export async function setStatus(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const before = mustGet(store, r.id);
  const active = r.status === "active";
  if (before.status === (active ? "active" : "archived")) return { memory: before };
  const next: Memory = {
    ...before,
    status: active ? "active" : "archived",
    rev: before.rev + 1,
    updatedAt: new Date().toISOString(),
  };
  if (active) delete next.archivedReason;
  else next.archivedReason = "archived by owner";
  await store.put(next, before, OWNER);
  return { memory: next };
}

/** 永久删除：只删已归档的 */
export async function remove(store: MemoryStore, raw: unknown) {
  const m = mustGet(store, rec(raw)?.id);
  if (m.status !== "archived") throw new InputError("先归档再删除");
  await store.remove(m.id);
  return { removed: m.id };
}

/** 回退到某一版：作为新的一版写入 */
export async function revert(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const cur = mustGet(store, r.id);
  const v = store.versions(cur.id).find((x) => x.rev === r.rev);
  if (!v) throw new InputError("没有这一版");
  const next: Memory = {
    ...v.memory,
    rev: cur.rev + 1,
    updatedAt: new Date().toISOString(),
    useCount: cur.useCount,
    autoload: cur.autoload,
    share: cur.share,
  };
  await store.put(next, cur, OWNER);
  return { memory: next };
}

/** 标签改名或合并：一次改所有用到它的记忆 */
export async function renameTag(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const from = normalizeTag(String(r.from ?? ""));
  const to = normalizeTag(String(r.to ?? ""));
  if (!from || !to) throw new InputError("标签不能为空");
  let n = 0;
  for (const m of [...store.memories.values()]) {
    if (!m.tags.includes(from)) continue;
    const tags = [...new Set(m.tags.map((t) => (t === from ? to : t)))];
    await store.put({ ...m, tags, rev: m.rev + 1, updatedAt: new Date().toISOString() }, m, OWNER);
    n++;
  }
  return { changed: n };
}

export { originFor };
