const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const RUN = /[\p{L}\p{N}_]+/gu;
function segments(text, latin, cjk) {
    for (const m of text.normalize("NFKC").matchAll(RUN)){
        let l = "";
        let c = [];
        const flushLatin = ()=>{
            if (l) latin(l);
            l = "";
        };
        const flushCjk = ()=>{
            if (c.length) cjk(c);
            c = [];
        };
        for (const ch of m[0]){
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
function subwords(word) {
    const parts = word.split(/_+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u).map((p)=>p.toLowerCase()).filter((p)=>[
            ...p
        ].length > 1);
    return parts.length > 1 || parts.length === 1 && parts[0] !== word.toLowerCase() ? parts : [];
}
export function tokenize(text) {
    const out = [];
    segments(text, (w)=>{
        out.push(w.toLowerCase());
        for (const p of subwords(w))out.push(p);
    }, (cs)=>{
        for (const c of cs)out.push(c);
        for(let i = 0; i + 1 < cs.length; i++)out.push(`${cs[i]}${cs[i + 1]}`);
    });
    return out;
}
export function queryTerms(query) {
    const terms = [];
    const tail = {};
    segments(query, (w)=>{
        tail.latin = w.toLowerCase();
        terms.push(tail.latin);
    }, (cs)=>{
        delete tail.latin;
        if (cs.length === 1) terms.push(cs[0] ?? "");
        for(let i = 0; i + 1 < cs.length; i++)terms.push(`${cs[i]}${cs[i + 1]}`);
    });
    const prefix = tail.latin !== undefined && [
        ...tail.latin
    ].length >= 2 ? tail.latin : undefined;
    return {
        terms: [
            ...new Set(terms)
        ],
        ...prefix ? {
            prefix
        } : {}
    };
}
const WEIGHTS = {
    title: 3,
    tags: 3,
    hook: 2,
    body: 1
};
const K1 = 1.2;
const B = 0.75;
const PREFIX_DISCOUNT = 0.6;
const PREFIX_EXPANSIONS = 64;
function docOf(m) {
    const tf = new Map();
    let len = 0;
    const add = (text, w)=>{
        for (const t of tokenize(text)){
            tf.set(t, (tf.get(t) ?? 0) + w);
            len += w;
        }
    };
    add(m.title, WEIGHTS.title);
    add(m.tags.join(" "), WEIGHTS.tags);
    add(m.hook, WEIGHTS.hook);
    add(m.body, WEIGHTS.body);
    return {
        tf,
        len
    };
}
export class SearchIndex {
    docs = new Map();
    df = new Map();
    totalLen = 0;
    put(m) {
        this.remove(m.id);
        const d = docOf(m);
        this.docs.set(m.id, d);
        this.totalLen += d.len;
        for (const t of d.tf.keys())this.df.set(t, (this.df.get(t) ?? 0) + 1);
    }
    remove(id) {
        const d = this.docs.get(id);
        if (!d) return;
        this.docs.delete(id);
        this.totalLen -= d.len;
        for (const t of d.tf.keys()){
            const n = (this.df.get(t) ?? 1) - 1;
            if (n > 0) this.df.set(t, n);
            else this.df.delete(t);
        }
    }
    prepare(query) {
        const q = queryTerms(query);
        if (q.terms.length === 0) return undefined;
        const expansions = [];
        if (q.prefix) for (const t of this.df.keys()){
            if (t.length > q.prefix.length && t.startsWith(q.prefix)) expansions.push(t);
            if (expansions.length >= PREFIX_EXPANSIONS) break;
        }
        return {
            terms: q.terms,
            expansions
        };
    }
    score(id, q) {
        const d = this.docs.get(id);
        if (!d) return 0;
        const n = this.docs.size;
        const avg = this.totalLen / Math.max(1, n);
        const one = (t)=>{
            const f = d.tf.get(t);
            if (!f) return 0;
            const df = this.df.get(t) ?? 0;
            const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
            return idf * f * (K1 + 1) / (f + K1 * (1 - B + B * d.len / avg));
        };
        let s = 0;
        for (const t of q.terms)s += one(t);
        let best = 0;
        for (const t of q.expansions)best = Math.max(best, one(t));
        return s + best * PREFIX_DISCOUNT;
    }
}
export function recencyBoost(m, now) {
    if (!m.lastUsedAt) return 1;
    const days = (now - Date.parse(m.lastUsedAt)) / 86_400_000;
    if (Number.isNaN(days)) return 1;
    return 1 + 0.1 * (1 - Math.min(30, Math.max(0, days)) / 30);
}
