import { autoloadBudget } from "./context.js";
import { indexLine } from "./store.js";
import { LIMITS } from "./types.js";
import { InputError, kindOf, linksOf, memoryId, mergeLinks, normalizeTag, rawStrings, rec, rejectSecrets, tagsOf, text } from "./validate.js";
const OWNER = {
    by: "owner"
};
const ALL = {
    audience: "owner"
};
function mustGet(store, id) {
    const m = store.memories.get(memoryId(id));
    if (!m) throw new InputError("没有这条记忆");
    return m;
}
function scopeOf(raw, current) {
    const r = rec(raw);
    if (!r) return current ?? {
        type: "general"
    };
    if (r.type === "general") return {
        type: "general"
    };
    if (r.type === "project" && typeof r.project === "string" && r.project) {
        const name = typeof r.name === "string" ? r.name.slice(0, 200) : undefined;
        return {
            type: "project",
            project: r.project.slice(0, 128),
            ...name ? {
                name
            } : {}
        };
    }
    throw new InputError("范围不对");
}
export function list(store) {
    const items = [
        ...store.memories.values()
    ].map((m)=>({
            ...indexLine(m),
            status: m.status,
            project: m.scope.type === "project" ? m.scope.project : undefined,
            projectName: m.scope.type === "project" ? m.scope.name : undefined,
            autoload: m.autoload,
            share: m.share,
            by: m.source.by,
            useCount: m.useCount,
            lastUsedAt: m.lastUsedAt,
            createdAt: m.createdAt
        }));
    const projects = new Map();
    const tags = new Map();
    for (const m of store.memories.values()){
        if (m.status !== "active") continue;
        if (m.scope.type === "project") {
            const p = projects.get(m.scope.project) ?? {
                id: m.scope.project,
                ...m.scope.name ? {
                    name: m.scope.name
                } : {},
                count: 0
            };
            p.count++;
            projects.set(p.id, p);
        }
        for (const t of m.tags)tags.set(t, (tags.get(t) ?? 0) + 1);
    }
    return {
        items,
        projects: [
            ...projects.values()
        ],
        tags: Object.fromEntries([
            ...tags
        ].sort((a, b)=>b[1] - a[1])),
        limits: LIMITS
    };
}
export function detail(store, id) {
    const m = mustGet(store, id);
    const titleOf = (to)=>store.memories.get(to)?.title;
    return {
        memory: m,
        links: m.links.map((l)=>({
                ...l,
                title: titleOf(l.to)
            })),
        backlinks: [
            ...store.memories.values()
        ].filter((x)=>x.links.some((l)=>l.to === m.id)).map((x)=>({
                id: x.id,
                title: x.title
            })),
        versions: store.versions(m.id).map((v)=>({
                rev: v.rev,
                at: v.at,
                by: v.by.by,
                title: v.memory.title
            }))
    };
}
export async function create(store, raw) {
    const r = rec(raw) ?? {};
    const scope = scopeOf(r.scope);
    const o = scope.type === "project" ? {
        audience: "owner",
        project: scope.project,
        ...scope.name ? {
            projectName: scope.name
        } : {}
    } : ALL;
    const { memory } = await store.save({
        ...r,
        scope: scope.type,
        autoload: undefined
    }, o, OWNER);
    return patch(store, {
        id: memory.id,
        autoload: r.autoload,
        share: r.share
    });
}
export async function patch(store, raw) {
    const r = rec(raw) ?? {};
    const before = mustGet(store, r.id);
    const body = text(r.body, "body", LIMITS.body, false, true) ?? before.body;
    const title = text(r.title, "title", LIMITS.title) ?? before.title;
    const hook = text(r.hook, "hook", LIMITS.hook) ?? before.hook;
    if (!title) throw new InputError("标题不能为空");
    rejectSecrets({
        title,
        body,
        hook,
        tags: rawStrings(r.tags)
    });
    const scope = r.scope === undefined ? before.scope : scopeOf(r.scope, before.scope);
    const next = {
        ...before,
        kind: kindOf(r.kind) ?? before.kind,
        title,
        hook,
        body,
        tags: tagsOf(r.tags) ?? before.tags,
        links: mergeLinks(linksOf(r.links) ?? before.links, body, before.id),
        scope,
        autoload: typeof r.autoload === "boolean" ? r.autoload : before.autoload,
        share: r.share === "peer" || r.share === "private" ? r.share : before.share,
        rev: before.rev + 1,
        updatedAt: new Date().toISOString()
    };
    if (JSON.stringify({
        ...next,
        rev: 0,
        updatedAt: ""
    }) === JSON.stringify({
        ...before,
        rev: 0,
        updatedAt: ""
    })) return {
        memory: before
    };
    await store.put(next, before, OWNER);
    const budget = next.autoload && !before.autoload ? autoloadBudget(store, next.scope.type === "project" ? next.scope.project : undefined) : undefined;
    return {
        memory: next,
        ...budget ? {
            budget
        } : {}
    };
}
export async function setStatus(store, raw) {
    const r = rec(raw) ?? {};
    const before = mustGet(store, r.id);
    const active = r.status === "active";
    if (before.status === (active ? "active" : "archived")) return {
        memory: before
    };
    const next = {
        ...before,
        status: active ? "active" : "archived",
        rev: before.rev + 1,
        updatedAt: new Date().toISOString()
    };
    if (active) delete next.archivedReason;
    else next.archivedReason = "archived by owner";
    await store.put(next, before, OWNER);
    return {
        memory: next
    };
}
export async function remove(store, raw) {
    const m = mustGet(store, rec(raw)?.id);
    if (m.status !== "archived") throw new InputError("先归档再删除");
    await store.remove(m.id);
    return {
        removed: m.id
    };
}
export async function revert(store, raw) {
    const r = rec(raw) ?? {};
    const cur = mustGet(store, r.id);
    const v = store.versions(cur.id).find((x)=>x.rev === r.rev);
    if (!v) throw new InputError("没有这一版");
    const next = {
        ...v.memory,
        rev: cur.rev + 1,
        updatedAt: new Date().toISOString(),
        useCount: cur.useCount,
        autoload: cur.autoload,
        share: cur.share
    };
    await store.put(next, cur, OWNER);
    return {
        memory: next
    };
}
export async function renameTag(store, raw) {
    const r = rec(raw) ?? {};
    const from = normalizeTag(String(r.from ?? ""));
    const to = normalizeTag(String(r.to ?? ""));
    if (!from || !to) throw new InputError("标签不能为空");
    rejectSecrets({
        tag: String(r.to ?? "")
    });
    let n = 0;
    for (const m of [
        ...store.memories.values()
    ]){
        if (!m.tags.includes(from)) continue;
        const tags = [
            ...new Set(m.tags.map((t)=>t === from ? to : t))
        ];
        await store.put({
            ...m,
            tags,
            rev: m.rev + 1,
            updatedAt: new Date().toISOString()
        }, m, OWNER);
        n++;
    }
    return {
        changed: n
    };
}
