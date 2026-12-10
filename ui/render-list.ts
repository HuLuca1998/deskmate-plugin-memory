/**
 * 左栏筛选与中栏列表渲染模板。
 */
import { ICONS, KIND_ICONS } from "./icons.ts";
import {
  computeCounts,
  esc,
  formatAbsoluteTime,
  formatRelativeTime,
  hasActiveFilters,
  KIND_LABELS,
  KIND_SHORT,
  type OrganizeNotice,
} from "./logic.ts";
import {
  KINDS,
  type FilterState,
  type MemoryListItem,
  type ProjectSummary,
} from "./types.ts";

export function renderShell(): string {
  return `
    <aside class="col-filters" aria-label="记忆筛选">
      <div class="filters-head">
        <span class="brand-title">${ICONS.brain}<span>记忆</span></span>
        <button type="button" class="icon-btn xs" id="reset-filters-head" title="重置全部筛选" aria-label="重置全部筛选" hidden>${ICONS.refresh}</button>
      </div>
      <div class="filters-scroll" data-slot="filters"></div>
    </aside>

    <section class="col-list" aria-label="记忆列表">
      <div class="list-toolbar">
        <button type="button" class="icon-btn mobile-filter-btn" id="toggle-filters-btn" title="展开或收起筛选" aria-label="展开或收起筛选">${ICONS.filter}</button>
        <div class="search-box">
          <span class="search-ic">${ICONS.search}</span>
          <input id="search-input" type="search" placeholder="搜索记忆…" autocomplete="off" aria-label="搜索记忆" />
          <button type="button" class="icon-btn xs" id="clear-search-btn" title="清空搜索" aria-label="清空搜索" hidden>${ICONS.close}</button>
        </div>
        <div class="toolbar-actions">
          <button type="button" class="icon-btn" id="import-btn" title="导入 Markdown 记忆 (.md)" aria-label="导入 Markdown 记忆">${ICONS.upload}</button>
          <button type="button" class="icon-btn" id="export-btn" title="导出全部记忆 (.md)" aria-label="导出全部记忆">${ICONS.download}</button>
          <button type="button" class="icon-btn primary" id="create-btn" title="新建记忆" aria-label="新建记忆">${ICONS.plus}</button>
        </div>
      </div>
      <div data-slot="list-subbar"></div>
      <div data-slot="list-notice"></div>
      <div class="list-scroll" data-slot="list-items" role="listbox" aria-label="记忆条目"></div>
    </section>

    <main class="col-detail" data-slot="detail-pane" aria-label="记忆详情"></main>
    <div id="modal-root"></div>
    <div id="toast-root" class="toast-region" aria-live="polite"></div>
  `;
}

export function renderFilters(
  items: MemoryListItem[],
  projects: ProjectSummary[],
  filter: FilterState,
): string {
  const c = computeCounts(items);
  const scopeActive = (t: string, p?: string) =>
    filter.scope.type === t &&
    (t !== "project" || (filter.scope.type === "project" && filter.scope.project === p));

  const projectRows = projects
    .map(
      (p) => `
      <button type="button" class="nav-item ${scopeActive("project", p.id) ? "active" : ""}" data-filter-scope="project" data-project-id="${esc(p.id)}" title="${esc(p.name ? `${p.name} (${p.id})` : p.id)}">
        <span class="nav-icon">${ICONS.folder}</span>
        <span class="nav-text">${esc(p.name ?? p.id)}</span>
        <span class="nav-count mono">${p.count}</span>
      </button>`,
    )
    .join("");

  const kindRows = KINDS.map(
    (k) => `
      <button type="button" class="nav-item ${filter.kind === k ? "active" : ""}" data-filter-kind="${k}">
        <span class="nav-icon">${KIND_ICONS[k] ?? ""}</span>
        <span class="nav-text">${KIND_LABELS[k]}</span>
        <span class="nav-count mono">${c.byKind[k]}</span>
      </button>`,
  ).join("");

  const tagRows = c.tags.length
    ? c.tags
        .map(
          ({ tag, count }) => `
        <div class="tag-row">
          <button type="button" class="nav-item ${filter.tag === tag ? "active" : ""}" data-filter-tag="${esc(tag)}" title="#${esc(tag)}">
            <span class="nav-icon">${ICONS.tag}</span>
            <span class="nav-text">#${esc(tag)}</span>
            <span class="nav-count mono">${count}</span>
          </button>
          <button type="button" class="icon-btn xs tag-rename-btn" data-rename-tag="${esc(tag)}" title="重命名或合并标签 #${esc(tag)}" aria-label="重命名或合并标签 ${esc(tag)}">${ICONS.edit}</button>
        </div>`,
        )
        .join("")
    : `<div class="muted-note" style="padding: 2px 8px;">暂无标签</div>`;

  return `
    <div class="filter-group">
      <div class="filter-label">范围</div>
      <button type="button" class="nav-item ${scopeActive("all") ? "active" : ""}" data-filter-scope="all">
        <span class="nav-icon">${ICONS.layers}</span>
        <span class="nav-text">全部范围</span>
        <span class="nav-count mono">${c.allActive}</span>
      </button>
      <button type="button" class="nav-item ${scopeActive("general") ? "active" : ""}" data-filter-scope="general">
        <span class="nav-icon">${ICONS.globe}</span>
        <span class="nav-text">非项目</span>
        <span class="nav-count mono">${c.generalActive}</span>
      </button>
      ${projectRows}
      <button type="button" class="nav-item peer-toggle ${filter.peerOnly ? "active" : ""}" data-toggle-peer="1" title="只看同事的 agent 来问时可用的记忆">
        <span class="nav-icon">${ICONS.peer}</span>
        <span class="nav-text">仅看可对外</span>
        <span class="nav-count mono">${c.peerActive}</span>
      </button>
    </div>

    <div class="filter-group">
      <div class="filter-label">状态</div>
      <button type="button" class="nav-item ${filter.status === "active" ? "active" : ""}" data-filter-status="active">
        <span class="nav-text">活跃</span>
        <span class="nav-count mono">${c.allActive}</span>
      </button>
      <button type="button" class="nav-item ${filter.status === "archived" ? "active" : ""}" data-filter-status="archived">
        <span class="nav-text">已归档</span>
        <span class="nav-count mono">${c.archived}</span>
      </button>
      <button type="button" class="nav-item ${filter.status === "stale" ? "active" : ""}" data-filter-status="stale">
        <span class="nav-icon">${ICONS.clock}</span>
        <span class="nav-text">90 天没用过</span>
        <span class="nav-count mono">${c.stale}</span>
      </button>
    </div>

    <div class="filter-group">
      <div class="filter-label">种类</div>
      <button type="button" class="nav-item ${filter.kind === "all" ? "active" : ""}" data-filter-kind="all">
        <span class="nav-text">全部种类</span>
        <span class="nav-count mono">${c.allActive}</span>
      </button>
      ${kindRows}
    </div>

    <div class="filter-group">
      <div class="filter-label">来源</div>
      <button type="button" class="nav-item ${filter.source === "all" ? "active" : ""}" data-filter-source="all">
        <span class="nav-text">全部来源</span>
        <span class="nav-count mono">${c.allActive}</span>
      </button>
      <button type="button" class="nav-item ${filter.source === "owner" ? "active" : ""}" data-filter-source="owner">
        <span class="nav-icon">${ICONS.owner}</span>
        <span class="nav-text">我写的</span>
        <span class="nav-count mono">${c.bySource.owner}</span>
      </button>
      <button type="button" class="nav-item ${filter.source === "agent" ? "active" : ""}" data-filter-source="agent">
        <span class="nav-icon">${ICONS.agent}</span>
        <span class="nav-text">AI 写的</span>
        <span class="nav-count mono">${c.bySource.agent}</span>
      </button>
    </div>

    <div class="filter-group">
      <div class="filter-label">标签</div>
      ${tagRows}
    </div>
  `;
}

export function renderListSubbar(
  filter: FilterState,
  projects: ProjectSummary[],
  count: number,
  query: string,
): string {
  const chips: string[] = [];
  if (filter.scope.type === "general") chips.push("非项目");
  else if (filter.scope.type === "project") {
    const p = projects.find((x) => x.id === filter.scope.project);
    chips.push(p?.name ?? filter.scope.project);
  }
  if (filter.status === "archived") chips.push("已归档");
  else if (filter.status === "stale") chips.push("90 天没用过");
  if (filter.kind !== "all") chips.push(KIND_LABELS[filter.kind]);
  if (filter.source === "owner") chips.push("我写的");
  else if (filter.source === "agent") chips.push("AI 写的");
  if (filter.tag) chips.push(`#${filter.tag}`);
  if (filter.peerOnly) chips.push("可对外");

  if (!chips.length && !query.trim()) return "";
  const label = query.trim() ? `匹配 ${count} 条` : `共 ${count} 条`;
  return `
    <div class="list-subbar">
      <div class="subbar-chips">
        <span>${label}</span>
        ${chips.map((ch) => `<span class="filter-chip">${esc(ch)}</span>`).join("")}
      </div>
      ${
        hasActiveFilters(filter)
          ? `<button type="button" class="icon-btn xs" data-reset-filters="1" title="清空筛选" aria-label="清空筛选">${ICONS.close}</button>`
          : ""
      }
    </div>
  `;
}

export function renderNoticeBar(notice: OrganizeNotice | null): string {
  if (!notice) return "";
  return `
    <div class="notice-bar" role="status">
      <span class="notice-bar-msg">${ICONS.alert}<span>${esc(notice.message)}</span></span>
      <button type="button" class="notice-link" data-notice-action="1">${esc(notice.actionLabel)}</button>
    </div>
  `;
}

export function renderListItems(
  items: MemoryListItem[],
  selectedId: string | null,
  hasFiltersOrQuery: boolean,
  loading: boolean,
): string {
  if (loading) {
    return `<div class="empty-pane"><div class="empty-desc">正在读取记忆…</div></div>`;
  }
  if (items.length === 0) {
    if (hasFiltersOrQuery) {
      return `
        <div class="empty-pane">
          ${ICONS.search}
          <div class="empty-title">没有符合条件的记忆</div>
          <div class="empty-desc">换个关键词，或者清空左侧的筛选条件看看。</div>
          <button type="button" class="icon-btn md" data-reset-all="1" title="清空搜索与筛选" aria-label="清空搜索与筛选">${ICONS.refresh}</button>
        </div>
      `;
    }
    return `
      <div class="empty-pane">
        ${ICONS.brain}
        <div class="empty-title">还没有记忆</div>
        <div class="empty-desc">记下你的偏好、项目约定或常用参考，换哪家 agent 都能接着用。</div>
        <button type="button" class="icon-btn md primary" data-start-create="1" title="新建第一条记忆" aria-label="新建第一条记忆">${ICONS.plus}</button>
      </div>
    `;
  }

  return items
    .map((item) => {
      const selected = item.id === selectedId;
      const visibleTags = item.tags.slice(0, 3);
      const extraTags = item.tags.length - visibleTags.length;
      const srcIcon = item.by === "owner" ? ICONS.owner : ICONS.agent;
      const srcTitle = item.by === "owner" ? "我写的" : "AI 写的";
      const relTime = formatRelativeTime(item.updatedAt);
      const absTime = formatAbsoluteTime(item.updatedAt);

      return `
        <button type="button" class="mem-row ${selected ? "selected" : ""}" role="option" aria-selected="${selected}" data-select-id="${esc(item.id)}">
          <div class="mem-row-top">
            <span class="mem-row-title">${esc(item.title)}</span>
            <span class="mem-row-flags">
              ${item.autoload ? `<span class="flag-ic autoload" title="已开启开场带入">${ICONS.autoload}</span>` : ""}
              ${item.share === "peer" ? `<span class="flag-ic peer" title="同事的 agent 来问时可用">${ICONS.peer}</span>` : ""}
              ${item.status === "archived" ? `<span class="flag-pill">已归档</span>` : ""}
            </span>
          </div>
          ${item.hook ? `<div class="mem-row-hook">${esc(item.hook)}</div>` : ""}
          <div class="mem-row-meta">
            <div class="mem-row-tags">
              <span class="kind-pill" data-kind="${item.kind}">${KIND_SHORT[item.kind]}</span>
              ${item.scope === "project" ? `<span class="tag-pill">${esc(item.projectName ?? item.project ?? "项目")}</span>` : ""}
              ${visibleTags.map((t) => `<span class="tag-pill">#${esc(t)}</span>`).join("")}
              ${extraTags > 0 ? `<span class="tag-pill">+${extraTags}</span>` : ""}
            </div>
            <div class="mem-row-right">
              <span class="src-ic" title="${srcTitle}">${srcIcon}</span>
              <time class="mono" title="更新于 ${esc(absTime)}">${esc(relTime)}</time>
            </div>
          </div>
        </button>
      `;
    })
    .join("");
}
