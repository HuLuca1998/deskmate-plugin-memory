/**
 * 左栏筛选与中栏列表渲染模板（对齐 Deskmate 06-ui、07-color、08-motion 规范）。
 */
import { ICONS, KIND_ICONS } from "./icons.ts";
import {
  buildActiveFilterChips,
  computeFacetCounts,
  effectiveTags,
  esc,
  type FacetCounts,
  filterProjectsForSidebar,
  filterTagsForSidebar,
  formatAbsoluteTime,
  formatRelativeTime,
  highlightText,
  KIND_LABELS,
  KIND_SHORT,
  type OrganizeNotice,
  parseSearchQuery,
  PROJECT_COLLAPSE_LIMIT,
  projectDisplayName,
  TAG_COLLAPSE_LIMIT,
} from "./logic.ts";
import {
  KINDS,
  type FilterState,
  type MemoryListItem,
  type ProjectSummary,
  type SearchHit,
} from "./types.ts";

export function renderShell(): string {
  return `
    <aside class="col-filters" aria-label="记忆筛选">
      <div class="filters-head">
        <span class="brand-title">${ICONS.brain}<span>记忆</span></span>
        <button type="button" class="icon-btn xs" id="reset-filters-head" title="清除全部筛选" aria-label="清除全部筛选" hidden>${ICONS.refresh}</button>
      </div>
      <div class="filters-scroll" data-slot="filters"></div>
    </aside>

    <section class="col-list" aria-label="记忆列表">
      <div class="list-toolbar">
        <button type="button" class="icon-btn mobile-filter-btn" id="toggle-filters-btn" title="展开或收起筛选" aria-label="展开或收起筛选">${ICONS.filter}</button>
        <div class="search-box">
          <span class="search-ic">${ICONS.search}</span>
          <input id="search-input" type="search" placeholder="搜索记忆或 #标签…" autocomplete="off" aria-label="搜索记忆" />
          <kbd class="search-kbd" id="search-kbd" aria-hidden="true">/</kbd>
          <button type="button" class="icon-btn xs" id="clear-search-btn" title="清空搜索 (Esc)" aria-label="清空搜索" hidden>${ICONS.close}</button>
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
    <div id="modal-root" class="modal-root"></div>
    <div id="toast-root" class="toast-region" aria-live="polite"></div>
  `;
}

export interface FiltersRenderInput {
  items: MemoryListItem[];
  projects: ProjectSummary[];
  filter: FilterState;
  query: string;
  searchHits: SearchHit[] | null;
  projectQuery: string;
  projectsExpanded: boolean;
  tagQuery: string;
  tagsExpanded: boolean;
  loading: boolean;
  error?: string | null;
  facets?: FacetCounts;
}

export function renderProjectsListItems(
  projects: ProjectSummary[],
  facets: FacetCounts,
  filter: FilterState,
  projectQuery: string,
  projectsExpanded: boolean,
): string {
  const selectedId = filter.scope.type === "project" ? filter.scope.project : null;
  const view = filterProjectsForSidebar(
    projects,
    facets.byProject,
    projectQuery,
    selectedId,
    projectsExpanded,
    PROJECT_COLLAPSE_LIMIT,
  );
  if (view.visible.length === 0 && projectQuery.trim()) {
    return `<div class="sidebar-empty-hint">未找到匹配的项目</div>`;
  }
  const rows = view.visible
    .map((p) => {
      const count = facets.byProject[p.id] ?? 0;
      const active = selectedId === p.id;
      const label = projectDisplayName(p.id, p.name);
      const tooltip = p.name ? `${p.name} (${p.id})` : p.id;
      return `
        <button type="button" class="nav-item ${active ? "active" : ""} ${count === 0 && !active ? "is-zero" : ""}" data-filter-scope="project" data-project-id="${esc(p.id)}" title="${esc(tooltip)}">
          <span class="nav-icon">${ICONS.folder}</span>
          <span class="nav-text">${esc(label)}</span>
          <span class="nav-count num">${count}</span>
        </button>`;
    })
    .join("");

  const toggle =
    !projectQuery.trim() && (view.hiddenCount > 0 || (projectsExpanded && projects.length > PROJECT_COLLAPSE_LIMIT))
      ? `<button type="button" class="nav-item nav-disclosure" data-toggle-projects-expand="1" title="${projectsExpanded ? "收起多余项目" : `展开其余 ${view.hiddenCount} 个项目`}" aria-label="${projectsExpanded ? "收起多余项目" : `展开其余 ${view.hiddenCount} 个项目`}" aria-expanded="${projectsExpanded}">
          <span class="nav-icon">${projectsExpanded ? ICONS.chevronDown : ICONS.chevronRight}</span>
          <span class="nav-text">${projectsExpanded ? "收起项目" : `展开其余 ${view.hiddenCount} 个项目`}</span>
        </button>`
      : "";

  return rows + toggle;
}

export function renderTagsListItems(
  facets: FacetCounts,
  tagQuery: string,
  tagsExpanded: boolean,
): string {
  const view = filterTagsForSidebar(facets.tags, tagQuery, tagsExpanded, TAG_COLLAPSE_LIMIT);
  if (view.visible.length === 0) {
    return `<div class="sidebar-empty-hint">${tagQuery.trim() ? "未找到匹配的标签" : "暂无标签"}</div>`;
  }
  const rows = view.visible
    .map(
      ({ tag, count, selected }) => `
      <div class="tag-row">
        <button type="button" class="nav-item tag-nav ${selected ? "tag-selected" : ""} ${count === 0 && !selected ? "is-zero" : ""}" data-filter-tag="${esc(tag)}" aria-pressed="${selected}" title="#${esc(tag)}">
          <span class="nav-icon">${selected ? ICONS.check : ICONS.tag}</span>
          <span class="nav-text">#${esc(tag)}</span>
          <span class="nav-count num">${count}</span>
        </button>
        <button type="button" class="icon-btn xs tag-rename-btn" data-rename-tag="${esc(tag)}" title="重命名或合并标签 #${esc(tag)}" aria-label="重命名或合并标签 ${esc(tag)}">${ICONS.edit}</button>
      </div>`,
    )
    .join("");

  const toggle =
    !tagQuery.trim() && (view.hiddenCount > 0 || (tagsExpanded && facets.tags.length > TAG_COLLAPSE_LIMIT))
      ? `<button type="button" class="nav-item nav-disclosure" data-toggle-tags-expand="1" title="${tagsExpanded ? "收起多余标签" : `展开其余 ${view.hiddenCount} 个标签`}" aria-label="${tagsExpanded ? "收起多余标签" : `展开其余 ${view.hiddenCount} 个标签`}" aria-expanded="${tagsExpanded}">
          <span class="nav-icon">${tagsExpanded ? ICONS.chevronDown : ICONS.chevronRight}</span>
          <span class="nav-text">${tagsExpanded ? "收起标签" : `展开其余 ${view.hiddenCount} 个标签`}</span>
        </button>`
      : "";

  return rows + toggle;
}

export function renderFilters(input: FiltersRenderInput): string {
  const { items, projects, filter, query, searchHits, projectQuery, projectsExpanded, tagQuery, tagsExpanded, loading } =
    input;

  if (loading && items.length === 0) {
    return `
      <div class="filter-group" aria-hidden="true">
        <div class="skel-bar skel-label"></div>
        <div class="skel-nav"></div>
        <div class="skel-nav short"></div>
        <div class="skel-nav"></div>
      </div>
      <div class="filter-group" aria-hidden="true">
        <div class="skel-bar skel-label"></div>
        <div class="skel-nav short"></div>
        <div class="skel-nav"></div>
      </div>
      <div class="filter-group" aria-hidden="true">
        <div class="skel-bar skel-label"></div>
        <div class="skel-nav"></div>
        <div class="skel-nav short"></div>
      </div>
    `;
  }

  // 一条记忆都没有时：收起所有计数为 0 的分组，只留「全部」，避免满屏 0 的噪音
  if (items.length === 0) {
    return `
      <div class="filter-group">
        <button type="button" class="nav-item active" data-filter-scope="all">
          <span class="nav-icon">${ICONS.layers}</span>
          <span class="nav-text">全部</span>
          <span class="nav-count num">0</span>
        </button>
      </div>
      <div class="sidebar-quiet-note">${input.error ? "记忆列表读取失败，重试后会自动展开筛选。" : "有了记忆后，这里会按项目、状态、种类和标签自动展开筛选。"}</div>
    `;
  }

  const facets = input.facets ?? computeFacetCounts(items, projects, filter, query, searchHits);
  const scopeActive = (t: string) => filter.scope.type === t;
  const showProjectSearch = projects.length > PROJECT_COLLAPSE_LIMIT;

  const kindTotal = KINDS.reduce((acc, k) => acc + facets.byKind[k], 0);
  const kindRows = KINDS.map((k) => {
    const count = facets.byKind[k];
    const active = filter.kind === k;
    return `
      <button type="button" class="nav-item ${active ? "active" : ""} ${count === 0 && !active ? "is-zero" : ""}" data-filter-kind="${k}">
        <span class="nav-icon">${KIND_ICONS[k] ?? ""}</span>
        <span class="nav-text">${KIND_LABELS[k]}</span>
        <span class="nav-count num">${count}</span>
      </button>`;
  }).join("");

  const hasTags = facets.tags.length > 0;
  const hasAnyStatusExtra = facets.status.archived > 0 || facets.status.stale > 0 || filter.status !== "active";
  const hasSourceSplit = facets.bySource.owner > 0 || facets.bySource.agent > 0 || filter.source !== "all";

  return `
    <div class="filter-group">
      <div class="filter-label-row">
        <span class="filter-label">范围</span>
        ${projects.length > 0 ? `<span class="filter-label-meta num">${projects.length} 项目</span>` : ""}
      </div>
      <button type="button" class="nav-item ${scopeActive("all") ? "active" : ""}" data-filter-scope="all">
        <span class="nav-icon">${ICONS.layers}</span>
        <span class="nav-text">全部</span>
        <span class="nav-count num">${facets.scopeAll}</span>
      </button>
      <button type="button" class="nav-item ${scopeActive("general") ? "active" : ""} ${facets.scopeGeneral === 0 && !scopeActive("general") ? "is-zero" : ""}" data-filter-scope="general">
        <span class="nav-icon">${ICONS.globe}</span>
        <span class="nav-text">非项目</span>
        <span class="nav-count num">${facets.scopeGeneral}</span>
      </button>
      ${
        showProjectSearch
          ? `<div class="mini-search-box">
              <span class="mini-search-ic">${ICONS.search}</span>
              <input id="project-filter-input" type="search" value="${esc(projectQuery)}" placeholder="筛选项目…" autocomplete="off" aria-label="筛选项目" />
              <button type="button" class="icon-btn xs mini-clear-btn" id="clear-project-filter-btn" title="清空项目筛选" aria-label="清空项目筛选" ${projectQuery ? "" : "hidden"}>${ICONS.closeSm}</button>
            </div>`
          : ""
      }
      <div class="filter-sublist" data-slot="projects-list">
        ${renderProjectsListItems(projects, facets, filter, projectQuery, projectsExpanded)}
      </div>
      <button type="button" class="nav-item peer-toggle ${filter.peerOnly ? "active" : ""} ${facets.peerOnly === 0 && !filter.peerOnly ? "is-zero" : ""}" data-toggle-peer="1" aria-pressed="${filter.peerOnly}" title="只看同事的 agent 来问时可用的记忆">
        <span class="nav-icon">${ICONS.peer}</span>
        <span class="nav-text">仅看可对外</span>
        <span class="nav-count num">${facets.peerOnly}</span>
      </button>
    </div>

    <div class="filter-group ${hasAnyStatusExtra ? "" : "is-collapsed-group"}">
      <div class="filter-label">状态</div>
      <button type="button" class="nav-item ${filter.status === "active" ? "active" : ""} ${facets.status.active === 0 && filter.status !== "active" ? "is-zero" : ""}" data-filter-status="active">
        <span class="nav-text">活跃</span>
        <span class="nav-count num">${facets.status.active}</span>
      </button>
      <button type="button" class="nav-item ${filter.status === "archived" ? "active" : ""} ${facets.status.archived === 0 && filter.status !== "archived" ? "is-zero" : ""}" data-filter-status="archived">
        <span class="nav-text">已归档</span>
        <span class="nav-count num">${facets.status.archived}</span>
      </button>
      <button type="button" class="nav-item ${filter.status === "stale" ? "active" : ""} ${facets.status.stale === 0 && filter.status !== "stale" ? "is-zero" : ""}" data-filter-status="stale">
        <span class="nav-icon">${ICONS.clock}</span>
        <span class="nav-text">90 天没用过</span>
        <span class="nav-count num">${facets.status.stale}</span>
      </button>
    </div>

    <div class="filter-group ${kindTotal === 0 && filter.kind === "all" ? "is-collapsed-group" : ""}">
      <div class="filter-label">种类</div>
      <button type="button" class="nav-item ${filter.kind === "all" ? "active" : ""}" data-filter-kind="all">
        <span class="nav-text">全部种类</span>
        <span class="nav-count num">${facets.kindAll}</span>
      </button>
      ${kindRows}
    </div>

    <div class="filter-group ${hasSourceSplit ? "" : "is-collapsed-group"}">
      <div class="filter-label">来源</div>
      <button type="button" class="nav-item ${filter.source === "all" ? "active" : ""}" data-filter-source="all">
        <span class="nav-text">全部来源</span>
        <span class="nav-count num">${facets.sourceAll}</span>
      </button>
      <button type="button" class="nav-item ${filter.source === "owner" ? "active" : ""} ${facets.bySource.owner === 0 && filter.source !== "owner" ? "is-zero" : ""}" data-filter-source="owner">
        <span class="nav-icon">${ICONS.owner}</span>
        <span class="nav-text">我写的</span>
        <span class="nav-count num">${facets.bySource.owner}</span>
      </button>
      <button type="button" class="nav-item ${filter.source === "agent" ? "active" : ""} ${facets.bySource.agent === 0 && filter.source !== "agent" ? "is-zero" : ""}" data-filter-source="agent">
        <span class="nav-icon">${ICONS.agent}</span>
        <span class="nav-text">AI 写的</span>
        <span class="nav-count num">${facets.bySource.agent}</span>
      </button>
    </div>

    ${
      hasTags
        ? `<div class="filter-group">
            <div class="filter-label-row">
              <span class="filter-label">标签</span>
              <span class="filter-label-meta num">${facets.tags.length}</span>
            </div>
            <div class="mini-search-box">
              <span class="mini-search-ic">${ICONS.search}</span>
              <input id="tag-filter-input" type="search" value="${esc(tagQuery)}" placeholder="筛选标签…" autocomplete="off" aria-label="筛选标签" />
              <button type="button" class="icon-btn xs mini-clear-btn" id="clear-tag-filter-btn" title="清空标签筛选" aria-label="清空标签筛选" ${tagQuery ? "" : "hidden"}>${ICONS.closeSm}</button>
            </div>
            <div class="filter-sublist" data-slot="tags-list">
              ${renderTagsListItems(facets, tagQuery, tagsExpanded)}
            </div>
          </div>`
        : ""
    }
  `;
}

export function renderListSubbar(
  filter: FilterState,
  projects: ProjectSummary[],
  count: number,
  query: string,
): string {
  const chips = buildActiveFilterChips(filter, projects, query);
  const parsed = parseSearchQuery(query);
  if (chips.length === 0 && !parsed.text) return "";
  const label = parsed.text ? `匹配 ${count} 条` : `共 ${count} 条`;

  return `
    <div class="list-subbar">
      <div class="subbar-chips">
        <span class="subbar-count num">${label}</span>
        ${chips
          .map(
            (ch) => `
          <span class="filter-chip">
            <span class="filter-chip-text">${esc(ch.label)}</span>
            <button type="button" class="chip-remove-btn" data-remove-chip-kind="${ch.kind}" data-remove-chip-value="${esc(ch.value)}" title="移除筛选：${esc(ch.label)}" aria-label="移除筛选：${esc(ch.label)}">${ICONS.closeSm}</button>
          </span>`,
          )
          .join("")}
      </div>
      ${
        chips.length > 0 || parsed.text
          ? `<button type="button" class="icon-btn xs" data-reset-all="1" title="清除全部筛选与搜索" aria-label="清除全部筛选与搜索">${ICONS.close}</button>`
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

function renderListSkeletons(): string {
  const widths = [
    ["62%", "94%", "74%"],
    ["48%", "88%", "60%"],
    ["70%", "96%", "68%"],
    ["54%", "85%", "52%"],
    ["66%", "91%", "70%"],
    ["50%", "80%", "58%"],
  ];
  return `
    <div class="skeleton-list" aria-label="正在读取记忆" aria-busy="true">
      ${widths
        .map(
          ([w1, w2, w3]) => `
        <div class="skel-card">
          <div class="skel-bar skel-title" style="width:${w1}"></div>
          <div class="skel-bar skel-line" style="width:${w2}"></div>
          <div class="skel-bar skel-line" style="width:${w3}"></div>
          <div class="skel-meta">
            <span class="skel-pill"></span>
            <span class="skel-pill wide"></span>
            <span class="skel-pill time"></span>
          </div>
        </div>`,
        )
        .join("")}
    </div>
  `;
}

export interface ListItemsRenderInput {
  items: MemoryListItem[];
  totalCount: number;
  selectedId: string | null;
  filter: FilterState;
  query: string;
  loading: boolean;
  error: string | null;
}

export function renderListItems(input: ListItemsRenderInput): string {
  const { items, totalCount, selectedId, filter, query, loading, error } = input;
  if (loading) return renderListSkeletons();

  if (error) {
    return `
      <div class="empty-pane" role="alert">
        <div class="empty-icon-badge danger">${ICONS.alert}</div>
        <div class="empty-title">读取记忆失败</div>
        <div class="empty-desc">${esc(error)}</div>
        <button type="button" class="icon-btn md secondary" id="retry-list-btn" title="重试读取记忆" aria-label="重试读取记忆">${ICONS.refresh}</button>
      </div>
    `;
  }

  const parsed = parseSearchQuery(query);
  const activeTags = new Set(effectiveTags(filter, parsed.tags));

  if (items.length === 0) {
    if (totalCount > 0) {
      return `
        <div class="empty-pane">
          <div class="empty-icon-badge">${ICONS.search}</div>
          <div class="empty-title">没有符合条件的记忆</div>
          <div class="empty-desc">换个关键词，或者清除当前的筛选条件看看。</div>
          <button type="button" class="icon-btn md secondary" data-reset-all="1" title="清除全部筛选与搜索" aria-label="清除全部筛选与搜索">${ICONS.refresh}</button>
        </div>
      `;
    }
    return `
      <div class="empty-pane">
        <div class="empty-icon-badge primary">${ICONS.brain}</div>
        <div class="empty-title">还没有记忆</div>
        <div class="empty-desc">对话时 agent 会自动记下你的偏好和项目约定，你也可以随时亲手写一条。</div>
        <button type="button" class="icon-btn md primary" data-start-create="1" title="新建记忆" aria-label="新建记忆">${ICONS.plus}</button>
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
      const titleHtml = highlightText(item.title, parsed.text);
      const hookHtml = item.hook ? highlightText(item.hook, parsed.text) : "";
      const projLabel = item.scope === "project" && item.project ? projectDisplayName(item.project, item.projectName) : "";

      return `
        <button type="button" class="mem-row ${selected ? "selected" : ""}" role="option" aria-selected="${selected}" data-select-id="${esc(item.id)}">
          <div class="mem-row-top">
            <span class="mem-row-title">${titleHtml}</span>
            <span class="mem-row-flags">
              ${item.autoload ? `<span class="flag-ic autoload" title="已开启开场带入">${ICONS.autoload}</span>` : ""}
              ${item.share === "peer" ? `<span class="flag-ic peer" title="同事的 agent 来问时可用">${ICONS.peer}</span>` : ""}
              ${item.status === "archived" ? `<span class="flag-pill">已归档</span>` : ""}
            </span>
          </div>
          ${hookHtml ? `<div class="mem-row-hook">${hookHtml}</div>` : ""}
          <div class="mem-row-meta">
            <div class="mem-row-tags">
              <span class="kind-pill" data-kind="${item.kind}">${KIND_SHORT[item.kind]}</span>
              ${projLabel ? `<span class="tag-pill project-pill">${esc(projLabel)}</span>` : ""}
              ${visibleTags
                .map((t) => `<span class="tag-pill ${activeTags.has(t) ? "tag-hit" : ""}">#${esc(t)}</span>`)
                .join("")}
              ${extraTags > 0 ? `<span class="tag-pill num">+${extraTags}</span>` : ""}
            </div>
            <div class="mem-row-right">
              <span class="src-ic" title="${srcTitle}">${srcIcon}</span>
              <time class="num" title="更新于 ${esc(absTime)}">${esc(relTime)}</time>
            </div>
          </div>
        </button>
      `;
    })
    .join("");
}
