import { autoloadFor } from "./context.js";
import { exportFiles, importFiles } from "./io.js";
import * as owner from "./owner.js";
import { MemoryStore } from "./store.js";
import { memoryTools } from "./tools.js";
import { InputError } from "./validate.js";
export async function activate(ctx) {
    const store = new MemoryStore(ctx.data);
    store.load(await ctx.data.get());
    const agents = new Map();
    const changed = ()=>void ctx.broadcast("memory.changed", {}).catch(()=>{});
    const tools = memoryTools(store, (o)=>o.session ? agents.get(o.session) : undefined).map((t)=>({
            ...t,
            run: async (args, call)=>{
                const out = await t.run(args, call);
                if (t.effect === "local") changed();
                return out;
            }
        }));
    await ctx.tools.register(tools);
    ctx.receipts.handle(async ({ action, receipt })=>{
        try {
            await store.undo(receipt, action);
        } catch (e) {
            throw new Error(e instanceof InputError ? "这次改动太早了，已经撤不回" : String(e));
        }
        changed();
    });
    ctx.context.provide((req)=>{
        agents.set(req.session, req.agent);
        const o = {
            session: req.session,
            project: req.project,
            ...req.projectName ? {
                projectName: req.projectName
            } : {},
            audience: req.audience
        };
        return autoloadFor(store, o);
    });
    const ops = {
        list: (a)=>{
            if (a != null) throw new InputError("列表不接受参数");
            return owner.list(store);
        },
        detail: (a)=>owner.detail(store, a?.id),
        create: (a)=>owner.create(store, a),
        patch: (a)=>owner.patch(store, a),
        setStatus: (a)=>owner.setStatus(store, a),
        remove: (a)=>owner.remove(store, a),
        revert: (a)=>owner.revert(store, a),
        renameTag: (a)=>owner.renameTag(store, a),
        search: (a)=>{
            const q = a?.query;
            if (typeof q !== "string") throw new InputError("搜索词不对");
            return {
                hits: store.rank(q.slice(0, 500))
            };
        },
        export: (a)=>{
            if (a != null) throw new InputError("导出不接受参数");
            return {
                files: exportFiles(store)
            };
        },
        import: (a)=>importFiles(store, a?.files)
    };
    const mutating = new Set([
        "create",
        "patch",
        "setStatus",
        "remove",
        "revert",
        "renameTag",
        "import"
    ]);
    for (const [op, fn] of Object.entries(ops)){
        ctx.handle(`memory.${op}`, async (params)=>{
            const result = await fn(params);
            if (mutating.has(op)) changed();
            return result;
        });
    }
    void ctx.broadcast("memory.ready", {}).catch(()=>{});
}
