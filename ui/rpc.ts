import type {
  DetailResponse,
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
  constructor(ctx: Pick<PageContext, "call" | "onMessage">) {
    this.ctx = ctx;
  }

  call<T>(op: string, args?: unknown): Promise<T> {
    return this.ctx.call<T>(`memory.${op}`, args);
  }

  onChanged(fn: () => void): () => void {
    // memory.ready：后台（重新）启动好了，和改动一样重读
    const offs = ["memory.changed", "memory.ready"].map((t) => this.ctx.onMessage(t, () => fn()));
    return () => {
      for (const off of offs) off();
    };
  }

  list(): Promise<ListResponse> {
    return this.call<ListResponse>("list");
  }

  detail(id: string): Promise<DetailResponse> {
    return this.call<DetailResponse>("detail", { id });
  }

  search(query: string): Promise<SearchResponse> {
    return this.call<SearchResponse>("search", { query });
  }

  create(payload: CreatePayload): Promise<PatchResponse> {
    return this.call<PatchResponse>("create", payload);
  }

  patch(payload: PatchPayload): Promise<PatchResponse> {
    return this.call<PatchResponse>("patch", payload);
  }

  setStatus(id: string, status: "active" | "archived"): Promise<{ memory: MemoryRecord }> {
    return this.call<{ memory: MemoryRecord }>("setStatus", { id, status });
  }

  remove(id: string): Promise<{ removed: string }> {
    return this.call<{ removed: string }>("remove", { id });
  }

  revert(id: string, rev: number): Promise<{ memory: MemoryRecord }> {
    return this.call<{ memory: MemoryRecord }>("revert", { id, rev });
  }

  renameTag(from: string, to: string): Promise<{ changed: number }> {
    return this.call<{ changed: number }>("renameTag", { from, to });
  }

  exportAll(): Promise<{ files: ExportFile[] }> {
    return this.call<{ files: ExportFile[] }>("export");
  }

  importFiles(files: ExportFile[]): Promise<ImportResponse> {
    return this.call<ImportResponse>("import", { files });
  }
}
