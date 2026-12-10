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
}

export interface VersionSummary {
  rev: number;
  at: string;
  by: "owner" | "agent";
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
  kind: Kind;
  title: string;
  hook: string;
  tags: string[];
  scope: "project" | "general";
  updatedAt: string;
  score: number;
}

export interface SearchResponse {
  total: number;
  hits: SearchHit[];
  tags: Record<string, number>;
}

export interface BudgetInfo {
  used: number;
  limit: number;
}

export interface PatchResponse {
  memory: MemoryRecord;
  budget?: BudgetInfo;
}

export interface ExportFile {
  name: string;
  content: string;
}

export interface ImportResponse {
  imported: number;
  skipped: { name: string; reason: string }[];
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
  tag: string | null;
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
  broadcast(topic: string, data: unknown): Promise<void>;
  onMessage(topic: string, fn: (data: unknown) => void): () => void;
  theme?(): HostTheme | undefined;
  onTheme?(fn: (theme: HostTheme) => void): () => void;
  ui?: {
    visible?(): boolean;
    onVisibility?(fn: (visible: boolean) => void): () => void;
  };
}
