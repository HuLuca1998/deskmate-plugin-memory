import { ICONS } from "./icons.js";
import { charCount, computeOrganizeNotice, defaultFilter, parseSearchQuery, parseTagInput, removeQueryTag } from "./logic.js";
import { draftFromRecord } from "./state.js";
function isEditableTarget(el) {
    if (!(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}
export function bindAppEvents(deps) {
    const { appEl, fileInput, state, actions, renderSidebarAndList, renderProjectsSlotOnly, renderTagsSlotOnly, renderDetail, renderModal, syncShellAttrs, startCreate, reboot, toast } = deps;
    let searchTimer;
    const setSearchValue = (val)=>{
        state.query = val;
        const input = document.getElementById("search-input");
        if (input && input.value !== val) input.value = val;
    };
    const clearSearch = ()=>{
        clearTimeout(searchTimer);
        setSearchValue("");
        state.searchHits = null;
        renderSidebarAndList();
    };
    const focusSearch = ()=>{
        if (state.mobileView === "detail") {
            state.mobileView = "list";
            syncShellAttrs();
        }
        const input = document.getElementById("search-input");
        input?.focus();
        input?.select();
    };
    const updateLiveCounter = (field, value)=>{
        if (!state.draft) return;
        state.draft[field] = value;
        state.draft.dirty = true;
        const max = state.limits[field];
        const len = charCount(value);
        const el = document.getElementById(`counter-${field}`);
        if (el) {
            el.textContent = `${len} / ${max}`;
            el.className = len > max ? "char-counter num over" : len >= Math.floor(max * 0.85) ? "char-counter num warn" : "char-counter num";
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
    };
    const removeSingleChip = (kind, value)=>{
        if (kind === "scope") state.filter.scope = {
            type: "all"
        };
        else if (kind === "status") state.filter.status = "active";
        else if (kind === "kind") state.filter.kind = "all";
        else if (kind === "source") state.filter.source = "all";
        else if (kind === "peerOnly") state.filter.peerOnly = false;
        else if (kind === "tag") {
            state.filter.tags = state.filter.tags.filter((t)=>t !== value);
            const cleaned = removeQueryTag(state.query, value);
            if (cleaned !== state.query) {
                setSearchValue(cleaned);
                if (!parseSearchQuery(cleaned).text) state.searchHits = null;
            }
        }
        renderSidebarAndList();
    };
    appEl.addEventListener("click", (ev)=>{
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
        if (btn.id === "retry-boot-btn") return reboot();
        if (btn.id === "retry-list-btn") return void actions.loadList(true, true);
        if (btn.id === "retry-detail-btn" && state.selectedId) return void actions.selectMemory(state.selectedId, false);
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
        if (btn.id === "clear-search-btn") return clearSearch();
        if (btn.id === "clear-project-filter-btn") {
            state.projectQuery = "";
            const input = document.getElementById("project-filter-input");
            if (input) input.value = "";
            renderProjectsSlotOnly();
            input?.focus();
            return;
        }
        if (btn.id === "clear-tag-filter-btn") {
            state.tagQuery = "";
            const input = document.getElementById("tag-filter-input");
            if (input) input.value = "";
            renderTagsSlotOnly();
            input?.focus();
            return;
        }
        if (btn.dataset.toggleProjectsExpand === "1") {
            state.projectsExpanded = !state.projectsExpanded;
            renderProjectsSlotOnly();
            return;
        }
        if (btn.dataset.toggleTagsExpand === "1") {
            state.tagsExpanded = !state.tagsExpanded;
            renderTagsSlotOnly();
            return;
        }
        if (btn.dataset.removeChipKind) {
            removeSingleChip(btn.dataset.removeChipKind, btn.dataset.removeChipValue ?? "");
            return;
        }
        if (btn.id === "reset-filters-head" || btn.dataset.resetAll === "1") {
            state.filter = defaultFilter();
            clearSearch();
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
            renderSidebarAndList();
            return;
        }
        if (btn.dataset.filterStatus) {
            state.filter.status = btn.dataset.filterStatus;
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
            const inFilter = state.filter.tags.includes(t);
            const inQuery = parseSearchQuery(state.query).tags.includes(t);
            if (inFilter || inQuery) {
                state.filter.tags = state.filter.tags.filter((x)=>x !== t);
                if (inQuery) {
                    const cleaned = removeQueryTag(state.query, t);
                    setSearchValue(cleaned);
                    if (!parseSearchQuery(cleaned).text) state.searchHits = null;
                }
            } else {
                state.filter.tags = [
                    ...state.filter.tags,
                    t
                ];
            }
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
        if (btn.id === "reload-detail-btn" && state.selectedId) return void actions.selectMemory(state.selectedId, false);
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
    });
    appEl.addEventListener("input", (ev)=>{
        const el = ev.target;
        if (!el) return;
        if (el.id === "search-input") {
            state.query = el.value;
            const parsed = parseSearchQuery(state.query);
            clearTimeout(searchTimer);
            if (!parsed.text) {
                state.searchHits = null;
                renderSidebarAndList();
            } else {
                renderSidebarAndList();
                searchTimer = setTimeout(()=>void actions.runSearch(state.query), 180);
            }
            return;
        }
        if (el.id === "project-filter-input") {
            state.projectQuery = el.value;
            renderProjectsSlotOnly();
            return;
        }
        if (el.id === "tag-filter-input") {
            state.tagQuery = el.value;
            renderTagsSlotOnly();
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
            if (v === "__custom__") state.draft.customScope = true;
            else if (v === "general") {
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
        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "f") {
            ev.preventDefault();
            focusSearch();
            return;
        }
        if (ev.key === "/" && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !isEditableTarget(ev.target)) {
            ev.preventDefault();
            focusSearch();
            return;
        }
        if (ev.key === "Escape") {
            if (state.modal) {
                ev.preventDefault();
                state.modal = null;
                renderModal();
                return;
            }
            const active = document.activeElement;
            if (active?.id === "project-filter-input" && state.projectQuery) {
                ev.preventDefault();
                state.projectQuery = "";
                active.value = "";
                renderProjectsSlotOnly();
                return;
            }
            if (active?.id === "tag-filter-input" && state.tagQuery) {
                ev.preventDefault();
                state.tagQuery = "";
                active.value = "";
                renderTagsSlotOnly();
                return;
            }
            if (state.query && (active?.id === "search-input" || !isEditableTarget(active))) {
                ev.preventDefault();
                clearSearch();
                return;
            }
            if (active?.id === "search-input") {
                active.blur();
                return;
            }
        }
        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
            if (state.draft && (state.draft.dirty || state.draft.mode === "create")) {
                ev.preventDefault();
                void actions.saveDraft();
            }
        }
    });
}
