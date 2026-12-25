import { KINDS, LIMITS } from "./types.js";
import { InputError, normalizeTag, ownerText, text } from "./validate.js";
const slug = (s)=>[
        ...s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")
    ].slice(0, 48).join("") || "memory";
const yamlStr = (s)=>JSON.stringify(s);
export function exportFiles(store) {
    const used = new Set();
    const files = [];
    for (const m of store.memories.values()){
        let name = `${slug(m.title)}.md`;
        if (used.has(name)) name = `${slug(m.title)}-${m.id}.md`;
        used.add(name);
        const meta = [
            `  type: ${m.kind}`,
            `  id: ${m.id}`,
            `  tags: [${m.tags.map(yamlStr).join(", ")}]`,
            `  scope: ${m.scope.type}`,
            ...m.scope.type === "project" ? [
                `  project: ${yamlStr(m.scope.project)}`,
                ...m.scope.name ? [
                    `  projectName: ${yamlStr(m.scope.name)}`
                ] : []
            ] : [],
            `  links: [${m.links.map((l)=>yamlStr(`${l.rel}:${l.to}`)).join(", ")}]`,
            `  autoload: ${m.autoload}`,
            `  share: ${m.share}`,
            `  status: ${m.status}`,
            `  by: ${m.source.by}`,
            `  createdAt: ${m.createdAt}`
        ];
        files.push({
            name,
            content: `---\nname: ${yamlStr(m.title)}\ndescription: ${yamlStr(m.hook)}\nmetadata:\n${meta.join("\n")}\n---\n\n${m.body}\n`
        });
    }
    return files;
}
const BUNDLE_HEAD = /^<!-- deskmate-memories v1 boundary=([A-Za-z0-9-]{1,64}) /;
export function bundleFiles(files, date) {
    let n = 0;
    let boundary = "deskmate-memory-0";
    while(files.some((f)=>f.content.includes(boundary) || f.name.includes(boundary)))boundary = `deskmate-memory-${++n}`;
    const parts = [
        `<!-- deskmate-memories v1 boundary=${boundary} count=${files.length} -->`,
        "<!-- Deskmate「记忆」导出的合集：一条记忆一段，段前是一行分隔。在「记忆」页点导入、选这个文件就能导回去。 -->"
    ];
    for (const f of files){
        parts.push("", `<!-- ${boundary} file=${f.name.replace(/[\r\n]+/g, " ")} -->`, f.content.replace(/\n+$/, ""));
    }
    return {
        name: `deskmate-memories-${date}.md`,
        content: `${parts.join("\n")}\n`,
        count: files.length
    };
}
export function unbundle(content) {
    const doc = content.replace(/^\uFEFF/, "").trimStart();
    const head = BUNDLE_HEAD.exec(doc.slice(0, 200));
    if (!head) return undefined;
    const open = `<!-- ${head[1]} file=`;
    const out = [];
    let cur;
    const flush = ()=>{
        if (cur) out.push({
            name: cur.name,
            content: `${cur.lines.join("\n").trim()}\n`
        });
    };
    for (const raw of doc.split("\n")){
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (line.startsWith(open) && line.endsWith(" -->")) {
            flush();
            cur = {
                name: line.slice(open.length, -4).trim().slice(0, 200) || "?",
                lines: []
            };
        } else cur?.lines.push(raw);
    }
    flush();
    return out;
}
const MAX_FILE_CHARS = 64_000;
const MAX_LINE_CHARS = 4000;
const MAX_FILES = 2000;
function splitList(inner) {
    const out = [];
    let cur = "";
    let quoted = false;
    let escaped = false;
    for (const ch of inner){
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
function value(raw) {
    const v = raw.trim();
    if (v.startsWith("[") && v.endsWith("]")) {
        const inner = v.slice(1, -1).trim();
        if (!inner) return [];
        return splitList(inner).map((x)=>{
            const s = x.trim();
            return s.startsWith('"') ? safeJson(s) : s;
        });
    }
    return v.startsWith('"') ? safeJson(v) : v;
}
function safeJson(s) {
    try {
        const v = JSON.parse(s);
        return typeof v === "string" ? v : s;
    } catch  {
        return s.replace(/^"|"$/g, "");
    }
}
export function parseFile(content) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content.replace(/^\uFEFF/, "").trimStart());
    if (!m) return undefined;
    const fields = {};
    const raw = {};
    for (const line of (m[1] ?? "").split(/\r?\n/)){
        if (line.length > MAX_LINE_CHARS) continue;
        const kv = /^(\s*)([A-Za-z_]+):\s?(.*)$/.exec(line);
        if (!kv || kv[3] === undefined) continue;
        if (kv[2] === "metadata" && !kv[3]) continue;
        fields[kv[2] ?? ""] = value(kv[3]);
        raw[kv[2] ?? ""] = kv[3].trim();
    }
    return {
        fields,
        raw,
        body: (m[2] ?? "").trim()
    };
}
const clip = (s, n)=>[
        ...s.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim()
    ].slice(0, n).join("");
const sameKey = (scope, title, body)=>`${scope}\n${title}\n${body.replace(/\[\[m-[0-9a-z]{6}\]\]/g, "[[m]]")}`;
const keyOf = (m)=>sameKey(m.scope.type === "project" ? `p:${m.scope.project}` : "g", m.title, m.body);
export async function importFiles(store, input) {
    if (!Array.isArray(input) || input.length > MAX_FILES) throw new InputError("文件不对");
    const files = [];
    for (const f of input){
        const inner = typeof f?.content === "string" ? unbundle(f.content) : undefined;
        if (!inner) files.push(f);
        else for (const x of inner)files.push({
            name: x.name,
            content: x.content
        });
        if (files.length > MAX_FILES) throw new InputError(`文件太多了，一次最多导入 ${MAX_FILES} 条`);
    }
    const skipped = [];
    const idMap = new Map();
    const pending = [];
    const have = new Map();
    for (const m of store.memories.values())have.set(keyOf(m), m.id);
    let autoloadOff = 0;
    let shareOff = 0;
    const now = Date.parse(store.nowIso());
    for (const item of files){
        const f = item;
        const name = typeof f?.name === "string" ? f.name.slice(0, 200) : "?";
        if (typeof f?.content !== "string") {
            skipped.push({
                name,
                reason: "文件内容读不出来"
            });
            continue;
        }
        if (f.content.length >= MAX_FILE_CHARS) {
            skipped.push({
                name,
                reason: `文件太大（超过 ${MAX_FILE_CHARS} 字）`
            });
            continue;
        }
        const parsed = parseFile(f.content);
        if (!parsed) {
            skipped.push({
                name,
                reason: "没有 frontmatter（开头要有用 --- 包起来的那一段）"
            });
            continue;
        }
        const g = (k)=>{
            const v = parsed.fields[k];
            return typeof v === "string" ? v : undefined;
        };
        const kind = KINDS.find((k)=>k === g("type")) ?? "reference";
        const title = clip(g("name") ?? parsed.raw.name ?? name.replace(/\.(md|markdown)$/i, ""), LIMITS.title);
        const project = g("project")?.slice(0, 200);
        const projectName = g("projectName")?.slice(0, 200);
        if (g("scope") === "project" && !project) {
            skipped.push({
                name,
                reason: "写的是项目记忆，但没有读到项目号"
            });
            continue;
        }
        const o = g("scope") === "project" && project ? {
            audience: "owner",
            project,
            ...projectName ? {
                projectName
            } : {}
        } : {
            audience: "owner"
        };
        const tags = Array.isArray(parsed.fields.tags) ? [
            ...new Set(parsed.fields.tags.map(normalizeTag).filter(Boolean))
        ].slice(0, LIMITS.tags) : [];
        const oldId = g("id");
        try {
            const body = text(parsed.body || title, "body", LIMITS.body, false, true) ?? "";
            const dup = have.get(sameKey(o.project ? `p:${o.project}` : "g", title, body));
            if (dup) {
                if (oldId) idMap.set(oldId, dup);
                skipped.push({
                    name,
                    reason: `已经有了（和 ${dup} 一样）`
                });
                continue;
            }
            const { memory } = await store.save({
                kind,
                title,
                hook: clip(g("description") ?? parsed.raw.description ?? "", LIMITS.hook) || undefined,
                body,
                tags,
                scope: o.project ? "project" : "general"
            }, o, {
                by: "owner"
            });
            const fix = {};
            if (g("status") === "archived") {
                fix.status = "archived";
                fix.archivedReason = "archived on import";
            }
            if (g("share") === "private" && memory.share === "peer") fix.share = "private";
            if (g("share") === "peer" && memory.share === "private") shareOff++;
            if (g("autoload") === "true") autoloadOff++;
            const created = Date.parse(g("createdAt") ?? "");
            if (Number.isFinite(created) && created <= now) fix.createdAt = new Date(created).toISOString();
            const saved = Object.keys(fix).length ? {
                ...memory,
                ...fix
            } : memory;
            if (saved !== memory) await store.put(saved, null, {
                by: "owner"
            });
            have.set(keyOf(saved), saved.id);
            if (oldId) idMap.set(oldId, saved.id);
            const links = Array.isArray(parsed.fields.links) ? parsed.fields.links : [];
            pending.push({
                memory: saved,
                links
            });
        } catch (e) {
            if (!(e instanceof InputError)) throw new Error(`导入到「${name}」时存不进去，已停下（前面 ${pending.length} 条已导入）：${ownerText(e)}`);
            skipped.push({
                name,
                reason: ownerText(e)
            });
        }
    }
    const remap = (body)=>body.replace(/\[\[(m-[0-9a-z]{6})\]\]/g, (all, old)=>{
            const to = idMap.get(old);
            return to ? `[[${to}]]` : all;
        });
    for (const { memory, links } of pending){
        const cur0 = store.memories.get(memory.id) ?? memory;
        const body = remap(cur0.body);
        const fromBody = [
            ...body.matchAll(/\[\[(m-[0-9a-z]{6})\]\]/g)
        ].map((x)=>x[1] ?? "").filter((to)=>to !== memory.id && store.memories.has(to)).map((to)=>`related:${to}`);
        const mapped = [
            ...links.map((l)=>l.replace(/(m-[0-9a-z]{6})$/, (old)=>idMap.get(old) ?? old)),
            ...fromBody
        ].filter((l, i, all)=>all.indexOf(l) === i).map((l)=>/^(related|supersedes):(m-[0-9a-z]{6})$/.exec(l)).filter((x)=>x !== null).map((x)=>({
                rel: x[1],
                to: x[2] ?? ""
            })).filter((l)=>l.to !== memory.id && store.memories.has(l.to));
        if (mapped.length || body !== cur0.body) await store.put({
            ...cur0,
            body,
            links: mapped.slice(0, LIMITS.links),
            rev: cur0.rev + 1
        }, cur0, {
            by: "owner"
        });
    }
    const notes = [];
    if (autoloadOff) notes.push(`${autoloadOff} 条原来设了开场带入，导入后没开，要用的话请重新打开`);
    if (shareOff) notes.push(`${shareOff} 条非项目记忆原来可对外，导入后是仅自己可用`);
    return {
        imported: pending.length,
        skipped,
        ...notes.length ? {
            notes
        } : {}
    };
}
