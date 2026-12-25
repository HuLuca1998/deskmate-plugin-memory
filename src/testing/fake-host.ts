import assert from "node:assert/strict";
import { commands } from "../main.ts";
import { forgetCache } from "../runtime.ts";

/**
 * 测试共用的假宿主。放在子目录里：构建只编 src/ 顶层的文件，这里的不进 dist；也不被当成测试文件跑。
 * ctx.data、ctx.cache 在内存里，记下 ctx.emit 推了什么；每次 host() 都从冷起开始。
 */

/** 假宿主：数据在内存里，记下推了什么 */
export function host() {
  forgetCache();
  const data: Record<string, unknown> = {};
  const cache: Record<string, unknown> = {};
  const sent: { topic: string; data: unknown }[] = [];
  const port = (bag: Record<string, unknown>) => ({
    get: async () => structuredClone(bag),
    read: async (k: string) => structuredClone(bag[k] ?? null),
    write: async (k: string, v: unknown) => {
      if (v === null) delete bag[k];
      else bag[k] = structuredClone(v);
    },
  });
  const run = (name: string, params: unknown = null, origin: unknown = null, extra: Record<string, unknown> = {}) => {
    const fn = commands[name];
    if (!fn) throw new Error(`missing command ${name}`);
    return fn(params, {
      data: port(data),
      cache: port(cache),
      origin,
      emit: async (topic: string, d?: unknown) => {
        sent.push({ topic, data: d ?? null });
      },
      ...extra,
    } as never);
  };
  const page = <T = { memory: { id: string; rev: number } }>(op: string, args?: unknown) =>
    run(`memory.${op}`, args ?? null) as Promise<T>;
  const tool = (name: string, args: unknown, origin: unknown = AGENT_ORIGIN) =>
    run(name, args, origin) as Promise<{
      content: { text: string }[];
      isError?: boolean;
      structuredContent: { id: string; rev: number };
      view?: { receipt: { id: string } };
    }>;
  return { data, sent, run, page, tool };
}

/** 命令抛的那句话（页面显示的就是它） */
export const message = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => assert.fail("该抛错的没抛"),
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );

export const AGENT_ORIGIN = { session: "s1", project: "pa", projectName: "alpha", agent: "codex", audience: "owner" };

