import { cacheLimiter, type CachePort } from "./limit.ts";
import { MemoryStore } from "./store.ts";

/**
 * 插件接口 3.0 下记忆从哪来（adr-034）：没有常驻进程，宿主有调用才起进程，跑完留 30 秒给紧跟着的调用。
 * 真源永远是 ctx.data；这里在模块里留一份从它建的 MemoryStore 当缓存，进程还热着时下一条命令直接用。
 *
 * 缓存靠不靠得住看 ctx.data 里的版本号 `ver`：这个插件每条写过数据的命令收尾时换一个新的，
 * 下一条命令先读它（一次很小的往返），和缓存记的对不上（别的进程写过、主人清过数据）就整份重读、重建。
 * 命令出错时如果已经动过数据，缓存直接作废，下一条从盘上重建，不留内存和盘上对不上的状态。
 * 同一个进程里的命令一条一条跑（几毫秒一条），免得重建和写入互相踩。
 */

export interface HostData extends CachePort {
  get(): Promise<Record<string, unknown>>;
}

/** 一条命令要的宿主能力：ctx 里的这几样 */
export interface HostPort {
  data: HostData;
  cache: CachePort;
}

const VER = "ver";

let cached: { store: MemoryStore; ver: string } | undefined;
let chain: Promise<unknown> = Promise.resolve();

const newVer = () => `${Date.now().toString(36)}.${Math.floor(Math.random() * 36 ** 6).toString(36)}`;

/** 这个进程里一次只跑一条 */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

/** 拿到最新的记忆跑 fn；fn 里经 store 写的都落进 ctx.data，收尾换版本号 */
export function withStore<T>(host: HostPort, fn: (store: MemoryStore) => T | Promise<T>): Promise<T> {
  return exclusive(async () => {
    let dirty = false;
    const port = {
      write: (key: string, value: unknown) => {
        dirty = true;
        return host.data.write(key, value);
      },
    };
    const limiter = cacheLimiter(host.cache);
    const ver = await host.data.read(VER);
    let store: MemoryStore;
    let fresh = false;
    if (cached && typeof ver === "string" && ver === cached.ver) store = cached.store;
    else {
      fresh = true;
      const all = await host.data.get();
      store = new MemoryStore(port, Date.now, Math.random, limiter);
      store.load(all);
      const have = all[VER];
      cached = { store, ver: typeof have === "string" ? have : "" };
      // 旧数据还没有版本号：写一个，往后主人清了数据（版本号没了）才认得出来
      if (typeof have !== "string") dirty = true;
    }
    store.bind(port, limiter);
    try {
      // 刚从盘上读的：顺手清掉已删记忆留下的历史和回执（老版本留下的全文）。清不掉不挡这条命令
      if (fresh) await store.sweep().catch(() => {});
      return await fn(store);
    } catch (e) {
      if (dirty) cached = undefined;
      throw e;
    } finally {
      if (dirty) {
        const v = newVer();
        if (cached?.store === store) cached = { store, ver: v };
        await host.data.write(VER, v);
      }
    }
  });
}

/** 测试：丢掉缓存，下一条命令等于冷起 */
export function forgetCache(): void {
  cached = undefined;
}

/** 测试：缓存里的那份（看有没有重建） */
export function cachedStore(): MemoryStore | undefined {
  return cached?.store;
}
