import type { MemoryStore } from "./store.ts";
import { KINDS, type Kind, LIMITS, type Memory, type Origin } from "./types.ts";
import { chars, InputError, normalizeTag } from "./validate.ts";

/**
 * 导入导出（adr-027 §7）：一条一个 Markdown 文件，前面是 frontmatter，跟 Claude Code 自动记忆的写法兼容：
 * name、description、metadata.type 三样它也认；别的放在 metadata 里。只手动导入（用户定的）。
 */

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "memory";

const yamlStr = (s: string) => JSON.stringify(s);

export function exportFiles(store: MemoryStore): { name: string; content: string }[] {
  const used = new Set<string>();
  const files: { name: string; content: string }[] = [];
  for (const m of store.memories.values()) {
    let name = `${slug(m.title)}.md`;
    if (used.has(name)) name = `${slug(m.title)}-${m.id}.md`;
    used.add(name);
    const meta = [
      `  type: ${m.kind}`,
      `  id: ${m.id}`,
      `  tags: [${m.tags.map(yamlStr).join(", ")}]`,
      `  scope: ${m.scope.type}`,
      ...(m.scope.type === "project"
        ? [`  project: ${yamlStr(m.scope.project)}`, ...(m.scope.name ? [`  projectName: ${yamlStr(m.scope.name)}`] : [])]
        : []),
      `  links: [${m.links.map((l) => yamlStr(`${l.rel}:${l.to}`)).join(", ")}]`,
      `  autoload: ${m.autoload}`,
      `  share: ${m.share}`,
      `  status: ${m.status}`,
      `  by: ${m.source.by}`,
      `  createdAt: ${m.createdAt}`,
    ];
    files.push({
      name,
      content: `---\nname: ${yamlStr(m.title)}\ndescription: ${yamlStr(m.hook)}\nmetadata:\n${meta.join("\n")}\n---\n\n${m.body}\n`,
    });
  }
  return files;
}

/** 读一个值：带引号的按 JSON 读，[a, b] 读成数组，别的原样 */
function value(raw: string): string | string[] {
  const v = raw.trim();
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => {
      const s = x.trim();
      return s.startsWith('"') ? safeJson(s) : s;
    });
  }
  return v.startsWith('"') ? safeJson(v) : v;
}

function safeJson(s: string): string {
  try {
    const v = JSON.parse(s);
    return typeof v === "string" ? v : s;
  } catch {
    return s.replace(/^"|"$/g, "");
  }
}

/** frontmatter 只认两层：顶层键和 metadata 下缩进的键 */
export function parseFile(content: string): { fields: Record<string, string | string[]>; body: string } | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!m) return undefined;
  const fields: Record<string, string | string[]> = {};
  for (const line of (m[1] ?? "").split(/\r?\n/)) {
    const kv = /^(\s*)([A-Za-z_]+):\s?(.*)$/.exec(line);
    if (!kv || kv[3] === undefined) continue;
    if (kv[2] === "metadata" && !kv[3]) continue;
    fields[kv[2] ?? ""] = value(kv[3]);
  }
  return { fields, body: (m[2] ?? "").trim() };
}

/** 截到 n 个字；文件里的标题、摘要是单行的，混进来的换行和控制字符先压成空格（存的时候带着这些会被拒） */
const clip = (s: string, n: number) => [...s.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim()].slice(0, n).join("");

/**
 * 导入：每个文件新建一条主人写的记忆（新的 id）；批内的关联按旧 id 换成新的，批外的丢掉。
 * 坏的、像密钥的跳过并报出来，不整批失败。
 */
export async function importFiles(
  store: MemoryStore,
  files: unknown,
): Promise<{ imported: number; skipped: { name: string; reason: string }[] }> {
  if (!Array.isArray(files) || files.length > 2000) throw new InputError("文件不对");
  const skipped: { name: string; reason: string }[] = [];
  const idMap = new Map<string, string>();
  const pending: { memory: Memory; links: string[] }[] = [];
  for (const f of files) {
    const name = typeof f?.name === "string" ? f.name.slice(0, 200) : "?";
    const parsed = typeof f?.content === "string" && f.content.length < 64_000 ? parseFile(f.content) : undefined;
    if (!parsed) {
      skipped.push({ name, reason: "没有 frontmatter" });
      continue;
    }
    const g = (k: string) => {
      const v = parsed.fields[k];
      return typeof v === "string" ? v : undefined;
    };
    const kind: Kind = KINDS.find((k) => k === g("type")) ?? "reference";
    const title = clip(g("name") ?? name.replace(/\.md$/, ""), LIMITS.title);
    const project = g("project");
    const projectName = g("projectName");
    const o: Origin =
      g("scope") === "project" && project
        ? { audience: "owner", project, ...(projectName ? { projectName } : {}) }
        : { audience: "owner" };
    const tags = Array.isArray(parsed.fields.tags)
      ? [...new Set(parsed.fields.tags.map(normalizeTag).filter(Boolean))].slice(0, LIMITS.tags)
      : [];
    try {
      if (chars(parsed.body) > LIMITS.body) throw new InputError(`正文超过 ${LIMITS.body} 字`);
      const { memory } = await store.save(
        {
          kind,
          title,
          hook: clip(g("description") ?? "", LIMITS.hook) || undefined,
          body: parsed.body || title,
          tags,
          scope: o.project ? "project" : "general",
        },
        o,
        { by: "owner" },
      );
      const oldId = g("id");
      if (oldId) idMap.set(oldId, memory.id);
      const links = Array.isArray(parsed.fields.links) ? parsed.fields.links : [];
      pending.push({ memory, links });
    } catch (e) {
      // 只有这个文件本身不合格才算「跳过」。写盘失败（配额满了）不能吞：吞了命令就算成功，
      // 进程里的缓存比盘上多几条，页面看着导进去了，进程一退就少了。照常抛出去，runtime 会作废缓存
      if (!(e instanceof InputError))
        throw new Error(
          `导入到「${name}」时存不进去，已停下（前面 ${pending.length} 条已导入）：${e instanceof Error ? e.message : String(e)}`,
        );
      skipped.push({ name, reason: e.message });
    }
  }
  // 第二遍：正文里的 [[旧 id]] 换成新的，接上批内关联
  const remap = (body: string) =>
    body.replace(/\[\[(m-[0-9a-z]{6})\]\]/g, (all, old: string) => {
      const to = idMap.get(old);
      return to ? `[[${to}]]` : all;
    });
  for (const { memory, links } of pending) {
    const cur0 = store.memories.get(memory.id) ?? memory;
    const body = remap(cur0.body);
    const fromBody = [...body.matchAll(/\[\[(m-[0-9a-z]{6})\]\]/g)]
      .map((x) => x[1] ?? "")
      .filter((to) => to !== memory.id && store.memories.has(to))
      .map((to) => `related:${to}`);
    const mapped = [...links.map((l) => l.replace(/(m-[0-9a-z]{6})$/, (old) => idMap.get(old) ?? old)), ...fromBody]
      .filter((l, i, all) => all.indexOf(l) === i)
      .map((l) => /^(related|supersedes):(m-[0-9a-z]{6})$/.exec(l))
      .filter((x): x is RegExpExecArray => x !== null)
      .map((x) => ({ rel: x[1] as "related" | "supersedes", to: x[2] ?? "" }))
      .filter((l) => l.to !== memory.id && store.memories.has(l.to));
    if (mapped.length || body !== cur0.body)
      await store.put(
        { ...cur0, body, links: mapped.slice(0, LIMITS.links), rev: cur0.rev + 1 },
        cur0,
        { by: "owner" },
      );
  }
  return { imported: pending.length, skipped };
}
