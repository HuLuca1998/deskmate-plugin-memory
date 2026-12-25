import {
  type ChangeEvent,
  readBundle,
  readChanged,
  readDetail,
  readHits,
  readImport,
  readList,
  readPatch,
  readRecord,
} from "./read.ts";
import type {
  DetailResponse,
  ExportBundle,
  ExportFile,
  ImportResponse,
  Kind,
  Link,
  ListResponse,
  MemoryRecord,
  PageContext,
  PatchResponse,
  Scope,
  SearchResponse,
} from "./types.ts";

export interface CreatePayload {
  kind: Kind;
  title: string;
  hook?: string;
  body: string;
  tags?: string[];
  links?: Link[];
  scope: Scope;
  autoload?: boolean;
  share?: "private" | "peer";
}

export interface PatchPayload {
  id: string;
  /** 页面读到的版本：带上的话后台对不上就不写、回 conflict */
  rev?: number;
  kind?: Kind;
  title?: string;
  hook?: string;
  body?: string;
  tags?: string[];
  links?: Link[];
  scope?: Scope;
  autoload?: boolean;
  share?: "private" | "peer";
}

export class MemoryClient {
  private readonly ctx: Pick<PageContext, "call" | "onMessage">;
  /** 这个页面的记号：写入时带给后台，后台推 memory.changed 时原样带回来，页面认得出哪次是自己写的 */
  readonly token: string;
  constructor(ctx: Pick<PageContext, "call" | "onMessage">, token = newToken()) {
    this.ctx = ctx;
    this.token = token;
  }

  /** 调后台的 memory.<op>。回来的东西当 unknown：下面每个方法都过一遍 read.ts 再交出去，页面只用下面那些方法 */
  call<T = unknown>(op: string, args?: unknown): Promise<T> {
    return this.ctx.call<T>(`memory.${op}`, args);
  }

  /** 写入：带上这个页面的记号 */
  private write(op: string, args: Record<string, unknown>): Promise<unknown> {
    return this.call(op, { ...args, client: this.token });
  }

  /** 记忆改了（页面自己、agent、回执撤回都算）：插件的命令改完推 memory.changed，带着改了哪几条、谁发起的 */
  onChanged(fn: (e: ChangeEvent) => void): () => void {
    return this.ctx.onMessage("memory.changed", (data) => fn(readChanged(data, this.token)));
  }

  async list(): Promise<ListResponse> {
    return readList(await this.call("list"));
  }

  async detail(id: string): Promise<DetailResponse> {
    return readDetail(await this.call("detail", { id }));
  }

  async search(query: string): Promise<SearchResponse> {
    return { hits: readHits(await this.call("search", { query })) };
  }

  async create(payload: CreatePayload): Promise<PatchResponse> {
    return readPatch(await this.write("create", { ...payload }));
  }

  async patch(payload: PatchPayload): Promise<PatchResponse> {
    return readPatch(await this.write("patch", { ...payload }));
  }

  async setStatus(id: string, status: "active" | "archived"): Promise<{ memory: MemoryRecord }> {
    return { memory: must(readRecord(rec(await this.write("setStatus", { id, status }))?.memory)) };
  }

  async remove(id: string): Promise<void> {
    await this.write("remove", { id });
  }

  async revert(id: string, rev: number): Promise<{ memory: MemoryRecord }> {
    return { memory: must(readRecord(rec(await this.write("revert", { id, rev }))?.memory)) };
  }

  async renameTag(from: string, to: string): Promise<{ changed: number }> {
    const n = rec(await this.write("renameTag", { from, to }))?.changed;
    return { changed: typeof n === "number" && Number.isFinite(n) ? n : 0 };
  }

  /** 全部记忆连成一个文件（页面只下载这一个；不带参数的 export 是一条一个文件） */
  async exportBundle(): Promise<ExportBundle> {
    return readBundle(await this.call("export", { bundle: true }));
  }

  async importFiles(files: ExportFile[]): Promise<ImportResponse> {
    return readImport(await this.write("import", { files }));
  }
}

const newToken = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function must(m: MemoryRecord | undefined): MemoryRecord {
  if (!m) throw new Error("后台回的记忆不成形");
  return m;
}
