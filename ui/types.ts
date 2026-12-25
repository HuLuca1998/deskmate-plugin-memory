/**
 * 「记忆」页前端数据类型与宿主协议定义（对齐 README.md 与 src/owner.ts）。
 */

export const KINDS = [
  "user",
  "feedback",
  "project",
  "reference",
  "person",
] as const;

export type Kind = (typeof KINDS)[number];

export type Scope =
  | { type: "project"; project: string; path?: string; name?: string }
  | { type: "general" };

export type LinkRel = "related" | "supersedes";

export interface Link {
  to: string;
  rel: LinkRel;
}

export interface LinkWithTitle extends Link {
  title?: string;
}

export interface Backlink {
  id: string;
  title: string;
}

export type Source =
  | { by: "owner" }
  | { by: "agent"; agent?: string; session?: string };

export interface MemoryRecord {
  id: string;
  kind: Kind;
  title: string;
  hook: string;
  body: string;
  scope: Scope;
  tags: string[];
  links: Link[];
  autoload: boolean;
  share: "private" | "peer";
  source: Source;
  status: "active" | "archived";
  archivedReason?: string;
  rev: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  useCount: number;
}

/** list op 返回的索引行 */
export interface MemoryListItem {
  id: string;
  kind: Kind;
  title: string;
  hook: string;
  tags: string[];
  scope: "project" | "general";
  updatedAt: string;
  archived?: string | boolean;
  status: "active" | "archived";
  project?: string;
  projectName?: string;
  autoload: boolean;
  share: "private" | "peer";
  by: "owner" | "agent";
  useCount: number;
  lastUsedAt?: string;
  createdAt: string;
}

export interface ProjectSummary {
  id: string;
  name?: string;
  count: number;
}

export interface Limits {
  title: number;
  hook: number;
  body: number;
  tags: number;
  tag: number;
  links: number;
  history: number;
  autoload: number;
  softProject: number;
  softGeneral: number;
  searchLimit: number;
  getIds: number;
  writesPerMinute: number;
  reason: number;
}

export const DEFAULT_LIMITS: Limits = {
  title: 40,
  hook: 120,
  body: 1500,
  tags: 8,
  tag: 24,
  links: 16,
  history: 5,
  autoload: 4000,
  softProject: 200,
  softGeneral: 300,
  searchLimit: 20,
  getIds: 10,
  writesPerMinute: 20,
  reason: 200,
};

export interface ListResponse {
  items: MemoryListItem[];
  projects: ProjectSummary[];
  tags: Record<string, number>;
  limits: Limits;
  /** 宿主里现有的项目（含还没有记忆的）：选范围时用。老宿主给不了就是空的 */
  hostProjects: HostProject[];
}

export interface HostProject {
  id: string;
  name?: string;
}

export interface VersionSummary {
  rev: number;
  /** 这一版写下的时间 */
  at: string;
  /** 这一版是谁写的；历史只留 5 版，最早那版接不上的时候后台不给 */
  by?: "owner" | "agent";
  title: string;
}

export interface DetailResponse {
  memory: MemoryRecord;
  links: LinkWithTitle[];
  backlinks: Backlink[];
  versions: VersionSummary[];
}

export interface SearchHit {
  id: string;
  score: number;
}

export interface SearchResponse {
  hits: SearchHit[];
}

export interface BudgetInfo {
  used: number;
  limit: number;
  /** 设了带入却放不下、对话开头带不进的那几条 */
  dropped?: MemoryRef[];
}

/** 指着一条记忆：id 和标题 */
export interface MemoryRef {
  id: string;
  title: string;
}

export interface PatchResponse {
  memory: MemoryRecord;
  budget?: BudgetInfo;
  /** 这次把关联设成「取代」，后台顺带归档了谁 */
  superseded?: MemoryRef[];
  /** 页面读到的版本已经不是最新的：后台没写，memory 是现在的样子 */
  conflict?: true;
  /** 内容没变，后台没写 */
  unchanged?: true;
}

export interface ExportFile {
  name: string;
  content: string;
}

/** 导出的合集：全部记忆连成的一个 Markdown 文件 */
export interface ExportBundle {
  name: string;
  content: string;
  count: number;
}

export interface ImportResponse {
  imported: number;
  skipped: { name: string; reason: string }[];
  /** 导进来和文件里写的不一样、要主人知道的几句话（带入没开、可对外没开） */
  notes?: string[];
}

export type ScopeFilter =
  | { type: "all" }
  | { type: "general" }
  | { type: "project"; project: string };

export type StatusFilter = "active" | "archived" | "stale";
export type SourceFilter = "all" | "owner" | "agent";

export interface FilterState {
  scope: ScopeFilter;
  kind: Kind | "all";
  tags: string[];
  source: SourceFilter;
  status: StatusFilter;
  peerOnly: boolean;
}

export interface HostTheme {
  scheme: "light" | "dark";
  locale: string;
  vars: Record<string, string>;
}

/** 宿主通过 /__deskmate/sdk.js 的 connect() 提供的最小页面上下文 */
export interface PageContext {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  onMessage(topic: string, fn: (data: unknown) => void): () => void;
  theme(): HostTheme | undefined;
  onTheme(fn: (theme: HostTheme) => void): () => void;
}
