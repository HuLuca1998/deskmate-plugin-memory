import { KINDS, LIMITS } from "./types.js";
import { MEMORY_ID, rec } from "./validate.js";
const isoOr = (v, fallback)=>typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : fallback;
function readScope(v) {
    const r = rec(v);
    if (!r) return undefined;
    if (r.type === "general") return {
        type: "general"
    };
    if (r.type !== "project" || typeof r.project !== "string" || !r.project) return undefined;
    return {
        type: "project",
        project: r.project,
        ...typeof r.path === "string" && r.path ? {
            path: r.path
        } : {},
        ...typeof r.name === "string" && r.name ? {
            name: r.name
        } : {}
    };
}
function readSource(v) {
    const r = rec(v);
    if (r?.by === "owner") return {
        by: "owner"
    };
    return {
        by: "agent",
        ...typeof r?.agent === "string" && r.agent ? {
            agent: r.agent
        } : {},
        ...typeof r?.session === "string" && r.session ? {
            session: r.session
        } : {}
    };
}
function readLinks(v) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const x of v){
        const l = rec(x);
        if (!l || typeof l.to !== "string" || !MEMORY_ID.test(l.to)) continue;
        const rel = l.rel === "supersedes" ? "supersedes" : "related";
        if (!out.some((o)=>o.to === l.to && o.rel === rel)) out.push({
            to: l.to,
            rel
        });
    }
    return out;
}
export function readMemory(v, fallback = new Date().toISOString()) {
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
        kind: KINDS.find((k)=>k === r.kind) ?? "reference",
        title: r.title,
        hook: typeof r.hook === "string" ? r.hook : "",
        body: r.body,
        scope,
        tags: Array.isArray(r.tags) ? [
            ...new Set(r.tags.filter((t)=>typeof t === "string" && t !== ""))
        ] : [],
        links: readLinks(r.links),
        autoload: r.autoload === true,
        share: r.share === "peer" ? "peer" : "private",
        source: readSource(r.source),
        status,
        ...status === "archived" && typeof r.archivedReason === "string" ? {
            archivedReason: r.archivedReason
        } : {},
        rev: Math.max(1, Math.floor(r.rev)),
        createdAt: isoOr(r.createdAt, updatedAt),
        updatedAt,
        ...typeof r.lastUsedAt === "string" && Number.isFinite(Date.parse(r.lastUsedAt)) ? {
            lastUsedAt: r.lastUsedAt
        } : {},
        useCount: typeof r.useCount === "number" && Number.isFinite(r.useCount) && r.useCount > 0 ? Math.floor(r.useCount) : 0
    };
}
export function readHistory(v, id, fallback) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const x of v){
        const r = rec(x);
        const memory = readMemory(r?.memory, fallback);
        if (!r || !memory || memory.id !== id) continue;
        out.push({
            rev: typeof r.rev === "number" && Number.isFinite(r.rev) ? r.rev : memory.rev,
            at: isoOr(r.at, memory.updatedAt),
            by: readSource(r.by),
            memory
        });
    }
    return out.slice(-LIMITS.history);
}
export function readReceipt(v, fallback) {
    const r = rec(v);
    if (!r || typeof r.id !== "string" || !r.id) return undefined;
    if (r.action !== "create" && r.action !== "update" && r.action !== "archive") return undefined;
    const after = readMemory(r.after, fallback);
    if (!after || r.memory !== after.id) return undefined;
    const before = r.before == null ? null : readMemory(r.before, fallback);
    if (before === undefined || before && before.id !== after.id) return undefined;
    const superseded = Array.isArray(r.superseded) ? r.superseded.flatMap((x)=>{
        const s = rec(x);
        return s && typeof s.id === "string" && MEMORY_ID.test(s.id) ? [
            {
                id: s.id,
                title: typeof s.title === "string" ? s.title : s.id
            }
        ] : [];
    }) : undefined;
    return {
        id: r.id,
        memory: after.id,
        action: r.action,
        before,
        after,
        at: isoOr(r.at, after.updatedAt),
        ...superseded ? {
            superseded
        } : {}
    };
}
