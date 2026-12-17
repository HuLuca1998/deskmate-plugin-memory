import { LIMITS } from "./types.js";
import { InputError, rec } from "./validate.js";
const WINDOW_MS = 60_000;
const KEY = "writes";
const TOO_MANY = "Too many memory writes in this conversation in the last minute. Stop and check with the owner.";
function recent(v, now) {
    if (!Array.isArray(v)) return [];
    return v.filter((t)=>typeof t === "number" && Number.isFinite(t) && now - t < WINDOW_MS && t <= now);
}
export function memoryLimiter(now = Date.now) {
    const writes = new Map();
    return {
        async hit (session) {
            const t = now();
            const list = recent(writes.get(session), t);
            if (list.length >= LIMITS.writesPerMinute) throw new InputError(TOO_MANY);
            list.push(t);
            writes.set(session, list);
        }
    };
}
export function cacheLimiter(cache, now = Date.now) {
    return {
        async hit (session) {
            const t = now();
            const all = rec(await cache.read(KEY)) ?? {};
            const next = new Map();
            for (const [s, v] of Object.entries(all)){
                const list = recent(v, t);
                if (list.length) next.set(s, list);
            }
            const mine = next.get(session) ?? [];
            if (mine.length >= LIMITS.writesPerMinute) throw new InputError(TOO_MANY);
            next.set(session, [
                ...mine,
                t
            ]);
            await cache.write(KEY, Object.fromEntries(next));
        }
    };
}
