import { readBundle, readDetail, readHits, readImport, readList, readPatch, readRecord } from "./read.js";
export class MemoryClient {
    ctx;
    constructor(ctx){
        this.ctx = ctx;
    }
    call(op, args) {
        return this.ctx.call(`memory.${op}`, args);
    }
    onChanged(fn) {
        return this.ctx.onMessage("memory.changed", ()=>fn());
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
        return readPatch(await this.call("create", payload));
    }
    async patch(payload) {
        return readPatch(await this.call("patch", payload));
    }
    async setStatus(id, status) {
        return {
            memory: must(readRecord(rec(await this.call("setStatus", {
                id,
                status
            }))?.memory))
        };
    }
    async remove(id) {
        await this.call("remove", {
            id
        });
    }
    async revert(id, rev) {
        return {
            memory: must(readRecord(rec(await this.call("revert", {
                id,
                rev
            }))?.memory))
        };
    }
    async renameTag(from, to) {
        const n = rec(await this.call("renameTag", {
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
        return readImport(await this.call("import", {
            files
        }));
    }
}
const rec = (v)=>typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
function must(m) {
    if (!m) throw new Error("后台回的记忆不成形");
    return m;
}
