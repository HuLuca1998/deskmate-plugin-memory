import { autoloadFor } from "./context.js";
import { bundleFiles, exportFiles, importFiles } from "./io.js";
import * as owner from "./owner.js";
import { withStore } from "./runtime.js";
import { runTool, TOOL_SPECS } from "./tools.js";
import { InputError, ownerText, rec } from "./validate.js";
const changed = (ctx, what = {})=>ctx.emit("memory.changed", what).catch(()=>{});
const ID = /^m-[0-9a-z]{6}$/;
const idsOf = (...vs)=>[
        ...new Set(vs.flat().filter((v)=>typeof v === "string" && ID.test(v)))
    ];
const refIds = (v)=>Array.isArray(v) ? v.map((x)=>rec(x)?.id) : [];
const tool = (name)=>async (params, ctx)=>{
        const out = await withStore(ctx, (store)=>runTool(store, name, params, ctx.origin));
        const local = TOOL_SPECS.find((t)=>t.name === name)?.effect === "local";
        const s = "structuredContent" in out ? out.structuredContent : undefined;
        if (local && !("isError" in out && out.isError) && s?.unchanged !== true) await changed(ctx, {
            ids: idsOf(s?.id, s?.archived)
        });
        return out;
    };
const forOwner = (e)=>e instanceof InputError ? new Error(ownerText(e)) : e;
const page = (fn, mutating = false)=>async (params, ctx)=>{
        let out;
        try {
            out = await withStore(ctx, (store)=>fn(store, params));
        } catch (e) {
            throw forOwner(e);
        }
        if (mutating && wrote(out)) {
            const r = rec(out);
            const ids = idsOf(rec(r?.memory)?.id, r?.removed, refIds(r?.superseded));
            const client = rec(params)?.client;
            await changed(ctx, {
                ...ids.length ? {
                    ids
                } : {},
                ...typeof client === "string" && client.length <= 64 ? {
                    client
                } : {}
            });
        }
        return out;
    };
function wrote(out) {
    const r = rec(out);
    return !(r?.unchanged === true || r?.conflict === true || r?.changed === 0 || r?.imported === 0);
}
async function hostProjects(ctx) {
    const projects = ctx.projects;
    if (typeof projects?.list !== "function") return [];
    try {
        const got = await projects.list.call(projects);
        if (!Array.isArray(got)) return [];
        const out = [];
        for (const x of got.slice(0, 500)){
            const r = rec(x);
            const id = typeof r?.id === "string" ? r.id : "";
            if (!id || id.length > 200 || out.some((p)=>p.id === id)) continue;
            const name = typeof r?.name === "string" ? r.name.slice(0, 200) : "";
            out.push({
                id,
                ...name ? {
                    name
                } : {}
            });
        }
        return out;
    } catch  {
        return [];
    }
}
const noArgs = (what, params)=>{
    if (params != null) throw new InputError(`${what}不接受参数`);
};
export const commands = {
    ...Object.fromEntries(TOOL_SPECS.map((t)=>[
            t.name,
            tool(t.name)
        ])),
    receipt: async (params, ctx)=>{
        const p = rec(params);
        const action = p?.action;
        const receipt = p?.receipt;
        if (action !== "undo" && action !== "redo" || typeof receipt !== "string") throw new Error("回执不对");
        try {
            await withStore(ctx, (store)=>store.undo(receipt, action));
        } catch (e) {
            throw e instanceof InputError ? new Error(ownerText(e)) : e;
        }
        await changed(ctx);
        return "ok";
    },
    context: async (params, ctx)=>{
        const r = rec(params);
        const str = (v)=>typeof v === "string" && v ? v : undefined;
        const session = str(r?.session);
        const project = str(r?.project);
        const projectName = str(r?.projectName);
        const o = {
            ...session ? {
                session
            } : {},
            ...project ? {
                project
            } : {},
            ...projectName ? {
                projectName
            } : {},
            audience: r?.audience === "peer" ? "peer" : "owner"
        };
        const got = await withStore(ctx, (store)=>autoloadFor(store, o));
        return got ? {
            text: got.text,
            items: got.items
        } : null;
    },
    "memory.list": async (params, ctx)=>{
        const out = await page((store, a)=>{
            noArgs("列表", a);
            return owner.list(store);
        })(params, ctx);
        return {
            ...rec(out) ?? {},
            hostProjects: await hostProjects(ctx)
        };
    },
    "memory.detail": page((store, a)=>owner.detail(store, rec(a)?.id)),
    "memory.create": page(owner.create, true),
    "memory.patch": page(owner.patch, true),
    "memory.setStatus": page(owner.setStatus, true),
    "memory.remove": page(owner.remove, true),
    "memory.revert": page(owner.revert, true),
    "memory.renameTag": page(owner.renameTag, true),
    "memory.search": page((store, a)=>{
        const q = rec(a)?.query;
        if (typeof q !== "string") throw new InputError("搜索词不对");
        return {
            hits: store.rank(q.slice(0, 500))
        };
    }),
    "memory.export": page((store, a)=>{
        const p = a == null ? {} : rec(a);
        if (!p || Object.keys(p).some((k)=>k !== "bundle") || p.bundle !== undefined && typeof p.bundle !== "boolean") throw new InputError("导出的参数不对");
        const files = exportFiles(store);
        return p.bundle ? bundleFiles(files, store.nowIso().slice(0, 10)) : {
            files
        };
    }),
    "memory.import": page((store, a)=>importFiles(store, rec(a)?.files), true)
};
