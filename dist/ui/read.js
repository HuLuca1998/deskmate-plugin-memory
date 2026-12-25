import { DEFAULT_LIMITS, KINDS } from "./types.js";
const rec = (v)=>typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
const list = (v)=>Array.isArray(v) ? v : [];
const str = (v, fallback = "")=>typeof v === "string" ? v : fallback;
const optStr = (v)=>typeof v === "string" && v ? v : undefined;
const count = (v, fallback = 0)=>typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
const MEMORY_ID = /^m-[0-9a-z]{6}$/;
const memoryId = (v)=>typeof v === "string" && MEMORY_ID.test(v) ? v : undefined;
const kindOf = (v)=>KINDS.find((k)=>k === v) ?? "reference";
const tagsOf = (v)=>list(v).filter((t)=>typeof t === "string" && t !== "");
const shareOf = (v)=>v === "peer" ? "peer" : "private";
const statusOf = (v)=>v === "archived" ? "archived" : "active";
function refs(v) {
    return list(v).flatMap((x)=>{
        const r = rec(x);
        const id = memoryId(r?.id);
        return id ? [
            {
                id,
                title: str(r?.title, id)
            }
        ] : [];
    });
}
export function readListItem(v) {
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
        ...typeof r.archived === "string" || r.archived === true ? {
            archived: r.archived
        } : {},
        ...scope === "project" && project ? {
            project
        } : {},
        ...scope === "project" && optStr(r.projectName) ? {
            projectName: str(r.projectName)
        } : {},
        autoload: r.autoload === true,
        share: shareOf(r.share),
        by: r.by === "owner" ? "owner" : "agent",
        useCount: count(r.useCount),
        ...optStr(r.lastUsedAt) ? {
            lastUsedAt: str(r.lastUsedAt)
        } : {},
        createdAt: str(r.createdAt, updatedAt)
    };
}
function readProjects(v) {
    return list(v).flatMap((x)=>{
        const r = rec(x);
        const id = optStr(r?.id);
        if (!r || !id) return [];
        const name = optStr(r.name);
        return [
            {
                id,
                ...name ? {
                    name
                } : {},
                count: count(r.count)
            }
        ];
    });
}
export function readLimits(v) {
    const r = rec(v) ?? {};
    const out = {
        ...DEFAULT_LIMITS
    };
    for (const key of Object.keys(DEFAULT_LIMITS)){
        const n = r[key];
        if (typeof n === "number" && Number.isFinite(n) && n > 0) out[key] = Math.floor(n);
    }
    return out;
}
export function readList(v) {
    const r = rec(v);
    if (!r || !Array.isArray(r.items)) throw new Error("后台回的记忆列表不成形");
    const tags = {};
    for (const [t, n] of Object.entries(rec(r.tags) ?? {}))if (t) tags[t] = count(n);
    return {
        items: r.items.flatMap((x)=>readListItem(x) ?? []),
        projects: readProjects(r.projects),
        tags,
        limits: readLimits(r.limits),
        hostProjects: readProjects(r.hostProjects).map((p)=>({
                id: p.id,
                ...p.name ? {
                    name: p.name
                } : {}
            }))
    };
}
function readScope(v) {
    const r = rec(v);
    const project = optStr(r?.project);
    if (r?.type !== "project" || !project) return {
        type: "general"
    };
    const name = optStr(r.name);
    return {
        type: "project",
        project,
        ...name ? {
            name
        } : {}
    };
}
function readSource(v) {
    const r = rec(v);
    if (r?.by === "owner") return {
        by: "owner"
    };
    const agent = optStr(r?.agent);
    return {
        by: "agent",
        ...agent ? {
            agent
        } : {}
    };
}
function readLinks(v) {
    return list(v).flatMap((x)=>{
        const r = rec(x);
        const to = memoryId(r?.to);
        if (!r || !to) return [];
        const title = optStr(r.title);
        return [
            {
                to,
                rel: r.rel === "supersedes" ? "supersedes" : "related",
                ...title ? {
                    title
                } : {}
            }
        ];
    });
}
export function readRecord(v) {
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
        links: readLinks(r.links).map((l)=>({
                to: l.to,
                rel: l.rel
            })),
        autoload: r.autoload === true,
        share: shareOf(r.share),
        source: readSource(r.source),
        status,
        ...status === "archived" && reason ? {
            archivedReason: reason
        } : {},
        rev: count(r.rev, 1),
        createdAt: str(r.createdAt, updatedAt),
        updatedAt,
        ...lastUsedAt ? {
            lastUsedAt
        } : {},
        useCount: count(r.useCount)
    };
}
function mustRecord(v, what) {
    const m = readRecord(v);
    if (!m) throw new Error(`后台回的${what}不成形`);
    return m;
}
function readVersions(v) {
    return list(v).flatMap((x)=>{
        const r = rec(x);
        if (!r || typeof r.rev !== "number" || !Number.isFinite(r.rev)) return [];
        return [
            {
                rev: r.rev,
                at: str(r.at),
                ...r.by === "owner" || r.by === "agent" ? {
                    by: r.by
                } : {},
                title: str(r.title)
            }
        ];
    });
}
export function readDetail(v) {
    const r = rec(v);
    return {
        memory: mustRecord(r?.memory, "记忆详情"),
        links: readLinks(r?.links),
        backlinks: refs(r?.backlinks),
        versions: readVersions(r?.versions)
    };
}
export function readHits(v) {
    return list(rec(v)?.hits).flatMap((x)=>{
        const r = rec(x);
        const id = memoryId(r?.id);
        return id && typeof r?.score === "number" && Number.isFinite(r.score) ? [
            {
                id,
                score: r.score
            }
        ] : [];
    });
}
function readBudget(v) {
    const r = rec(v);
    if (!r || typeof r.used !== "number" || typeof r.limit !== "number") return undefined;
    return {
        used: count(r.used),
        limit: count(r.limit, DEFAULT_LIMITS.autoload),
        dropped: refs(r.dropped)
    };
}
export function readPatch(v) {
    const r = rec(v);
    const budget = readBudget(r?.budget);
    const superseded = refs(r?.superseded);
    return {
        memory: mustRecord(r?.memory, "保存结果"),
        ...budget ? {
            budget
        } : {},
        ...superseded.length ? {
            superseded
        } : {},
        ...r?.conflict === true ? {
            conflict: true
        } : {},
        ...r?.unchanged === true ? {
            unchanged: true
        } : {}
    };
}
export function readImport(v) {
    const r = rec(v);
    if (!r) throw new Error("后台回的导入结果不成形");
    const notes = list(r.notes).filter((n)=>typeof n === "string" && n !== "");
    return {
        imported: count(r.imported),
        skipped: list(r.skipped).flatMap((x)=>{
            const s = rec(x);
            return s ? [
                {
                    name: str(s.name, "?"),
                    reason: str(s.reason)
                }
            ] : [];
        }),
        ...notes.length ? {
            notes
        } : {}
    };
}
export function readChanged(v, me) {
    const r = rec(v);
    const ids = Array.isArray(r?.ids) ? r.ids.flatMap((x)=>memoryId(x) ?? []) : null;
    return {
        ids: ids?.length ? ids : null,
        own: typeof r?.client === "string" && r.client === me
    };
}
export function readBundle(v) {
    const r = rec(v);
    if (!r || typeof r.content !== "string") throw new Error("后台回的导出文件不成形");
    return {
        name: optStr(r.name) ?? "deskmate-memories.md",
        content: r.content,
        count: count(r.count)
    };
}
