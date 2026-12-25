import { addTags, charCount, deriveProjects, formatBudgetNotice, importRefusal, normalizeTag, parseSearchQuery, selectVisibleItems } from "./logic.js";
import { draftChanges, draftFromRecord, hasUnsavedWork, resolveDraftScope } from "./state.js";
import "./types.js";
export function createActions(deps) {
    const { state, getClient, renderList, renderDetail, renderModal, toast } = deps;
    let searchSeq = 0;
    let detailSeq = 0;
    let listSeq = 0;
    let switching = false;
    let afterDiscard;
    function guardDraft(run) {
        if (!hasUnsavedWork(state.draft)) return run();
        afterDiscard = run;
        state.modal = {
            kind: "discard",
            title: state.draft?.title.trim() || state.record?.title || "新建的记忆"
        };
        renderModal();
    }
    function confirmDiscard() {
        if (state.modal?.kind !== "discard") return;
        const run = afterDiscard;
        afterDiscard = undefined;
        state.modal = null;
        renderModal();
        run?.();
    }
    function discardDraft() {
        if (!state.record) return;
        state.draft = draftFromRecord(state.record, state.links);
        state.error = null;
        state.remoteStale = false;
        state.conflict = false;
        renderDetail();
    }
    function addDraftTags(raw) {
        if (!state.draft || !raw.trim()) return;
        const { tags, rejected } = addTags(raw, state.draft.tags, state.limits.tags, state.limits.tag);
        if (tags.length !== state.draft.tags.length) {
            state.draft.tags = tags;
            state.draft.dirty = true;
        }
        for (const why of rejected)toast(why, "warn");
    }
    const visibleItems = ()=>selectVisibleItems(state.items, state.filter, state.query, state.searchHits);
    async function runSearch(rawQuery) {
        const client = getClient();
        const parsed = parseSearchQuery(rawQuery);
        const seq = ++searchSeq;
        if (!parsed.text) {
            state.searchHits = null;
            renderList();
            return;
        }
        if (!client) return;
        try {
            const res = await client.search(parsed.text);
            if (seq !== searchSeq) return;
            state.searchHits = res.hits;
            renderList();
        } catch (e) {
            if (seq !== searchSeq) return;
            state.searchHits = null;
            renderList();
            toast(e instanceof Error ? e.message : "搜索失败", "danger");
        }
    }
    async function selectMemory(id) {
        const client = getClient();
        if (!client) return;
        const seq = ++detailSeq;
        state.selectedId = id;
        state.previewMode = false;
        state.error = null;
        state.detailError = null;
        state.remoteStale = false;
        state.conflict = false;
        state.budget = null;
        state.detailLoading = true;
        renderList();
        renderDetail();
        try {
            const res = await client.detail(id);
            if (seq !== detailSeq) return;
            state.record = res.memory;
            state.links = res.links;
            state.backlinks = res.backlinks;
            state.versions = res.versions;
            state.draft = draftFromRecord(res.memory, res.links);
            state.detailLoading = false;
            state.detailError = null;
            renderDetail();
        } catch (e) {
            if (seq !== detailSeq) return;
            state.detailLoading = false;
            state.detailError = e instanceof Error ? e.message : "读取详情失败";
            renderDetail();
        }
    }
    async function loadList(selectFirst = false, showSkeleton = false) {
        const client = getClient();
        if (!client) return;
        if (showSkeleton || state.items.length === 0) {
            state.listLoading = true;
            state.listError = null;
            renderList();
        }
        const seq = ++listSeq;
        try {
            const res = await client.list();
            if (seq !== listSeq) return;
            state.items = res.items;
            state.projects = deriveProjects(res.items, res.projects);
            state.hostProjects = res.hostProjects;
            state.tagMap = res.tags;
            state.limits = res.limits;
            state.listLoading = false;
            state.listError = null;
            if (parseSearchQuery(state.query).text) {
                await runSearch(state.query);
            } else {
                state.searchHits = null;
                renderList();
            }
            if (selectFirst && !state.selectedId && state.draft?.mode !== "create") {
                const first = visibleItems()[0];
                if (first) await selectMemory(first.id);
                else renderDetail();
            } else if (state.selectedId && !state.items.some((x)=>x.id === state.selectedId)) {
                state.selectedId = null;
                state.record = null;
                state.draft = null;
                renderDetail();
            } else if (!state.selectedId && state.draft?.mode !== "create") {
                renderDetail();
            }
        } catch (e) {
            if (seq !== listSeq) return;
            state.listLoading = false;
            state.listError = e instanceof Error ? e.message : "读取记忆列表失败";
            renderList();
            renderDetail();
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
            if (state.filter.kind !== "all" && target.kind !== state.filter.kind) {
                state.filter.kind = "all";
            }
            if (state.filter.source !== "all" && target.by !== state.filter.source) {
                state.filter.source = "all";
            }
            if (state.filter.peerOnly && target.share !== "peer") {
                state.filter.peerOnly = false;
            }
            if (state.filter.tags.some((t)=>!target.tags.includes(t))) {
                state.filter.tags = [];
            }
        }
        await selectMemory(id);
    }
    async function saveDraft(force = false) {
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
                ...state.record ? draftChanges(d, state.record, scope) : {},
                ...force || !state.record ? {} : {
                    rev: state.record.rev
                }
            });
            state.saving = false;
            if (res.conflict) {
                state.conflict = true;
                renderDetail();
                return;
            }
            const savedBudget = res.budget ?? null;
            state.selectedId = res.memory.id;
            await loadList(false);
            await selectMemory(res.memory.id);
            if (savedBudget) {
                state.budget = savedBudget;
                renderDetail();
            }
            const also = res.superseded?.length ? `；被取代的${res.superseded.map((s)=>`「${s.title}」`).join("")}已归档` : "";
            toast(`${d.mode === "create" ? "已保存新记忆" : "已保存修改"}${also}`, "ok");
        } catch (e) {
            state.saving = false;
            state.error = e instanceof Error ? e.message : "保存失败";
            renderDetail();
        }
    }
    async function toggleAutoload() {
        if (!state.draft || switching) return;
        const next = !state.draft.autoload;
        const client = getClient();
        if (state.draft.mode === "create" || !state.draft.id || !client) {
            state.draft.autoload = next;
            state.draft.dirty = true;
            renderDetail();
            return;
        }
        switching = true;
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
        } finally{
            switching = false;
        }
    }
    async function toggleShare() {
        if (!state.draft || switching) return;
        const next = state.draft.share === "peer" ? "private" : "peer";
        const client = getClient();
        if (state.draft.mode === "create" || !state.draft.id || !client) {
            state.draft.share = next;
            state.draft.dirty = true;
            renderDetail();
            return;
        }
        switching = true;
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
        } finally{
            switching = false;
        }
    }
    async function toggleArchive() {
        const client = getClient();
        if (!client || !state.record) return;
        const nextStatus = state.record.status === "archived" ? "active" : "archived";
        try {
            const res = await client.setStatus(state.record.id, nextStatus);
            toast(nextStatus === "archived" ? "已归档" : "已恢复为活跃", "ok");
            await loadList(false);
            if (state.draft?.dirty && state.draft.id === res.memory.id) {
                state.record = res.memory;
                renderDetail();
            } else await selectMemory(res.memory.id);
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
            await selectMemory(state.record.id);
        } catch (e) {
            toast(e instanceof Error ? e.message : "回退失败", "danger");
        }
    }
    async function confirmRenameTag(rawNew) {
        const client = getClient();
        if (!client || state.modal?.kind !== "renameTag") return;
        const to = normalizeTag(rawNew);
        const from = state.modal.from;
        if (!to) return toast("标签名不能为空", "warn");
        if (charCount(to) > state.limits.tag) return toast(`标签名最多 ${state.limits.tag} 个字`, "warn");
        if (to === from) {
            state.modal = null;
            renderModal();
            return;
        }
        try {
            const res = await client.renameTag(from, to);
            state.modal = null;
            renderModal();
            if (state.filter.tags.includes(from)) {
                state.filter.tags = [
                    ...new Set(state.filter.tags.map((t)=>t === from ? to : t))
                ];
            }
            toast(`已更新 ${res.changed} 条记忆的标签`, "ok");
            await loadList(false);
            if (state.selectedId && !state.draft?.dirty) await selectMemory(state.selectedId);
        } catch (e) {
            toast(e instanceof Error ? e.message : "改名失败", "danger");
        }
    }
    async function handleExport() {
        const client = getClient();
        if (!client || state.exporting) return;
        state.exporting = true;
        renderList();
        try {
            const bundle = await client.exportBundle();
            if (!bundle.count) toast("暂无记忆可导出");
            else {
                downloadFile({
                    name: bundle.name,
                    content: bundle.content
                });
                toast(`已导出 ${bundle.count} 条记忆到一个文件：${bundle.name}`, "ok");
            }
        } catch (e) {
            toast(e instanceof Error ? e.message : "导出失败", "danger");
        } finally{
            state.exporting = false;
            renderList();
        }
    }
    async function handleImportFiles(fileList, resetInput) {
        const client = getClient();
        if (!client || !fileList || fileList.length === 0) return;
        if (state.importing) return resetInput();
        const picked = Array.from(fileList);
        const refuse = importRefusal(picked.map((f)=>({
                name: f.name,
                size: f.size
            })));
        if (refuse) {
            toast(refuse, "warn");
            return resetInput();
        }
        state.importing = true;
        renderList();
        try {
            const files = [];
            for (const file of picked)files.push({
                name: file.name,
                content: await file.text()
            });
            const res = await client.importFiles(files);
            await loadList(false);
            const notes = res.notes ?? [];
            if (res.skipped.length > 0 || notes.length > 0) {
                state.modal = {
                    kind: "importResult",
                    imported: res.imported,
                    skipped: res.skipped,
                    notes
                };
                renderModal();
            } else {
                toast(`已导入 ${res.imported} 条记忆`, "ok");
            }
        } catch (e) {
            toast(e instanceof Error ? e.message : "导入失败", "danger");
            void loadList(false);
        } finally{
            state.importing = false;
            renderList();
            resetInput();
        }
    }
    return {
        visibleItems,
        guardDraft,
        confirmDiscard,
        discardDraft,
        addDraftTags,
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
