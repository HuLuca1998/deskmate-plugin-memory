import { defaultFilter } from "./logic.js";
import { DEFAULT_LIMITS } from "./types.js";
export function createInitialState() {
    return {
        items: [],
        projects: [],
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
        backlinks: [],
        versions: [],
        draft: null,
        previewMode: false,
        detailLoading: false,
        detailError: null,
        saving: false,
        error: null,
        remoteStale: false,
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
