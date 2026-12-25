import { autoloadBudget } from "./context.ts";
import { indexLine, type MemoryStore } from "./store.ts";
import { LIMITS, type Memory, type Origin, type Scope, type Version } from "./types.ts";
import {
  chars,
  InputError,
  kindOf,
  linksOf,
  memoryId,
  mergeLinks,
  normalizeTag,
  rawStrings,
  rec,
  rejectSecrets,
  tagsOf,
  text,
} from "./validate.ts";

/**
 * 主人在「记忆」页上的增删改查（adr-027 §7）。主人看得到所有范围的；页面经 ctx.call 调用后台。
 * 页面来的也当 unknown 逐项查。主人能做 agent 不能做的：设带入、设可对外、挪范围、永久删除、回退历史版本。
 */

const OWNER = { by: "owner" as const };
const ALL: Origin = { audience: "owner" };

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
      // 和工具来处（tools.ts 的 originOf）截到同样长：这边截得短，主人挪过去的记忆对话里就读不到
      project: r.project.slice(0, 200),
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

/**
 * 历史里的一版是谁写的。存的那条 { rev, by, memory } 里 by 是「谁把这一版改掉的」，不是这一版的作者：
 * 第 1 版的作者是这条记忆的来源；别的版看上一条历史的 by（它把上一版改成了这一版）；接不上的就是不知道。
 */
function authorOf(versions: Version[], i: number): "owner" | "agent" | undefined {
  const v = versions[i];
  if (!v) return undefined;
  if (v.rev === 1) return v.memory.source.by;
  const prev = versions[i - 1];
  return prev && prev.rev + 1 === v.rev ? prev.by.by : undefined;
}

/** 详情：全文、关联（带标题）、被谁关联、历史版本 */
export function detail(store: MemoryStore, id: unknown) {
  const m = mustGet(store, id);
  const titleOf = (to: string) => store.memories.get(to)?.title;
  const versions = store.versions(m.id);
  return {
    memory: m,
    links: m.links.map((l) => ({ ...l, title: titleOf(l.to) })),
    backlinks: [...store.memories.values()]
      .filter((x) => x.links.some((l) => l.to === m.id))
      .map((x) => ({ id: x.id, title: x.title })),
    // 这一版自己的时间和作者：以前给的是「谁、什么时候把它改掉的」，AI 写的那版会被标成「我」
    versions: versions.map((v, i) => {
      const by = authorOf(versions, i);
      return { rev: v.rev, at: v.memory.updatedAt, ...(by ? { by } : {}), title: v.memory.title };
    }),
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
  // 新建就是新建：参数里夹带的 id、rev 不认（带着 id 进 save 会变成改那一条）
  const { memory, superseded } = await store.save(
    { ...r, id: undefined, rev: undefined, scope: scope.type, autoload: undefined },
    o,
    OWNER,
  );
  const set = await patch(store, { id: memory.id, autoload: r.autoload, share: r.share });
  return {
    memory: set.memory,
    ...("budget" in set && set.budget ? { budget: set.budget } : {}),
    ...(superseded.length ? { superseded } : {}),
  };
}

/**
 * 改：标题、摘要、正文、种类、标签、关联、范围、开场带入、可对外。
 * 页面带上它读到的 rev：对不上（agent 刚改过、别的窗口改过）就不写，回 conflict 和现在的样子，
 * 让主人决定用自己的还是先看看别处改了什么；不带 rev 的（开关带入、可对外，主人说了「用我的」）照写。
 */
export async function patch(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const before = mustGet(store, r.id);
  if (r.rev !== undefined && r.rev !== before.rev) return { memory: before, conflict: true as const };
  const body = text(r.body, "body", LIMITS.body, false, true) ?? before.body;
  const title = text(r.title, "title", LIMITS.title) ?? before.title;
  const hook = text(r.hook, "hook", LIMITS.hook) ?? before.hook;
  if (!title) throw new InputError("标题不能为空");
  rejectSecrets({ title, body, hook, tags: rawStrings(r.tags) });
  const scope = r.scope === undefined ? before.scope : scopeOf(r.scope, before.scope);
  const next: Memory = {
    ...before,
    kind: kindOf(r.kind) ?? before.kind,
    title,
    hook,
    body,
    tags: tagsOf(r.tags) ?? before.tags,
    // 指向已经不存在的记忆的（永久删除留下的、正文里 [[id]] 写错的）不留：页面每次整份提交关联，
    // 为一条悬空的报错会让这条记忆再也存不了
    links: mergeLinks(linksOf(r.links) ?? before.links, body, before.id).filter((l) => store.memories.has(l.to)),
    scope,
    autoload: typeof r.autoload === "boolean" ? r.autoload : before.autoload,
    // 挪范围时 share 不跟着变（adr-027 §5.4）
    share: r.share === "peer" || r.share === "private" ? r.share : before.share,
    rev: before.rev + 1,
    updatedAt: store.nowIso(),
  };
  if (JSON.stringify({ ...next, rev: 0, updatedAt: "" }) === JSON.stringify({ ...before, rev: 0, updatedAt: "" }))
    return { memory: before, unchanged: true as const };
  await store.put(next, before, OWNER);
  // 页面上把关联设成「取代」和 agent 写入时一样：旧的归档（只对这次新加的）。主人能归档任何一条
  const superseded = await store.supersede(next, before, ALL, OWNER);
  const budget =
    next.autoload && !before.autoload
      ? autoloadBudget(store, next.scope.type === "project" ? next.scope.project : undefined)
      : undefined;
  return { memory: next, ...(budget ? { budget } : {}), ...(superseded.length ? { superseded } : {}) };
}

export async function setStatus(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const before = mustGet(store, r.id);
  // 只认这两个值：以前不是 "active" 的一律当归档，传错一个字就把记忆归档了
  if (r.status !== "active" && r.status !== "archived") throw new InputError("状态不对");
  const active = r.status === "active";
  if (before.status === r.status) return { memory: before, unchanged: true as const };
  const next: Memory = {
    ...before,
    status: active ? "active" : "archived",
    rev: before.rev + 1,
    updatedAt: store.nowIso(),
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

/**
 * 回退到某一版：作为新的一版写入。只取内容（标题、摘要、正文、种类、标签、关联），
 * 范围、状态、带入、可对外、用过几次都留现在的——主人想找回一段旧文字，不该连「谁读得到」「归没归档」也变回去。
 */
export async function revert(store: MemoryStore, raw: unknown) {
  const r = rec(raw) ?? {};
  const cur = mustGet(store, r.id);
  const v = store.versions(cur.id).find((x) => x.rev === r.rev);
  if (!v) throw new InputError("没有这一版");
  const old = v.memory;
  const next: Memory = {
    ...cur,
    kind: old.kind,
    title: old.title,
    hook: old.hook,
    body: old.body,
    tags: old.tags,
    // 那一版关联的记忆后来可能删了
    links: old.links.filter((l) => store.memories.has(l.to)),
    rev: cur.rev + 1,
    updatedAt: store.nowIso(),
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
  // 新名字和别处一样有长度上限：超了能存的话，这条记忆在页面上就再也保存不了（保存时带着全部标签）
  if (chars(to) > LIMITS.tag) throw new InputError(`标签「${to}」超过 ${LIMITS.tag} 个字`);
  rejectSecrets({ tag: String(r.to ?? "") });
  if (from === to) return { changed: 0 };
  let n = 0;
  for (const m of [...store.memories.values()]) {
    if (!m.tags.includes(from)) continue;
    const tags = [...new Set(m.tags.map((t) => (t === from ? to : t)))];
    await store.put({ ...m, tags, rev: m.rev + 1, updatedAt: store.nowIso() }, m, OWNER);
    n++;
  }
  return { changed: n };
}
