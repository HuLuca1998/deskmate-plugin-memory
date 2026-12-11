import { connect } from "/__deskmate/sdk.js";
import { createActions } from "./actions.js";
import { bindAppEvents } from "./events.js";
import { ICONS } from "./icons.js";
import { computeFacetCounts, computeOrganizeNotice, esc, hasActiveFilters, parseSearchQuery } from "./logic.js";
import { renderDeleteModal, renderDetailPane, renderImportResultModal, renderRenameTagModal } from "./render-detail.js";
import { renderFilters, renderListItems, renderListSubbar, renderNoticeBar, renderProjectsListItems, renderShell, renderTagsListItems } from "./render-list.js";
import { MemoryClient } from "./rpc.js";
import { createInitialState, createNewDraft } from "./state.js";
const appEl = document.getElementById("app");
const fileInput = document.getElementById("import-file-input");
const state = createInitialState();
let client = null;
let offChanged;
let offTheme;
let changedTimer;
let eventsBound = false;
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
    const parsed = parseSearchQuery(state.query);
    const active = hasActiveFilters(state.filter, parsed.tags);
    appEl.dataset.filtersOpen = String(state.filtersOpen);
    appEl.dataset.mobileView = state.mobileView;
    const filterBtn = document.getElementById("toggle-filters-btn");
    if (filterBtn) {
        filterBtn.classList.toggle("active", state.filtersOpen);
        filterBtn.classList.toggle("has-filters", active);
    }
    const resetHead = document.getElementById("reset-filters-head");
    if (resetHead) resetHead.hidden = !active && !state.query.trim();
    const clearSearch = document.getElementById("clear-search-btn");
    if (clearSearch) clearSearch.hidden = !state.query;
    const searchKbd = document.getElementById("search-kbd");
    if (searchKbd) searchKbd.hidden = Boolean(state.query);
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
    const activeEl = document.activeElement;
    const keepFocusId = activeEl && (activeEl.id === "project-filter-input" || activeEl.id === "tag-filter-input") ? activeEl.id : null;
    const selStart = keepFocusId ? activeEl?.selectionStart ?? null : null;
    const selEnd = keepFocusId ? activeEl?.selectionEnd ?? null : null;
    const filtersSlot = slot("filters");
    if (filtersSlot) {
        const scrollTop = filtersSlot.scrollTop;
        const facets = computeFacetCounts(state.items, state.projects, state.filter, state.query, state.searchHits);
        filtersSlot.innerHTML = renderFilters({
            items: state.items,
            projects: state.projects,
            filter: state.filter,
            query: state.query,
            searchHits: state.searchHits,
            projectQuery: state.projectQuery,
            projectsExpanded: state.projectsExpanded,
            tagQuery: state.tagQuery,
            tagsExpanded: state.tagsExpanded,
            loading: state.listLoading,
            error: state.listError,
            facets
        });
        filtersSlot.scrollTop = scrollTop;
        if (keepFocusId) {
            const nextInput = document.getElementById(keepFocusId);
            if (nextInput) {
                nextInput.focus();
                if (selStart !== null && selEnd !== null) nextInput.setSelectionRange(selStart, selEnd);
            }
        }
    }
    const list = actions.visibleItems();
    const subbarSlot = slot("list-subbar");
    if (subbarSlot) subbarSlot.innerHTML = renderListSubbar(state.filter, state.projects, list.length, state.query);
    const notice = state.listLoading || state.listError ? null : computeOrganizeNotice(state.items, state.projects, state.limits, state.filter);
    const noticeSlot = slot("list-notice");
    if (noticeSlot) noticeSlot.innerHTML = renderNoticeBar(notice);
    const itemsSlot = slot("list-items");
    if (itemsSlot) {
        itemsSlot.innerHTML = renderListItems({
            items: list,
            totalCount: state.items.length,
            selectedId: state.draft?.mode === "create" ? null : state.selectedId,
            filter: state.filter,
            query: state.query,
            loading: state.listLoading,
            error: state.listError
        });
    }
}
function renderProjectsSlotOnly() {
    const target = slot("projects-list");
    if (!target) return renderSidebarAndList();
    const facets = computeFacetCounts(state.items, state.projects, state.filter, state.query, state.searchHits);
    target.innerHTML = renderProjectsListItems(state.projects, facets, state.filter, state.projectQuery, state.projectsExpanded);
    const clearBtn = document.getElementById("clear-project-filter-btn");
    if (clearBtn) clearBtn.hidden = !state.projectQuery;
}
function renderTagsSlotOnly() {
    const target = slot("tags-list");
    if (!target) return renderSidebarAndList();
    const facets = computeFacetCounts(state.items, state.projects, state.filter, state.query, state.searchHits);
    target.innerHTML = renderTagsListItems(facets, state.tagQuery, state.tagsExpanded);
    const clearBtn = document.getElementById("clear-tag-filter-btn");
    if (clearBtn) clearBtn.hidden = !state.tagQuery;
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
        listLoading: state.listLoading,
        loading: state.detailLoading,
        detailError: state.detailError,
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
    state.detailError = null;
    state.remoteStale = false;
    state.budget = null;
    state.draft = createNewDraft(state.filter, state.projects);
    state.mobileView = "detail";
    renderSidebarAndList();
    renderDetail();
    document.getElementById("input-title")?.focus();
}
async function boot() {
    state.listLoading = true;
    state.listError = null;
    appEl.innerHTML = renderShell();
    if (!eventsBound) {
        eventsBound = true;
        bindAppEvents({
            appEl,
            fileInput,
            state,
            actions,
            renderSidebarAndList,
            renderProjectsSlotOnly,
            renderTagsSlotOnly,
            renderDetail,
            renderModal,
            syncShellAttrs,
            startCreate,
            reboot: ()=>void boot(),
            toast
        });
    }
    renderSidebarAndList();
    renderDetail();
    try {
        const ctx = await connect();
        offTheme?.();
        applyTheme(ctx.theme());
        offTheme = ctx.onTheme(applyTheme);
        offChanged?.();
        client = new MemoryClient(ctx);
        offChanged = client.onChanged(()=>{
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
        appEl.innerHTML = `
      <div class="empty-pane boot-error" role="alert">
        <div class="empty-icon-badge danger">${ICONS.alert}</div>
        <div class="empty-title">无法连接到记忆插件后台</div>
        <div class="empty-desc">${esc(msg)}</div>
        <button type="button" class="icon-btn md secondary" id="retry-boot-btn" title="重新连接" aria-label="重新连接">${ICONS.refresh}</button>
      </div>
    `;
    }
}
void boot();
