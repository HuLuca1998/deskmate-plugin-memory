import { KINDS, type Kind, LIMITS, type Link } from "./types.ts";

/**
 * 跨进程来的参数当 unknown 逐项查（Deskmate 硬规矩 4）。超限直接回错误、说明哪一项超了多少，不截断（adr-027 §3.1）。
 * 错误信息写给 agent 看，用英文；主人看到的是卡片上的回执，不读这些。
 */

export class InputError extends Error {}

const fail = (msg: string): never => {
  throw new InputError(msg);
};

export const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** 字符数（按码点，一个汉字算 1） */
export const chars = (s: string): number => [...s].length;

export function text(
  v: unknown,
  field: string,
  max: number,
  required = false,
): string | undefined {
  if (v === undefined || v === null) {
    if (required) fail(`${field} is required.`);
    return undefined;
  }
  if (typeof v !== "string") return fail(`${field} must be a string.`);
  const s = v.trim();
  if (required && !s) fail(`${field} must not be empty.`);
  const n = chars(s);
  if (n > max)
    fail(`${field} is ${n} characters; the limit is ${max}. Shorten it.`);
  return s;
}

export const MEMORY_ID = /^m-[0-9a-z]{6}$/;

export function memoryId(v: unknown, field = "id"): string {
  if (typeof v !== "string" || !MEMORY_ID.test(v))
    return fail(`${field} must look like m-xxxxxx.`);
  return v;
}

export function kindOf(v: unknown): Kind | undefined {
  if (v === undefined) return undefined;
  const k = KINDS.find((x) => x === v);
  return k ?? fail(`kind must be one of ${KINDS.join(", ")}.`);
}

/** 标签：小写、去 #、去首尾空白，只留字母、数字、汉字、- 和 _ */
export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

export function tagsOf(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) return fail("tags must be an array of strings.");
  const out: string[] = [];
  for (const t of v) {
    if (typeof t !== "string") fail("tags must be an array of strings.");
    const tag = normalizeTag(t as string);
    if (!tag) continue;
    if (chars(tag) > LIMITS.tag)
      fail(`tag "${tag}" is longer than ${LIMITS.tag} characters.`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > LIMITS.tags)
    fail(`${out.length} tags; the limit is ${LIMITS.tags}.`);
  return out;
}

export function linksOf(v: unknown): Link[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) return fail("links must be an array.");
  const out: Link[] = [];
  for (const l of v) {
    const r = rec(l);
    const to = memoryId(r?.to, "links[].to");
    const rel = r?.rel ?? "related";
    if (rel !== "related" && rel !== "supersedes")
      fail('links[].rel must be "related" or "supersedes".');
    if (!out.some((x) => x.to === to && x.rel === rel))
      out.push({ to, rel: rel as Link["rel"] });
  }
  return out;
}

/** 正文里写的 [[m-xxxxxx]] 也算 related */
export function bodyLinks(body: string): string[] {
  return [...body.matchAll(/\[\[(m-[0-9a-z]{6})\]\]/g)].map((m) => m[1] ?? "");
}

/** 合并显式关联和正文里的引用，去重、去掉指向自己的，查总数 */
export function mergeLinks(
  links: Link[],
  body: string,
  self?: string,
): Link[] {
  const out = links.filter((l) => l.to !== self);
  for (const to of bodyLinks(body))
    if (to !== self && !out.some((l) => l.to === to))
      out.push({ to, rel: "related" });
  if (out.length > LIMITS.links)
    fail(`${out.length} links; the limit is ${LIMITS.links}.`);
  return out;
}

/**
 * 像密钥的直接拒（adr-027 §6.3）：宁可误拒。
 * 已知前缀、私钥头、key/token/password 后面跟着值、长串十六进制或 base64 挨着这些字样。
 */
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // 英文关键词前面不能紧贴字母（mypassword 不算，my_password、db.password 算）；汉字不是 \w，中文关键词不能用 \b 圈
  /(?:(?<![A-Za-z])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|token)|密码|口令|密钥|令牌)\s*[:=：]\s*\S{6,}/i,
  /(?:(?<![A-Za-z])(?:key|token|secret)(?![A-Za-z])|密钥|令牌)[^\n]{0,20}\b(?:[0-9a-f]{32,}|[A-Za-z0-9+/]{40,}={0,2})\b/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/,
];

export function looksSecret(s: string): boolean {
  return SECRET_PATTERNS.some((r) => r.test(s));
}

export function rejectSecrets(...fields: (string | undefined)[]): void {
  if (fields.some((f) => f && looksSecret(f)))
    fail(
      "This looks like it contains a secret (key, token or password). Memories must not hold secrets; ask the owner to keep it in a password manager.",
    );
}
