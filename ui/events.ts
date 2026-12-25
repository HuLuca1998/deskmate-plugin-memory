/**
 * 「记忆」页事件绑定：点击、输入防抖、表单变更与全局快捷键（/、⌘F、Esc、⌘S）。
 */
import type { createActions } from "./actions.ts";
import { ICONS } from "./icons.ts";
import {
  charCount,
  computeOrganizeNotice,
  defaultFilter,
  isComposingKey,
  listNavIndex,
  parseSearchQuery,
  removeQueryTag,
  trapIndex,
} from "./logic.ts";
import type { AppState } from "./state.ts";
import type { Kind, LinkRel, SourceFilter, StatusFilter } from "./types.ts";

export interface EventDeps {
  appEl: HTMLElement;
  fileInput: HTMLInputElement;
  state: AppState;
  actions: ReturnType<typeof createActions>;
  renderSidebarAndList: () => void;
  renderProjectsSlotOnly: () => void;
  renderTagsSlotOnly: () => void;
  renderDetail: () => void;
  renderModal: () => void;
  startCreate: () => void;
  reboot: () => void;
  toast: (msg: string, level?: "info" | "ok" | "warn" | "danger") => void;
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function bindAppEvents(deps: EventDeps): void {
  const {
    appEl,
    fileInput,
    state,
    actions,
    renderSidebarAndList,
    renderProjectsSlotOnly,
    renderTagsSlotOnly,
    renderDetail,
    renderModal,
    startCreate,
    reboot,
    toast,
  } = deps;

  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  /** 标签框里打了字还没回车的：保存前并进草稿，不然这个标签就丢了 */
  const pendingTagText = (): string =>
    (document.getElementById("tag-input") as HTMLInputElement | null)?.value.trim() ?? "";
  const commitPendingTag = (): void => {
    const raw = pendingTagText();
    if (raw) actions.addDraftTags(raw);
  };

  const setSearchValue = (val: string): void => {
    state.query = val;
    const input = document.getElementById("search-input") as HTMLInputElement | null;
    if (input && input.value !== val) input.value = val;
  };

  const clearSearch = (): void => {
    clearTimeout(searchTimer);
    setSearchValue("");
    state.searchHits = null;
    renderSidebarAndList();
  };

  const focusSearch = (): void => {
    const input = document.getElementById("search-input") as HTMLInputElement | null;
    input?.focus();
    input?.select();
  };

  const stripQueryTag = (tag: string): void => {
    const cleaned = removeQueryTag(state.query, tag);
    if (cleaned !== state.query) {
      setSearchValue(cleaned);
      if (!parseSearchQuery(cleaned).text) state.searchHits = null;
    }
  };

  const clearMiniFilter = (kind: "project" | "tag", refocus: boolean): void => {
    const inputId = kind === "project" ? "project-filter-input" : "tag-filter-input";
    if (kind === "project") state.projectQuery = "";
    else state.tagQuery = "";
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    if (input) input.value = "";
    if (kind === "project") renderProjectsSlotOnly();
    else renderTagsSlotOnly();
    if (refocus) input?.focus();
  };

  const updateLiveCounter = (field: "title" | "hook" | "body", value: string): void => {
    if (!state.draft) return;
    state.draft[field] = value;
    state.draft.dirty = true;
    const max = state.limits[field];
    const len = charCount(value);
    const el = document.getElementById(`counter-${field}`);
    if (el) {
      el.textContent = `${len} / ${max}`;
      el.className =
        len > max ? "char-counter num over" : len >= Math.floor(max * 0.85) ? "char-counter num warn" : "char-counter num";
    }
    const saveBtn = document.getElementById("save-btn") as HTMLButtonElement | null;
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

  const removeSingleChip = (kind: string, value: string): void => {
    if (kind === "scope") state.filter.scope = { type: "all" };
    else if (kind === "status") state.filter.status = "active";
    else if (kind === "kind") state.filter.kind = "all";
    else if (kind === "source") state.filter.source = "all";
    else if (kind === "peerOnly") state.filter.peerOnly = false;
    else if (kind === "tag") {
      state.filter.tags = state.filter.tags.filter((t) => t !== value);
      stripQueryTag(value);
    }
    renderSidebarAndList();
  };

  appEl.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    if (target.dataset.closeModal === "1" && target.classList.contains("modal-backdrop")) {
      // 改名的弹窗点遮罩不关：一不小心点到外面，填的新名字就没了
      if (target.dataset.keepOnBackdrop === "1") return;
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
    if (btn.id === "retry-detail-btn" && state.selectedId) return void actions.selectMemory(state.selectedId);
    if (btn.id === "confirm-delete-btn") return void actions.confirmPermanentDelete();
    if (btn.id === "confirm-discard-btn") return actions.confirmDiscard();
    if (btn.id === "confirm-rename-tag-btn") {
      const input = document.getElementById("rename-tag-input") as HTMLInputElement | null;
      return void actions.confirmRenameTag(input?.value ?? "");
    }
    if (btn.id === "create-btn" || btn.dataset.startCreate === "1") return actions.guardDraft(startCreate);
    if (btn.id === "export-btn") return void actions.handleExport();
    if (btn.id === "import-btn") return fileInput.click();
    if (btn.id === "clear-search-btn") return clearSearch();
    if (btn.id === "clear-project-filter-btn") return clearMiniFilter("project", true);
    if (btn.id === "clear-tag-filter-btn") return clearMiniFilter("tag", true);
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
      state.filter.scope =
        s === "project" && btn.dataset.projectId
          ? { type: "project", project: btn.dataset.projectId }
          : s === "general"
            ? { type: "general" }
            : { type: "all" };
      renderSidebarAndList();
      return;
    }
    if (btn.dataset.filterStatus) {
      state.filter.status = btn.dataset.filterStatus as StatusFilter;
      renderSidebarAndList();
      return;
    }
    if (btn.dataset.filterKind) {
      state.filter.kind = btn.dataset.filterKind as Kind | "all";
      renderSidebarAndList();
      return;
    }
    if (btn.dataset.filterSource) {
      state.filter.source = btn.dataset.filterSource as SourceFilter;
      renderSidebarAndList();
      return;
    }
    if (btn.dataset.filterTag) {
      const t = btn.dataset.filterTag;
      const inFilter = state.filter.tags.includes(t);
      const inQuery = parseSearchQuery(state.query).tags.includes(t);
      if (inFilter || inQuery) {
        state.filter.tags = state.filter.tags.filter((x) => x !== t);
        if (inQuery) stripQueryTag(t);
      } else {
        state.filter.tags = [...state.filter.tags, t];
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
      const from = btn.dataset.renameTag;
      state.modal = { kind: "renameTag", from, count: state.items.filter((x) => x.tags.includes(from)).length };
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
    if (btn.dataset.selectId) {
      const id = btn.dataset.selectId;
      // 点的就是正开着的这条：不重读（重读会把没保存的修改换掉）
      if (id === state.selectedId && state.draft?.mode === "edit" && state.draft.id === id) return;
      return actions.guardDraft(() => void actions.selectMemory(id));
    }
    if (btn.dataset.jumpId) {
      const id = btn.dataset.jumpId;
      return actions.guardDraft(() => void actions.jumpToMemory(id));
    }
    if (btn.dataset.copyRef) {
      const ref = `[[${btn.dataset.copyRef}]]`;
      navigator.clipboard?.writeText(ref).then(
        () => toast(`已复制引用 ${ref}`),
        () => toast(`引用：${ref}`),
      );
      return;
    }
    if (btn.id === "toggle-preview-btn") {
      state.previewMode = !state.previewMode;
      renderDetail();
      return;
    }
    if (btn.id === "save-btn" || btn.id === "force-save-btn") {
      commitPendingTag();
      return void actions.saveDraft(btn.id === "force-save-btn");
    }
    if (btn.id === "discard-btn") {
      if (state.draft?.mode === "create") {
        state.draft = null;
        if (state.selectedId) void actions.selectMemory(state.selectedId);
        else {
          renderSidebarAndList();
          renderDetail();
        }
      } else actions.discardDraft();
      return;
    }
    if (btn.id === "reload-detail-btn" && state.selectedId) return void actions.selectMemory(state.selectedId);
    if (btn.id === "archive-toggle-btn" || btn.id === "restore-inline-btn") return void actions.toggleArchive();
    if (btn.id === "delete-btn" && state.record) {
      state.modal = { kind: "delete", id: state.record.id, title: state.record.title };
      renderModal();
      return;
    }
    if (btn.id === "switch-autoload") return void actions.toggleAutoload();
    if (btn.id === "switch-share") return void actions.toggleShare();
    if (btn.dataset.removeTag && state.draft) {
      state.draft.tags = state.draft.tags.filter((t) => t !== btn.dataset.removeTag);
      state.draft.dirty = true;
      renderDetail();
      return;
    }
    if (btn.dataset.removeLink && state.draft) {
      state.draft.links = state.draft.links.filter(
        (l) => !(l.to === btn.dataset.removeLink && l.rel === btn.dataset.removeRel),
      );
      state.draft.dirty = true;
      renderDetail();
      return;
    }
    if (btn.id === "add-link-btn" && state.draft) {
      const targetSel = document.getElementById("link-target-select") as HTMLSelectElement | null;
      const relSel = document.getElementById("link-rel-select") as HTMLSelectElement | null;
      const to = targetSel?.value;
      const rel = (relSel?.value === "supersedes" ? "supersedes" : "related") as LinkRel;
      if (!to) return;
      const item = state.items.find((x) => x.id === to);
      if (!state.draft.links.some((l) => l.to === to && l.rel === rel)) {
        state.draft.links.push({ to, rel, ...(item ? { title: item.title } : {}) });
        state.draft.dirty = true;
        renderDetail();
      }
      return;
    }
    if (btn.dataset.revertRev) {
      const rev = Number(btn.dataset.revertRev);
      // 回退会把眼前的内容整个换掉：有没保存的修改先问
      if (Number.isFinite(rev)) return actions.guardDraft(() => void actions.revertToVersion(rev));
    }
  });

  appEl.addEventListener("input", (ev) => {
    const el = ev.target as HTMLInputElement | HTMLTextAreaElement | null;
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
        searchTimer = setTimeout(() => void actions.runSearch(state.query), 180);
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

  appEl.addEventListener("change", (ev) => {
    const el = ev.target as HTMLSelectElement | null;
    if (!el || !state.draft) return;
    if (el.id === "select-kind") {
      state.draft.kind = el.value as Kind;
      state.draft.dirty = true;
      renderDetail();
    } else if (el.id === "select-scope") {
      const v = el.value;
      if (v === "__custom__") state.draft.customScope = true;
      else if (v === "general") {
        state.draft.customScope = false;
        state.draft.scope = { type: "general" };
      } else if (v.startsWith("project:")) {
        const pid = v.slice(8);
        // 名字先看已有记忆的那份，没有再看宿主的清单（还没有记忆的项目只在那边）
        const proj = state.projects.find((p) => p.id === pid && p.name) ?? state.hostProjects.find((p) => p.id === pid);
        state.draft.customScope = false;
        state.draft.scope = { type: "project", project: pid, ...(proj?.name ? { name: proj.name } : {}) };
      }
      state.draft.dirty = true;
      renderDetail();
    }
  });

  appEl.addEventListener("keydown", (ev) => {
    const target = ev.target as HTMLInputElement | null;
    // 输入法还在组字（中文输入法里用回车确认拼音上屏）：这次回车、逗号不是「提交」
    if ((target?.id === "tag-input" || target?.id === "rename-tag-input") && isComposingKey(ev)) return;
    // 列表里上下方向键、Home、End 换行（焦点走，回车或空格才打开那一条）
    if (target?.classList.contains("mem-row") && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      const rows = [...appEl.querySelectorAll<HTMLElement>(".mem-row")];
      const next = listNavIndex(ev.key, rows.indexOf(target), rows.length);
      if (next >= 0) {
        ev.preventDefault();
        rows[next]?.focus();
        rows[next]?.scrollIntoView({ block: "nearest" });
        return;
      }
    }
    if (target?.id === "tag-input" && (ev.key === "Enter" || ev.key === "," || ev.key === "，")) {
      ev.preventDefault();
      if (!state.draft) return;
      actions.addDraftTags(target.value);
      renderDetail();
      (document.getElementById("tag-input") as HTMLInputElement | null)?.focus();
      return;
    }
    if (target?.id === "rename-tag-input" && ev.key === "Enter") {
      ev.preventDefault();
      void actions.confirmRenameTag(target.value);
    }
  });

  fileInput.addEventListener("change", () => {
    void actions.handleImportFiles(fileInput.files, () => {
      fileInput.value = "";
    });
  });

  window.addEventListener("keydown", (ev) => {
    // 弹窗开着：Tab 圈在弹窗里，快捷键只认 Esc（不然 ⌘S 会把弹窗背后的草稿存了）
    if (state.modal) {
      // 输入法组字中的 Esc 是取消这次组字，不是关弹窗（改名框里正打着拼音）
      if (isComposingKey(ev)) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        state.modal = null;
        renderModal();
      } else if (ev.key === "Tab") {
        const items = [
          ...document.querySelectorAll<HTMLElement>(
            ".modal-card button:not([disabled]), .modal-card input:not([disabled]), .modal-card [tabindex]:not([tabindex='-1'])",
          ),
        ];
        const next = trapIndex(items.length, items.indexOf(document.activeElement as HTMLElement), ev.shiftKey);
        if (next >= 0) {
          ev.preventDefault();
          items[next]?.focus();
        }
      } else if ((ev.metaKey || ev.ctrlKey) && ["f", "s"].includes(ev.key.toLowerCase())) ev.preventDefault();
      return;
    }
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
      const active = document.activeElement as HTMLInputElement | null;
      if (active?.id === "project-filter-input" && state.projectQuery) {
        ev.preventDefault();
        clearMiniFilter("project", false);
        return;
      }
      if (active?.id === "tag-filter-input" && state.tagQuery) {
        ev.preventDefault();
        clearMiniFilter("tag", false);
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
      if (state.draft && (state.draft.dirty || state.draft.mode === "create" || pendingTagText())) {
        ev.preventDefault();
        commitPendingTag();
        void actions.saveDraft();
      }
    }
  });
}
