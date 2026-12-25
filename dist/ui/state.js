import { defaultFilter } from "./logic.js";
import { DEFAULT_LIMITS } from "./types.js";
export function createInitialState() {
    return {
        items: [],
        projects: [],
        hostProjects: [],
        tagMap: {},
        limits: DEFAULT_LIMITS,
        filter: defaultFilter(),
        query: "",
        searchHits: null,
        projectQuery: "",
        projectsExpanded: false,
        tagQuery: "",
        tagsExpanded: false,
        listLoading: true,
        listError: null,
        selectedId: null,
        record: null,
        links: [],
        backlinks: [],
        versions: [],
        draft: null,
        previewMode: false,
        detailLoading: false,
        detailError: null,
        saving: false,
        error: null,
        remoteStale: false,
        conflict: false,
        budget: null,
        modal: null,
        importing: false,
        exporting: false
    };
}
export function draftFromRecord(m, links) {
    return {
        mode: "edit",
        id: m.id,
        kind: m.kind,
        title: m.title,
        hook: m.hook,
        body: m.body,
        scope: m.scope.type === "project" ? {
            ...m.scope
        } : {
            type: "general"
        },
        customScope: false,
        customProjectId: "",
        customProjectName: "",
        tags: [
            ...m.tags
        ],
        links: links.map((l)=>({
                ...l
            })),
        autoload: m.autoload,
        share: m.share,
        dirty: false
    };
}
export function createNewDraft(filter, projects) {
    const projectId = filter.scope.type === "project" ? filter.scope.project : null;
    const curProject = projectId ? projects.find((p)=>p.id === projectId) : undefined;
    const scope = curProject ? {
        type: "project",
        project: curProject.id,
        ...curProject.name ? {
            name: curProject.name
        } : {}
    } : {
        type: "general"
    };
    return {
        mode: "create",
        kind: curProject ? "project" : "user",
        title: "",
        hook: "",
        body: "",
        scope,
        customScope: false,
        customProjectId: "",
        customProjectName: "",
        tags: [
            ...filter.tags
        ],
        links: [],
        autoload: false,
        share: scope.type === "project" ? "peer" : "private",
        dirty: true
    };
}
export function resolveDraftScope(draft) {
    if (!draft.customScope) return draft.scope;
    const pid = draft.customProjectId.trim();
    const pname = draft.customProjectName.trim();
    if (!pid) throw new Error("请填写自定义项目 ID");
    return {
        type: "project",
        project: pid,
        ...pname ? {
            name: pname
        } : {}
    };
}
export function hasUnsavedWork(draft) {
    if (!draft) return false;
    if (draft.mode === "edit") return draft.dirty;
    return Boolean(draft.title.trim() || draft.hook.trim() || draft.body.trim() || draft.links.length > 0);
}
const sameScope = (a, b)=>a.type === b.type && (a.type !== "project" || b.type !== "project" || a.project === b.project && (a.name ?? "") === (b.name ?? ""));
export function draftChanges(draft, record, scope) {
    const out = {};
    if (draft.kind !== record.kind) out.kind = draft.kind;
    if (draft.title.trim() !== record.title) out.title = draft.title;
    if (draft.hook.trim() !== record.hook) out.hook = draft.hook;
    if (draft.body.replace(/\r\n?/g, "\n").trim() !== record.body) out.body = draft.body;
    if (draft.tags.join("\n") !== record.tags.join("\n")) out.tags = [
        ...draft.tags
    ];
    const pairs = (ls)=>ls.map((l)=>`${l.rel}:${l.to}`).join("\n");
    if (pairs(draft.links) !== pairs(record.links)) out.links = draft.links.map((l)=>({
            to: l.to,
            rel: l.rel
        }));
    if (!sameScope(scope, record.scope)) out.scope = scope;
    return out;
}
