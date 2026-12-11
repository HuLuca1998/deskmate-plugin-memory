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
    ctx.receipts?.handle(async ({ action, receipt })=>{
        try {
            await store.undo(receipt, action);
        } catch (e) {
            throw new Error(e instanceof InputError ? "这次改动太早了，已经撤不回" : String(e));
        }
        changed();
    });
    ctx.context?.provide((req)=>{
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
        list: ()=>owner.list(store),
        detail: (a)=>owner.detail(store, a?.id),
        create: (a)=>owner.create(store, a),
        patch: (a)=>owner.patch(store, a),
        setStatus: (a)=>owner.setStatus(store, a),
        remove: (a)=>owner.remove(store, a),
        revert: (a)=>owner.revert(store, a),
        renameTag: (a)=>owner.renameTag(store, a),
        search: (a)=>{
            const r = a ?? {};
            const o = {
                audience: "owner",
                ...typeof r.project === "string" ? {
                    project: r.project
                } : {}
            };
            return store.search({
                ...typeof r.query === "string" ? {
                    query: r.query.slice(0, 500)
                } : {},
                limit: 20
            }, o);
        },
        export: ()=>({
                files: exportFiles(store)
            }),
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
    const answered = new Map();
    const running = new Set();
    const reply = (id, body)=>void ctx.broadcast("memory.res", {
            id,
            ...body
        }).catch(()=>{});
    ctx.onMessage("memory.req", (raw)=>{
        const r = raw ?? {};
        if (typeof r.id !== "string" || r.id.length > 80 || typeof r.op !== "string") return;
        const id = r.id;
        const op = r.op;
        const done = answered.get(id);
        if (done) return reply(id, done);
        if (running.has(id)) return;
        const fn = ops[op];
        const finish = (body)=>{
            running.delete(id);
            answered.set(id, body);
            if (answered.size > 200) answered.delete(answered.keys().next().value);
            reply(id, body);
        };
        if (!fn) return finish({
            ok: false,
            error: "unknown op"
        });
        running.add(id);
        Promise.resolve().then(()=>fn(r.args)).then((data)=>{
            finish({
                ok: true,
                data
            });
            if (mutating.has(op)) changed();
        }, (e)=>finish({
                ok: false,
                error: e instanceof Error ? e.message : String(e)
            }));
    });
    void ctx.broadcast("memory.ready", {}).catch(()=>{});
}
