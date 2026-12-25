import type { Memory } from "./types.ts";

/**
 * 检索（adr-027 §8）：全在后台内存里做，几千条全扫也在毫秒级。
 * 切词：先按 NFKC 归一（全角的字母数字当半角）。拉丁字母、数字按词，小写，带下划线的、驼峰的另外拆一份子词；
 * 汉字（及别的表意文字、假名）按相邻两字，单字另记一份。不引分词库。
 * 查询和索引切得不一样（见 queryTerms）：连着的汉字只用两字词，最后一个拉丁词按前缀配。
 * 打分：BM25 的简化版，字段权重 标题 3、标签 3、摘要 2、正文 1；当前项目 ×1.5、最近用过轻微加分。
 */

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const RUN = /[\p{L}\p{N}_]+/gu;

/** 一串字母数字里拆出拉丁段和汉字段，按出现的先后交给两个回调（拉丁段保留大小写，驼峰要靠它拆） */
function segments(text: string, latin: (word: string) => void, cjk: (chars: string[]) => void): void {
  for (const m of text.normalize("NFKC").matchAll(RUN)) {
    let l = "";
    let c: string[] = [];
    const flushLatin = () => {
      if (l) latin(l);
      l = "";
    };
    const flushCjk = () => {
      if (c.length) cjk(c);
      c = [];
    };
    for (const ch of m[0]) {
      if (CJK.test(ch)) {
        flushLatin();
        c.push(ch);
      } else {
        flushCjk();
        l += ch;
      }
    }
    flushLatin();
    flushCjk();
  }
}

/** foo_bar → foo、bar；memorySave → memory、save；HTTPServer → http、server。只有一段的不另拆，单个字母的不要 */
function subwords(word: string): string[] {
  const parts = word
    .split(/_+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u)
    .map((p) => p.toLowerCase())
    .filter((p) => [...p].length > 1);
  return parts.length > 1 || (parts.length === 1 && parts[0] !== word.toLowerCase()) ? parts : [];
}

/** 进索引的词：拉丁词整个一份、子词一份；汉字单字一份、相邻两字一份 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  segments(
    text,
    (w) => {
      out.push(w.toLowerCase());
      for (const p of subwords(w)) out.push(p);
    },
    (cs) => {
      for (const c of cs) out.push(c);
      for (let i = 0; i + 1 < cs.length; i++) out.push(`${cs[i]}${cs[i + 1]}`);
    },
  );
  return out;
}

export interface Query {
  terms: string[];
  /** 查询以拉丁词收尾时，这个词另外按前缀配一次（主人边打边搜，打到 deplo 时 deployment 该在） */
  prefix?: string;
}

/**
 * 查询切出来的词。和索引不同的两处：
 * - 连着两个以上的汉字只用两字词。单字也进查询的话，搜「部署流程」会把只沾一个「流」「程」字的全搜出来，
 *   记忆多了以后中文搜索等于「全部，换了个顺序」。只有孤零零一个汉字时才用单字。
 * - 拉丁词只用整词（子词只在索引那边），不然搜 memory_save 会把所有带 memory 的都带出来。
 */
export function queryTerms(query: string): Query {
  const terms: string[] = [];
  // 最后一段是不是拉丁词（放在对象里：回调里赋的值，类型收窄看不见）
  const tail: { latin?: string } = {};
  segments(
    query,
    (w) => {
      tail.latin = w.toLowerCase();
      terms.push(tail.latin);
    },
    (cs) => {
      delete tail.latin;
      if (cs.length === 1) terms.push(cs[0] ?? "");
      for (let i = 0; i + 1 < cs.length; i++) terms.push(`${cs[i]}${cs[i + 1]}`);
    },
  );
  const prefix = tail.latin !== undefined && [...tail.latin].length >= 2 ? tail.latin : undefined;
  return { terms: [...new Set(terms)], ...(prefix ? { prefix } : {}) };
}

const WEIGHTS = { title: 3, tags: 3, hook: 2, body: 1 } as const;
const K1 = 1.2;
const B = 0.75;
/** 前缀配上的词打几折（整词相等的不打折） */
const PREFIX_DISCOUNT = 0.6;
/** 一个前缀最多展开成多少个词 */
const PREFIX_EXPANSIONS = 64;

interface Doc {
  tf: Map<string, number>;
  len: number;
}

function docOf(m: Memory): Doc {
  const tf = new Map<string, number>();
  let len = 0;
  const add = (text: string, w: number) => {
    for (const t of tokenize(text)) {
      tf.set(t, (tf.get(t) ?? 0) + w);
      len += w;
    }
  };
  add(m.title, WEIGHTS.title);
  add(m.tags.join(" "), WEIGHTS.tags);
  add(m.hook, WEIGHTS.hook);
  add(m.body, WEIGHTS.body);
  return { tf, len };
}

/** 切好、展开好的一次查询：进循环前准备一次，每条记忆打分时不再重切 */
export interface Prepared {
  terms: string[];
  /** 前缀展开出来的词（不含和前缀一模一样的那个） */
  expansions: string[];
}

/** 一份增量维护的索引：写入时 put，删掉时 remove */
export class SearchIndex {
  private readonly docs = new Map<string, Doc>();
  private readonly df = new Map<string, number>();
  private totalLen = 0;

  put(m: Memory): void {
    this.remove(m.id);
    const d = docOf(m);
    this.docs.set(m.id, d);
    this.totalLen += d.len;
    for (const t of d.tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
  }

  remove(id: string): void {
    const d = this.docs.get(id);
    if (!d) return;
    this.docs.delete(id);
    this.totalLen -= d.len;
    for (const t of d.tf.keys()) {
      const n = (this.df.get(t) ?? 1) - 1;
      if (n > 0) this.df.set(t, n);
      else this.df.delete(t);
    }
  }

  /**
   * 把查询切好：每次搜索只做一遍。以前每条记忆打分时都重切一次，
   * 3000 条记忆、500 字的查询一次要 0.9 秒，这期间进程里排着的命令（开场带入限时 800 毫秒）全被堵住。
   * 切不出词回 undefined。
   */
  prepare(query: string): Prepared | undefined {
    const q = queryTerms(query);
    if (q.terms.length === 0) return undefined;
    const expansions: string[] = [];
    if (q.prefix)
      for (const t of this.df.keys()) {
        if (t.length > q.prefix.length && t.startsWith(q.prefix)) expansions.push(t);
        if (expansions.length >= PREFIX_EXPANSIONS) break;
      }
    return { terms: q.terms, expansions };
  }

  /** 文字相关度；一个词都没中回 0 */
  score(id: string, q: Prepared): number {
    const d = this.docs.get(id);
    if (!d) return 0;
    const n = this.docs.size;
    const avg = this.totalLen / Math.max(1, n);
    const one = (t: string): number => {
      const f = d.tf.get(t);
      if (!f) return 0;
      const df = this.df.get(t) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      return (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / avg));
    };
    let s = 0;
    for (const t of q.terms) s += one(t);
    // 前缀配上的只算最好的那一个，打个折：不让「一个前缀展开成几十个词」把分数堆高
    let best = 0;
    for (const t of q.expansions) best = Math.max(best, one(t));
    return s + best * PREFIX_DISCOUNT;
  }
}

/** 最近用过轻微加分：30 天内线性从 +10% 降到 0。时间在将来的（改过系统时间）按刚用过算，不再往上加 */
export function recencyBoost(m: Memory, now: number): number {
  if (!m.lastUsedAt) return 1;
  const days = (now - Date.parse(m.lastUsedAt)) / 86_400_000;
  if (Number.isNaN(days)) return 1;
  return 1 + 0.1 * (1 - Math.min(30, Math.max(0, days)) / 30);
}
