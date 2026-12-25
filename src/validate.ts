import { KINDS, type Kind, LIMITS, type Link } from "./types.ts";

/**
 * 跨进程来的参数当 unknown 逐项查（Deskmate 硬规矩 4）。超限直接回错误、说明哪一项超了多少，不截断（adr-027 §3.1）。
 * 同一批检查两边都用：agent 调工具时看英文的 message；主人在「记忆」页上保存、导入时看中文的 zh（ownerText 取）。
 */

export class InputError extends Error {
  /** 给主人看的说法；没有就是 message 本身已经是给主人看的 */
  readonly zh: string | undefined;
  constructor(message: string, zh?: string) {
    super(message);
    this.zh = zh;
  }
}

/** 出错时给主人看哪句话：输入不合格的用中文说法，别的错（写盘失败）原话 */
export const ownerText = (e: unknown): string =>
  e instanceof InputError ? (e.zh ?? e.message) : e instanceof Error ? e.message : String(e);

const fail = (msg: string, zh: string): never => {
  throw new InputError(msg, zh);
};

/** 字段在页面上叫什么 */
const FIELD_ZH: Record<string, string> = {
  title: "标题",
  hook: "摘要",
  body: "正文",
  reason: "归档原因",
  tags: "标签",
  tag: "标签名",
};
const zhOf = (field: string) => FIELD_ZH[field] ?? field;

export const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** 字符数（按码点，一个汉字算 1） */
export const chars = (s: string): number => [...s].length;

/** 单行的字段里不该有的：换行、制表、别的控制字符，外加两个 Unicode 的分行符 */
const LINE_BREAKING = /[\p{Cc}\u2028\u2029]/u;
/** 正文里除了换行和制表以外的控制字符（NUL 这类）：不是内容，去掉 */
const STRAY_CONTROL = /[^\P{Cc}\n\t]/gu;

/**
 * 一段文字：去首尾空白、查长度。单行的字段（标题、摘要、归档原因）里有换行或控制字符就拒——
 * 带入块的抬头是 `### 标题 (id, kind)`，标题里能换行就能伪造出另一条记忆的抬头；
 * 页面的单行输入框还会把换行吃掉，主人没动标题，一保存标题却变了。
 * multiline（正文）：换行统一成 \n，别的控制字符去掉。
 */
export function text(
  v: unknown,
  field: string,
  max: number,
  required = false,
  multiline = false,
): string | undefined {
  if (v === undefined || v === null) {
    if (required) fail(`${field} is required.`, `${zhOf(field)}不能为空`);
    return undefined;
  }
  if (typeof v !== "string") return fail(`${field} must be a string.`, `${zhOf(field)}的格式不对`);
  const s = multiline ? v.replace(/\r\n?/g, "\n").replace(STRAY_CONTROL, "").trim() : v.trim();
  if (required && !s) fail(`${field} must not be empty.`, `${zhOf(field)}不能为空`);
  if (!multiline && LINE_BREAKING.test(s))
    fail(
      `${field} must be a single line: no line breaks, tabs or control characters.`,
      `${zhOf(field)}只能写一行，不能有换行或制表符`,
    );
  const n = chars(s);
  if (n > max)
    fail(
      `${field} is ${n} characters; the limit is ${max}. Shorten it.`,
      `${zhOf(field)}有 ${n} 个字，上限 ${max} 个字，请写短些`,
    );
  return s;
}

export const MEMORY_ID = /^m-[0-9a-z]{6}$/;

export function memoryId(v: unknown, field = "id"): string {
  if (typeof v !== "string" || !MEMORY_ID.test(v))
    return fail(`${field} must look like m-xxxxxx.`, "记忆的编号不对（应该是 m- 加 6 位小写字母或数字）");
  return v;
}

export function kindOf(v: unknown): Kind | undefined {
  if (v === undefined) return undefined;
  const k = KINDS.find((x) => x === v);
  return k ?? fail(`kind must be one of ${KINDS.join(", ")}.`, "种类不对");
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
  if (!Array.isArray(v)) return fail("tags must be an array of strings.", "标签的格式不对");
  const out: string[] = [];
  for (const t of v) {
    if (typeof t !== "string") fail("tags must be an array of strings.", "标签的格式不对");
    const tag = normalizeTag(t as string);
    if (!tag) continue;
    if (chars(tag) > LIMITS.tag)
      fail(`tag "${tag}" is longer than ${LIMITS.tag} characters.`, `标签「${tag}」超过 ${LIMITS.tag} 个字`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > LIMITS.tags)
    fail(`${out.length} tags; the limit is ${LIMITS.tags}.`, `标签有 ${out.length} 个，最多 ${LIMITS.tags} 个`);
  return out;
}

export function linksOf(v: unknown): Link[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) return fail("links must be an array.", "关联的格式不对");
  const out: Link[] = [];
  for (const l of v) {
    const r = rec(l);
    const to = memoryId(r?.to, "links[].to");
    const rel = r?.rel ?? "related";
    if (rel !== "related" && rel !== "supersedes")
      fail('links[].rel must be "related" or "supersedes".', "关联的类型不对");
    if (!out.some((x) => x.to === to && x.rel === rel))
      out.push({ to, rel: rel as Link["rel"] });
  }
  return out;
}

/** 正文里写的 [[m-xxxxxx]] 也算 related */
export function bodyLinks(body: string): string[] {
  return [...body.matchAll(/\[\[(m-[0-9a-z]{6})\]\]/g)].map((m) => m[1] ?? "");
}

/** 关联太多了（两处会查：合并时、加上别的项目里看不见的那几条之后） */
export function tooManyLinks(n: number): never {
  return fail(`${n} links; the limit is ${LIMITS.links}.`, `关联有 ${n} 条，最多 ${LIMITS.links} 条`);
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
    tooManyLinks(out.length);
  return out;
}

/**
 * 像密钥的直接拒（adr-027 §6.3）：宁可误拒。
 * 已知前缀、私钥头、连接串里的口令、key/token/password 后面跟着值、长串十六进制或 base64 挨着这些字样。
 * 这张表只许加严，不为了少误拒放宽。
 */
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  // Stripe：sk_live_ / sk_test_ / rk_live_（下划线，上一条的连字符认不出）
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\bhf_[A-Za-z0-9]{30,}/,
  // AWS：长期的 AKIA、临时的 ASIA
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bxapp-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  // PGP 的是 PRIVATE KEY BLOCK
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/,
  // 连接串里的口令：scheme://用户:口令@主机。口令里不许有 /，不然 http://host:3000/@scope 这种带端口的普通网址也中
  /[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{4,}@/i,
  // 英文关键词前面不能紧贴字母（mypassword 不算，my_password、db.password 算）；汉字不是 \w，中文关键词不能用 \b 圈。
  // 关键词和分隔符之间允许一个引号（JSON / YAML 的 "password": "…"），分隔符认全角的冒号、等号
  /(?:(?<![A-Za-z])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|token)|密码|口令|密钥|令牌)["']?\s*[:=：＝]\s*\S{6,}/i,
  // 没有冒号等号的说法：「密码是 xxx」「口令为 xxx」，后面紧跟 6 位以上不带汉字的串
  /(?:密码|口令|密钥|令牌)\s*[是为]\s*[!-~]{6,}/,
  // password is xxx / pwd xxx：后面那个词里带数字才算（password is required 不算）
  /(?<![A-Za-z])(?:password|passwd|pwd)\s+(?:is\s+)?(?=\S*\d)\S{6,}/i,
  /(?:(?<![A-Za-z])(?:key|token|secret)(?![A-Za-z])|密钥|令牌)[^\n]{0,20}\b(?:[0-9a-f]{32,}|[A-Za-z0-9+/]{40,}={0,2})\b/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/,
];

export function looksSecret(s: string): boolean {
  return SECRET_PATTERNS.some((r) => r.test(s));
}

/** 一个数组里的字符串项（标签的原文）：归一成小写之前先过密钥检查，AKIA… 转成小写就认不出了 */
export function rawStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * 这几个字段里有像密钥的就拒，并说出是哪一项（主人在页面上保存时要知道去改哪里）。
 * 一项可以是一段字，也可以是几段（标签的原文）。
 */
export function rejectSecrets(fields: Record<string, string | string[] | undefined>): void {
  for (const [field, value] of Object.entries(fields)) {
    const parts = value === undefined ? [] : typeof value === "string" ? [value] : value;
    if (parts.some((p) => p && looksSecret(p)))
      fail(
        `The ${field} looks like it contains a secret (key, token or password). Memories must not hold secrets; ask the owner to keep it in a password manager.`,
        `${zhOf(field)}里有一段像密钥、令牌或密码的内容。记忆里不能存这些，请放进密码管理器，这里只写它放在哪`,
      );
  }
}
