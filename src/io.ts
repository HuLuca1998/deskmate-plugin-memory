import type { MemoryStore } from "./store.ts";
import { KINDS, type Kind, LIMITS, type Memory, type Origin } from "./types.ts";
import { InputError, normalizeTag, ownerText, text } from "./validate.ts";

/**
 * 导入导出（adr-027 §7）：一条一个 Markdown 文件，前面是 frontmatter，跟 Claude Code 自动记忆的写法兼容：
 * name、description、metadata.type 三样它也认；别的放在 metadata 里。只手动导入（用户定的）。
 */

/** 文件名：按字符截（扩展区的汉字不切成半个） */
const slug = (s: string) =>
  [...s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")].slice(0, 48).join("") || "memory";

const yamlStr = (s: string) => JSON.stringify(s);

export function exportFiles(store: MemoryStore): ExportFile[] {
  const used = new Set<string>();
  const files: ExportFile[] = [];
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

export interface ExportFile {
  name: string;
  content: string;
}

/**
 * 合集：把导出的文件连成一个 Markdown 文件，主人下载一次就是全部。以前是一条记忆触发一次浏览器下载，
 * 300 条就是 300 次（浏览器连着下多个文件会拦），中途关页面只下了一半也不知道。
 * 头一行写明分隔用的标记，每个文件前面一行 `<!-- 标记 file=文件名 -->`；标记挑一个哪个文件里都没出现过的，
 * 正文里写什么都不会被当成分隔行。导入时认这个格式（unbundle），拆回一条一个文件。
 */
const BUNDLE_HEAD = /^<!-- deskmate-memories v1 boundary=([A-Za-z0-9-]{1,64}) /;

export function bundleFiles(files: ExportFile[], date: string): ExportFile & { count: number } {
  let n = 0;
  let boundary = "deskmate-memory-0";
  while (files.some((f) => f.content.includes(boundary) || f.name.includes(boundary))) boundary = `deskmate-memory-${++n}`;
  const parts = [
    `<!-- deskmate-memories v1 boundary=${boundary} count=${files.length} -->`,
    "<!-- Deskmate「记忆」导出的合集：一条记忆一段，段前是一行分隔。在「记忆」页点导入、选这个文件就能导回去。 -->",
  ];
  for (const f of files) {
    // 文件名只是给人看的，分隔行是单行：名字里的换行去掉
    parts.push("", `<!-- ${boundary} file=${f.name.replace(/[\r\n]+/g, " ")} -->`, f.content.replace(/\n+$/, ""));
  }
  return { name: `deskmate-memories-${date}.md`, content: `${parts.join("\n")}\n`, count: files.length };
}

/** 是合集就拆回一个个文件；不是（普通的一条一个文件）回 undefined */
export function unbundle(content: string): ExportFile[] | undefined {
  const doc = content.replace(/^\uFEFF/, "").trimStart();
  const head = BUNDLE_HEAD.exec(doc.slice(0, 200));
  if (!head) return undefined;
  const open = `<!-- ${head[1]} file=`;
  const out: ExportFile[] = [];
  let cur: { name: string; lines: string[] } | undefined;
  const flush = () => {
    if (cur) out.push({ name: cur.name, content: `${cur.lines.join("\n").trim()}\n` });
  };
  for (const raw of doc.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith(open) && line.endsWith(" -->")) {
      flush();
      cur = { name: line.slice(open.length, -4).trim().slice(0, 200) || "?", lines: [] };
    } else cur?.lines.push(raw);
  }
  flush();
  return out;
}

/** 一个文件最多多少字；frontmatter 里一行最多多少字（再长的那一行不读） */
const MAX_FILE_CHARS = 64_000;
const MAX_LINE_CHARS = 4000;
const MAX_FILES = 2000;

/** 拆 [a, "b, c", d]：引号里的逗号不算。一遍扫完——以前用的正则对每个逗号都往后看到行尾，一行 6 万个逗号要 2 秒 */
function splitList(inner: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let escaped = false;
  for (const ch of inner) {
    if (quoted) {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      if (ch === '"') quoted = true;
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/** 读一个值：带引号的按 JSON 读，[a, b] 读成数组，别的原样 */
function value(raw: string): string | string[] {
  const v = raw.trim();
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitList(inner).map((x) => {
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

export interface ParsedFile {
  fields: Record<string, string | string[]>;
  /** 每个键冒号后面的原文：标题写成 `name: [WIP] x [y]` 这种没加引号的，会被读成数组，这时用原文 */
  raw: Record<string, string>;
  body: string;
}

/** frontmatter 只认两层：顶层键和 metadata 下缩进的键。开头的 BOM（Windows 记事本存的 UTF-8 默认带）和空行不算 */
export function parseFile(content: string): ParsedFile | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content.replace(/^\uFEFF/, "").trimStart());
  if (!m) return undefined;
  const fields: Record<string, string | string[]> = {};
  const raw: Record<string, string> = {};
  for (const line of (m[1] ?? "").split(/\r?\n/)) {
    if (line.length > MAX_LINE_CHARS) continue;
    const kv = /^(\s*)([A-Za-z_]+):\s?(.*)$/.exec(line);
    if (!kv || kv[3] === undefined) continue;
    if (kv[2] === "metadata" && !kv[3]) continue;
    fields[kv[2] ?? ""] = value(kv[3]);
    raw[kv[2] ?? ""] = kv[3].trim();
  }
  return { fields, raw, body: (m[2] ?? "").trim() };
}

/** 截到 n 个字；文件里的标题、摘要是单行的，混进来的换行和控制字符先压成空格（存的时候带着这些会被拒） */
const clip = (s: string, n: number) => [...s.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim()].slice(0, n).join("");

/** 两条记忆算不算「同一条」：同一个范围、标题和正文一样。正文里的 [[id]] 导进来会换成新 id，比的时候不看是哪个 id */
const sameKey = (scope: string, title: string, body: string) =>
  `${scope}\n${title}\n${body.replace(/\[\[m-[0-9a-z]{6}\]\]/g, "[[m]]")}`;
const keyOf = (m: Memory) => sameKey(m.scope.type === "project" ? `p:${m.scope.project}` : "g", m.title, m.body);

export interface ImportResult {
  imported: number;
  skipped: { name: string; reason: string }[];
  /** 导进来和文件里写的不一样、要主人知道的几句话 */
  notes?: string[];
}

/**
 * 导入：每个文件新建一条主人写的记忆（新的 id）；批内的关联按旧 id 换成新的，批外的丢掉。
 * 坏的、像密钥的、库里已经有的跳过并报出来，不整批失败。
 * 文件里写的状态照认（已归档的导进来还是归档的，不会全部复活）；「仅自己」照认；
 * 「开场带入」「非项目记忆可对外」不认——这两样要主人自己重新点，别人给的文件不能替主人打开。
 */
export async function importFiles(store: MemoryStore, input: unknown): Promise<ImportResult> {
  if (!Array.isArray(input) || input.length > MAX_FILES) throw new InputError("文件不对");
  // 合集先拆开：里面每一段当一个文件，名字前面带上合集的名字
  const files: unknown[] = [];
  for (const f of input) {
    const inner = typeof f?.content === "string" ? unbundle(f.content) : undefined;
    if (!inner) files.push(f);
    else for (const x of inner) files.push({ name: x.name, content: x.content });
    if (files.length > MAX_FILES) throw new InputError(`文件太多了，一次最多导入 ${MAX_FILES} 条`);
  }
  const skipped: { name: string; reason: string }[] = [];
  const idMap = new Map<string, string>();
  const pending: { memory: Memory; links: string[] }[] = [];
  const have = new Map<string, string>();
  for (const m of store.memories.values()) have.set(keyOf(m), m.id);
  let autoloadOff = 0;
  let shareOff = 0;
  const now = Date.parse(store.nowIso());
  for (const item of files) {
    const f = item as { name?: unknown; content?: unknown } | null;
    const name = typeof f?.name === "string" ? f.name.slice(0, 200) : "?";
    if (typeof f?.content !== "string") {
      skipped.push({ name, reason: "文件内容读不出来" });
      continue;
    }
    if (f.content.length >= MAX_FILE_CHARS) {
      skipped.push({ name, reason: `文件太大（超过 ${MAX_FILE_CHARS} 字）` });
      continue;
    }
    const parsed = parseFile(f.content);
    if (!parsed) {
      skipped.push({ name, reason: "没有 frontmatter（开头要有用 --- 包起来的那一段）" });
      continue;
    }
    const g = (k: string) => {
      const v = parsed.fields[k];
      return typeof v === "string" ? v : undefined;
    };
    const kind: Kind = KINDS.find((k) => k === g("type")) ?? "reference";
    const title = clip(g("name") ?? parsed.raw.name ?? name.replace(/\.(md|markdown)$/i, ""), LIMITS.title);
    // 项目号、项目名和页面那条路（owner.ts 的 scopeOf）截到一样长
    const project = g("project")?.slice(0, 200);
    const projectName = g("projectName")?.slice(0, 200);
    // 写的是项目记忆却读不出项目号（没写、那一行太长）：不能当成非项目的收——那样每个项目的对话都读得到了
    if (g("scope") === "project" && !project) {
      skipped.push({ name, reason: "写的是项目记忆，但没有读到项目号" });
      continue;
    }
    const o: Origin =
      g("scope") === "project" && project
        ? { audience: "owner", project, ...(projectName ? { projectName } : {}) }
        : { audience: "owner" };
    const tags = Array.isArray(parsed.fields.tags)
      ? [...new Set(parsed.fields.tags.map(normalizeTag).filter(Boolean))].slice(0, LIMITS.tags)
      : [];
    const oldId = g("id");
    try {
      // 先按存的时候同样的办法理一遍正文（换行、控制字符、长度），再拿它去比库里有没有
      const body = text(parsed.body || title, "body", LIMITS.body, false, true) ?? "";
      const dup = have.get(sameKey(o.project ? `p:${o.project}` : "g", title, body));
      if (dup) {
        // 同一批文件导两次、导出再导回原来的库：不再多出一份。别的文件指向它的关联接到已有的那条上
        if (oldId) idMap.set(oldId, dup);
        skipped.push({ name, reason: `已经有了（和 ${dup} 一样）` });
        continue;
      }
      const { memory } = await store.save(
        {
          kind,
          title,
          hook: clip(g("description") ?? parsed.raw.description ?? "", LIMITS.hook) || undefined,
          body,
          tags,
          scope: o.project ? "project" : "general",
        },
        o,
        { by: "owner" },
      );
      // 文件里写的状态、可对外、创建时间：只往「更收着」的方向认
      const fix: Partial<Memory> = {};
      if (g("status") === "archived") {
        fix.status = "archived";
        fix.archivedReason = "archived on import";
      }
      if (g("share") === "private" && memory.share === "peer") fix.share = "private";
      if (g("share") === "peer" && memory.share === "private") shareOff++;
      if (g("autoload") === "true") autoloadOff++;
      const created = Date.parse(g("createdAt") ?? "");
      if (Number.isFinite(created) && created <= now) fix.createdAt = new Date(created).toISOString();
      const saved: Memory = Object.keys(fix).length ? { ...memory, ...fix } : memory;
      // 新建和补这几项算同一次写入，不另占一版历史
      if (saved !== memory) await store.put(saved, null, { by: "owner" });
      have.set(keyOf(saved), saved.id);
      if (oldId) idMap.set(oldId, saved.id);
      const links = Array.isArray(parsed.fields.links) ? parsed.fields.links : [];
      pending.push({ memory: saved, links });
    } catch (e) {
      // 只有这个文件本身不合格才算「跳过」。写盘失败（配额满了）不能吞：吞了命令就算成功，
      // 进程里的缓存比盘上多几条，页面看着导进去了，进程一退就少了。照常抛出去，runtime 会作废缓存
      if (!(e instanceof InputError))
        throw new Error(
          `导入到「${name}」时存不进去，已停下（前面 ${pending.length} 条已导入）：${ownerText(e)}`,
        );
      skipped.push({ name, reason: ownerText(e) });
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
  const notes: string[] = [];
  if (autoloadOff) notes.push(`${autoloadOff} 条原来设了开场带入，导入后没开，要用的话请重新打开`);
  if (shareOff) notes.push(`${shareOff} 条非项目记忆原来可对外，导入后是仅自己可用`);
  return { imported: pending.length, skipped, ...(notes.length ? { notes } : {}) };
}
