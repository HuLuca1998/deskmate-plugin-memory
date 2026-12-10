import { autoloadFor } from "./context.ts";
import { exportFiles, importFiles } from "./io.ts";
import * as owner from "./owner.ts";
import { MemoryStore } from "./store.ts";
import { memoryTools, type ToolSpec } from "./tools.ts";
import type { Origin } from "./types.ts";
import { InputError } from "./validate.ts";

/**
 * 记忆插件的后台（Deskmate 沙箱宿主页面加载，调 activate；adr-027）：
 * - 启动时读全量建索引；四个工具经 ctx.tools 交给 agent（清单里 freeTools 免问）；
 * - ctx.receipts.handle 接主人在对话里点的撤回、恢复；
 * - ctx.context.provide 在对话第一轮给开场带入；
 * - 「记忆」页经 broadcast("memory.req") 发请求，后台回 broadcast("memory.res")，改了推 "memory.changed"。
 */

interface HostContext {
  api?: { version: string };
  broadcast(topic: string, data: unknown): Promise<void>;
  onMessage(topic: string, fn: (data: unknown) => void): () => void;
  data: {
    get(): Promise<Record<string, unknown>>;
    write(key: string, value: unknown): Promise<void>;
  };
  tools: { register(tools: ToolSpec[]): Promise<void> };
  receipts?: {
    handle(fn: (req: { action: "undo" | "redo"; receipt: string }) => unknown): () => void;
  };
  context?: {
    provide(
      fn: (req: {
        session: string;
        project: string;
        projectName?: string;
        agent: string;
        audience: "owner" | "peer";
      }) => { text: string; items?: { id: string; title: string }[] } | undefined,
    ): () => void;
  };
}

type Handler = (args: unknown) => unknown;

export async function activate(ctx: HostContext): Promise<void> {
  const store = new MemoryStore(ctx.data);
  store.load(await ctx.data.get());
  /** 哪个对话是哪家 agent：开场带入时知道，写记忆时记进来源 */
  const agents = new Map<string, string>();
  const changed = () => void ctx.broadcast("memory.changed", {}).catch(() => {});

  const tools = memoryTools(store, (o) => (o.session ? agents.get(o.session) : undefined)).map(
    (t) => ({
      ...t,
      run: async (args: Record<string, unknown>, call: { origin?: unknown }) => {
        const out = await t.run(args, call);
        if (t.effect === "local") changed();
        return out;
      },
    }),
  );
  await ctx.tools.register(tools);

  ctx.receipts?.handle(async ({ action, receipt }) => {
    try {
      await store.undo(receipt, action);
    } catch (e) {
      // 抛出的话主人在对话里看得到，用中文
      throw new Error(e instanceof InputError ? "这次改动太早了，已经撤不回" : String(e));
    }
    changed();
  });

  ctx.context?.provide((req) => {
    agents.set(req.session, req.agent);
    const o: Origin = {
      session: req.session,
      project: req.project,
      ...(req.projectName ? { projectName: req.projectName } : {}),
      audience: req.audience,
    };
    return autoloadFor(store, o);
  });

  const ops: Record<string, Handler> = {
    list: () => owner.list(store),
    detail: (a) => owner.detail(store, (a as { id?: unknown })?.id),
    create: (a) => owner.create(store, a),
    patch: (a) => owner.patch(store, a),
    setStatus: (a) => owner.setStatus(store, a),
    remove: (a) => owner.remove(store, a),
    revert: (a) => owner.revert(store, a),
    renameTag: (a) => owner.renameTag(store, a),
    search: (a) => {
      const r = (a ?? {}) as { query?: unknown; project?: unknown };
      const o: Origin = {
        audience: "owner",
        ...(typeof r.project === "string" ? { project: r.project } : {}),
      };
      return store.search(
        { ...(typeof r.query === "string" ? { query: r.query.slice(0, 500) } : {}), limit: 20 },
        o,
      );
    },
    export: () => ({ files: exportFiles(store) }),
    import: (a) => importFiles(store, (a as { files?: unknown })?.files),
  };
  const mutating = new Set(["create", "patch", "setStatus", "remove", "revert", "renameTag", "import"]);

  ctx.onMessage("memory.req", (raw) => {
    const r = (raw ?? {}) as { id?: unknown; op?: unknown; args?: unknown };
    if (typeof r.id !== "string" || typeof r.op !== "string") return;
    const fn = ops[r.op];
    const reply = (body: Record<string, unknown>) =>
      void ctx.broadcast("memory.res", { id: r.id, ...body }).catch(() => {});
    if (!fn) return reply({ ok: false, error: "unknown op" });
    Promise.resolve()
      .then(() => fn(r.args))
      .then(
        (data) => {
          reply({ ok: true, data });
          if (mutating.has(r.op as string)) changed();
        },
        (e: unknown) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
  });
}
