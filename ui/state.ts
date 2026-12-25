/**
 * 页面状态与草稿构造辅助。
 */
import { defaultFilter } from "./logic.ts";
import {
  DEFAULT_LIMITS,
  type Backlink,
  type BudgetInfo,
  type FilterState,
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
  | { kind: "renameTag"; from: string }
  | { kind: "importResult"; imported: number; skipped: { name: string; reason: string }[]; notes: string[] }
  | null;

export interface AppState {
  items: MemoryListItem[];
  projects: ProjectSummary[];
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
  backlinks: Backlink[];
  versions: VersionSummary[];
  draft: DraftMemory | null;
  previewMode: boolean;
  detailLoading: boolean;
  detailError: string | null;
  saving: boolean;
  error: string | null;
  remoteStale: boolean;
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
