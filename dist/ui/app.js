import { connect } from "/__deskmate/sdk.js";
import { createActions } from "./actions.js";
import { ICONS } from "./icons.js";
import { charCount, computeOrganizeNotice, defaultFilter, esc, hasActiveFilters, parseTagInput } from "./logic.js";
import { renderDeleteModal, renderDetailPane, renderImportResultModal, renderRenameTagModal } from "./render-detail.js";
import { renderFilters, renderListItems, renderListSubbar, renderNoticeBar, renderShell } from "./render-list.js";
import { MemoryClient } from "./rpc.js";
import { createInitialState, createNewDraft, draftFromRecord } from "./state.js";
const appEl = document.getElementById("app");
const fileInput = document.getElementById("import-file-input");
const state = createInitialState();
let client = null;
let searchTimer;
let changedTimer;
const slot = (name)=>appEl.querySelector(`[data-slot="${name}"]`);
function applyTheme(theme) {
    if (!theme) return;
    const root = document.documentElement;
    root.dataset.scheme = theme.scheme;
    for (const [k, v] of Object.entries(theme.vars)){
        if (k.startsWith("--")) root.style.setProperty(k, v);
    }
}
function toast(msg, level = "info") {
    const root = document.getElementById("toast-root");
    if (!root) return;
    const el = document.createElement("div");
    el.className = `toast ${level}`;
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(()=>{
        el.style.opacity = "0";
        el.style.transform = "translateY(6px)";
        el.style.transition = "opacity 140ms ease-in, transform 140ms ease-in";
        setTimeout(()=>el.remove(), 160);
    }, 3200);
}
function syncShellAttrs() {
    appEl.dataset.filtersOpen = String(state.filtersOpen);
    appEl.dataset.mobileView = state.mobileView;
    const filterBtn = document.getElementById("toggle-filters-btn");
    if (filterBtn) {
        filterBtn.classList.toggle("active", state.filtersOpen);
        filterBtn.classList.toggle("has-filters", hasActiveFilters(state.filter));
    }
    const resetHead = document.getElementById("reset-filters-head");
    if (resetHead) resetHead.hidden = !hasActiveFilters(state.filter);
    const clearSearch = document.getElementById("clear-search-btn");
    if (clearSearch) clearSearch.hidden = !state.query;
}
const actions = createActions({
    state,
    getClient: ()=>client,
    renderList: renderSidebarAndList,
    renderDetail,
    renderModal,
    toast
});
function renderSidebarAndList() {
    syncShellAttrs();
    const filtersSlot = slot("filters");
    if (filtersSlot) filtersSlot.innerHTML = renderFilters(state.items, state.projects, state.filter);
    const list = actions.visibleItems();
    const subbarSlot = slot("list-subbar");
    if (subbarSlot) subbarSlot.innerHTML = renderListSubbar(state.filter, state.projects, list.length, state.query);
    const notice = computeOrganizeNotice(state.items, state.projects, state.limits, state.filter);
    const noticeSlot = slot("list-notice");
    if (noticeSlot) noticeSlot.innerHTML = renderNoticeBar(notice);
    const itemsSlot = slot("list-items");
    if (itemsSlot) {
        itemsSlot.innerHTML = renderListItems(list, state.draft?.mode === "create" ? null : state.selectedId, hasActiveFilters(state.filter) || Boolean(state.query.trim()), state.listLoading);
    }
}
function renderDetail() {
    syncShellAttrs();
    const pane = slot("detail-pane");
    if (!pane) return;
    pane.innerHTML = renderDetailPane({
        draft: state.draft,
        record: state.record,
        backlinks: state.backlinks,
        versions: state.versions,
        allItems: state.items,
        projects: state.projects,
        allTags: Object.keys(state.tagMap),
        limits: state.limits,
        previewMode: state.previewMode,
        loading: state.detailLoading,
        saving: state.saving,
        error: state.error,
        remoteStale: state.remoteStale,
        budget: state.budget
    });
}
function renderModal() {
    const root = document.getElementById("modal-root");
    if (!root) return;
    if (!state.modal) {
        root.innerHTML = "";
        return;
    }
    if (state.modal.kind === "delete") {
        root.innerHTML = renderDeleteModal(state.modal.title);
    } else if (state.modal.kind === "renameTag") {
        root.innerHTML = renderRenameTagModal(state.modal.from);
        const input = document.getElementById("rename-tag-input");
        input?.focus();
        input?.select();
    } else {
        root.innerHTML = renderImportResultModal(state.modal.imported, state.modal.skipped);
    }
}
function startCreate() {
    state.record = null;
    state.backlinks = [];
    state.versions = [];
    state.previewMode = false;
    state.error = null;
    state.remoteStale = false;
    state.budget = null;
    state.draft = createNewDraft(state.filter, state.projects);
    state.mobileView = "detail";
    renderSidebarAndList();
    renderDetail();
    document.getElementById("input-title")?.focus();
}
function updateLiveCounter(field, value) {
    if (!state.draft) return;
    state.draft[field] = value;
    state.draft.dirty = true;
    const max = state.limits[field];
    const len = charCount(value);
    const el = document.getElementById(`counter-${field}`);
    if (el) {
        el.textContent = `${len} / ${max}`;
        el.className = len > max ? "char-counter mono over" : len >= Math.floor(max * 0.85) ? "char-counter mono warn" : "char-counter mono";
    }
    const saveBtn = document.getElementById("save-btn");
    if (saveBtn && !state.saving) {
        saveBtn.disabled = false;
        saveBtn.classList.add("primary");
    }
    if (!document.getElementById("discard-btn") && state.draft.mode === "edit") {
        const bar = appEl.querySelector(".detail-actions");
        if (bar && saveBtn) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "icon-btn";
            btn.id = "discard-btn";
            btn.title = "放弃未保存修改";
            btn.setAttribute("aria-label", "放弃未保存修改");
            btn.innerHTML = ICONS.undo;
            bar.insertBefore(btn, saveBtn);
        }
    }
}
function handleClick(ev) {
    const target = ev.target;
    if (!target) return;
    if (target.dataset.closeModal === "1" && target.classList.contains("modal-backdrop")) {
        state.modal = null;
        renderModal();
        return;
    }
    const btn = target.closest("button");
    if (!btn) return;
    if (btn.dataset.closeModal === "1") {
        state.modal = null;
        renderModal();
        return;
    }
    if (btn.id === "confirm-delete-btn") return void actions.confirmPermanentDelete();
    if (btn.id === "confirm-rename-tag-btn") {
        const input = document.getElementById("rename-tag-input");
        return void actions.confirmRenameTag(input?.value ?? "");
    }
    if (btn.id === "toggle-filters-btn") {
        state.filtersOpen = !state.filtersOpen;
        syncShellAttrs();
        return;
    }
    if (btn.id === "create-btn" || btn.dataset.startCreate === "1") return startCreate();
    if (btn.id === "export-btn") return void actions.handleExport();
    if (btn.id === "import-btn") return fileInput.click();
    if (btn.id === "clear-search-btn") {
        const input = document.getElementById("search-input");
        if (input) input.value = "";
        state.query = "";
        state.searchHits = null;
        renderSidebarAndList();
        return;
    }
    if (btn.id === "reset-filters-head" || btn.dataset.resetFilters === "1") {
        state.filter = defaultFilter();
        void actions.runSearch(state.query);
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.resetAll === "1") {
        state.filter = defaultFilter();
        state.query = "";
        state.searchHits = null;
        const input = document.getElementById("search-input");
        if (input) input.value = "";
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.filterScope) {
        const s = btn.dataset.filterScope;
        state.filter.scope = s === "project" && btn.dataset.projectId ? {
            type: "project",
            project: btn.dataset.projectId
        } : s === "general" ? {
            type: "general"
        } : {
            type: "all"
        };
        void actions.runSearch(state.query);
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.filterStatus) {
        state.filter.status = btn.dataset.filterStatus;
        void actions.runSearch(state.query);
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.filterKind) {
        state.filter.kind = btn.dataset.filterKind;
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.filterSource) {
        state.filter.source = btn.dataset.filterSource;
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.filterTag) {
        const t = btn.dataset.filterTag;
        state.filter.tag = state.filter.tag === t ? null : t;
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.togglePeer === "1") {
        state.filter.peerOnly = !state.filter.peerOnly;
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.renameTag) {
        state.modal = {
            kind: "renameTag",
            from: btn.dataset.renameTag
        };
        renderModal();
        return;
    }
    if (btn.dataset.noticeAction === "1") {
        const notice = computeOrganizeNotice(state.items, state.projects, state.limits, state.filter);
        if (notice?.kind === "stale") state.filter.status = "stale";
        else if (notice?.targetScope) {
            state.filter.scope = notice.targetScope;
            state.filter.status = "active";
        }
        renderSidebarAndList();
        return;
    }
    if (btn.dataset.selectId) return void actions.selectMemory(btn.dataset.selectId, true);
    if (btn.dataset.mobileBack === "1") {
        state.mobileView = "list";
        syncShellAttrs();
        return;
    }
    if (btn.dataset.jumpId) return void actions.jumpToMemory(btn.dataset.jumpId);
    if (btn.dataset.copyRef) {
        const ref = `[[${btn.dataset.copyRef}]]`;
        navigator.clipboard?.writeText(ref).then(()=>toast(`已复制引用 ${ref}`), ()=>toast(`引用：${ref}`));
        return;
    }
    if (btn.id === "toggle-preview-btn") {
        state.previewMode = !state.previewMode;
        renderDetail();
        return;
    }
    if (btn.id === "save-btn") return void actions.saveDraft();
    if (btn.id === "discard-btn") {
        if (state.draft?.mode === "create") {
            state.draft = null;
            state.mobileView = "list";
            if (state.selectedId) void actions.selectMemory(state.selectedId, false);
            else {
                renderSidebarAndList();
                renderDetail();
            }
        } else if (state.record) {
            state.draft = draftFromRecord(state.record, state.draft?.links ?? []);
            state.error = null;
            state.remoteStale = false;
            renderDetail();
        }
        return;
    }
    if (btn.id === "reload-detail-btn" && state.selectedId) {
        return void actions.selectMemory(state.selectedId, false);
    }
    if (btn.id === "archive-toggle-btn" || btn.id === "restore-inline-btn") return void actions.toggleArchive();
    if (btn.id === "delete-btn" && state.record) {
        state.modal = {
            kind: "delete",
            id: state.record.id,
            title: state.record.title
        };
        renderModal();
        return;
    }
    if (btn.id === "switch-autoload") return void actions.toggleAutoload();
    if (btn.id === "switch-share") return void actions.toggleShare();
    if (btn.dataset.removeTag && state.draft) {
        state.draft.tags = state.draft.tags.filter((t)=>t !== btn.dataset.removeTag);
        state.draft.dirty = true;
        renderDetail();
        return;
    }
    if (btn.dataset.removeLink && state.draft) {
        state.draft.links = state.draft.links.filter((l)=>!(l.to === btn.dataset.removeLink && l.rel === btn.dataset.removeRel));
        state.draft.dirty = true;
        renderDetail();
        return;
    }
    if (btn.id === "add-link-btn" && state.draft) {
        const targetSel = document.getElementById("link-target-select");
        const relSel = document.getElementById("link-rel-select");
        const to = targetSel?.value;
        const rel = relSel?.value === "supersedes" ? "supersedes" : "related";
        if (!to) return;
        const item = state.items.find((x)=>x.id === to);
        if (!state.draft.links.some((l)=>l.to === to && l.rel === rel)) {
            state.draft.links.push({
                to,
                rel,
                ...item ? {
                    title: item.title
                } : {}
            });
            state.draft.dirty = true;
            renderDetail();
        }
        return;
    }
    if (btn.dataset.revertRev) {
        const rev = Number(btn.dataset.revertRev);
        if (Number.isFinite(rev)) return void actions.revertToVersion(rev);
    }
}
function bindEvents() {
    appEl.addEventListener("click", handleClick);
    appEl.addEventListener("input", (ev)=>{
        const el = ev.target;
        if (!el) return;
        if (el.id === "search-input") {
            state.query = el.value;
            syncShellAttrs();
            clearTimeout(searchTimer);
            searchTimer = setTimeout(()=>void actions.runSearch(state.query), 180);
            return;
        }
        if (!state.draft) return;
        if (el.id === "input-title") return updateLiveCounter("title", el.value);
        if (el.id === "input-hook") return updateLiveCounter("hook", el.value);
        if (el.id === "input-body") return updateLiveCounter("body", el.value);
        if (el.id === "input-scope-id") {
            state.draft.customProjectId = el.value;
            state.draft.dirty = true;
        } else if (el.id === "input-scope-name") {
            state.draft.customProjectName = el.value;
            state.draft.dirty = true;
        }
    });
    appEl.addEventListener("change", (ev)=>{
        const el = ev.target;
        if (!el || !state.draft) return;
        if (el.id === "select-kind") {
            state.draft.kind = el.value;
            state.draft.dirty = true;
            renderDetail();
        } else if (el.id === "select-scope") {
            const v = el.value;
            if (v === "__custom__") {
                state.draft.customScope = true;
            } else if (v === "general") {
                state.draft.customScope = false;
                state.draft.scope = {
                    type: "general"
                };
            } else if (v.startsWith("project:")) {
                const pid = v.slice(8);
                const proj = state.projects.find((p)=>p.id === pid);
                state.draft.customScope = false;
                state.draft.scope = {
                    type: "project",
                    project: pid,
                    ...proj?.name ? {
                        name: proj.name
                    } : {}
                };
            }
            state.draft.dirty = true;
            renderDetail();
        }
    });
    appEl.addEventListener("keydown", (ev)=>{
        const target = ev.target;
        if (target?.id === "tag-input" && (ev.key === "Enter" || ev.key === "," || ev.key === "，")) {
            ev.preventDefault();
            if (!state.draft) return;
            state.draft.tags = parseTagInput(target.value, state.draft.tags, state.limits.tags, state.limits.tag);
            state.draft.dirty = true;
            renderDetail();
            document.getElementById("tag-input")?.focus();
            return;
        }
        if (target?.id === "rename-tag-input" && ev.key === "Enter") {
            ev.preventDefault();
            void actions.confirmRenameTag(target.value);
        }
    });
    fileInput.addEventListener("change", ()=>{
        void actions.handleImportFiles(fileInput.files, ()=>{
            fileInput.value = "";
        });
    });
    window.addEventListener("keydown", (ev)=>{
        if (ev.key === "Escape" && state.modal) {
            state.modal = null;
            renderModal();
            return;
        }
        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
            if (state.draft && (state.draft.dirty || state.draft.mode === "create")) {
                ev.preventDefault();
                void actions.saveDraft();
            }
        }
    });
}
async function boot() {
    appEl.innerHTML = renderShell();
    bindEvents();
    renderSidebarAndList();
    renderDetail();
    try {
        const ctx = await connect();
        applyTheme(ctx.theme?.());
        ctx.onTheme?.(applyTheme);
        client = new MemoryClient(ctx);
        client.onChanged(()=>{
            clearTimeout(changedTimer);
            changedTimer = setTimeout(async ()=>{
                await actions.loadList(false);
                if (state.selectedId && state.draft?.mode === "edit") {
                    if (state.draft.dirty) {
                        state.remoteStale = true;
                        renderDetail();
                    } else {
                        await actions.selectMemory(state.selectedId, false);
                    }
                }
            }, 80);
        });
        await actions.loadList(true);
    } catch (e) {
        state.listLoading = false;
        const msg = e instanceof Error ? e.message : String(e);
        appEl.innerHTML = `<div class="empty-pane" style="grid-column:1/-1;"><div class="empty-title">无法连接到记忆插件后台</div><div class="empty-desc">${esc(msg)}</div></div>`;
    }
}
void boot();
