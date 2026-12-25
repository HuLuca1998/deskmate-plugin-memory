/**
 * 「记忆」页全部后台读写动作（list / detail / search / create / patch / setStatus / remove / revert / renameTag / export / import）。
 */
import {
  charCount,
  deriveProjects,
  formatBudgetNotice,
  importRefusal,
  normalizeTag,
  parseSearchQuery,
  selectVisibleItems,
} from "./logic.ts";
import type { MemoryClient } from "./rpc.ts";
import { draftFromRecord, resolveDraftScope, type AppState } from "./state.ts";
import {
  type ExportFile,
  type MemoryListItem,
  type Scope,
} from "./types.ts";

export interface ActionDeps {
  state: AppState;
  getClient: () => MemoryClient | null;
  renderList: () => void;
  renderDetail: () => void;
  renderModal: () => void;
  toast: (msg: string, level?: "info" | "ok" | "warn" | "danger") => void;
}

export function createActions(deps: ActionDeps) {
  const { state, getClient, renderList, renderDetail, renderModal, toast } = deps;
  let searchSeq = 0;
  let detailSeq = 0;
  let listSeq = 0;

  const visibleItems = (): MemoryListItem[] =>
    selectVisibleItems(state.items, state.filter, state.query, state.searchHits);

  async function runSearch(rawQuery: string): Promise<void> {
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
      // 这次没搜成：不能接着用上一个词的命中（高亮已经按新词画了），退回本地匹配
      state.searchHits = null;
      renderList();
      toast(e instanceof Error ? e.message : "搜索失败", "danger");
    }
  }

  async function selectMemory(id: string): Promise<void> {
    const client = getClient();
    if (!client) return;
    const seq = ++detailSeq;
    state.selectedId = id;
    state.previewMode = false;
    state.error = null;
    state.detailError = null;
    state.remoteStale = false;
    state.budget = null;
    state.detailLoading = true;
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
      state.detailError = null;
      renderDetail();
    } catch (e) {
      if (seq !== detailSeq) return;
      state.detailLoading = false;
      state.detailError = e instanceof Error ? e.message : "读取详情失败";
      renderDetail();
    }
  }

  async function loadList(selectFirst = false, showSkeleton = false): Promise<void> {
    const client = getClient();
    if (!client) return;
    if (showSkeleton || state.items.length === 0) {
      state.listLoading = true;
      state.listError = null;
      renderList();
    }
    // 两次叠着发时只认最后发的那次：先发的后回来不能盖掉新的
    const seq = ++listSeq;
    try {
      const res = await client.list();
      if (seq !== listSeq) return;
      state.items = res.items;
      state.projects = deriveProjects(res.items, res.projects);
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
      } else if (state.selectedId && !state.items.some((x) => x.id === state.selectedId)) {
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

  async function jumpToMemory(id: string): Promise<void> {
    const target = state.items.find((x) => x.id === id);
    if (target) {
      if (target.status === "archived" && state.filter.status !== "archived") {
        state.filter.status = "archived";
      } else if (target.status === "active" && state.filter.status === "archived") {
        state.filter.status = "active";
      }
      if (state.filter.scope.type === "project" && target.project !== state.filter.scope.project) {
        state.filter.scope = { type: "all" };
      } else if (state.filter.scope.type === "general" && target.scope !== "general") {
        state.filter.scope = { type: "all" };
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
      if (state.filter.tags.some((t) => !target.tags.includes(t))) {
        state.filter.tags = [];
      }
    }
    await selectMemory(id);
  }

  async function saveDraft(): Promise<void> {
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
    let scope: Scope;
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
      const links = d.links.map((l) => ({ to: l.to, rel: l.rel }));
      const res =
        d.mode === "create"
          ? await client.create({
              kind: d.kind,
              title: d.title,
              ...(d.hook.trim() ? { hook: d.hook } : {}),
              body: d.body,
              tags: d.tags,
              links,
              scope,
              autoload: d.autoload,
              share: d.share,
            })
          : await client.patch({
              id: d.id!,
              kind: d.kind,
              title: d.title,
              hook: d.hook,
              body: d.body,
              tags: d.tags,
              links,
              scope,
              autoload: d.autoload,
              share: d.share,
            });
      state.saving = false;
      const savedBudget = res.budget ?? null;
      state.selectedId = res.memory.id;
      await loadList(false);
      await selectMemory(res.memory.id);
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

  async function toggleAutoload(): Promise<void> {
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
      const res = await client.patch({ id: state.draft.id, autoload: next });
      state.draft.autoload = res.memory.autoload;
      if (state.record) state.record = { ...state.record, autoload: res.memory.autoload, rev: res.memory.rev };
      state.budget = res.budget ?? null;
      if (res.budget) {
        const info = formatBudgetNotice(
          res.budget,
          charCount(state.draft.body) + charCount(state.draft.title) + 40,
        );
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

  async function toggleShare(): Promise<void> {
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
      const res = await client.patch({ id: state.draft.id, share: next });
      state.draft.share = res.memory.share;
      if (state.record) state.record = { ...state.record, share: res.memory.share, rev: res.memory.rev };
      toast(next === "peer" ? "已设为同事的 agent 可用" : "已改为仅自己可用");
      renderDetail();
      void loadList(false);
    } catch (e) {
      toast(e instanceof Error ? e.message : "切换共享状态失败", "danger");
    }
  }

  async function toggleArchive(): Promise<void> {
    const client = getClient();
    if (!client || !state.record) return;
    const nextStatus = state.record.status === "archived" ? "active" : "archived";
    try {
      await client.setStatus(state.record.id, nextStatus);
      toast(nextStatus === "archived" ? "已归档" : "已恢复为活跃", "ok");
      await loadList(false);
      await selectMemory(state.record.id);
    } catch (e) {
      toast(e instanceof Error ? e.message : "操作失败", "danger");
    }
  }

  async function confirmPermanentDelete(): Promise<void> {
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

  async function revertToVersion(rev: number): Promise<void> {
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

  async function confirmRenameTag(rawNew: string): Promise<void> {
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
      if (state.filter.tags.includes(from)) {
        state.filter.tags = [...new Set(state.filter.tags.map((t) => (t === from ? to : t)))];
      }
      toast(`已更新 ${res.changed} 条记忆的标签`, "ok");
      await loadList(false);
      if (state.selectedId && !state.draft?.dirty) await selectMemory(state.selectedId);
    } catch (e) {
      toast(e instanceof Error ? e.message : "改名失败", "danger");
    }
  }

  /** 导出：全部记忆连成一个 Markdown 文件，只下载这一个（以前一条记忆触发一次下载，几百条时浏览器会拦） */
  async function handleExport(): Promise<void> {
    const client = getClient();
    if (!client || state.exporting) return;
    state.exporting = true;
    renderList();
    try {
      const bundle = await client.exportBundle();
      if (!bundle.count) toast("暂无记忆可导出");
      else {
        downloadFile({ name: bundle.name, content: bundle.content });
        toast(`已导出 ${bundle.count} 条记忆到一个文件：${bundle.name}`, "ok");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "导出失败", "danger");
    } finally {
      state.exporting = false;
      renderList();
    }
  }

  async function handleImportFiles(fileList: FileList | null, resetInput: () => void): Promise<void> {
    const client = getClient();
    if (!client || !fileList || fileList.length === 0) return;
    // 上一批还没导完：不收第二批（点了没反应时再点一次，同样的文件就导两遍）
    if (state.importing) return resetInput();
    const picked = Array.from(fileList);
    const refuse = importRefusal(picked.map((f) => ({ name: f.name, size: f.size })));
    if (refuse) {
      toast(refuse, "warn");
      return resetInput();
    }
    state.importing = true;
    renderList();
    try {
      const files: ExportFile[] = [];
      for (const file of picked) files.push({ name: file.name, content: await file.text() });
      const res = await client.importFiles(files);
      await loadList(false);
      const notes = res.notes ?? [];
      if (res.skipped.length > 0 || notes.length > 0) {
        state.modal = { kind: "importResult", imported: res.imported, skipped: res.skipped, notes };
        renderModal();
      } else {
        toast(`已导入 ${res.imported} 条记忆`, "ok");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "导入失败", "danger");
      // 中途存不进去时前面几条已经进去了：把列表读成和后台一致的
      void loadList(false);
    } finally {
      state.importing = false;
      renderList();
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
    handleImportFiles,
  };
}

function downloadFile(file: ExportFile): void {
  const blob = new Blob([file.content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
