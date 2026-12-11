import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { MemoryClient } from "./rpc.ts";
import type { PageContext } from "./types.ts";

/** 假宿主：前 dropFirst 次的回音丢掉（页面订阅还没生效时宿主就是这样） */
function fakeCtx(dropFirst: number) {
  const subs = new Map<string, ((d: unknown) => void)[]>();
  let sent = 0;
  const ctx = {
    onMessage: (t: string, fn: (d: unknown) => void) => {
      subs.set(t, [...(subs.get(t) ?? []), fn]);
      return () => {};
    },
    broadcast: async (_t: string, d: unknown) => {
      sent++;
      if (sent <= dropFirst) return;
      const r = d as { id: string };
      queueMicrotask(() => {
        for (const fn of subs.get("memory.res") ?? []) fn({ id: r.id, ok: true, data: { n: sent } });
      });
    },
  };
  return { ctx: ctx as unknown as PageContext, sends: () => sent, emit: (t: string) => subs.get(t)?.forEach((f) => f({})) };
}

test("第一次的回音丢了：一秒后重发同一个请求，拿到结果就停", { timeout: 3000 }, async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  try {
    const f = fakeCtx(1);
    const p = new MemoryClient(f.ctx).call<{ n: number }>("list");
    await Promise.resolve();
    assert.equal(f.sends(), 1);
    mock.timers.tick(1000);
    const got = await Promise.race([p, new Promise((r) => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => r("没回")))))]);
    assert.deepEqual(got, { n: 2 });
    mock.timers.tick(5000);
    assert.equal(f.sends(), 2, "回来了就不再发");
  } finally {
    mock.timers.reset();
  }
});

test("一直没回音：到时候报错，不再重发", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  try {
    const f = fakeCtx(Number.POSITIVE_INFINITY);
    const p = new MemoryClient(f.ctx).call("list", undefined, 3000);
    mock.timers.tick(3000);
    await assert.rejects(p, /没有及时回应/);
    const n = f.sends();
    mock.timers.tick(5000);
    assert.equal(f.sends(), n);
  } finally {
    mock.timers.reset();
  }
});

test("后台重启推 memory.ready，和改动一样触发重读", () => {
  const f = fakeCtx(0);
  let hits = 0;
  new MemoryClient(f.ctx).onChanged(() => hits++);
  f.emit("memory.ready");
  f.emit("memory.changed");
  assert.equal(hits, 2);
});
