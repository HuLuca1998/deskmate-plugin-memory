import { autoloadFor } from "./context.ts";
import { bundleFiles, exportFiles, importFiles } from "./io.ts";
import * as owner from "./owner.ts";
import { type HostPort, withStore } from "./runtime.ts";
import type { MemoryStore } from "./store.ts";
import { runTool, TOOL_SPECS } from "./tools.ts";
import type { Origin } from "./types.ts";
import { InputError, ownerText, rec } from "./validate.ts";

/**
 * 记忆插件的命令（插件接口 3.0，adr-034；记忆本身见 adr-027）。没有常驻进程：有调用宿主才起进程跑一条命令。
 * - 四个工具（清单 tools，构建时从 TOOL_SPECS 生成）：agent 查、看、写、归档；
 * - receipt：主人在对话里点回执的撤回、恢复；
 * - context：对话第一轮发出前给开场带入（宿主限时 800 毫秒）；
 * - memory.*：「记忆」页经 ctx.call 调的方法。
 * 改了记忆就 ctx.emit("memory.changed", { ids?, client? })，开着的「记忆」页重读列表：
 * ids 是改了哪几条（没有就是说不准，页面当成都可能变了），client 是发起这次写入的页面自己报的记号
 * （页面收到自己的那次不用再刷一遍，也不该把它当成「别处改了」）。
 */

interface Ctx extends HostPort {
  origin: unknown;
  emit(topic: string, data?: unknown): Promise<void>;
}

type Command = (params: unknown, ctx: Ctx) => Promise<unknown>;

const changed = (ctx: Ctx, what: { ids?: string[]; client?: string } = {}) =>
  ctx.emit("memory.changed", what).catch(() => {});

const ID = /^m-[0-9a-z]{6}$/;
const idsOf = (...vs: unknown[]): string[] => [
  ...new Set(vs.flat().filter((v): v is string => typeof v === "string" && ID.test(v))),
];
/** 一批 { id } 里的 id */
const refIds = (v: unknown): unknown[] => (Array.isArray(v) ? v.map((x) => rec(x)?.id) : []);

/** 一个工具：写成功了才推 changed */
const tool =
  (name: string): Command =>
  async (params, ctx) => {
    const out = await withStore(ctx, (store) => runTool(store, name, params, ctx.origin));
    const local = TOOL_SPECS.find((t) => t.name === name)?.effect === "local";
    // 没写成（参数错）、内容没变什么都没写的，不推
    const s = "structuredContent" in out ? out.structuredContent : undefined;
    if (local && !("isError" in out && out.isError) && s?.unchanged !== true)
      await changed(ctx, { ids: idsOf(s?.id, s?.archived) });
    return out;
  };

/**
 * 抛给主人看的错：页面把命令抛的那句话原样显示。输入不合格的换成中文说法
 * （同一批检查 agent 那边看的是英文），别的错原样抛。
 */
const forOwner = (e: unknown): unknown => (e instanceof InputError ? new Error(ownerText(e)) : e);

/** 页面调的方法：直接回结果或抛错（页面把错误原话显示出来）；写成功了推 changed */
const page =
  (fn: (store: MemoryStore, params: unknown) => unknown, mutating = false): Command =>
  async (params, ctx) => {
    let out: unknown;
    try {
      out = await withStore(ctx, (store) => fn(store, params));
    } catch (e) {
      throw forOwner(e);
    }
    if (mutating && wrote(out)) {
      const r = rec(out);
      // 改了哪几条：结果里的那条、被删的那条、顺带归档的；标签改名、导入这种一批的不列（页面当成都可能变了）
      const ids = idsOf(rec(r?.memory)?.id, r?.removed, refIds(r?.superseded));
      const client = rec(params)?.client;
      await changed(ctx, {
        ...(ids.length ? { ids } : {}),
        ...(typeof client === "string" && client.length <= 64 ? { client } : {}),
      });
    }
    return out;
  };

/** 这条命令真写了东西没有：内容没变、版本对不上没写、标签改名一条没改、导入一条没进的，不推 changed */
function wrote(out: unknown): boolean {
  const r = rec(out);
  return !(r?.unchanged === true || r?.conflict === true || r?.changed === 0 || r?.imported === 0);
}

/**
 * 宿主里现有的项目：id 和名字（ctx.projects.list()，路径用不着）。宿主回来的当 unknown 逐项查；
 * 老一点的宿主没有这个能力、调用出错，都当成没有——页面退回原来的做法。
 */
async function hostProjects(ctx: Ctx): Promise<{ id: string; name?: string }[]> {
  const projects = (ctx as { projects?: { list?: unknown } }).projects;
  if (typeof projects?.list !== "function") return [];
  try {
    const got: unknown = await (projects.list as () => unknown).call(projects);
    if (!Array.isArray(got)) return [];
    const out: { id: string; name?: string }[] = [];
    for (const x of got.slice(0, 500)) {
      const r = rec(x);
      const id = typeof r?.id === "string" ? r.id : "";
      if (!id || id.length > 200 || out.some((p) => p.id === id)) continue;
      const name = typeof r?.name === "string" ? r.name.slice(0, 200) : "";
      out.push({ id, ...(name ? { name } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

const noArgs = (what: string, params: unknown) => {
  if (params != null) throw new InputError(`${what}不接受参数`);
};

export const commands: Record<string, Command> = {
  ...Object.fromEntries(TOOL_SPECS.map((t) => [t.name, tool(t.name)])),

  /** 撤回 / 恢复一张回执；抛的话主人在对话里看得到，用中文 */
  receipt: async (params, ctx) => {
    const p = rec(params);
    const action = p?.action;
    const receipt = p?.receipt;
    if ((action !== "undo" && action !== "redo") || typeof receipt !== "string")
      throw new Error("回执不对");
    try {
      await withStore(ctx, (store) => store.undo(receipt, action));
    } catch (e) {
      throw e instanceof InputError ? new Error(ownerText(e)) : e;
    }
    await changed(ctx);
    return "ok";
  },

  /** 开场带入：主人设了带入的几条；一条都没设回 null（宿主不带） */
  context: async (params, ctx) => {
    const r = rec(params);
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const session = str(r?.session);
    const project = str(r?.project);
    const projectName = str(r?.projectName);
    const o: Origin = {
      ...(session ? { session } : {}),
      ...(project ? { project } : {}),
      ...(projectName ? { projectName } : {}),
      audience: r?.audience === "peer" ? "peer" : "owner",
    };
    const got = await withStore(ctx, (store) => autoloadFor(store, o));
    // 宿主只认 text 和 items；放不下的那几条是给主人的页面看的，不往这里塞
    return got ? { text: got.text, items: got.items } : null;
  },

  // 列表另带上宿主里现有的项目（hostProjects）：页面选范围时用，还没有记忆的项目也能直接选，不用主人手填项目号
  "memory.list": async (params, ctx) => {
    const out = await page((store, a) => {
      noArgs("列表", a);
      return owner.list(store);
    })(params, ctx);
    return { ...(rec(out) ?? {}), hostProjects: await hostProjects(ctx) };
  },
  "memory.detail": page((store, a) => owner.detail(store, rec(a)?.id)),
  "memory.create": page(owner.create, true),
  "memory.patch": page(owner.patch, true),
  "memory.setStatus": page(owner.setStatus, true),
  "memory.remove": page(owner.remove, true),
  "memory.revert": page(owner.revert, true),
  "memory.renameTag": page(owner.renameTag, true),
  // 主人搜：所有项目、已归档的都搜，只回 id 和得分；筛选在页面上和左栏一起做
  "memory.search": page((store, a) => {
    const q = rec(a)?.query;
    if (typeof q !== "string") throw new InputError("搜索词不对");
    return { hits: store.rank(q.slice(0, 500)) };
  }),
  // 不带参数：一条一个文件（frontmatter 跟 Claude Code 自动记忆兼容）；{ bundle: true }：连成一个文件，页面下载这个
  "memory.export": page((store, a) => {
    const p = a == null ? {} : rec(a);
    if (!p || Object.keys(p).some((k) => k !== "bundle") || (p.bundle !== undefined && typeof p.bundle !== "boolean"))
      throw new InputError("导出的参数不对");
    const files = exportFiles(store);
    return p.bundle ? bundleFiles(files, store.nowIso().slice(0, 10)) : { files };
  }),
  "memory.import": page((store, a) => importFiles(store, rec(a)?.files), true),
};
