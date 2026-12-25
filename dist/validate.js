import { KINDS, LIMITS } from "./types.js";
export class InputError extends Error {
    zh;
    constructor(message, zh){
        super(message);
        this.zh = zh;
    }
}
export const ownerText = (e)=>e instanceof InputError ? e.zh ?? e.message : e instanceof Error ? e.message : String(e);
const fail = (msg, zh)=>{
    throw new InputError(msg, zh);
};
const FIELD_ZH = {
    title: "标题",
    hook: "摘要",
    body: "正文",
    reason: "归档原因",
    tags: "标签",
    tag: "标签名"
};
const zhOf = (field)=>FIELD_ZH[field] ?? field;
export const rec = (v)=>typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
export const chars = (s)=>[
        ...s
    ].length;
const LINE_BREAKING = /[\p{Cc}\u2028\u2029]/u;
const STRAY_CONTROL = /[^\P{Cc}\n\t]/gu;
export function text(v, field, max, required = false, multiline = false) {
    if (v === undefined || v === null) {
        if (required) fail(`${field} is required.`, `${zhOf(field)}不能为空`);
        return undefined;
    }
    if (typeof v !== "string") return fail(`${field} must be a string.`, `${zhOf(field)}的格式不对`);
    const s = multiline ? v.replace(/\r\n?/g, "\n").replace(STRAY_CONTROL, "").trim() : v.trim();
    if (required && !s) fail(`${field} must not be empty.`, `${zhOf(field)}不能为空`);
    if (!multiline && LINE_BREAKING.test(s)) fail(`${field} must be a single line: no line breaks, tabs or control characters.`, `${zhOf(field)}只能写一行，不能有换行或制表符`);
    const n = chars(s);
    if (n > max) fail(`${field} is ${n} characters; the limit is ${max}. Shorten it.`, `${zhOf(field)}有 ${n} 个字，上限 ${max} 个字，请写短些`);
    return s;
}
export const MEMORY_ID = /^m-[0-9a-z]{6}$/;
export function memoryId(v, field = "id") {
    if (typeof v !== "string" || !MEMORY_ID.test(v)) return fail(`${field} must look like m-xxxxxx.`, "记忆的编号不对（应该是 m- 加 6 位小写字母或数字）");
    return v;
}
export function kindOf(v) {
    if (v === undefined) return undefined;
    const k = KINDS.find((x)=>x === v);
    return k ?? fail(`kind must be one of ${KINDS.join(", ")}.`, "种类不对");
}
export function normalizeTag(raw) {
    return raw.trim().replace(/^#+/, "").toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
}
export function tagsOf(v) {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) return fail("tags must be an array of strings.", "标签的格式不对");
    const out = [];
    for (const t of v){
        if (typeof t !== "string") fail("tags must be an array of strings.", "标签的格式不对");
        const tag = normalizeTag(t);
        if (!tag) continue;
        if (chars(tag) > LIMITS.tag) fail(`tag "${tag}" is longer than ${LIMITS.tag} characters.`, `标签「${tag}」超过 ${LIMITS.tag} 个字`);
        if (!out.includes(tag)) out.push(tag);
    }
    if (out.length > LIMITS.tags) fail(`${out.length} tags; the limit is ${LIMITS.tags}.`, `标签有 ${out.length} 个，最多 ${LIMITS.tags} 个`);
    return out;
}
export function linksOf(v) {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) return fail("links must be an array.", "关联的格式不对");
    const out = [];
    for (const l of v){
        const r = rec(l);
        const to = memoryId(r?.to, "links[].to");
        const rel = r?.rel ?? "related";
        if (rel !== "related" && rel !== "supersedes") fail('links[].rel must be "related" or "supersedes".', "关联的类型不对");
        if (!out.some((x)=>x.to === to && x.rel === rel)) out.push({
            to,
            rel: rel
        });
    }
    return out;
}
export function bodyLinks(body) {
    return [
        ...body.matchAll(/\[\[(m-[0-9a-z]{6})\]\]/g)
    ].map((m)=>m[1] ?? "");
}
export function tooManyLinks(n) {
    return fail(`${n} links; the limit is ${LIMITS.links}.`, `关联有 ${n} 条，最多 ${LIMITS.links} 条`);
}
export function mergeLinks(links, body, self) {
    const out = links.filter((l)=>l.to !== self);
    for (const to of bodyLinks(body))if (to !== self && !out.some((l)=>l.to === to)) out.push({
        to,
        rel: "related"
    });
    if (out.length > LIMITS.links) tooManyLinks(out.length);
    return out;
}
const SECRET_PATTERNS = [
    /\bsk-[A-Za-z0-9_-]{16,}/,
    /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/,
    /\bgh[pousr]_[A-Za-z0-9]{20,}/,
    /\bgithub_pat_[A-Za-z0-9_]{20,}/,
    /\bglpat-[A-Za-z0-9_-]{20,}/,
    /\bnpm_[A-Za-z0-9]{30,}/,
    /\bhf_[A-Za-z0-9]{30,}/,
    /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
    /\bxapp-[A-Za-z0-9-]{10,}/,
    /\bAIza[0-9A-Za-z_-]{30,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/,
    /[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{4,}@/i,
    /(?:(?<![A-Za-z])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|token)|密码|口令|密钥|令牌)["']?\s*[:=：＝]\s*\S{6,}/i,
    /(?:密码|口令|密钥|令牌)\s*[是为]\s*[!-~]{6,}/,
    /(?<![A-Za-z])(?:password|passwd|pwd)\s+(?:is\s+)?(?=\S*\d)\S{6,}/i,
    /(?:(?<![A-Za-z])(?:key|token|secret)(?![A-Za-z])|密钥|令牌)[^\n]{0,20}\b(?:[0-9a-f]{32,}|[A-Za-z0-9+/]{40,}={0,2})\b/i,
    /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/
];
export function looksSecret(s) {
    return SECRET_PATTERNS.some((r)=>r.test(s));
}
export function rawStrings(v) {
    return Array.isArray(v) ? v.filter((x)=>typeof x === "string") : [];
}
export function rejectSecrets(fields) {
    for (const [field, value] of Object.entries(fields)){
        const parts = value === undefined ? [] : typeof value === "string" ? [
            value
        ] : value;
        if (parts.some((p)=>p && looksSecret(p))) fail(`The ${field} looks like it contains a secret (key, token or password). Memories must not hold secrets; ask the owner to keep it in a password manager.`, `${zhOf(field)}里有一段像密钥、令牌或密码的内容。记忆里不能存这些，请放进密码管理器，这里只写它放在哪`);
    }
}
