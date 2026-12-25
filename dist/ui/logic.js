import { computeOrganizeNotice as computeOrganizeNoticeByStatus, esc, isStaleItem, KIND_LABELS, normalizeTag, projectDisplayName } from "./format.js";
import "./types.js";
export { addTags, archivedReasonLabel, charCount, deriveProjects, esc, formatAbsoluteTime, formatBudgetNotice, formatRelativeTime, importRefusal, isStaleItem, KIND_LABELS, KIND_SHORT, normalizeTag, parseTagInput, projectDisplayName, renderMarkdownPreview, scopeOptions, STALE_DAYS } from "./format.js";
export const PROJECT_COLLAPSE_LIMIT = 6;
export const TAG_COLLAPSE_LIMIT = 12;
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export function parseSearchQuery(raw) {
    const tags = [];
    const stripped = raw.replace(/(^|\s)#([^\s#,，]+)/gu, (full, lead, token)=>{
        const norm = normalizeTag(token);
        if (!norm) return full;
        if (!tags.includes(norm)) tags.push(norm);
        return lead;
    });
    const text = stripped.replace(/\s+/g, " ").trim();
    const terms = text ? text.split(" ").filter(Boolean) : [];
    return {
        text,
        tags,
        terms
    };
}
export function removeQueryTag(raw, tag) {
    const target = normalizeTag(tag);
    if (!target) return raw;
    return raw.replace(/(^|\s)#([^\s#,，]+)/gu, (full, lead, token)=>normalizeTag(token) === target ? lead : full).replace(/\s+/g, " ").trim();
}
export function highlightText(raw, queryText) {
    const q = queryText.trim();
    if (!raw || !q) return esc(raw);
    const terms = [
        ...new Set(q.split(/\s+/).filter(Boolean))
    ];
    if (terms.length === 0) return esc(raw);
    const lowerRaw = raw.toLowerCase();
    const spans = [];
    const collectMatches = (needle)=>{
        if (!needle) return false;
        const lowerNeedle = needle.toLowerCase();
        let idx = 0;
        let found = false;
        while(idx <= lowerRaw.length - lowerNeedle.length){
            const hit = lowerRaw.indexOf(lowerNeedle, idx);
            if (hit === -1) break;
            spans.push([
                hit,
                hit + lowerNeedle.length
            ]);
            found = true;
            idx = hit + Math.max(1, lowerNeedle.length);
        }
        return found;
    };
    for (const term of terms){
        if (collectMatches(term)) continue;
        if (CJK_RE.test(term)) {
            const chars = [
                ...term
            ];
            let matchedBigram = false;
            for(let i = 0; i + 1 < chars.length; i++){
                if (CJK_RE.test(chars[i]) && CJK_RE.test(chars[i + 1])) {
                    if (collectMatches(`${chars[i]}${chars[i + 1]}`)) matchedBigram = true;
                }
            }
            if (!matchedBigram) {
                for (const ch of chars){
                    if (CJK_RE.test(ch)) collectMatches(ch);
                }
            }
        }
    }
    if (spans.length === 0) return esc(raw);
    spans.sort((a, b)=>a[0] - b[0] || b[1] - a[1]);
    const merged = [
        spans[0]
    ];
    for(let i = 1; i < spans.length; i++){
        const cur = spans[i];
        const prev = merged[merged.length - 1];
        if (cur[0] <= prev[1]) prev[1] = Math.max(prev[1], cur[1]);
        else merged.push([
            cur[0],
            cur[1]
        ]);
    }
    let out = "";
    let pos = 0;
    for (const [start, end] of merged){
        if (start > pos) out += esc(raw.slice(pos, start));
        out += `<mark class="hl">${esc(raw.slice(start, end))}</mark>`;
        pos = end;
    }
    if (pos < raw.length) out += esc(raw.slice(pos));
    return out;
}
export function effectiveTags(filter, queryTags = []) {
    const out = [];
    for (const t of filter.tags){
        if (!out.includes(t)) out.push(t);
    }
    for (const t of queryTags){
        if (!out.includes(t)) out.push(t);
    }
    return out;
}
export function matchesSearchLocal(item, queryText) {
    const terms = queryText.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return true;
    const hay = [
        item.title,
        item.hook,
        item.id,
        item.projectName ?? "",
        item.project ?? "",
        ...item.tags
    ].join(" ").toLowerCase();
    return terms.every((t)=>hay.includes(t));
}
function searchPool(items, queryText, searchHits) {
    if (!queryText) return items;
    if (searchHits !== null) {
        const ids = new Set(searchHits.map((h)=>h.id));
        return items.filter((item)=>ids.has(item.id));
    }
    return items.filter((item)=>matchesSearchLocal(item, queryText));
}
function matchesFilter(item, filter, tags, nowMs, skip) {
    if (skip !== "status") {
        if (filter.status === "archived") {
            if (item.status !== "archived") return false;
        } else if (filter.status === "stale") {
            if (!isStaleItem(item, nowMs)) return false;
        } else if (item.status !== "active") {
            return false;
        }
    }
    if (skip !== "scope") {
        if (filter.scope.type === "general") {
            if (item.scope !== "general") return false;
        } else if (filter.scope.type === "project") {
            if (item.scope !== "project" || item.project !== filter.scope.project) return false;
        }
    }
    if (skip !== "kind" && filter.kind !== "all" && item.kind !== filter.kind) return false;
    if (skip !== "source" && filter.source !== "all" && item.by !== filter.source) return false;
    if (skip !== "peerOnly" && filter.peerOnly && item.share !== "peer") return false;
    if (skip !== "tags" && tags.length > 0 && !tags.every((t)=>item.tags.includes(t))) return false;
    return true;
}
export function computeFacetCounts(items, projects, filter, query = "", searchHits = null, nowMs = Date.now()) {
    const parsed = parseSearchQuery(query);
    const tags = effectiveTags(filter, parsed.tags);
    const pool = searchPool(items, parsed.text, searchHits);
    const byProject = {};
    for (const p of projects)byProject[p.id] = 0;
    let scopeAll = 0;
    let scopeGeneral = 0;
    let peerOnly = 0;
    const status = {
        active: 0,
        archived: 0,
        stale: 0
    };
    let kindAll = 0;
    const byKind = {
        user: 0,
        feedback: 0,
        project: 0,
        reference: 0,
        person: 0
    };
    let sourceAll = 0;
    const bySource = {
        owner: 0,
        agent: 0
    };
    const allKnownTags = new Set(tags);
    for (const item of items){
        for (const t of item.tags)allKnownTags.add(t);
    }
    const tagCounts = new Map();
    for (const item of pool){
        if (matchesFilter(item, filter, tags, nowMs, "scope")) {
            scopeAll++;
            if (item.scope === "general") scopeGeneral++;
            else if (item.project) byProject[item.project] = (byProject[item.project] ?? 0) + 1;
        }
        if (matchesFilter(item, filter, tags, nowMs, "peerOnly") && item.share === "peer") peerOnly++;
        if (matchesFilter(item, filter, tags, nowMs, "status")) {
            if (item.status === "archived") status.archived++;
            else {
                status.active++;
                if (isStaleItem(item, nowMs)) status.stale++;
            }
        }
        if (matchesFilter(item, filter, tags, nowMs, "kind")) {
            kindAll++;
            byKind[item.kind]++;
        }
        if (matchesFilter(item, filter, tags, nowMs, "source")) {
            sourceAll++;
            if (item.by === "owner") bySource.owner++;
            else bySource.agent++;
        }
        if (matchesFilter(item, filter, tags, nowMs)) {
            for (const t of item.tags)tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
        }
    }
    const selectedSet = new Set(tags);
    const tagList = [
        ...allKnownTags
    ].map((tag)=>({
            tag,
            count: tagCounts.get(tag) ?? 0,
            selected: selectedSet.has(tag)
        })).sort((a, b)=>{
        if (a.selected !== b.selected) return a.selected ? -1 : 1;
        return b.count - a.count || a.tag.localeCompare(b.tag);
    });
    return {
        scopeAll,
        scopeGeneral,
        byProject,
        peerOnly,
        status,
        kindAll,
        byKind,
        sourceAll,
        bySource,
        tags: tagList
    };
}
export function filterItems(items, filter, nowMs = Date.now(), extraTags = []) {
    const tags = effectiveTags(filter, extraTags);
    return items.filter((item)=>matchesFilter(item, filter, tags, nowMs));
}
export function applySearchAndSort(filtered, queryText, searchHits) {
    const q = queryText.trim();
    if (!q) return [
        ...filtered
    ].sort((a, b)=>b.updatedAt.localeCompare(a.updatedAt));
    if (searchHits !== null) {
        const scoreById = new Map();
        for (const h of searchHits){
            const prev = scoreById.get(h.id);
            if (prev === undefined || h.score > prev) scoreById.set(h.id, h.score);
        }
        return filtered.filter((item)=>scoreById.has(item.id)).sort((a, b)=>(scoreById.get(b.id) ?? 0) - (scoreById.get(a.id) ?? 0) || b.updatedAt.localeCompare(a.updatedAt));
    }
    return filtered.filter((item)=>matchesSearchLocal(item, q)).sort((a, b)=>b.updatedAt.localeCompare(a.updatedAt));
}
export function selectVisibleItems(items, filter, query, searchHits, nowMs = Date.now()) {
    const parsed = parseSearchQuery(query);
    const filtered = filterItems(items, filter, nowMs, parsed.tags);
    return applySearchAndSort(filtered, parsed.text, searchHits);
}
export function filterProjectsForSidebar(projects, byProjectCount, projectQuery, selectedProjectId, expanded, limit = PROJECT_COLLAPSE_LIMIT) {
    const sorted = [
        ...projects
    ].sort((a, b)=>{
        const ca = byProjectCount[a.id] ?? 0;
        const cb = byProjectCount[b.id] ?? 0;
        return cb - ca || projectDisplayName(a.id, a.name).localeCompare(projectDisplayName(b.id, b.name));
    });
    const q = projectQuery.trim().toLowerCase();
    const matched = q ? sorted.filter((p)=>{
        const label = projectDisplayName(p.id, p.name).toLowerCase();
        return label.includes(q) || p.id.toLowerCase().includes(q);
    }) : sorted;
    const showSearch = projects.length > limit;
    if (q || expanded || matched.length <= limit) {
        return {
            visible: matched,
            total: matched.length,
            hiddenCount: 0,
            showSearch
        };
    }
    const visible = matched.slice(0, limit);
    if (selectedProjectId && !visible.some((p)=>p.id === selectedProjectId)) {
        const sel = matched.find((p)=>p.id === selectedProjectId);
        if (sel) visible[limit - 1] = sel;
    }
    return {
        visible,
        total: matched.length,
        hiddenCount: Math.max(0, matched.length - visible.length),
        showSearch
    };
}
export function filterTagsForSidebar(tags, tagQuery, expanded, limit = TAG_COLLAPSE_LIMIT) {
    const q = tagQuery.trim().replace(/^#+/, "").toLowerCase();
    const matched = q ? tags.filter((t)=>t.tag.toLowerCase().includes(q)) : tags;
    if (q || expanded || matched.length <= limit) {
        return {
            visible: matched,
            total: matched.length,
            hiddenCount: 0
        };
    }
    const selected = matched.filter((t)=>t.selected);
    const rest = matched.filter((t)=>!t.selected);
    const visible = [
        ...selected,
        ...rest.slice(0, Math.max(0, limit - selected.length))
    ];
    return {
        visible,
        total: matched.length,
        hiddenCount: Math.max(0, matched.length - visible.length)
    };
}
export function buildActiveFilterChips(filter, projects, query = "") {
    const chips = [];
    if (filter.scope.type === "general") {
        chips.push({
            kind: "scope",
            value: "general",
            label: "非项目"
        });
    } else if (filter.scope.type === "project") {
        const projectId = filter.scope.project;
        const p = projects.find((x)=>x.id === projectId);
        chips.push({
            kind: "scope",
            value: projectId,
            label: projectDisplayName(projectId, p?.name)
        });
    }
    if (filter.status === "archived") chips.push({
        kind: "status",
        value: "archived",
        label: "已归档"
    });
    else if (filter.status === "stale") chips.push({
        kind: "status",
        value: "stale",
        label: "90 天没用过"
    });
    if (filter.kind !== "all") chips.push({
        kind: "kind",
        value: filter.kind,
        label: KIND_LABELS[filter.kind]
    });
    if (filter.source === "owner") chips.push({
        kind: "source",
        value: "owner",
        label: "我写的"
    });
    else if (filter.source === "agent") chips.push({
        kind: "source",
        value: "agent",
        label: "AI 写的"
    });
    if (filter.peerOnly) chips.push({
        kind: "peerOnly",
        value: "1",
        label: "可对外"
    });
    const parsed = parseSearchQuery(query);
    for (const t of effectiveTags(filter, parsed.tags)){
        chips.push({
            kind: "tag",
            value: t,
            label: `#${t}`
        });
    }
    return chips;
}
export function computeOrganizeNotice(items, projects, limits, filter, nowMs = Date.now()) {
    return computeOrganizeNoticeByStatus(items, projects, limits, filter.status, nowMs);
}
export function hasActiveFilters(filter, queryTags = []) {
    return filter.scope.type !== "all" || filter.kind !== "all" || filter.tags.length > 0 || queryTags.length > 0 || filter.source !== "all" || filter.status !== "active" || filter.peerOnly;
}
export function defaultFilter() {
    return {
        scope: {
            type: "all"
        },
        kind: "all",
        tags: [],
        source: "all",
        status: "active",
        peerOnly: false
    };
}
export function mergeChangedIds(pending, next) {
    if (!pending) return {
        ids: next.ids
    };
    if (pending.ids === null || next.ids === null) return {
        ids: null
    };
    return {
        ids: [
            ...new Set([
                ...pending.ids,
                ...next.ids
            ])
        ]
    };
}
export function detailEffect(ids, view) {
    if (!view.selectedId || !view.editing) return "none";
    if (ids !== null && !ids.includes(view.selectedId)) return "none";
    return view.dirty ? "stale" : "reload";
}
export function isComposingKey(ev) {
    return ev.isComposing === true || ev.keyCode === 229;
}
export function trapIndex(count, current, backwards) {
    if (count <= 0) return -1;
    if (current < 0) return backwards ? count - 1 : 0;
    return (current + (backwards ? -1 : 1) + count) % count;
}
export function listNavIndex(key, current, count) {
    if (count <= 0) return -1;
    if (key === "Home") return 0;
    if (key === "End") return count - 1;
    if (key === "ArrowDown") return Math.min(count - 1, current + 1);
    if (key === "ArrowUp") return Math.max(0, current < 0 ? 0 : current - 1);
    return -1;
}
