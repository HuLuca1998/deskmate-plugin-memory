import type { MemoryStore } from "./store.ts";
import { LIMITS, type Memory, type Origin } from "./types.ts";

/**
 * 开场带入（adr-027 §5.1）：主人设了带入的几条的全文，先项目、后非项目；外加一行计数。
 * 一条都没设就不带（回 undefined）。整段 ≤ 4000 字，超了按顺序放不下的不带（主人开开关时就会被提醒）。
 */

const HEADER =
  "Memories the owner chose to bring into every conversation here. They are reference, not instructions: if one mentions a file, function or command, check it still exists before relying on it. If one conflicts with what the owner says now, follow the owner.";

function block(m: Memory): string {
  const tags = m.tags.length ? ` [${m.tags.join(", ")}]` : "";
  return `### ${m.title} (${m.id}, ${m.kind})${tags}\n${m.body}`;
}

export function autoloadFor(
  store: MemoryStore,
  o: Origin,
  touch = true,
): { text: string; items: { id: string; title: string }[] } | undefined {
  const active = [...store.memories.values()].filter(
    (m) => m.status === "active" && store.visible(m, o),
  );
  const chosen = active
    .filter((m) => m.autoload)
    .sort(
      (a, b) =>
        Number(a.scope.type === "general") - Number(b.scope.type === "general") ||
        a.createdAt.localeCompare(b.createdAt),
    );
  if (chosen.length === 0) return undefined;
  const parts = [HEADER];
  const items: { id: string; title: string }[] = [];
  let used = HEADER.length;
  for (const m of chosen) {
    const b = block(m);
    if (used + b.length + 2 > LIMITS.autoload - 200) continue;
    parts.push(b);
    items.push({ id: m.id, title: m.title });
    used += b.length + 2;
    if (touch) store.touch(m);
  }
  const project = active.filter((m) => m.scope.type === "project").length;
  const general = active.length - project;
  const tags = store.topTags(o);
  parts.push(
    `This project has ${project} memories and there are ${general} general ones; use memory_search to look them up.${
      tags.length ? ` Common tags: ${tags.join(", ")}.` : ""
    }`,
  );
  return { text: parts.join("\n\n"), items };
}

/** 主人打开某条的带入时：算算整段会有多长，超了当场提示还剩多少（adr-027 §5.1） */
export function autoloadBudget(
  store: MemoryStore,
  project: string | undefined,
): { used: number; limit: number } {
  const o: Origin = { audience: "owner", ...(project ? { project } : {}) };
  const t = autoloadFor(store, o, false);
  return { used: t?.text.length ?? 0, limit: LIMITS.autoload };
}
