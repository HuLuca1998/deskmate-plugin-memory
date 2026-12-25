import { cacheLimiter } from "./limit.js";
import { MemoryStore } from "./store.js";
const VER = "ver";
let cached;
let chain = Promise.resolve();
const newVer = ()=>`${Date.now().toString(36)}.${Math.floor(Math.random() * 36 ** 6).toString(36)}`;
function exclusive(fn) {
    const run = chain.then(fn, fn);
    chain = run.catch(()=>{});
    return run;
}
export function withStore(host, fn) {
    return exclusive(async ()=>{
        let dirty = false;
        const port = {
            write: (key, value)=>{
                dirty = true;
                return host.data.write(key, value);
            }
        };
        const limiter = cacheLimiter(host.cache);
        const ver = await host.data.read(VER);
        let store;
        let fresh = false;
        if (cached && typeof ver === "string" && ver === cached.ver) store = cached.store;
        else {
            fresh = true;
            const all = await host.data.get();
            store = new MemoryStore(port, Date.now, Math.random, limiter);
            store.load(all);
            const have = all[VER];
            cached = {
                store,
                ver: typeof have === "string" ? have : ""
            };
            if (typeof have !== "string") dirty = true;
        }
        store.bind(port, limiter);
        try {
            if (fresh) await store.sweep().catch(()=>{});
            return await fn(store);
        } catch (e) {
            if (dirty) cached = undefined;
            throw e;
        } finally{
            if (dirty) {
                const v = newVer();
                if (cached?.store === store) cached = {
                    store,
                    ver: v
                };
                await host.data.write(VER, v);
            }
        }
    });
}
export function forgetCache() {
    cached = undefined;
}
export function cachedStore() {
    return cached?.store;
}
