import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryClient } from "./rpc.ts";

test("后台重启推 memory.ready，和改动一样触发重读", () => {
  const listeners = new Map<string, (data: unknown) => void>();
  const client = new MemoryClient({
    call: async () => { throw new Error("unexpected call"); },
    onMessage(topic, listener) {
      listeners.set(topic, listener);
      return () => listeners.delete(topic);
    },
  });
  let hits = 0;
  const off = client.onChanged(() => hits++);
  listeners.get("memory.ready")?.({});
  listeners.get("memory.changed")?.({});
  assert.equal(hits, 2);
  off();
  assert.equal(listeners.size, 0);
});
