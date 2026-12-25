/**
 * 「记忆」页入口：挂载壳层、接 Deskmate 插件 SDK、协调渲染与实时同步。
 */
// @ts-expect-error 由 Deskmate 插件宿主或本地预览服务在运行时提供
import { connect } from "/__deskmate/sdk.js";
import { createActions } from "./actions.ts";
import { bindAppEvents } from "./events.ts";
import { ICONS } from "./icons.ts";
import {
  computeFacetCounts,
  computeOrganizeNotice,
  detailEffect,
  esc,
  hasActiveFilters,
  mergeChangedIds,
  parseSearchQuery,
} from "./logic.ts";
import {
  renderDeleteModal,
  renderDetailPane,
  renderDiscardModal,
  renderImportResultModal,
  renderRenameTagModal,
} from "./render-detail.ts";
import {
  renderFilters,
  renderListItems,
  renderListSubbar,
  renderNoticeBar,
  renderProjectsListItems,
  renderShell,
  renderTagsListItems,
} from "./render-list.ts";
import { MemoryClient } from "./rpc.ts";
import { createInitialState, createNewDraft } from "./state.ts";
import type { HostTheme, PageContext } from "./types.ts";

const appEl = document.getElementById("app") as HTMLElement;
const fileInput = document.getElementById("import-file-input") as HTMLInputElement;
const state = createInitialState();

let client: MemoryClient | null = null;
let offChanged: (() => void) | undefined;
let offTheme: (() => void) | undefined;
let changedTimer: ReturnType<typeof setTimeout> | undefined;
/** 80 毫秒里攒着的几次「别处改了」 */
let pendingChange: { ids: string[] | null } | undefined;
let eventsBound = false;

const slot = (name: string): HTMLElement | null => appEl.querySelector(`[data-slot="${name}"]`);

function applyTheme(theme: HostTheme | undefined): void {
  if (!theme) return;
  const root = document.documentElement;
  root.dataset.scheme = theme.scheme;
  for (const [k, v] of Object.entries(theme.vars)) {
    if (k.startsWith("--")) root.style.setProperty(k, v);
  }
}

/** 同时最多留几条提示；报错、警告多留一会儿（一句话 3 秒读不完，尤其是连着出的时候） */
const TOASTS_KEPT = 4;
const TOAST_MS = { info: 3200, ok: 3200, warn: 6000, danger: 8000 } as const;

function toast(msg: string, level: "info" | "ok" | "warn" | "danger" = "info"): void {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const el = document.createElement("div");
  el.className = `toast ${level}`;
  el.textContent = msg;
  root.appendChild(el);
  while (root.childElementCount > TOASTS_KEPT) root.firstElementChild?.remove();
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    el.style.transition = "opacity 140ms ease-in, transform 140ms ease-in";
    setTimeout(() => el.remove(), 160);
  }, TOAST_MS[level]);
}

function syncShellAttrs(): void {
  const parsed = parseSearchQuery(state.query);
  const active = hasActiveFilters(state.filter, parsed.tags);
  const resetHead = document.getElementById("reset-filters-head");
  if (resetHead) resetHead.hidden = !active && !state.query.trim();
  const clearSearch = document.getElementById("clear-search-btn");
  if (clearSearch) clearSearch.hidden = !state.query;
  const searchKbd = document.getElementById("search-kbd");
  if (searchKbd) searchKbd.hidden = Boolean(state.query);
  // 导入、导出进行中：按钮禁用并标成忙，免得没反应时再点一次
  for (const [id, busy, idle, working] of [
    ["import-btn", state.importing, "导入 Markdown 记忆 (.md)", "正在导入…"],
    ["export-btn", state.exporting, "导出全部记忆（一个 .md 文件）", "正在导出…"],
  ] as const) {
    const btn = document.getElementById(id) as HTMLButtonElement | null;
    if (!btn) continue;
    btn.disabled = busy;
    btn.setAttribute("aria-busy", String(busy));
    btn.title = busy ? working : idle;
  }
}

const currentFacets = () =>
  computeFacetCounts(state.items, state.projects, state.filter, state.query, state.searchHits);

const actions = createActions({
  state,
  getClient: () => client,
  renderList: renderSidebarAndList,
  renderDetail,
  renderModal,
  toast,
});

function renderSidebarAndList(): void {
  syncShellAttrs();
  const activeEl = document.activeElement as HTMLInputElement | null;
  const keepFocusId =
    activeEl && (activeEl.id === "project-filter-input" || activeEl.id === "tag-filter-input")
      ? activeEl.id
      : null;
  // 焦点在列表的某一行上：重画以后还给同一条（不然键盘点开一条，焦点就掉回页面开头）
  const keepRowId = activeEl?.classList.contains("mem-row") ? (activeEl.dataset.selectId ?? null) : null;
  const selStart = keepFocusId ? activeEl?.selectionStart ?? null : null;
  const selEnd = keepFocusId ? activeEl?.selectionEnd ?? null : null;

  const filtersSlot = slot("filters");
  if (filtersSlot) {
    const scrollTop = filtersSlot.scrollTop;
    const facets = currentFacets();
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
      facets,
    });
    filtersSlot.scrollTop = scrollTop;
    if (keepFocusId) {
      const nextInput = document.getElementById(keepFocusId) as HTMLInputElement | null;
      if (nextInput) {
        nextInput.focus();
        if (selStart !== null && selEnd !== null) nextInput.setSelectionRange(selStart, selEnd);
      }
    }
  }

  const list = actions.visibleItems();
  const subbarSlot = slot("list-subbar");
  if (subbarSlot) subbarSlot.innerHTML = renderListSubbar(state.filter, state.projects, list.length, state.query);

  const notice =
    state.listLoading || state.listError
      ? null
      : computeOrganizeNotice(state.items, state.projects, state.limits, state.filter);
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
      error: state.listError,
    });
    if (keepRowId) {
      const row = [...itemsSlot.querySelectorAll<HTMLElement>(".mem-row")].find((r) => r.dataset.selectId === keepRowId);
      row?.focus({ preventScroll: true });
    }
  }
}

function renderProjectsSlotOnly(): void {
  const target = slot("projects-list");
  if (!target) return renderSidebarAndList();
  target.innerHTML = renderProjectsListItems(
    state.projects,
    currentFacets(),
    state.filter,
    state.projectQuery,
    state.projectsExpanded,
  );
  const clearBtn = document.getElementById("clear-project-filter-btn");
  if (clearBtn) clearBtn.hidden = !state.projectQuery;
}

function renderTagsSlotOnly(): void {
  const target = slot("tags-list");
  if (!target) return renderSidebarAndList();
  target.innerHTML = renderTagsListItems(currentFacets(), state.tagQuery, state.tagsExpanded);
  const clearBtn = document.getElementById("clear-tag-filter-btn");
  if (clearBtn) clearBtn.hidden = !state.tagQuery;
}

function renderDetail(): void {
  const pane = slot("detail-pane");
  if (!pane) return;
  pane.innerHTML = renderDetailPane({
    draft: state.draft,
    record: state.record,
    backlinks: state.backlinks,
    versions: state.versions,
    allItems: state.items,
    projects: state.projects,
    hostProjects: state.hostProjects,
    allTags: Object.keys(state.tagMap),
    limits: state.limits,
    previewMode: state.previewMode,
    listLoading: state.listLoading,
    loading: state.detailLoading,
    detailError: state.detailError,
    saving: state.saving,
    error: state.error,
    remoteStale: state.remoteStale,
    conflict: state.conflict,
    budget: state.budget,
  });
}

/** 弹窗打开前焦点在哪：关掉以后还回去（那个元素可能被重画过，按 id / 列表行的 id 再找一次） */
let modalReturn: { el: HTMLElement; id: string; rowId: string | undefined } | null = null;

function restoreModalFocus(): void {
  const back = modalReturn;
  modalReturn = null;
  if (!back) return;
  const el = document.contains(back.el)
    ? back.el
    : back.id
      ? document.getElementById(back.id)
      : back.rowId
        ? ([...appEl.querySelectorAll<HTMLElement>(".mem-row")].find((r) => r.dataset.selectId === back.rowId) ?? null)
        : null;
  el?.focus({ preventScroll: true });
}

function renderModal(): void {
  const root = document.getElementById("modal-root");
  if (!root) return;
  const wasOpen = root.childElementCount > 0;
  if (!state.modal) {
    root.innerHTML = "";
    if (wasOpen) restoreModalFocus();
    return;
  }
  if (!wasOpen) {
    const el = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    modalReturn = el ? { el, id: el.id, rowId: el.dataset.selectId } : null;
  }
  if (state.modal.kind === "delete") {
    root.innerHTML = renderDeleteModal(state.modal.title);
  } else if (state.modal.kind === "discard") {
    root.innerHTML = renderDiscardModal(state.modal.title);
  } else if (state.modal.kind === "renameTag") {
    root.innerHTML = renderRenameTagModal(state.modal.from, state.modal.count, state.limits.tag);
  } else {
    root.innerHTML = renderImportResultModal(state.modal.imported, state.modal.skipped, state.modal.notes);
  }
  // 焦点进弹窗：改名的落在输入框，别的落在不会出事的那个按钮上（取消、继续编辑、知道了）
  const input = root.querySelector<HTMLInputElement>("#rename-tag-input");
  if (input) {
    input.focus();
    input.select();
  } else root.querySelector<HTMLElement>(".modal-card [data-close-modal]")?.focus();
}

function startCreate(): void {
  state.record = null;
  state.links = [];
  state.conflict = false;
  state.backlinks = [];
  state.versions = [];
  state.previewMode = false;
  state.error = null;
  state.detailError = null;
  state.remoteStale = false;
  state.budget = null;
  state.draft = createNewDraft(state.filter, state.projects);
  renderSidebarAndList();
  renderDetail();
  (document.getElementById("input-title") as HTMLInputElement | null)?.focus();
}

async function boot(): Promise<void> {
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
      startCreate,
      reboot: () => void boot(),
      toast,
    });
  }
  renderSidebarAndList();
  renderDetail();

  try {
    const ctx = (await connect()) as PageContext;
    offTheme?.();
    applyTheme(ctx.theme());
    offTheme = ctx.onTheme(applyTheme);

    offChanged?.();
    client = new MemoryClient(ctx);
    offChanged = client.onChanged((e) => {
      // 这个页面自己发起的写入：发起的那个动作自己会重读，不用再刷一遍；
      // 更不能把它当成「别处改了」——以前草稿没保存时点一下带入开关，就冒出「后台已有更新」的横幅
      if (e.own) return;
      pendingChange = mergeChangedIds(pendingChange, e);
      clearTimeout(changedTimer);
      changedTimer = setTimeout(async () => {
        const change = pendingChange;
        pendingChange = undefined;
        await actions.loadList(false);
        const effect = detailEffect(change?.ids ?? null, {
          selectedId: state.selectedId,
          editing: state.draft?.mode === "edit",
          dirty: state.draft?.dirty === true,
        });
        if (effect === "stale") {
          state.remoteStale = true;
          renderDetail();
        } else if (effect === "reload" && state.selectedId) await actions.selectMemory(state.selectedId);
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
