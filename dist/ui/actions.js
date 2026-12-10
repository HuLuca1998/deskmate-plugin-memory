import { applySearchAndSort, charCount, deriveProjects, filterItems, formatBudgetNotice, normalizeTag } from "./logic.js";
import { draftFromRecord, resolveDraftScope } from "./state.js";
import { DEFAULT_LIMITS } from "./types.js";
export function createActions(deps) {
    const { state, getClient, renderList, renderDetail, renderModal, toast } = deps;
    let searchSeq = 0;
    let detailSeq = 0;
    const visibleItems = ()=>{
        const filtered = filterItems(state.items, state.filter);
        return applySearchAndSort(filtered, state.query, state.searchHits);
    };
    async function runSearch(query) {
        const client = getClient();
        if (!client) return;
        const q = query.trim();
        const seq = ++searchSeq;
        if (!q || state.filter.status === "archived") {
            state.searchHits = null;
            renderList();
            return;
        }
        try {
            let hits = [];
            if (state.filter.scope.type === "project") {
                hits = (await client.search(q, state.filter.scope.project)).hits;
            } else if (state.filter.scope.type === "general") {
                hits = (await client.search(q)).hits;
            } else {
                const calls = [
                    client.search(q),
                    ...state.projects.map((p)=>client.search(q, p.id))
                ];
                const results = await Promise.all(calls);
                const best = new Map();
                for (const r of results){
                    for (const h of r.hits){
                        const prev = best.get(h.id);
                        if (!prev || h.score > prev.score) best.set(h.id, h);
                    }
                }
                hits = [
                    ...best.values()
                ];
            }
            if (seq !== searchSeq) return;
            state.searchHits = hits;
            renderList();
        } catch (e) {
            if (seq !== searchSeq) return;
            toast(e instanceof Error ? e.message : "搜索失败", "danger");
        }
    }
    async function selectMemory(id, switchMobile = true) {
        const client = getClient();
        if (!client) return;
        const seq = ++detailSeq;
        state.selectedId = id;
        state.previewMode = false;
        state.error = null;
        state.remoteStale = false;
        state.budget = null;
        state.detailLoading = true;
        if (switchMobile) state.mobileView = "detail";
        renderList();
        renderDetail();
        try {
            const res = await client.detail(id);
            if (seq !== detailSeq) return;
            state.record = res.memory;
            state.backlinks = res.backlinks;
            state.versions = res.versions;
            state.draft = draftFromRecord(res.memory, res.links);
            state.detailLoading = false;
            renderDetail();
        } catch (e) {
            if (seq !== detailSeq) return;
            state.detailLoading = false;
            state.error = e instanceof Error ? e.message : "读取详情失败";
            renderDetail();
        }
    }
    async function loadList(selectFirst = false) {
        const client = getClient();
        if (!client) return;
        try {
            const res = await client.list();
            state.items = res.items;
            state.projects = deriveProjects(res.items, res.projects);
            state.tagMap = res.tags;
            state.limits = res.limits ?? DEFAULT_LIMITS;
            state.listLoading = false;
            if (state.query.trim()) {
                await runSearch(state.query);
            } else {
                state.searchHits = null;
                renderList();
            }
            if (selectFirst && !state.selectedId && state.draft?.mode !== "create") {
                const first = visibleItems()[0];
                if (first) await selectMemory(first.id, false);
                else renderDetail();
            } else if (state.selectedId && !state.items.some((x)=>x.id === state.selectedId)) {
                state.selectedId = null;
                state.record = null;
                state.draft = null;
                state.mobileView = "list";
                renderDetail();
            }
        } catch (e) {
            state.listLoading = false;
            toast(e instanceof Error ? e.message : "读取记忆列表失败", "danger");
            renderList();
        }
    }
    async function jumpToMemory(id) {
        const target = state.items.find((x)=>x.id === id);
        if (target) {
            if (target.status === "archived" && state.filter.status !== "archived") {
                state.filter.status = "archived";
            } else if (target.status === "active" && state.filter.status === "archived") {
                state.filter.status = "active";
            }
            if (state.filter.scope.type === "project" && target.project !== state.filter.scope.project) {
                state.filter.scope = {
                    type: "all"
                };
            } else if (state.filter.scope.type === "general" && target.scope !== "general") {
                state.filter.scope = {
                    type: "all"
                };
            }
        }
        await selectMemory(id, true);
    }
    async function saveDraft() {
        const client = getClient();
        if (!client || !state.draft || state.saving) return;
        const d = state.draft;
        if (!d.title.trim()) {
            state.error = "标题不能为空";
            renderDetail();
            return;
        }
        if (d.mode === "create" && !d.body.trim()) {
            state.error = "正文不能为空";
            renderDetail();
            return;
        }
        let scope;
        try {
            scope = resolveDraftScope(d);
        } catch (e) {
            state.error = e instanceof Error ? e.message : "范围不对";
            renderDetail();
            return;
        }
        state.saving = true;
        state.error = null;
        renderDetail();
        try {
            const links = d.links.map((l)=>({
                    to: l.to,
                    rel: l.rel
                }));
            const res = d.mode === "create" ? await client.create({
                kind: d.kind,
                title: d.title,
                ...d.hook.trim() ? {
                    hook: d.hook
                } : {},
                body: d.body,
                tags: d.tags,
                links,
                scope,
                autoload: d.autoload,
                share: d.share
            }) : await client.patch({
                id: d.id,
                kind: d.kind,
                title: d.title,
                hook: d.hook,
                body: d.body,
                tags: d.tags,
                links,
                scope,
                autoload: d.autoload,
                share: d.share
            });
            state.saving = false;
            const savedBudget = res.budget ?? null;
            state.selectedId = res.memory.id;
            await loadList(false);
            await selectMemory(res.memory.id, false);
            if (savedBudget) {
                state.budget = savedBudget;
                renderDetail();
            }
            toast(d.mode === "create" ? "已保存新记忆" : "已保存修改", "ok");
        } catch (e) {
            state.saving = false;
            state.error = e instanceof Error ? e.message : "保存失败";
            renderDetail();
        }
    }
    async function toggleAutoload() {
        if (!state.draft) return;
        const next = !state.draft.autoload;
        const client = getClient();
        if (state.draft.mode === "create" || !state.draft.id || !client) {
            state.draft.autoload = next;
            state.draft.dirty = true;
            renderDetail();
            return;
        }
        try {
            const res = await client.patch({
                id: state.draft.id,
                autoload: next
            });
            state.draft.autoload = res.memory.autoload;
            if (state.record) state.record = {
                ...state.record,
                autoload: res.memory.autoload,
                rev: res.memory.rev
            };
            state.budget = res.budget ?? null;
            if (res.budget) {
                const info = formatBudgetNotice(res.budget, charCount(state.draft.body) + charCount(state.draft.title) + 40);
                toast(info.level === "ok" ? "已开启开场带入" : info.text, info.level);
            } else {
                toast("已关闭开场带入");
            }
            renderDetail();
            void loadList(false);
        } catch (e) {
            toast(e instanceof Error ? e.message : "切换开场带入失败", "danger");
        }
    }
    async function toggleShare() {
        if (!state.draft) return;
        const next = state.draft.share === "peer" ? "private" : "peer";
        const client = getClient();
        if (state.draft.mode === "create" || !state.draft.id || !client) {
            state.draft.share = next;
            state.draft.dirty = true;
            renderDetail();
            return;
        }
        try {
            const res = await client.patch({
                id: state.draft.id,
                share: next
            });
            state.draft.share = res.memory.share;
            if (state.record) state.record = {
                ...state.record,
                share: res.memory.share,
                rev: res.memory.rev
            };
            toast(next === "peer" ? "已设为同事的 agent 可用" : "已改为仅自己可用");
            renderDetail();
            void loadList(false);
        } catch (e) {
            toast(e instanceof Error ? e.message : "切换共享状态失败", "danger");
        }
    }
    async function toggleArchive() {
        const client = getClient();
        if (!client || !state.record) return;
        const nextStatus = state.record.status === "archived" ? "active" : "archived";
        try {
            await client.setStatus(state.record.id, nextStatus);
            toast(nextStatus === "archived" ? "已归档" : "已恢复为活跃", "ok");
            await loadList(false);
            await selectMemory(state.record.id, false);
        } catch (e) {
            toast(e instanceof Error ? e.message : "操作失败", "danger");
        }
    }
    async function confirmPermanentDelete() {
        const client = getClient();
        if (!client || state.modal?.kind !== "delete") return;
        const { id } = state.modal;
        state.modal = null;
        renderModal();
        try {
            await client.remove(id);
            toast("已永久删除", "ok");
            state.selectedId = null;
            state.record = null;
            state.draft = null;
            state.mobileView = "list";
            await loadList(true);
        } catch (e) {
            toast(e instanceof Error ? e.message : "删除失败", "danger");
        }
    }
    async function revertToVersion(rev) {
        const client = getClient();
        if (!client || !state.record) return;
        try {
            await client.revert(state.record.id, rev);
            toast(`已回退到 v${rev}（旧版仍保留在历史中）`, "ok");
            await loadList(false);
            await selectMemory(state.record.id, false);
        } catch (e) {
            toast(e instanceof Error ? e.message : "回退失败", "danger");
        }
    }
    async function confirmRenameTag(rawNew) {
        const client = getClient();
        if (!client || state.modal?.kind !== "renameTag") return;
        const to = normalizeTag(rawNew);
        const from = state.modal.from;
        if (!to) {
            toast("标签名不能为空", "warn");
            return;
        }
        state.modal = null;
        renderModal();
        if (to === from) return;
        try {
            const res = await client.renameTag(from, to);
            if (state.filter.tag === from) state.filter.tag = to;
            toast(`已更新 ${res.changed} 条记忆的标签`, "ok");
            await loadList(false);
            if (state.selectedId && !state.draft?.dirty) await selectMemory(state.selectedId, false);
        } catch (e) {
            toast(e instanceof Error ? e.message : "改名失败", "danger");
        }
    }
    async function handleExport() {
        const client = getClient();
        if (!client) return;
        try {
            const { files } = await client.exportAll();
            if (!files.length) {
                toast("暂无记忆可导出");
                return;
            }
            toast(`正在导出 ${files.length} 个 Markdown 文件…`, "ok");
            files.forEach((f, idx)=>{
                setTimeout(()=>downloadFile(f), idx * 120);
            });
        } catch (e) {
            toast(e instanceof Error ? e.message : "导出失败", "danger");
        }
    }
    async function handleImportFiles(fileList, resetInput) {
        const client = getClient();
        if (!client || !fileList || fileList.length === 0) return;
        try {
            const files = [];
            for (const file of Array.from(fileList)){
                files.push({
                    name: file.name,
                    content: await file.text()
                });
            }
            const res = await client.importFiles(files);
            await loadList(false);
            if (res.skipped.length > 0) {
                state.modal = {
                    kind: "importResult",
                    imported: res.imported,
                    skipped: res.skipped
                };
                renderModal();
            } else {
                toast(`已导入 ${res.imported} 条记忆`, "ok");
            }
        } catch (e) {
            toast(e instanceof Error ? e.message : "导入失败", "danger");
        } finally{
            resetInput();
        }
    }
    return {
        visibleItems,
        loadList,
        selectMemory,
        jumpToMemory,
        runSearch,
        saveDraft,
        toggleAutoload,
        toggleShare,
        toggleArchive,
        confirmPermanentDelete,
        revertToVersion,
        confirmRenameTag,
        handleExport,
        handleImportFiles
    };
}
function downloadFile(file) {
    const blob = new Blob([
        file.content
    ], {
        type: "text/markdown;charset=utf-8"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 1000);
}
