/**
 * 一条记忆的样子和尺寸上限（Deskmate docs/adr-027-记忆插件.md §3）。
 * 字数按字符算（一个汉字、一个字母都是 1）。
 */

export const KINDS = [
  "user",
  "feedback",
  "project",
  "reference",
  "person",
] as const;
export type Kind = (typeof KINDS)[number];

export const LIMITS = {
  title: 40,
  hook: 120,
  body: 1500,
  tags: 8,
  tag: 24,
  links: 16,
  history: 5,
  /** 开场带入一个对话合计 */
  autoload: 4000,
  /** 每个范围的活跃条数软上限：超了不拒写，记忆页提示整理 */
  softProject: 200,
  softGeneral: 300,
  searchLimit: 20,
  getIds: 10,
  /** 同一个对话一分钟内最多写几次 */
  writesPerMinute: 20,
  reason: 200,
} as const;

/** 范围：项目的只在这个项目的对话里读得到；非项目的哪里都读得到 */
export type Scope =
  | { type: "project"; project: string; path?: string; name?: string }
  | { type: "general" };

export type LinkRel = "related" | "supersedes";
export interface Link {
  to: string;
  rel: LinkRel;
}

export type Source =
  | { by: "owner" }
  | { by: "agent"; agent?: string; session?: string };

export interface Memory {
  id: string;
  kind: Kind;
  title: string;
  hook: string;
  body: string;
  scope: Scope;
  tags: string[];
  links: Link[];
  /** 开场带入：只有主人能设 */
  autoload: boolean;
  /** 同事的 agent 来问时能不能用 */
  share: "private" | "peer";
  source: Source;
  status: "active" | "archived";
  /** 归档的原因：主人撤回、被取代、agent 给的原因 */
  archivedReason?: string;
  rev: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  useCount: number;
}

/** 一版历史：改之前的样子，谁改的 */
export interface Version {
  rev: number;
  at: string;
  by: Source;
  memory: Memory;
}

/** 指着一条记忆：id 和当时的标题（给主人看的地方用） */
export interface MemoryRef {
  id: string;
  title: string;
}

/** 一张回执：撤回回到 before，恢复回到 after；before 为空是新建的 */
export interface ReceiptRecord {
  id: string;
  memory: string;
  action: "create" | "update" | "archive";
  before: Memory | null;
  after: Memory;
  at: string;
  /** 这次改动新加的「取代」归档了谁：撤回时一起回来，恢复时再归档回去。0.3.3 以前的回执没有这一项 */
  superseded?: MemoryRef[];
}

/** 来处：哪个对话、哪个项目在问；没有项目（命令行挂载）只看得到非项目的 */
export interface Origin {
  session?: string;
  project?: string;
  /** 项目名，只用来显示、存进范围里 */
  projectName?: string;
  agent?: string;
  audience: "owner" | "peer";
}
