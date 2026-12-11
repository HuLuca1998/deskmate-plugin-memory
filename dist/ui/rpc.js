export class MemoryClient {
    ctx;
    pending = new Map();
    seq = 0;
    offRes;
    constructor(ctx){
        this.ctx = ctx;
        this.offRes = ctx.onMessage("memory.res", (raw)=>this.handleResponse(raw));
    }
    handleResponse(raw) {
        if (typeof raw !== "object" || raw === null) return;
        const msg = raw;
        if (typeof msg.id !== "string") return;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok === true) {
            p.resolve(msg.data);
        } else {
            const errText = typeof msg.error === "string" && msg.error ? msg.error : "操作失败";
            p.reject(new Error(errText));
        }
    }
    call(op, args, timeoutMs = 15_000, retryMs = 1_000) {
        const id = `req-${++this.seq}-${Date.now().toString(36)}`;
        const body = {
            id,
            op,
            ...args !== undefined ? {
                args
            } : {}
        };
        return new Promise((resolve, reject)=>{
            const send = ()=>this.ctx.broadcast("memory.req", body).catch((err)=>{
                    const cur = this.pending.get(id);
                    if (!cur) return;
                    this.pending.delete(id);
                    clearTimeout(cur.timer);
                    clearInterval(retry);
                    cur.reject(err instanceof Error ? err : new Error(String(err)));
                });
            const retry = setInterval(()=>void send(), retryMs);
            const timer = setTimeout(()=>{
                this.pending.delete(id);
                clearInterval(retry);
                reject(new Error("后台没有及时回应，请稍后重试"));
            }, timeoutMs);
            this.pending.set(id, {
                resolve: (d)=>{
                    clearInterval(retry);
                    resolve(d);
                },
                reject: (e)=>{
                    clearInterval(retry);
                    reject(e);
                },
                timer
            });
            void send();
        });
    }
    onChanged(fn) {
        const offs = [
            "memory.changed",
            "memory.ready"
        ].map((t)=>this.ctx.onMessage(t, ()=>fn()));
        return ()=>{
            for (const off of offs)off();
        };
    }
    list() {
        return this.call("list");
    }
    detail(id) {
        return this.call("detail", {
            id
        });
    }
    search(query, project) {
        return this.call("search", {
            query,
            ...project ? {
                project
            } : {}
        });
    }
    create(payload) {
        return this.call("create", payload);
    }
    patch(payload) {
        return this.call("patch", payload);
    }
    setStatus(id, status) {
        return this.call("setStatus", {
            id,
            status
        });
    }
    remove(id) {
        return this.call("remove", {
            id
        });
    }
    revert(id, rev) {
        return this.call("revert", {
            id,
            rev
        });
    }
    renameTag(from, to) {
        return this.call("renameTag", {
            from,
            to
        });
    }
    exportAll() {
        return this.call("export");
    }
    importFiles(files) {
        return this.call("import", {
            files
        });
    }
    dispose() {
        this.offRes();
        for (const p of this.pending.values()){
            clearTimeout(p.timer);
            p.reject(new Error("页面已关闭"));
        }
        this.pending.clear();
    }
}
