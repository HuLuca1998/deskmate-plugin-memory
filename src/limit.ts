import { LIMITS } from "./types.ts";
import { InputError, rec } from "./validate.ts";

/**
 * 写入限流：同一个对话一分钟内最多写 20 次，多的拒掉（防 agent 打转，adr-027 §5.3）。
 * 插件接口 3.0 没有常驻进程，两次写可能落在两个进程里，所以计数要放在进程外：cacheLimiter 存进 ctx.cache。
 * 每个对话只留最近一分钟的时间戳，旧的、空的每次顺手清掉，缓存不会越攒越多。
 */

export interface WriteLimiter {
  /** 记一次写；这个对话一分钟内已经写满了就抛 InputError */
  hit(session: string): Promise<void>;
}

const WINDOW_MS = 60_000;
const KEY = "writes";

const TOO_MANY =
  "Too many memory writes in this conversation in the last minute. Stop and check with the owner.";

/** 一分钟内的时间戳；别的都丢掉（缓存读回来的当 unknown 查） */
function recent(v: unknown, now: number): number[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (t): t is number => typeof t === "number" && Number.isFinite(t) && now - t < WINDOW_MS && t <= now,
  );
}

/** 只在这个进程里数：单测和没有宿主缓存时用 */
export function memoryLimiter(now: () => number = Date.now): WriteLimiter {
  const writes = new Map<string, number[]>();
  return {
    async hit(session) {
      const t = now();
      const list = recent(writes.get(session), t);
      if (list.length >= LIMITS.writesPerMinute) throw new InputError(TOO_MANY);
      list.push(t);
      writes.set(session, list);
    },
  };
}

export interface CachePort {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
}

/** 计数放进 ctx.cache 的一个键：{ 对话: [时间戳…] }，跨进程也数得对 */
export function cacheLimiter(cache: CachePort, now: () => number = Date.now): WriteLimiter {
  return {
    async hit(session) {
      const t = now();
      const all = rec(await cache.read(KEY)) ?? {};
      const next = new Map<string, number[]>();
      for (const [s, v] of Object.entries(all)) {
        const list = recent(v, t);
        if (list.length) next.set(s, list);
      }
      const mine = next.get(session) ?? [];
      if (mine.length >= LIMITS.writesPerMinute) throw new InputError(TOO_MANY);
      next.set(session, [...mine, t]);
      await cache.write(KEY, Object.fromEntries(next));
    },
  };
}
