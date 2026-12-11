/**
 * 页面与插件后台的通信层（README.md 协议表）：
 * 发 ctx.broadcast("memory.req", { id, op, args })，收 ctx.onMessage("memory.res", { id, ok, data | error })；
 * 后台任何改动后推 "memory.changed"。
 */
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

interface PendingCall {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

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
  private readonly ctx: PageContext;
  private readonly pending = new Map<string, PendingCall>();
  private seq = 0;
  private readonly offRes: () => void;

  constructor(ctx: PageContext) {
    this.ctx = ctx;
    this.offRes = ctx.onMessage("memory.res", (raw) => this.handleResponse(raw));
  }

  private handleResponse(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const msg = raw as { id?: unknown; ok?: unknown; data?: unknown; error?: unknown };
    if (typeof msg.id !== "string") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok === true) {
      p.resolve(msg.data);
    } else {
      const errText = typeof msg.error === "string" && msg.error ? msg.error : "操作失败";
      p.reject(new Error(errText));
    }
  }

  /**
   * 发请求，没回音就每秒重发同一个 id，直到回来或超时。
   * 页面刚打开时自己的消息订阅还没生效，第一次的回音会被宿主丢掉（只推给已订 message 的流）；
   * 后台按 id 去重，办过的原样再回一次，所以新建这类改动重发也不会做两次。
   */
  call<T>(op: string, args?: unknown, timeoutMs = 15_000, retryMs = 1_000): Promise<T> {
    const id = `req-${++this.seq}-${Date.now().toString(36)}`;
    const body = { id, op, ...(args !== undefined ? { args } : {}) };
    return new Promise<T>((resolve, reject) => {
      const send = () =>
        this.ctx.broadcast("memory.req", body).catch((err: unknown) => {
          const cur = this.pending.get(id);
          if (!cur) return;
          this.pending.delete(id);
          clearTimeout(cur.timer);
          clearInterval(retry);
          cur.reject(err instanceof Error ? err : new Error(String(err)));
        });
      const retry = setInterval(() => void send(), retryMs);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        clearInterval(retry);
        reject(new Error("后台没有及时回应，请稍后重试"));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (d) => {
          clearInterval(retry);
          resolve(d as T);
        },
        reject: (e) => {
          clearInterval(retry);
          reject(e);
        },
        timer,
      });
      void send();
    });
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

  search(query: string, project?: string): Promise<SearchResponse> {
    return this.call<SearchResponse>("search", {
      query,
      ...(project ? { project } : {}),
    });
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

  dispose(): void {
    this.offRes();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("页面已关闭"));
    }
    this.pending.clear();
  }
}
