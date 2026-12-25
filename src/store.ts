import { memoryLimiter, type WriteLimiter } from "./limit.ts";
import { SearchIndex, recencyBoost } from "./search.ts";
import { readHistory, readMemory, readReceipt } from "./read.ts";
import {
  type Kind,
  LIMITS,
  type Link,
  type Memory,
  type MemoryRef,
  type Origin,
  type ReceiptRecord,
  type Scope,
  type Source,
  type Version,
} from "./types.ts";
import {
  InputError,
  kindOf,
  linksOf,
  memoryId,
  mergeLinks,
  rawStrings,
  rec,
  rejectSecrets,
  tagsOf,
  text,
  tooManyLinks,
} from "./validate.ts";

/**
 * 记忆的存取（adr-027 §4、§5、§8）。存在 ctx.data 里，一条一个键：
 * m.<id> 本体，h.<id> 最近 5 版历史，r.<回执号> 回执（撤回用），最近 200 张。
 * 读的边界按来处判：项目的只在这个项目里读得到；别的项目的 id 回「没有这条」。
 * 插件接口 3.0 每条命令可能在新进程里跑：这个对象只是从 ctx.data 建的缓存，见 runtime.ts。
 */

export interface DataPort {
  write(key: string, value: unknown): Promise<void>;
}

export type { ReceiptRecord } from "./types.ts";

export interface SaveResult {
  memory: Memory;
  /** 没有回执：内容没变（unchanged），什么都没写 */
  receipt?: ReceiptRecord;
  unchanged?: true;
  duplicates: { id: string; title: string }[];
  /** 这次改动顺带把「开场带入」关了（agent 改了一条带入的记忆） */
  autoloadOff?: true;
  /** 这次新加的「取代」归档了谁 */
  superseded: MemoryRef[];
  /** agent 想取代、但那条是主人写的：没归档，关联存成了 related */
  keptActive: MemoryRef[];
}

const RECEIPTS_KEPT = 200;
/** 活跃条数到软上限的几倍就拒 agent 的新建 */
const HARD_CAP_FACTOR = 2;
const nowIso = (now: number) => new Date(now).toISOString();

export class MemoryStore {
  readonly memories = new Map<string, Memory>();
  private readonly history = new Map<string, Version[]>();
  private readonly receipts = new Map<string, ReceiptRecord>();
  /** 盘上没人要的键：记忆已经删了，历史、回执还留着的 */
  private leftovers: string[] = [];
  /** 检索索引：头一次搜的时候才建（开场带入、列表用不着它，冷起时省掉这一步） */
  private index: SearchIndex | undefined;

  private data: DataPort;
  private limiter: WriteLimiter;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    data: DataPort,
    now: () => number = Date.now,
    random: () => number = Math.random,
    limiter: WriteLimiter = memoryLimiter(now),
  ) {
    this.data = data;
    this.now = now;
    this.random = random;
    this.limiter = limiter;
  }

  /** 这一条命令往哪写、限流记在哪（缓存的对象跨命令复用，宿主的端口每条命令换一次） */
  bind(data: DataPort, limiter: WriteLimiter): void {
    this.data = data;
    this.limiter = limiter;
  }

  /** 现在的时间（主人那几个操作也用这个钟，测试里好控制） */
  nowIso(): string {
    return nowIso(this.now());
  }

  /** 索引建好了没有（测试看） */
  get indexed(): boolean {
    return this.index !== undefined;
  }

  private searchIndex(): SearchIndex {
    if (!this.index) {
      this.index = new SearchIndex();
      for (const m of this.memories.values()) this.index.put(m);
    }
    return this.index;
  }

  /**
   * 启动时读全量（ctx.data.get() 的整份）。盘上读回来的逐项查（硬规矩 4）：一条坏的只丢它自己，
   * 不能让整页打不开；键名和里面的 id 对不上的也不要（防手改、防写了一半）。
   */
  load(all: Record<string, unknown>): void {
    const fallback = nowIso(this.now());
    const receipts: ReceiptRecord[] = [];
    this.leftovers = [];
    for (const [key, value] of Object.entries(all)) {
      // 记忆已经不在盘上了，它的历史、回执还在：0.3.2 以前「永久删除」不删回执留下的，里面是整条记忆的全文。
      // 记下来等 sweep 清掉（只看盘上有没有那个键；读不出来的坏记忆不算没了）
      const owner = key.startsWith("h.") ? key.slice(2) : key.startsWith("r.") ? rec(value)?.memory : undefined;
      if (typeof owner === "string" && !Object.hasOwn(all, `m.${owner}`)) {
        this.leftovers.push(key);
        continue;
      }
      if (key.startsWith("m.")) {
        const m = readMemory(value, fallback);
        if (m && m.id === key.slice(2)) this.memories.set(m.id, m);
      } else if (key.startsWith("h.")) {
        const id = key.slice(2);
        const h = readHistory(value, id, fallback);
        if (h.length) this.history.set(id, h);
      } else if (key.startsWith("r.")) {
        const r = readReceipt(value, fallback);
        if (r && r.id === key.slice(2)) receipts.push(r);
      }
    }
    // 「只留最近 200 张」按 Map 的先后删最早的：宿主给键的顺序不一定是写入的先后，按回执自己的时间排一遍
    receipts.sort((a, b) => a.at.localeCompare(b.at));
    for (const r of receipts) this.receipts.set(r.id, r);
  }

  /** 把 load 时发现的「记忆没了、历史和回执还留着」的键从盘上删掉；回删了几个 */
  async sweep(): Promise<number> {
    const keys = this.leftovers;
    this.leftovers = [];
    for (const key of keys) await this.data.write(key, null);
    return keys.length;
  }

  // ---- 边界 ----

  /** 这个来处读得到这条吗：项目的要同一个项目；同事来问的只给 peer */
  visible(m: Memory, o: Origin): boolean {
    if (o.audience === "peer" && m.share !== "peer") return false;
    if (m.scope.type === "general") return true;
    // 项目记忆要有一个真的项目号才比：缺了的话 undefined === undefined，没有项目的来处反而读得到
    const p = m.scope.project;
    return typeof p === "string" && p !== "" && p === o.project;
  }

  private find(id: string, o: Origin): Memory {
    const m = this.memories.get(id);
    if (!m || !this.visible(m, o))
      throw new InputError(`No memory ${id}.`);
    return m;
  }

  // ---- 读 ----

  /**
   * 主人在「记忆」页搜：不按 agent 的可见规则，所有项目、已归档的都搜；
   * 只回 id 和得分，项目、标签、种类、状态这些筛选由页面在列表上做，和左栏的筛选一致。
   */
  rank(query: string, limit = 500): { id: string; score: number }[] {
    const index = this.searchIndex();
    // 查询词进循环前切一次
    const q = index.prepare(query);
    if (!q) return [];
    const now = this.now();
    const out: { id: string; score: number }[] = [];
    for (const m of this.memories.values()) {
      const s = index.score(m.id, q);
      if (s > 0) out.push({ id: m.id, score: s * recencyBoost(m, now) });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  search(
    input: {
      query?: string;
      tags?: string[];
      kind?: Kind;
      scope?: "project" | "general" | "both";
      limit?: number;
      archived?: boolean;
    },
    o: Origin,
  ) {
    const now = this.now();
    const text = input.query?.trim() ?? "";
    const index = text ? this.searchIndex() : undefined;
    // 有查询词但切不出词（只有标点、emoji）：和以前一样一条都不中
    const q = index?.prepare(text);
    const hits: { m: Memory; score: number }[] = [];
    const facets = new Map<string, number>();
    for (const m of this.memories.values()) {
      if (!this.visible(m, o)) continue;
      if ((m.status === "archived") !== (input.archived === true)) continue;
      if (input.kind && m.kind !== input.kind) continue;
      const sc = input.scope ?? "both";
      if (sc !== "both" && m.scope.type !== sc) continue;
      if (input.tags?.length && !input.tags.every((t) => m.tags.includes(t)))
        continue;
      let score = index ? (q ? index.score(m.id, q) : 0) : 1;
      if (index && score === 0) continue;
      if (m.scope.type === "project") score *= 1.5;
      score *= recencyBoost(m, now);
      hits.push({ m, score });
      for (const t of m.tags) facets.set(t, (facets.get(t) ?? 0) + 1);
    }
    hits.sort(
      (a, b) =>
        b.score - a.score || b.m.updatedAt.localeCompare(a.m.updatedAt),
    );
    const limit = Math.min(input.limit ?? 10, LIMITS.searchLimit);
    return {
      total: hits.length,
      hits: hits.slice(0, limit).map(({ m, score }) => ({
        ...indexLine(m),
        score: Math.round(score * 100) / 100,
      })),
      tags: Object.fromEntries(
        [...facets].sort((a, b) => b[1] - a[1]).slice(0, 30),
      ),
    };
  }

  /** 全文 + 关联的标题；记一笔用到 */
  get(ids: string[], o: Origin) {
    // 先全部找到：一批里有一个看不到就整批失败，不能前面几条已经记了一次「用到」
    const found = ids.map((id) => this.find(id, o));
    const out = found.map((m) => {
      this.touch(m);
      const titleOf = (to: string) => {
        const t = this.memories.get(to);
        return t && this.visible(t, o) ? t.title : undefined;
      };
      const linked = m.links
        .map((l) => ({ ...l, title: titleOf(l.to) }))
        .filter((l) => l.title !== undefined);
      const backlinks = [...this.memories.values()]
        .filter(
          (x) =>
            x.id !== m.id &&
            this.visible(x, o) &&
            x.links.some((l) => l.to === m.id),
        )
        .map((x) => ({ id: x.id, title: x.title }));
      const last = this.history.get(m.id)?.at(-1);
      return {
        ...m,
        links: linked,
        backlinks,
        ...(last ? { lastChangedBy: last.by } : {}),
      };
    });
    return out;
  }

  /** 用到一次：更新 lastUsedAt、useCount（写盘由 ctx.data 合批） */
  touch(m: Memory): void {
    const next = {
      ...m,
      lastUsedAt: nowIso(this.now()),
      useCount: m.useCount + 1,
    };
    this.memories.set(m.id, next);
    void this.data.write(`m.${m.id}`, next).catch(() => {});
  }

  /** 常用标签，带入块末尾附上，让 agent 先用已有的 */
  topTags(o: Origin, n = 30): string[] {
    const c = new Map<string, number>();
    for (const m of this.memories.values())
      if (m.status === "active" && this.visible(m, o))
        for (const t of m.tags) c.set(t, (c.get(t) ?? 0) + 1);
    return [...c]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([t]) => t);
  }

  // ---- agent 写 ----

  /**
   * memory_save：不带 id 是新建；带 id 要带 rev。agent 只能改 agent 写的；autoload 传了也不理。
   * 疑似重复照存，结果里列出来让 agent 决定合不合并。
   */
  async save(raw: unknown, o: Origin, by: Source): Promise<SaveResult> {
    const r = rec(raw) ?? {};
    const id = r.id === undefined ? undefined : memoryId(r.id);
    const before = id ? this.find(id, o) : undefined;
    if (before && by.by === "agent" && before.source.by === "owner")
      throw new InputError(
        "This memory was written by the owner; agents cannot change it. Suggest the change to the owner in the chat instead.",
      );
    // 归档的记忆搜不到、agent 也恢复不了：往里写等于写了没人读得到，还以为成功了
    if (before?.status === "archived" && by.by === "agent")
      throw new InputError(
        `${before.id} is archived${before.archivedReason ? ` (${before.archivedReason})` : ""} and cannot be changed. Create a new memory instead.`,
      );
    if (before && r.rev !== before.rev)
      throw new InputError(
        `rev mismatch: the memory is at rev ${before.rev}. Read it again with memory_get, then retry.`,
      );
    const kind = kindOf(r.kind) ?? before?.kind ?? "project";
    const title = text(r.title, "title", LIMITS.title, !before) ?? before?.title ?? "";
    const body = text(r.body, "body", LIMITS.body, !before, true) ?? before?.body ?? "";
    // 更新时给了空白的标题、正文不能把原来的清空（"" ?? x 取的是 ""）
    if (!title) throw new InputError("title must not be empty.", "标题不能为空");
    if (!body) throw new InputError("body must not be empty.", "正文不能为空");
    const hook =
      text(r.hook, "hook", LIMITS.hook) ??
      before?.hook ??
      firstLine(body, LIMITS.hook);
    // 标签的原文也查：存的时候会转小写，AWS 的访问密钥 ID 正好 20 位，转回大写就是原样
    // 正文排在摘要前面查：摘要没给时取的是正文第一行，先报「摘要」主人会找不到是哪儿
    rejectSecrets({ title, body, hook, tags: rawStrings(r.tags) });
    const tags = tagsOf(r.tags) ?? before?.tags ?? [];
    // 主人看得见全部：在页面上新建非项目记忆时关联一条项目记忆（下拉框里列的就是所有项目的），不该报「没有这条」
    const known = (to: string) => {
      const t = this.memories.get(to);
      return t !== undefined && (by.by === "owner" || this.visible(t, o));
    };
    const explicit = linksOf(r.links);
    for (const l of explicit ?? [])
      if (!known(l.to)) throw new InputError(`links: no memory ${l.to}.`, `要关联的记忆 ${l.to} 不存在`);
    // 原有的关联里，这个来处看不见的（别的项目的对话加的）原样留着：agent 没见过它们，谈不上要删；
    // 以前统一按当前来处过滤，在 A 项目里改一下非项目记忆的摘要，它指向 B 项目的关联就没了
    const mine = (before?.links ?? []).filter((l) => known(l.to));
    const hidden = (before?.links ?? []).filter((l) => !known(l.to) && this.memories.has(l.to));
    // 正文里 [[id]] 指向不存在的（比如导入时还没建的）不算关联，不报错
    const merged = [...mergeLinks(explicit ?? mine, body, id).filter((l) => known(l.to)), ...hidden];
    if (merged.length > LIMITS.links) tooManyLinks(merged.length);
    // agent 不能归档主人写的，「取代」不是绕过去的路：这样的关联存成 related，并在结果里告诉 agent 旧的还活着
    // （原来是悄悄跳过，agent 得到「Saved」以为换掉了，页面上新的那条还挂着「取代」）
    const hadSupersedes = supersededIds(before);
    const keptActive: MemoryRef[] = [];
    const links: Link[] = [];
    for (const l of merged) {
      const t = this.memories.get(l.to);
      const demote =
        l.rel === "supersedes" && by.by === "agent" && t?.source.by === "owner" && !hadSupersedes.has(l.to);
      if (demote && t) keptActive.push({ id: t.id, title: t.title });
      const next: Link = demote ? { to: l.to, rel: "related" } : l;
      if (!links.some((x) => x.to === next.to && x.rel === next.rel)) links.push(next);
    }
    const scope = this.scopeFor(r.scope, kind, o, before);
    const at = nowIso(this.now());
    // 设了「开场带入」的记忆会原样进每个对话的开头：agent 改了它的内容，带入就关掉，等主人看过再重开，
    // 不然改一条记忆就等于往所有对话里塞一段字（主人撤回这次改动时带入跟着恢复）
    const autoloadOff = before !== undefined && before.autoload && by.by === "agent";
    const memory: Memory = before
      ? {
          ...before,
          kind,
          title,
          hook,
          body,
          tags,
          links,
          scope,
          autoload: autoloadOff ? false : before.autoload,
          rev: before.rev + 1,
          updatedAt: at,
        }
      : {
          id: this.newId(),
          kind,
          title,
          hook,
          body,
          scope,
          tags,
          links,
          autoload: false,
          share: scope.type === "project" ? "peer" : "private",
          source: by,
          status: "active",
          rev: 1,
          createdAt: at,
          updatedAt: at,
          useCount: 0,
        };
    // 内容一点没变的更新：不涨版本、不占历史（只留 5 版，打转几下真正的旧版本就冲没了）、不出回执
    if (before && sameContent(before, memory))
      return { memory: before, unchanged: true, duplicates: [], superseded: [], keptActive };
    if (!before && by.by === "agent") this.capacity(scope);
    // 限流放在都查过、真要写之前：不合格的调用不占名额
    await this.rateLimit(o, by);
    // 疑似重复只给 agent 列（主人在页面上新建、导入用不着）：它要建检索索引、搜一遍，一批导入几千个文件时省掉
    const duplicates = before || by.by === "owner" ? [] : this.similar(memory, o);
    await this.put(memory, before ?? null, by);
    const superseded = await this.supersede(memory, before ?? null, o, by);
    const receipt = await this.receipt(memory.id, before ? "update" : "create", before ?? null, memory, by, superseded);
    return {
      memory,
      receipt,
      duplicates,
      superseded,
      keptActive,
      ...(autoloadOff ? { autoloadOff: true as const } : {}),
    };
  }

  /** memory_archive：agent 只能归档 agent 写的 */
  async archive(raw: unknown, o: Origin, by: Source): Promise<SaveResult> {
    const r = rec(raw) ?? {};
    const before = this.find(memoryId(r.id), o);
    const reason = text(r.reason, "reason", LIMITS.reason, true) ?? "";
    if (by.by === "agent" && before.source.by === "owner")
      throw new InputError(
        "This memory was written by the owner; agents cannot archive it. Suggest it to the owner instead.",
      );
    if (before.status === "archived")
      throw new InputError(`${before.id} is already archived.`);
    // 归档原因原样存、原样显示给主人，同样不能带密钥
    rejectSecrets({ reason });
    await this.rateLimit(o, by);
    const memory: Memory = {
      ...before,
      status: "archived",
      archivedReason: reason,
      rev: before.rev + 1,
      updatedAt: nowIso(this.now()),
    };
    await this.put(memory, before, by);
    const receipt = await this.receipt(memory.id, "archive", before, memory);
    return { memory, receipt, duplicates: [], superseded: [], keptActive: [] };
  }

  // ---- 主人撤回、恢复（经内核的回执按钮） ----

  /** 撤回回到 before（新建的就归档），恢复回到 after；都作为新的一版写入，历史里都在 */
  async undo(receiptId: string, action: "undo" | "redo"): Promise<Memory> {
    const r = this.receipts.get(receiptId);
    // 回执只留最近 200 张；永久删除一条记忆时它的回执也一起删了——两种情况这里都是「找不到」
    if (!r)
      throw new InputError(
        "This change is too old to undo.",
        "这次改动已经撤不回了：太早了，或者这条记忆已经被永久删除",
      );
    const cur = this.memories.get(r.memory);
    if (!cur) throw new InputError("The memory has been deleted.", "这条记忆已经被永久删除，撤不回了");
    const at = nowIso(this.now());
    const target =
      action === "redo"
        ? r.after
        : (r.before ?? {
            ...r.after,
            status: "archived" as const,
            archivedReason: "undone by owner",
          });
    // 带入开关平时不跟着撤回走（那是主人单独开关的）；只有这张回执自己把它关了的那次：
    // 撤回时一起开回来，恢复时照样再关上（恢复的是 agent 的内容，要主人看过才带）
    const turnedOff = r.before?.autoload === true && r.after.autoload === false;
    const next: Memory = {
      ...target,
      autoload: turnedOff ? action === "undo" : cur.autoload,
      share: cur.share,
      // 范围也是主人的事：主人后来挪过范围，撤回一段文字的改动不该把它挪回去
      scope: cur.scope,
      rev: cur.rev + 1,
      updatedAt: at,
      useCount: cur.useCount,
      ...(cur.lastUsedAt ? { lastUsedAt: cur.lastUsedAt } : {}),
    };
    if (next.status === "active") delete next.archivedReason;
    await this.put(next, cur, { by: "owner" });
    // 这张回执取代归档了谁，撤回时一起回来（不然新旧两条都没了），恢复时再照样归档回去。
    // 名单记在回执上；0.3.3 以前的回执没有这一项，只有「新建」的按它当时的取代关联认
    const reason = `superseded by ${r.memory}`;
    const ids =
      r.superseded?.map((x) => x.id) ??
      (r.action === "create" ? r.after.links.filter((l) => l.rel === "supersedes").map((l) => l.to) : []);
    for (const id of ids) {
      const old = this.memories.get(id);
      if (!old) continue;
      if (action === "undo" && old.status === "archived" && old.archivedReason === reason) {
        const back: Memory = { ...old, status: "active", rev: old.rev + 1, updatedAt: at };
        delete back.archivedReason;
        await this.put(back, old, { by: "owner" });
      } else if (action === "redo" && old.status === "active" && old.source.by !== "owner")
        await this.put(
          { ...old, status: "archived", archivedReason: reason, rev: old.rev + 1, updatedAt: at },
          old,
          { by: "owner" },
        );
    }
    return next;
  }

  // ---- 内部 ----

  /** 写一条：存本体、推一版历史、改索引 */
  async put(m: Memory, before: Memory | null, by: Source): Promise<void> {
    this.memories.set(m.id, m);
    this.index?.put(m);
    await this.data.write(`m.${m.id}`, m);
    if (before) {
      const h = [
        ...(this.history.get(m.id) ?? []),
        { rev: before.rev, at: nowIso(this.now()), by, memory: before },
      ].slice(-LIMITS.history);
      this.history.set(m.id, h);
      await this.data.write(`h.${m.id}`, h);
    }
  }

  /** 永久删除（只有主人、只删已归档的）：本体、历史、它的回执都去掉——回执里存着改动前后的整条记忆，不删的话正文还留在盘上 */
  async remove(id: string): Promise<void> {
    this.memories.delete(id);
    this.history.delete(id);
    this.index?.remove(id);
    await this.data.write(`m.${id}`, null);
    await this.data.write(`h.${id}`, null);
    for (const [rid, r] of [...this.receipts])
      if (r.memory === id) {
        this.receipts.delete(rid);
        await this.data.write(`r.${rid}`, null);
      }
  }

  versions(id: string): Version[] {
    return this.history.get(id) ?? [];
  }

  /**
   * 新的取代旧的：旧的自动归档，回这次归档了谁。只管这次新加的取代关联——每次保存都把所有的重跑一遍的话，
   * 主人恢复过的旧记忆，agent 再改一下新的（哪怕只改摘要）就又被归档回去。
   * agent 只能取代自己看得见的、不是主人写的；主人在页面上设的不受这两条限制。
   */
  async supersede(m: Memory, before: Memory | null, o: Origin, by: Source): Promise<MemoryRef[]> {
    const had = supersededIds(before ?? undefined);
    const done: MemoryRef[] = [];
    for (const l of m.links) {
      if (l.rel !== "supersedes" || had.has(l.to)) continue;
      const old = this.memories.get(l.to);
      if (!old || old.status === "archived") continue;
      // 和 memory_archive 同一条规矩：agent 不能归档主人写的，「取代」不是绕过去的路
      if (by.by === "agent" && (!this.visible(old, o) || old.source.by === "owner")) continue;
      await this.put(
        {
          ...old,
          status: "archived",
          archivedReason: `superseded by ${m.id}`,
          rev: old.rev + 1,
          updatedAt: m.updatedAt,
        },
        old,
        by,
      );
      done.push({ id: old.id, title: old.title });
    }
    return done;
  }

  private async receipt(
    memory: string,
    action: ReceiptRecord["action"],
    before: Memory | null,
    after: Memory,
    by?: Source,
    superseded: MemoryRef[] = [],
  ): Promise<ReceiptRecord> {
    const id = `r${this.now().toString(36)}${Math.floor(this.random() * 1e6).toString(36)}`;
    const r: ReceiptRecord = { id, memory, action, before, after, at: nowIso(this.now()), superseded };
    // 回执是给主人撤回 agent 的改动用的，只留 200 张：主人自己在页面上新建、导入的不占名额（导入一批就把 agent 的全挤掉了）
    if (by?.by === "owner") return r;
    this.receipts.set(id, r);
    await this.data.write(`r.${id}`, r);
    // 只留最近 200 张
    const extra = this.receipts.size - RECEIPTS_KEPT;
    if (extra > 0)
      for (const old of [...this.receipts.keys()].slice(0, extra)) {
        this.receipts.delete(old);
        await this.data.write(`r.${old}`, null);
      }
    return r;
  }

  /**
   * 范围：agent 只能填 project（= 当前项目）或 general；不填时 user、person 默认非项目，其余默认当前项目。
   * 改已有的不许挪范围（挪了就换了一批对话读得到，是主人的事）。没有项目的来处只能写非项目的。
   */
  private scopeFor(raw: unknown, kind: Kind, o: Origin, before: Memory | undefined): Scope {
    if (raw !== undefined && raw !== "project" && raw !== "general")
      throw new InputError('scope must be "project" or "general".');
    const want =
      (raw as "project" | "general" | undefined) ??
      (before ? before.scope.type : kind === "user" || kind === "person" ? "general" : "project");
    if (before) {
      if (want !== before.scope.type)
        throw new InputError("Only the owner can move a memory between project and general.");
      return before.scope;
    }
    if (want === "general") return { type: "general" };
    if (!o.project) throw new InputError('There is no current project here; use scope "general".');
    return { type: "project", project: o.project, ...(o.projectName ? { name: o.projectName } : {}) };
  }

  /**
   * 活跃条数的硬上限（软上限的 2 倍）：到了就拒 agent 的新建、让它先整理。软上限只在页面上提示，
   * 限流只管每分钟的次数，一个打转的 agent 几小时能把 16 MB 配额写满，之后主人自己在页面上也存不进去。
   * 主人写的、agent 的修改和归档不受限。
   */
  private capacity(scope: Scope): void {
    const project = scope.type === "project" ? scope.project : undefined;
    const max = (project ? LIMITS.softProject : LIMITS.softGeneral) * HARD_CAP_FACTOR;
    let n = 0;
    for (const m of this.memories.values())
      if (m.status === "active" && (m.scope.type === "project" ? m.scope.project : undefined) === project) n++;
    if (n >= max)
      throw new InputError(
        `There are already ${n} active ${project ? "memories in this project" : "general memories"} (limit ${max}). Do not add more: update or archive existing ones (memory_search first), and tell the owner the memories need tidying.`,
      );
  }

  /** 同一个对话一分钟内超过 20 次写，后面的拒掉（防 agent 打转）；主人写的不数 */
  private async rateLimit(o: Origin, by: Source): Promise<void> {
    if (by.by === "agent") await this.limiter.hit(o.session ?? "");
  }

  /** 疑似重复：同范围里标题或摘要相关度高的 */
  private similar(m: Memory, o: Origin): { id: string; title: string }[] {
    const q = `${m.title} ${m.hook}`;
    const top = this.search({ query: q, limit: 5 }, o).hits;
    const best = top[0]?.score ?? 0;
    return top
      .filter((h) => h.id !== m.id && h.score >= Math.max(2, best * 0.6))
      .slice(0, 3)
      .map((h) => ({ id: h.id, title: h.title }));
  }

  private newId(): string {
    for (;;) {
      const id = `m-${Math.floor(this.random() * 36 ** 6)
        .toString(36)
        .padStart(6, "0")}`;
      if (!this.memories.has(id)) return id;
    }
  }
}

/** 搜索结果、带入计数里的一行：标题、摘要、标签、范围、种类 */
export function indexLine(m: Memory) {
  return {
    id: m.id,
    kind: m.kind,
    title: m.title,
    hook: m.hook,
    tags: m.tags,
    scope: m.scope.type,
    updatedAt: m.updatedAt,
    ...(m.status === "archived" ? { archived: m.archivedReason ?? true } : {}),
  };
}

/** 内容有没有变：只比 agent 能改的那几项（版本号、时间、带入这些跟着内容走的不算） */
function sameContent(a: Memory, b: Memory): boolean {
  const pick = (m: Memory) => [m.kind, m.title, m.hook, m.body, m.tags, m.links, m.scope];
  return JSON.stringify(pick(a)) === JSON.stringify(pick(b));
}

/** 这条记忆上已有的取代关联指向谁 */
function supersededIds(m: Memory | undefined): Set<string> {
  return new Set((m?.links ?? []).filter((l) => l.rel === "supersedes").map((l) => l.to));
}

function firstLine(body: string, max: number): string {
  const line = body.split("\n").find((l) => l.trim()) ?? "";
  const cs = [...line.replace(/\t/g, " ").replace(/^#+\s*/, "").trim()];
  return cs.length > max ? `${cs.slice(0, max - 1).join("")}…` : cs.join("");
}
