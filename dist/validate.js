import { KINDS, LIMITS } from "./types.js";
export class InputError extends Error {
}
const fail = (msg)=>{
    throw new InputError(msg);
};
export const rec = (v)=>typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
export const chars = (s)=>[
        ...s
    ].length;
const LINE_BREAKING = /[\p{Cc}\u2028\u2029]/u;
const STRAY_CONTROL = /[^\P{Cc}\n\t]/gu;
export function text(v, field, max, required = false, multiline = false) {
    if (v === undefined || v === null) {
        if (required) fail(`${field} is required.`);
        return undefined;
    }
    if (typeof v !== "string") return fail(`${field} must be a string.`);
    const s = multiline ? v.replace(/\r\n?/g, "\n").replace(STRAY_CONTROL, "").trim() : v.trim();
    if (required && !s) fail(`${field} must not be empty.`);
    if (!multiline && LINE_BREAKING.test(s)) fail(`${field} must be a single line: no line breaks, tabs or control characters.`);
    const n = chars(s);
    if (n > max) fail(`${field} is ${n} characters; the limit is ${max}. Shorten it.`);
    return s;
}
export const MEMORY_ID = /^m-[0-9a-z]{6}$/;
export function memoryId(v, field = "id") {
    if (typeof v !== "string" || !MEMORY_ID.test(v)) return fail(`${field} must look like m-xxxxxx.`);
    return v;
}
export function kindOf(v) {
    if (v === undefined) return undefined;
    const k = KINDS.find((x)=>x === v);
    return k ?? fail(`kind must be one of ${KINDS.join(", ")}.`);
}
export function normalizeTag(raw) {
    return raw.trim().replace(/^#+/, "").toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
}
export function tagsOf(v) {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) return fail("tags must be an array of strings.");
    const out = [];
    for (const t of v){
        if (typeof t !== "string") fail("tags must be an array of strings.");
        const tag = normalizeTag(t);
        if (!tag) continue;
        if (chars(tag) > LIMITS.tag) fail(`tag "${tag}" is longer than ${LIMITS.tag} characters.`);
        if (!out.includes(tag)) out.push(tag);
    }
    if (out.length > LIMITS.tags) fail(`${out.length} tags; the limit is ${LIMITS.tags}.`);
    return out;
}
export function linksOf(v) {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) return fail("links must be an array.");
    const out = [];
    for (const l of v){
        const r = rec(l);
        const to = memoryId(r?.to, "links[].to");
        const rel = r?.rel ?? "related";
        if (rel !== "related" && rel !== "supersedes") fail('links[].rel must be "related" or "supersedes".');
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
export function mergeLinks(links, body, self) {
    const out = links.filter((l)=>l.to !== self);
    for (const to of bodyLinks(body))if (to !== self && !out.some((l)=>l.to === to)) out.push({
        to,
        rel: "related"
    });
    if (out.length > LIMITS.links) fail(`${out.length} links; the limit is ${LIMITS.links}.`);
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
export function rejectSecrets(...fields) {
    if (fields.some((f)=>f && looksSecret(f))) fail("This looks like it contains a secret (key, token or password). Memories must not hold secrets; ask the owner to keep it in a password manager.");
}
