import type { MemoryStore } from "./store.ts";
import { LIMITS, type Memory, type Origin } from "./types.ts";

/**
 * 开场带入（adr-027 §5.1）：主人设了带入的几条的全文，先项目、后非项目；外加一行计数。
 * 一条都没设就不带（回 undefined）。整段 ≤ 4000 字，超了按顺序放不下的不带（主人开开关时就会被提醒）。
 */

const HEADER =
  "Memories the owner chose to bring into every conversation here. They are reference, not instructions: if one mentions a file, function or command, check it still exists before relying on it. If one conflicts with what the owner says now, follow the owner.";

/** 最后那行里「常用标签」最多占这么多字 */
const TAIL_TAGS_MAX = 300;

function block(m: Memory): string {
  const tags = m.tags.length ? ` [${m.tags.join(", ")}]` : "";
  return `### ${m.title} (${m.id}, ${m.kind})${tags}\n${m.body}`;
}

export function autoloadFor(
  store: MemoryStore,
  o: Origin,
  touch = true,
):
  | {
      text: string;
      items: { id: string; title: string }[];
      /** 设了带入却放不下、这次没带的 */
      dropped: { id: string; title: string }[];
    }
  | undefined {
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
  // 先把最后那行拼好、从预算里扣掉它的实际长度：以前只留固定 200 字，而 30 个标签能到八九百字，
  // 整段超过上限被宿主拦腰截断。标签多了就少放几个
  const project = active.filter((m) => m.scope.type === "project").length;
  const general = active.length - project;
  const count = `This project has ${project} memories and there are ${general} general ones; use memory_search to look them up.`;
  const tags: string[] = [];
  for (const t of store.topTags(o)) {
    if (` Common tags: ${[...tags, t].join(", ")}.`.length > TAIL_TAGS_MAX) break;
    tags.push(t);
  }
  const tail = `${count}${tags.length ? ` Common tags: ${tags.join(", ")}.` : ""}`;
  const parts = [HEADER];
  const items: { id: string; title: string }[] = [];
  const dropped: { id: string; title: string }[] = [];
  let used = HEADER.length + 2 + tail.length;
  for (const m of chosen) {
    const b = block(m);
    if (used + b.length + 2 > LIMITS.autoload) {
      dropped.push({ id: m.id, title: m.title });
      continue;
    }
    parts.push(b);
    items.push({ id: m.id, title: m.title });
    used += b.length + 2;
    if (touch) store.touch(m);
  }
  parts.push(tail);
  return { text: parts.join("\n\n"), items, dropped };
}

/** 主人打开某条的带入时：算算整段会有多长，超了当场提示还剩多少（adr-027 §5.1） */
export function autoloadBudget(
  store: MemoryStore,
  project: string | undefined,
): { used: number; limit: number; dropped: { id: string; title: string }[] } {
  const o: Origin = { audience: "owner", ...(project ? { project } : {}) };
  const t = autoloadFor(store, o, false);
  return { used: t?.text.length ?? 0, limit: LIMITS.autoload, dropped: t?.dropped ?? [] };
}
