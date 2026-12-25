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
    exportBundle() {
        return this.call("export", {
            bundle: true
        });
    }
    importFiles(files) {
        return this.call("import", {
            files
        });
    }
}
