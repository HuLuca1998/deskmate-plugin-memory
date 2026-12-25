import { memoryLimiter } from "./limit.js";
import { SearchIndex, recencyBoost } from "./search.js";
import { readHistory, readMemory, readReceipt } from "./read.js";
import { LIMITS } from "./types.js";
import { InputError, kindOf, linksOf, memoryId, mergeLinks, rawStrings, rec, rejectSecrets, tagsOf, text, tooManyLinks } from "./validate.js";
const RECEIPTS_KEPT = 200;
const HARD_CAP_FACTOR = 2;
const nowIso = (now)=>new Date(now).toISOString();
export class MemoryStore {
    memories = new Map();
    history = new Map();
    receipts = new Map();
    leftovers = [];
    index;
    data;
    limiter;
    now;
    random;
    constructor(data, now = Date.now, random = Math.random, limiter = memoryLimiter(now)){
        this.data = data;
        this.now = now;
        this.random = random;
        this.limiter = limiter;
    }
    bind(data, limiter) {
        this.data = data;
        this.limiter = limiter;
    }
    nowIso() {
        return nowIso(this.now());
    }
    get indexed() {
        return this.index !== undefined;
    }
    searchIndex() {
        if (!this.index) {
            this.index = new SearchIndex();
            for (const m of this.memories.values())this.index.put(m);
        }
        return this.index;
    }
    load(all) {
        const fallback = nowIso(this.now());
        const receipts = [];
        this.leftovers = [];
        for (const [key, value] of Object.entries(all)){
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
        receipts.sort((a, b)=>a.at.localeCompare(b.at));
        for (const r of receipts)this.receipts.set(r.id, r);
    }
    async sweep() {
        const keys = this.leftovers;
        this.leftovers = [];
        for (const key of keys)await this.data.write(key, null);
        return keys.length;
    }
    visible(m, o) {
        if (o.audience === "peer" && m.share !== "peer") return false;
        if (m.scope.type === "general") return true;
        const p = m.scope.project;
        return typeof p === "string" && p !== "" && p === o.project;
    }
    find(id, o) {
        const m = this.memories.get(id);
        if (!m || !this.visible(m, o)) throw new InputError(`No memory ${id}.`);
        return m;
    }
    rank(query, limit = 500) {
        const index = this.searchIndex();
        const q = index.prepare(query);
        if (!q) return [];
        const now = this.now();
        const out = [];
        for (const m of this.memories.values()){
            const s = index.score(m.id, q);
            if (s > 0) out.push({
                id: m.id,
                score: s * recencyBoost(m, now)
            });
        }
        return out.sort((a, b)=>b.score - a.score).slice(0, limit);
    }
    search(input, o) {
        const now = this.now();
        const text = input.query?.trim() ?? "";
        const index = text ? this.searchIndex() : undefined;
        const q = index?.prepare(text);
        const hits = [];
        const facets = new Map();
        for (const m of this.memories.values()){
            if (!this.visible(m, o)) continue;
            if (m.status === "archived" !== (input.archived === true)) continue;
            if (input.kind && m.kind !== input.kind) continue;
            const sc = input.scope ?? "both";
            if (sc !== "both" && m.scope.type !== sc) continue;
            if (input.tags?.length && !input.tags.every((t)=>m.tags.includes(t))) continue;
            let score = index ? q ? index.score(m.id, q) : 0 : 1;
            if (index && score === 0) continue;
            if (m.scope.type === "project") score *= 1.5;
            score *= recencyBoost(m, now);
            hits.push({
                m,
                score
            });
            for (const t of m.tags)facets.set(t, (facets.get(t) ?? 0) + 1);
        }
        hits.sort((a, b)=>b.score - a.score || b.m.updatedAt.localeCompare(a.m.updatedAt));
        const limit = Math.min(input.limit ?? 10, LIMITS.searchLimit);
        return {
            total: hits.length,
            hits: hits.slice(0, limit).map(({ m, score })=>({
                    ...indexLine(m),
                    score: Math.round(score * 100) / 100
                })),
            tags: Object.fromEntries([
                ...facets
            ].sort((a, b)=>b[1] - a[1]).slice(0, 30))
        };
    }
    get(ids, o) {
        const found = ids.map((id)=>this.find(id, o));
        const out = found.map((m)=>{
            this.touch(m);
            const titleOf = (to)=>{
                const t = this.memories.get(to);
                return t && this.visible(t, o) ? t.title : undefined;
            };
            const linked = m.links.map((l)=>({
                    ...l,
                    title: titleOf(l.to)
                })).filter((l)=>l.title !== undefined);
            const backlinks = [
                ...this.memories.values()
            ].filter((x)=>x.id !== m.id && this.visible(x, o) && x.links.some((l)=>l.to === m.id)).map((x)=>({
                    id: x.id,
                    title: x.title
                }));
            const last = this.history.get(m.id)?.at(-1);
            return {
                ...m,
                links: linked,
                backlinks,
                ...last ? {
                    lastChangedBy: last.by
                } : {}
            };
        });
        return out;
    }
    touch(m) {
        const next = {
            ...m,
            lastUsedAt: nowIso(this.now()),
            useCount: m.useCount + 1
        };
        this.memories.set(m.id, next);
        void this.data.write(`m.${m.id}`, next).catch(()=>{});
    }
    topTags(o, n = 30) {
        const c = new Map();
        for (const m of this.memories.values())if (m.status === "active" && this.visible(m, o)) for (const t of m.tags)c.set(t, (c.get(t) ?? 0) + 1);
        return [
            ...c
        ].sort((a, b)=>b[1] - a[1]).slice(0, n).map(([t])=>t);
    }
    async save(raw, o, by) {
        const r = rec(raw) ?? {};
        const id = r.id === undefined ? undefined : memoryId(r.id);
        const before = id ? this.find(id, o) : undefined;
        if (before && by.by === "agent" && before.source.by === "owner") throw new InputError("This memory was written by the owner; agents cannot change it. Suggest the change to the owner in the chat instead.");
        if (before?.status === "archived" && by.by === "agent") throw new InputError(`${before.id} is archived${before.archivedReason ? ` (${before.archivedReason})` : ""} and cannot be changed. Create a new memory instead.`);
        if (before && r.rev !== before.rev) throw new InputError(`rev mismatch: the memory is at rev ${before.rev}. Read it again with memory_get, then retry.`);
        const kind = kindOf(r.kind) ?? before?.kind ?? "project";
        const title = text(r.title, "title", LIMITS.title, !before) ?? before?.title ?? "";
        const body = text(r.body, "body", LIMITS.body, !before, true) ?? before?.body ?? "";
        if (!title) throw new InputError("title must not be empty.", "标题不能为空");
        if (!body) throw new InputError("body must not be empty.", "正文不能为空");
        const hook = text(r.hook, "hook", LIMITS.hook) ?? before?.hook ?? firstLine(body, LIMITS.hook);
        rejectSecrets({
            title,
            body,
            hook,
            tags: rawStrings(r.tags)
        });
        const tags = tagsOf(r.tags) ?? before?.tags ?? [];
        const known = (to)=>{
            const t = this.memories.get(to);
            return t !== undefined && (by.by === "owner" || this.visible(t, o));
        };
        const explicit = linksOf(r.links);
        for (const l of explicit ?? [])if (!known(l.to)) throw new InputError(`links: no memory ${l.to}.`, `要关联的记忆 ${l.to} 不存在`);
        const mine = (before?.links ?? []).filter((l)=>known(l.to));
        const hidden = (before?.links ?? []).filter((l)=>!known(l.to) && this.memories.has(l.to));
        const merged = [
            ...mergeLinks(explicit ?? mine, body, id).filter((l)=>known(l.to)),
            ...hidden
        ];
        if (merged.length > LIMITS.links) tooManyLinks(merged.length);
        const hadSupersedes = supersededIds(before);
        const keptActive = [];
        const links = [];
        for (const l of merged){
            const t = this.memories.get(l.to);
            const demote = l.rel === "supersedes" && by.by === "agent" && t?.source.by === "owner" && !hadSupersedes.has(l.to);
            if (demote && t) keptActive.push({
                id: t.id,
                title: t.title
            });
            const next = demote ? {
                to: l.to,
                rel: "related"
            } : l;
            if (!links.some((x)=>x.to === next.to && x.rel === next.rel)) links.push(next);
        }
        const scope = this.scopeFor(r.scope, kind, o, before);
        const at = nowIso(this.now());
        const autoloadOff = before !== undefined && before.autoload && by.by === "agent";
        const memory = before ? {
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
            updatedAt: at
        } : {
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
            useCount: 0
        };
        if (before && sameContent(before, memory)) return {
            memory: before,
            unchanged: true,
            duplicates: [],
            superseded: [],
            keptActive
        };
        if (!before && by.by === "agent") this.capacity(scope);
        await this.rateLimit(o, by);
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
            ...autoloadOff ? {
                autoloadOff: true
            } : {}
        };
    }
    async archive(raw, o, by) {
        const r = rec(raw) ?? {};
        const before = this.find(memoryId(r.id), o);
        const reason = text(r.reason, "reason", LIMITS.reason, true) ?? "";
        if (by.by === "agent" && before.source.by === "owner") throw new InputError("This memory was written by the owner; agents cannot archive it. Suggest it to the owner instead.");
        if (before.status === "archived") throw new InputError(`${before.id} is already archived.`);
        rejectSecrets({
            reason
        });
        await this.rateLimit(o, by);
        const memory = {
            ...before,
            status: "archived",
            archivedReason: reason,
            rev: before.rev + 1,
            updatedAt: nowIso(this.now())
        };
        await this.put(memory, before, by);
        const receipt = await this.receipt(memory.id, "archive", before, memory);
        return {
            memory,
            receipt,
            duplicates: [],
            superseded: [],
            keptActive: []
        };
    }
    async undo(receiptId, action) {
        const r = this.receipts.get(receiptId);
        if (!r) throw new InputError("This change is too old to undo.", "这次改动已经撤不回了：太早了，或者这条记忆已经被永久删除");
        const cur = this.memories.get(r.memory);
        if (!cur) throw new InputError("The memory has been deleted.", "这条记忆已经被永久删除，撤不回了");
        const at = nowIso(this.now());
        const target = action === "redo" ? r.after : r.before ?? {
            ...r.after,
            status: "archived",
            archivedReason: "undone by owner"
        };
        const turnedOff = r.before?.autoload === true && r.after.autoload === false;
        const next = {
            ...target,
            autoload: turnedOff ? action === "undo" : cur.autoload,
            share: cur.share,
            scope: cur.scope,
            rev: cur.rev + 1,
            updatedAt: at,
            useCount: cur.useCount,
            ...cur.lastUsedAt ? {
                lastUsedAt: cur.lastUsedAt
            } : {}
        };
        if (next.status === "active") delete next.archivedReason;
        await this.put(next, cur, {
            by: "owner"
        });
        const reason = `superseded by ${r.memory}`;
        const ids = r.superseded?.map((x)=>x.id) ?? (r.action === "create" ? r.after.links.filter((l)=>l.rel === "supersedes").map((l)=>l.to) : []);
        for (const id of ids){
            const old = this.memories.get(id);
            if (!old) continue;
            if (action === "undo" && old.status === "archived" && old.archivedReason === reason) {
                const back = {
                    ...old,
                    status: "active",
                    rev: old.rev + 1,
                    updatedAt: at
                };
                delete back.archivedReason;
                await this.put(back, old, {
                    by: "owner"
                });
            } else if (action === "redo" && old.status === "active" && old.source.by !== "owner") await this.put({
                ...old,
                status: "archived",
                archivedReason: reason,
                rev: old.rev + 1,
                updatedAt: at
            }, old, {
                by: "owner"
            });
        }
        return next;
    }
    async put(m, before, by) {
        this.memories.set(m.id, m);
        this.index?.put(m);
        await this.data.write(`m.${m.id}`, m);
        if (before) {
            const h = [
                ...this.history.get(m.id) ?? [],
                {
                    rev: before.rev,
                    at: nowIso(this.now()),
                    by,
                    memory: before
                }
            ].slice(-LIMITS.history);
            this.history.set(m.id, h);
            await this.data.write(`h.${m.id}`, h);
        }
    }
    async remove(id) {
        this.memories.delete(id);
        this.history.delete(id);
        this.index?.remove(id);
        await this.data.write(`m.${id}`, null);
        await this.data.write(`h.${id}`, null);
        for (const [rid, r] of [
            ...this.receipts
        ])if (r.memory === id) {
            this.receipts.delete(rid);
            await this.data.write(`r.${rid}`, null);
        }
    }
    versions(id) {
        return this.history.get(id) ?? [];
    }
    async supersede(m, before, o, by) {
        const had = supersededIds(before ?? undefined);
        const done = [];
        for (const l of m.links){
            if (l.rel !== "supersedes" || had.has(l.to)) continue;
            const old = this.memories.get(l.to);
            if (!old || old.status === "archived") continue;
            if (by.by === "agent" && (!this.visible(old, o) || old.source.by === "owner")) continue;
            await this.put({
                ...old,
                status: "archived",
                archivedReason: `superseded by ${m.id}`,
                rev: old.rev + 1,
                updatedAt: m.updatedAt
            }, old, by);
            done.push({
                id: old.id,
                title: old.title
            });
        }
        return done;
    }
    async receipt(memory, action, before, after, by, superseded = []) {
        const id = `r${this.now().toString(36)}${Math.floor(this.random() * 1e6).toString(36)}`;
        const r = {
            id,
            memory,
            action,
            before,
            after,
            at: nowIso(this.now()),
            superseded
        };
        if (by?.by === "owner") return r;
        this.receipts.set(id, r);
        await this.data.write(`r.${id}`, r);
        const extra = this.receipts.size - RECEIPTS_KEPT;
        if (extra > 0) for (const old of [
            ...this.receipts.keys()
        ].slice(0, extra)){
            this.receipts.delete(old);
            await this.data.write(`r.${old}`, null);
        }
        return r;
    }
    scopeFor(raw, kind, o, before) {
        if (raw !== undefined && raw !== "project" && raw !== "general") throw new InputError('scope must be "project" or "general".');
        const want = raw ?? (before ? before.scope.type : kind === "user" || kind === "person" ? "general" : "project");
        if (before) {
            if (want !== before.scope.type) throw new InputError("Only the owner can move a memory between project and general.");
            return before.scope;
        }
        if (want === "general") return {
            type: "general"
        };
        if (!o.project) throw new InputError('There is no current project here; use scope "general".');
        return {
            type: "project",
            project: o.project,
            ...o.projectName ? {
                name: o.projectName
            } : {}
        };
    }
    capacity(scope) {
        const project = scope.type === "project" ? scope.project : undefined;
        const max = (project ? LIMITS.softProject : LIMITS.softGeneral) * HARD_CAP_FACTOR;
        let n = 0;
        for (const m of this.memories.values())if (m.status === "active" && (m.scope.type === "project" ? m.scope.project : undefined) === project) n++;
        if (n >= max) throw new InputError(`There are already ${n} active ${project ? "memories in this project" : "general memories"} (limit ${max}). Do not add more: update or archive existing ones (memory_search first), and tell the owner the memories need tidying.`);
    }
    async rateLimit(o, by) {
        if (by.by === "agent") await this.limiter.hit(o.session ?? "");
    }
    similar(m, o) {
        const q = `${m.title} ${m.hook}`;
        const top = this.search({
            query: q,
            limit: 5
        }, o).hits;
        const best = top[0]?.score ?? 0;
        return top.filter((h)=>h.id !== m.id && h.score >= Math.max(2, best * 0.6)).slice(0, 3).map((h)=>({
                id: h.id,
                title: h.title
            }));
    }
    newId() {
        for(;;){
            const id = `m-${Math.floor(this.random() * 36 ** 6).toString(36).padStart(6, "0")}`;
            if (!this.memories.has(id)) return id;
        }
    }
}
export function indexLine(m) {
    return {
        id: m.id,
        kind: m.kind,
        title: m.title,
        hook: m.hook,
        tags: m.tags,
        scope: m.scope.type,
        updatedAt: m.updatedAt,
        ...m.status === "archived" ? {
            archived: m.archivedReason ?? true
        } : {}
    };
}
function sameContent(a, b) {
    const pick = (m)=>[
            m.kind,
            m.title,
            m.hook,
            m.body,
            m.tags,
            m.links,
            m.scope
        ];
    return JSON.stringify(pick(a)) === JSON.stringify(pick(b));
}
function supersededIds(m) {
    return new Set((m?.links ?? []).filter((l)=>l.rel === "supersedes").map((l)=>l.to));
}
function firstLine(body, max) {
    const line = body.split("\n").find((l)=>l.trim()) ?? "";
    const cs = [
        ...line.replace(/\t/g, " ").replace(/^#+\s*/, "").trim()
    ];
    return cs.length > max ? `${cs.slice(0, max - 1).join("")}…` : cs.join("");
}
