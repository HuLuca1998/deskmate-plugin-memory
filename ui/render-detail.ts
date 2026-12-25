/**
 * 右栏详情/编辑区与模态框渲染模板（计数与时间使用界面字体 + tabular-nums）。
 */
import { ICONS } from "./icons.ts";
import {
  archivedReasonLabel,
  charCount,
  esc,
  formatAbsoluteTime,
  formatBudgetNotice,
  KIND_LABELS,
  renderMarkdownPreview,
  scopeOptions,
} from "./logic.ts";
import type { DraftMemory } from "./state.ts";
import {
  KINDS,
  type Backlink,
  type BudgetInfo,
  type HostProject,
  type Limits,
  type MemoryListItem,
  type MemoryRecord,
  type ProjectSummary,
  type VersionSummary,
} from "./types.ts";

export interface DetailRenderState {
  draft: DraftMemory | null;
  record: MemoryRecord | null;
  backlinks: Backlink[];
  versions: VersionSummary[];
  allItems: MemoryListItem[];
  projects: ProjectSummary[];
  hostProjects: HostProject[];
  allTags: string[];
  limits: Limits;
  previewMode: boolean;
  listLoading: boolean;
  loading: boolean;
  detailError: string | null;
  saving: boolean;
  error: string | null;
  remoteStale: boolean;
  conflict: boolean;
  budget: BudgetInfo | null;
}

function counterClass(len: number, max: number): string {
  if (len > max) return "char-counter num over";
  if (len >= Math.floor(max * 0.85)) return "char-counter num warn";
  return "char-counter num";
}

function renderBudgetHtml(budget: BudgetInfo | null, approxChars: number): string {
  if (!budget) return "";
  const info = formatBudgetNotice(budget, approxChars);
  const ratio = Math.min(1, budget.used / Math.max(1, budget.limit));
  return `
    <div class="inline-banner ${info.level}">
      <div class="budget-bar-wrap" style="flex:1;">
        <span class="banner-text">${ICONS.autoload}<span>${esc(info.text)}</span></span>
        <div class="budget-track">
          <div class="budget-fill ${info.level}" style="transform: scaleX(${ratio.toFixed(4)})"></div>
        </div>
      </div>
    </div>
  `;
}

function renderLinksCard(
  draft: DraftMemory,
  allItems: MemoryListItem[],
  limits: Limits,
  titleById: (id: string) => string | undefined,
): string {
  const linkedIds = new Set(draft.links.map((l) => l.to));
  const candidates = allItems.filter(
    (x) => x.id !== draft.id && !linkedIds.has(x.id) && x.status === "active",
  );
  return `
    <div class="section-card">
      <div class="section-title">
        <span class="section-title-left">${ICONS.link}<span>关联记忆</span></span>
        <span class="muted-note num">${draft.links.length} / ${limits.links}</span>
      </div>
      ${
        draft.links.length
          ? `<div class="rel-list">
              ${draft.links
                .map(
                  (l) => `
                <div class="rel-row">
                  <button type="button" class="rel-jump" data-jump-id="${esc(l.to)}" title="打开 ${esc(l.to)}">
                    <span class="rel-badge ${l.rel === "supersedes" ? "supersedes" : ""}">${l.rel === "supersedes" ? "取代" : "相关"}</span>
                    <span class="rel-jump-title">${esc(l.title ?? titleById(l.to) ?? l.to)}</span>
                    <span class="muted-note mono">${esc(l.to)}</span>
                  </button>
                  <button type="button" class="icon-btn xs" data-remove-link="${esc(l.to)}" data-remove-rel="${l.rel}" title="移除关联" aria-label="移除关联">${ICONS.close}</button>
                </div>`,
                )
                .join("")}
            </div>`
          : `<div class="muted-note">暂无关联，正文里的 [[m-xxxxxx]] 保存后也会自动记入这里。</div>`
      }
      ${
        draft.links.length < limits.links && candidates.length > 0
          ? `<div class="link-add-row">
              <select id="link-target-select" class="select-input" aria-label="选择要关联的记忆">
                <option value="">选择一条记忆添加关联…</option>
                ${candidates.map((c) => `<option value="${esc(c.id)}">${esc(c.title)} (${esc(c.id)})</option>`).join("")}
              </select>
              <select id="link-rel-select" class="select-input link-rel-select" aria-label="关联类型">
                <option value="related">相关</option>
                <option value="supersedes">取代</option>
              </select>
              <button type="button" class="icon-btn" id="add-link-btn" title="添加关联" aria-label="添加关联">${ICONS.plus}</button>
            </div>`
          : ""
      }
    </div>
  `;
}

function renderBacklinksAndHistory(
  backlinks: Backlink[],
  versions: VersionSummary[],
  limits: Limits,
): string {
  return `
    <div class="section-card">
      <div class="section-title">
        <span class="section-title-left">${ICONS.arrowUpRight}<span>被谁关联</span></span>
        <span class="muted-note num">${backlinks.length}</span>
      </div>
      ${
        backlinks.length
          ? `<div class="rel-list">
              ${backlinks
                .map(
                  (b) => `
                <div class="rel-row">
                  <button type="button" class="rel-jump" data-jump-id="${esc(b.id)}" title="打开 ${esc(b.id)}">
                    <span class="rel-jump-title">${esc(b.title)}</span>
                    <span class="muted-note mono">${esc(b.id)}</span>
                  </button>
                </div>`,
                )
                .join("")}
            </div>`
          : `<div class="muted-note">还没有其他记忆关联到这一条。</div>`
      }
    </div>
    <div class="section-card">
      <div class="section-title">
        <span class="section-title-left">${ICONS.history}<span>历史版本</span></span>
        <span class="muted-note num">保留最近 ${limits.history} 版</span>
      </div>
      ${
        versions.length
          ? `<div class="rel-list">
              ${[...versions]
                .reverse()
                .map(
                  (v) => `
                <div class="ver-row">
                  <div class="ver-main">
                    <span class="ver-rev num">v${v.rev}</span>
                    <span class="ver-title" title="${esc(v.title)}">${esc(v.title)}</span>
                  </div>
                  <span class="ver-meta" title="这一版是谁、什么时候写的">${v.by === "owner" ? "我 · " : v.by === "agent" ? "AI · " : ""}<span class="num">${esc(formatAbsoluteTime(v.at))}</span></span>
                  <button type="button" class="icon-btn xs" data-revert-rev="${v.rev}" title="回退到 v${v.rev}" aria-label="回退到版本 ${v.rev}">${ICONS.revert}</button>
                </div>`,
                )
                .join("")}
            </div>`
          : `<div class="muted-note">这条记忆还没有更早的历史版本。</div>`
      }
    </div>
  `;
}

function renderDetailSkeleton(): string {
  return `
    <div class="detail-topbar">
      <div class="detail-top-left">
        <div class="skel-bar" style="width:84px;height:20px;"></div>
        <div class="skel-bar" style="width:120px;height:14px;"></div>
      </div>
    </div>
    <div class="detail-scroll" aria-busy="true" aria-label="正在加载记忆详情">
      <div class="skel-bar" style="width:42%;height:32px;"></div>
      <div class="skel-bar" style="width:76%;height:28px;"></div>
      <div class="skel-bar" style="width:100%;height:150px;"></div>
      <div class="skel-bar" style="width:100%;height:120px;"></div>
    </div>
  `;
}

export function renderDetailPane(state: DetailRenderState): string {
  const { draft, record, backlinks, versions, allItems, projects, allTags, limits } = state;

  if ((state.loading || state.listLoading) && !draft) {
    return renderDetailSkeleton();
  }

  if (state.detailError && !draft) {
    return `
      <div class="detail-topbar"></div>
      <div class="empty-pane" role="alert">
        <div class="empty-icon-badge danger">${ICONS.alert}</div>
        <div class="empty-title">读取记忆详情失败</div>
        <div class="empty-desc">${esc(state.detailError)}</div>
        <button type="button" class="icon-btn md secondary" id="retry-detail-btn" title="重试读取详情" aria-label="重试读取详情">${ICONS.refresh}</button>
      </div>
    `;
  }

  if (!draft) {
    const emptyRepo = allItems.length === 0;
    return `
      <div class="detail-topbar"></div>
      <div class="empty-pane">
        <div class="empty-icon-badge">${ICONS.brain}</div>
        <div class="empty-title">${emptyRepo ? "在这里查看或编辑记忆" : "选择一条记忆查看或编辑"}</div>
        <div class="empty-desc">${emptyRepo ? "点左侧新建按钮亲手写一条，或在对话中让 agent 帮你自动记下。" : "也可以点上方加号，亲手写一条新的记忆。"}</div>
      </div>
    `;
  }

  const isCreate = draft.mode === "create";
  const isArchived = record?.status === "archived";
  const titleLen = charCount(draft.title);
  const hookLen = charCount(draft.hook);
  const bodyLen = charCount(draft.body);
  const canSave = !state.saving && (isCreate || draft.dirty);
  const sourceText = isCreate
    ? "新建 · 我写的"
    : record?.source.by === "agent"
      ? `AI 写的${record.source.agent ? ` · ${record.source.agent}` : ""}`
      : "我写的";

  const scopeValue = draft.customScope
    ? "__custom__"
    : draft.scope.type === "project"
      ? `project:${draft.scope.project}`
      : "general";

  const scopeProjects = scopeOptions(
    projects,
    state.hostProjects,
    draft.scope.type === "project"
      ? { id: draft.scope.project, ...(draft.scope.name ? { name: draft.scope.name } : {}) }
      : undefined,
  );
  // 宿主给了项目清单就不用手填项目号了；给不了（老宿主）才留着「自定义项目」这条退路
  const allowCustom = state.hostProjects.length === 0 || draft.customScope;
  const archived = isArchived ? archivedReasonLabel(record?.archivedReason, (id) => allItems.find((x) => x.id === id)?.title) : null;

  const titleById = (id: string) =>
    allItems.find((x) => x.id === id)?.title ?? draft.links.find((l) => l.to === id)?.title;

  return `
    <div class="detail-topbar">
      <div class="detail-top-left">
        ${
          isCreate
            ? `<span class="id-chip">新建记忆</span>`
            : `<button type="button" class="id-chip mono" data-copy-ref="${esc(draft.id ?? "")}" title="点击复制引用 [[${esc(draft.id ?? "")}]]">${ICONS.copy}<span>${esc(draft.id ?? "")}</span></button>`
        }
        <span class="detail-meta-inline">
          ${record ? `<span class="num">v${record.rev}</span><span>·</span>` : ""}
          <span>${esc(sourceText)}</span>
          ${record ? `<span>·</span><span class="num" title="上次使用：${esc(formatAbsoluteTime(record.lastUsedAt) || "从未")}">用过 ${record.useCount} 次</span>` : ""}
        </span>
      </div>
      <div class="detail-actions">
        <button type="button" class="icon-btn ${state.previewMode ? "active" : ""}" id="toggle-preview-btn" title="${state.previewMode ? "返回编辑正文" : "预览 Markdown 与关联链接"}" aria-label="${state.previewMode ? "返回编辑正文" : "预览正文"}">${state.previewMode ? ICONS.edit : ICONS.eye}</button>
        ${
          isCreate || draft.dirty
            ? `<button type="button" class="icon-btn" id="discard-btn" title="${isCreate ? "取消新建" : "放弃未保存修改"}" aria-label="${isCreate ? "取消新建" : "放弃未保存修改"}">${isCreate ? ICONS.close : ICONS.undo}</button>`
            : ""
        }
        <button type="button" class="icon-btn ${canSave ? "primary" : ""}" id="save-btn" ${canSave ? "" : "disabled"} title="${isCreate ? "保存新记忆 (⌘S)" : "保存修改 (⌘S)"}" aria-label="${isCreate ? "保存新记忆" : "保存修改"}">${ICONS.save}</button>
        ${
          !isCreate
            ? `
            <span class="v-sep" aria-hidden="true"></span>
            <button type="button" class="icon-btn" id="archive-toggle-btn" title="${isArchived ? "恢复为活跃" : "归档这条记忆"}" aria-label="${isArchived ? "恢复为活跃" : "归档这条记忆"}">${isArchived ? ICONS.archiveRestore : ICONS.archive}</button>
            ${isArchived ? `<button type="button" class="icon-btn destructive" id="delete-btn" title="永久删除这条已归档记忆" aria-label="永久删除">${ICONS.trash}</button>` : ""}
          `
            : ""
        }
      </div>
    </div>

    <div class="detail-scroll">
      ${state.error ? `<div class="inline-banner danger" role="alert"><span class="banner-text">${ICONS.alert}<span>${esc(state.error)}</span></span></div>` : ""}
      ${
        state.detailError
          ? `<div class="inline-banner danger" role="alert">
              <span class="banner-text">${ICONS.alert}<span>${esc(state.detailError)}</span></span>
              <button type="button" class="icon-btn xs" id="retry-detail-btn" title="重试读取详情" aria-label="重试读取详情">${ICONS.refresh}</button>
            </div>`
          : ""
      }
      ${
        state.remoteStale || state.conflict
          ? `<div class="inline-banner info wrap" role="alert">
              <span class="banner-text">${ICONS.refresh}<span>${
                state.conflict
                  ? "还没保存：这条记忆刚在别处改过（比如 agent 写了新内容）。"
                  : "这条记忆在别处改过了，你这边还有没保存的修改。"
              }</span></span>
              <span class="banner-actions">
                <button type="button" class="text-btn sm" id="reload-detail-btn" title="换成别处改过的最新内容，你没保存的修改会丢掉">载入最新的，放弃我的修改</button>
                <button type="button" class="text-btn sm" id="force-save-btn" title="只把你改过的那几项写上去，别处改的其余内容不动">仍然保存我的</button>
              </span>
            </div>`
          : ""
      }
      ${
        isArchived
          ? `<div class="inline-banner warn" role="status">
              <span class="banner-text">${ICONS.archive}<span>已归档，agent 搜不到这条${
                archived
                  ? `（${esc(archived.text)}${
                      archived.jumpId
                        ? `：<button type="button" class="wiki-link" data-jump-id="${esc(archived.jumpId)}" title="打开取代它的那条">${esc(archived.jumpTitle ?? archived.jumpId)}</button>`
                        : ""
                    }）`
                  : ""
              }。</span></span>
              <button type="button" class="icon-btn xs" id="restore-inline-btn" title="恢复为活跃" aria-label="恢复为活跃">${ICONS.archiveRestore}</button>
            </div>`
          : ""
      }

      <div class="field-group">
        <div class="field-head">
          <label class="field-label" for="input-title">标题</label>
          <span id="counter-title" class="${counterClass(titleLen, limits.title)}">${titleLen} / ${limits.title}</span>
        </div>
        <input id="input-title" class="text-input title-input" type="text" value="${esc(draft.title)}" placeholder="一句话名字，如「别关正式版」" />
      </div>

      <div class="field-group">
        <div class="field-head">
          <label class="field-label" for="input-hook">摘要</label>
          <span id="counter-hook" class="${counterClass(hookLen, limits.hook)}">${hookLen} / ${limits.hook}</span>
        </div>
        <input id="input-hook" class="text-input" type="text" value="${esc(draft.hook)}" placeholder="什么时候用得上（可留空，自动取正文首行）" />
      </div>

      <div class="field-group">
        <div class="field-head">
          <label class="field-label" for="input-body">正文（Markdown）</label>
          <span id="counter-body" class="${counterClass(bodyLen, limits.body)}">${bodyLen} / ${limits.body}</span>
        </div>
        ${
          state.previewMode
            ? `<div class="md-preview">${draft.body.trim() ? renderMarkdownPreview(draft.body, titleById) : '<span class="muted-note">暂无正文内容</span>'}</div>`
            : `<textarea id="input-body" class="body-textarea" placeholder="先写事实，再写为什么和怎么用；可用 [[m-xxxxxx]] 关联其他记忆">${esc(draft.body)}</textarea>`
        }
      </div>

      <div class="props-card">
        <div class="props-grid">
          <div class="field-group">
            <label class="field-label" for="select-kind">种类</label>
            <select id="select-kind" class="select-input">
              ${KINDS.map((k) => `<option value="${k}" ${draft.kind === k ? "selected" : ""}>${KIND_LABELS[k]} (${k})</option>`).join("")}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="select-scope">范围</label>
            <select id="select-scope" class="select-input">
              <option value="general" ${scopeValue === "general" ? "selected" : ""}>非项目（任意对话可读）</option>
              ${scopeProjects.map((p) => `<option value="project:${esc(p.id)}" ${scopeValue === `project:${p.id}` ? "selected" : ""}>项目：${esc(p.label)}</option>`).join("")}
              ${allowCustom ? `<option value="__custom__" ${scopeValue === "__custom__" ? "selected" : ""}>自定义项目…</option>` : ""}
            </select>
            ${
              draft.customScope
                ? `<div class="scope-custom-row">
                    <input id="input-scope-id" class="text-input mono" type="text" value="${esc(draft.customProjectId)}" placeholder="项目 ID（如 p_app）" />
                    <input id="input-scope-name" class="text-input" type="text" value="${esc(draft.customProjectName)}" placeholder="项目名称（显示用）" />
                  </div>`
                : ""
            }
          </div>
        </div>

        <div class="switch-row">
          <div class="switch-info">
            <span class="switch-title">${ICONS.autoload}<span>开场带入</span></span>
            <span class="switch-desc">对话第一轮自动带给 agent，整段合计 ≤ <span class="num">${limits.autoload}</span> 字</span>
          </div>
          <button type="button" class="switch" id="switch-autoload" role="switch" aria-checked="${draft.autoload}" aria-label="开场带入" title="${draft.autoload ? "关闭开场带入" : "开启开场带入"}">
            <span class="switch-thumb"></span>
          </button>
        </div>

        ${renderBudgetHtml(state.budget, bodyLen + titleLen + 40)}

        <div class="switch-row">
          <div class="switch-info">
            <span class="switch-title">${draft.share === "peer" ? ICONS.peer : ICONS.lock}<span>可对外</span></span>
            <span class="switch-desc">${draft.share === "peer" ? "同事的 agent 来问时可以使用这条记忆" : "仅自己使用，不对外回答"}</span>
          </div>
          <button type="button" class="switch" id="switch-share" role="switch" aria-checked="${draft.share === "peer"}" aria-label="可对外" title="${draft.share === "peer" ? "改为仅自己可用" : "允许同事的 agent 使用"}">
            <span class="switch-thumb"></span>
          </button>
        </div>

        <div class="field-group">
          <div class="field-head">
            <label class="field-label" for="tag-input">标签</label>
            <span class="char-counter num">${draft.tags.length} / ${limits.tags}</span>
          </div>
          <div class="tags-editor">
            ${draft.tags.map((t) => `<span class="tag-chip">#${esc(t)}<button type="button" data-remove-tag="${esc(t)}" title="移除标签 #${esc(t)}" aria-label="移除标签 ${esc(t)}">${ICONS.closeSm}</button></span>`).join("")}
            <input id="tag-input" class="tag-inline-input" list="tag-suggestions" placeholder="${draft.tags.length >= limits.tags ? "已达上限" : "输入标签后回车…"}" ${draft.tags.length >= limits.tags ? "disabled" : ""} />
            <datalist id="tag-suggestions">
              ${allTags.filter((t) => !draft.tags.includes(t)).map((t) => `<option value="${esc(t)}"></option>`).join("")}
            </datalist>
          </div>
        </div>
      </div>

      ${renderLinksCard(draft, allItems, limits, titleById)}
      ${!isCreate ? renderBacklinksAndHistory(backlinks, versions, limits) : ""}
    </div>
  `;
}

export function renderDeleteModal(title: string): string {
  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="del-modal-title">
        <h3 id="del-modal-title" class="modal-title">永久删除这条记忆？</h3>
        <p class="modal-desc">即将永久删除「<strong>${esc(title)}</strong>」及其全部历史版本，删除后无法恢复。</p>
        <div class="modal-footer">
          <button type="button" class="text-btn" data-close-modal="1">取消</button>
          <button type="button" class="text-btn destructive" id="confirm-delete-btn">永久删除</button>
        </div>
      </div>
    </div>
  `;
}

/** 草稿里有没保存的修改，主人点了会把它换掉的东西：先问。后果由主人拍板，按钮写字（硬规矩 7） */
export function renderDiscardModal(title: string): string {
  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="discard-modal-title">
        <h3 id="discard-modal-title" class="modal-title">放弃没保存的修改？</h3>
        <p class="modal-desc">「<strong>${esc(title)}</strong>」还有没保存的修改，离开后这些修改就没了。</p>
        <div class="modal-footer">
          <button type="button" class="text-btn" data-close-modal="1">继续编辑</button>
          <button type="button" class="text-btn destructive" id="confirm-discard-btn">放弃修改</button>
        </div>
      </div>
    </div>
  `;
}

/**
 * 标签改名 / 合并：一次改掉所有用到它的记忆，撤不回——后果由主人拍板，按钮写字（硬规矩 7），并说清会改多少条。
 * 这个弹窗点遮罩不关（见 events.ts）：关了填的新名字就没了。
 */
export function renderRenameTagModal(from: string, count: number, maxLen: number): string {
  return `
    <div class="modal-backdrop" data-close-modal="1" data-keep-on-backdrop="1">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="rename-modal-title">
        <h3 id="rename-modal-title" class="modal-title">重命名或合并标签</h3>
        <p class="modal-desc">把 <strong>#${esc(from)}</strong> 改成新名字；新名字已经有的话，两个标签合成一个。用到它的 <strong class="num">${count}</strong> 条记忆（含已归档的）都会改，改完撤不回。</p>
        <input id="rename-tag-input" class="text-input" type="text" value="${esc(from)}" maxlength="${maxLen * 2}" placeholder="输入新标签名" aria-label="新标签名" />
        <div class="modal-footer">
          <button type="button" class="text-btn" data-close-modal="1">取消</button>
          <button type="button" class="text-btn primary" id="confirm-rename-tag-btn">改名或合并</button>
        </div>
      </div>
    </div>
  `;
}

export function renderImportResultModal(
  imported: number,
  skipped: { name: string; reason: string }[],
  notes: string[] = [],
): string {
  return `
    <div class="modal-backdrop" data-close-modal="1">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="import-modal-title">
        <h3 id="import-modal-title" class="modal-title">导入完成</h3>
        <p class="modal-desc">已导入 <strong class="num">${imported}</strong> 条记忆${skipped.length ? `，跳过 <strong class="num">${skipped.length}</strong> 个文件：` : "。"}</p>
        ${
          skipped.length
            ? `<div class="modal-list">
                ${skipped.map((s) => `<div class="modal-skip-item"><b>${esc(s.name)}</b><span>${esc(s.reason)}</span></div>`).join("")}
              </div>`
            : ""
        }
        ${notes.map((n) => `<p class="modal-desc">${esc(n)}</p>`).join("")}
        <p class="modal-desc">导入的记忆都记成「我写的」。</p>
        <div class="modal-footer">
          <button type="button" class="text-btn" data-close-modal="1">知道了</button>
        </div>
      </div>
    </div>
  `;
}
