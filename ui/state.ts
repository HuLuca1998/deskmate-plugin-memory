/**
 * 页面状态与草稿构造辅助。
 */
import { defaultFilter } from "./logic.ts";
import {
  DEFAULT_LIMITS,
  type Backlink,
  type BudgetInfo,
  type FilterState,
  type HostProject,
  type Kind,
  type Limits,
  type LinkRel,
  type LinkWithTitle,
  type MemoryListItem,
  type MemoryRecord,
  type ProjectSummary,
  type Scope,
  type SearchHit,
  type VersionSummary,
} from "./types.ts";

export interface DraftMemory {
  mode: "create" | "edit";
  id?: string;
  kind: Kind;
  title: string;
  hook: string;
  body: string;
  scope: Scope;
  customScope: boolean;
  customProjectId: string;
  customProjectName: string;
  tags: string[];
  links: LinkWithTitle[];
  autoload: boolean;
  share: "private" | "peer";
  dirty: boolean;
}

export type ModalState =
  | { kind: "delete"; id: string; title: string }
  | { kind: "discard"; title: string }
  | { kind: "renameTag"; from: string; count: number }
  | { kind: "importResult"; imported: number; skipped: { name: string; reason: string }[]; notes: string[] }
  | null;

export interface AppState {
  items: MemoryListItem[];
  projects: ProjectSummary[];
  /** 宿主里现有的项目（选范围时用） */
  hostProjects: HostProject[];
  tagMap: Record<string, number>;
  limits: Limits;
  filter: FilterState;
  query: string;
  searchHits: SearchHit[] | null;
  projectQuery: string;
  projectsExpanded: boolean;
  tagQuery: string;
  tagsExpanded: boolean;
  listLoading: boolean;
  listError: string | null;
  selectedId: string | null;
  record: MemoryRecord | null;
  /** 读到的这条记忆的关联（带标题）：放弃修改时还原、保存时比出改没改 */
  links: LinkWithTitle[];
  backlinks: Backlink[];
  versions: VersionSummary[];
  draft: DraftMemory | null;
  previewMode: boolean;
  detailLoading: boolean;
  detailError: string | null;
  saving: boolean;
  error: string | null;
  remoteStale: boolean;
  /** 保存被后台拒了：页面读到的版本已经不是最新的，等主人选「载入最新的」还是「仍然保存我的」 */
  conflict: boolean;
  budget: BudgetInfo | null;
  modal: ModalState;
  /** 正在导入、正在导出：按钮禁用，免得没反应时再点一次 */
  importing: boolean;
  exporting: boolean;
}

export function createInitialState(): AppState {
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
    exporting: false,
  };
}

export function draftFromRecord(
  m: MemoryRecord,
  links: { to: string; rel: LinkRel; title?: string }[],
): DraftMemory {
  return {
    mode: "edit",
    id: m.id,
    kind: m.kind,
    title: m.title,
    hook: m.hook,
    body: m.body,
    scope: m.scope.type === "project" ? { ...m.scope } : { type: "general" },
    customScope: false,
    customProjectId: "",
    customProjectName: "",
    tags: [...m.tags],
    links: links.map((l) => ({ ...l })),
    autoload: m.autoload,
    share: m.share,
    dirty: false,
  };
}

export function createNewDraft(filter: FilterState, projects: ProjectSummary[]): DraftMemory {
  const projectId = filter.scope.type === "project" ? filter.scope.project : null;
  const curProject = projectId ? projects.find((p) => p.id === projectId) : undefined;
  const scope: Scope = curProject
    ? { type: "project", project: curProject.id, ...(curProject.name ? { name: curProject.name } : {}) }
    : { type: "general" };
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
    tags: [...filter.tags],
    links: [],
    autoload: false,
    // 项目记忆默认 peer，非项目默认 private（adr-027 §5.4）
    share: scope.type === "project" ? "peer" : "private",
    dirty: true,
  };
}

export function resolveDraftScope(draft: DraftMemory): Scope {
  if (!draft.customScope) return draft.scope;
  const pid = draft.customProjectId.trim();
  const pname = draft.customProjectName.trim();
  if (!pid) throw new Error("请填写自定义项目 ID");
  return { type: "project", project: pid, ...(pname ? { name: pname } : {}) };
}

/** 草稿里有没有没保存的东西：切走、新建、回退之前要不要先问一句 */
export function hasUnsavedWork(draft: DraftMemory | null): boolean {
  if (!draft) return false;
  if (draft.mode === "edit") return draft.dirty;
  // 新建的草稿一打开就是「脏」的（保存键要亮着）；真写了字才算有东西可丢。标签可能是跟着左栏筛选带进来的，不算
  return Boolean(draft.title.trim() || draft.hook.trim() || draft.body.trim() || draft.links.length > 0);
}

export interface DraftChanges {
  kind?: Kind;
  title?: string;
  hook?: string;
  body?: string;
  tags?: string[];
  links?: { to: string; rel: LinkRel }[];
  scope?: Scope;
}

const sameScope = (a: Scope, b: Scope): boolean =>
  a.type === b.type &&
  (a.type !== "project" || b.type !== "project" || (a.project === b.project && (a.name ?? "") === (b.name ?? "")));

/**
 * 编辑时只提交改过的那几项。以前是整份草稿提交：主人只改了标题，agent 这时改了正文，
 * 一保存正文就被草稿里的旧正文盖回去。带入、可对外不在里面——编辑时那两个是开关，点了当场就存，
 * 跟着草稿再提交一遍会把 agent 改动后被自动关掉的带入重新打开。
 */
export function draftChanges(draft: DraftMemory, record: MemoryRecord, scope: Scope): DraftChanges {
  const out: DraftChanges = {};
  if (draft.kind !== record.kind) out.kind = draft.kind;
  if (draft.title.trim() !== record.title) out.title = draft.title;
  if (draft.hook.trim() !== record.hook) out.hook = draft.hook;
  if (draft.body.replace(/\r\n?/g, "\n").trim() !== record.body) out.body = draft.body;
  if (draft.tags.join("\n") !== record.tags.join("\n")) out.tags = [...draft.tags];
  const pairs = (ls: { to: string; rel: LinkRel }[]) => ls.map((l) => `${l.rel}:${l.to}`).join("\n");
  if (pairs(draft.links) !== pairs(record.links)) out.links = draft.links.map((l) => ({ to: l.to, rel: l.rel }));
  if (!sameScope(scope, record.scope)) out.scope = scope;
  return out;
}
