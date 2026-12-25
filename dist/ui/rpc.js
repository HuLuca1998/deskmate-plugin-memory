import { readBundle, readChanged, readDetail, readHits, readImport, readList, readPatch, readRecord } from "./read.js";
export class MemoryClient {
    ctx;
    token;
    constructor(ctx, token = newToken()){
        this.ctx = ctx;
        this.token = token;
    }
    call(op, args) {
        return this.ctx.call(`memory.${op}`, args);
    }
    write(op, args) {
        return this.call(op, {
            ...args,
            client: this.token
        });
    }
    onChanged(fn) {
        return this.ctx.onMessage("memory.changed", (data)=>fn(readChanged(data, this.token)));
    }
    async list() {
        return readList(await this.call("list"));
    }
    async detail(id) {
        return readDetail(await this.call("detail", {
            id
        }));
    }
    async search(query) {
        return {
            hits: readHits(await this.call("search", {
                query
            }))
        };
    }
    async create(payload) {
        return readPatch(await this.write("create", {
            ...payload
        }));
    }
    async patch(payload) {
        return readPatch(await this.write("patch", {
            ...payload
        }));
    }
    async setStatus(id, status) {
        return {
            memory: must(readRecord(rec(await this.write("setStatus", {
                id,
                status
            }))?.memory))
        };
    }
    async remove(id) {
        await this.write("remove", {
            id
        });
    }
    async revert(id, rev) {
        return {
            memory: must(readRecord(rec(await this.write("revert", {
                id,
                rev
            }))?.memory))
        };
    }
    async renameTag(from, to) {
        const n = rec(await this.write("renameTag", {
            from,
            to
        }))?.changed;
        return {
            changed: typeof n === "number" && Number.isFinite(n) ? n : 0
        };
    }
    async exportBundle() {
        return readBundle(await this.call("export", {
            bundle: true
        }));
    }
    async importFiles(files) {
        return readImport(await this.write("import", {
            files
        }));
    }
}
const newToken = ()=>`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const rec = (v)=>typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
function must(m) {
    if (!m) throw new Error("后台回的记忆不成形");
    return m;
}
