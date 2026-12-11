export class MemoryClient {
    ctx;
    constructor(ctx){
        this.ctx = ctx;
    }
    call(op, args) {
        return this.ctx.call(`memory.${op}`, args);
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
    search(query) {
        return this.call("search", {
            query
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
}
