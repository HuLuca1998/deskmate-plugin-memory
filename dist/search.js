const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export function tokenize(text) {
    const out = [];
    const lower = text.toLowerCase();
    for (const m of lower.matchAll(/[\p{L}\p{N}_]+/gu)){
        const run = m[0];
        let latin = "";
        let cjk = "";
        const flushLatin = ()=>{
            if (latin) out.push(latin);
            latin = "";
        };
        const flushCjk = ()=>{
            const cs = [
                ...cjk
            ];
            for (const c of cs)out.push(c);
            for(let i = 0; i + 1 < cs.length; i++)out.push(`${cs[i]}${cs[i + 1]}`);
            cjk = "";
        };
        for (const ch of run){
            if (CJK.test(ch)) {
                flushLatin();
                cjk += ch;
            } else {
                flushCjk();
                latin += ch;
            }
        }
        flushLatin();
        flushCjk();
    }
    return out;
}
const WEIGHTS = {
    title: 3,
    tags: 3,
    hook: 2,
    body: 1
};
const K1 = 1.2;
const B = 0.75;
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
    score(id, query) {
        const d = this.docs.get(id);
        if (!d) return 0;
        const terms = [
            ...new Set(tokenize(query))
        ];
        if (terms.length === 0) return 0;
        const n = this.docs.size;
        const avg = this.totalLen / Math.max(1, n);
        let s = 0;
        for (const t of terms){
            const f = d.tf.get(t);
            if (!f) continue;
            const df = this.df.get(t) ?? 0;
            const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
            s += idf * f * (K1 + 1) / (f + K1 * (1 - B + B * d.len / avg));
        }
        return s;
    }
}
export function recencyBoost(m, now) {
    if (!m.lastUsedAt) return 1;
    const days = (now - Date.parse(m.lastUsedAt)) / 86_400_000;
    return days >= 30 || Number.isNaN(days) ? 1 : 1 + 0.1 * (1 - days / 30);
}
