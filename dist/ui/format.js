export const STALE_DAYS = 90;
const DAY_MS = 86_400_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const KIND_LABELS = {
    user: "主人偏好",
    feedback: "做法纠正",
    project: "项目约定",
    reference: "外部参考",
    person: "同事分工"
};
export const KIND_SHORT = {
    user: "偏好",
    feedback: "纠正",
    project: "项目",
    reference: "参考",
    person: "同事"
};
export function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
export function charCount(s) {
    return [
        ...s
    ].length;
}
export function projectDisplayName(id, name) {
    const trimmed = name?.trim();
    if (trimmed) return trimmed;
    const parts = id.split(/[/\\:]+/).filter(Boolean);
    const last = parts[parts.length - 1] ?? id;
    if (UUID_RE.test(last)) return last.slice(-8);
    return last;
}
export function normalizeTag(raw) {
    return raw.trim().replace(/^#+/, "").toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
}
export function parseTagInput(raw, existing, maxTags, maxLen) {
    return addTags(raw, existing, maxTags, maxLen).tags;
}
export function addTags(raw, existing, maxTags, maxLen) {
    const tags = [
        ...existing
    ];
    const rejected = [];
    for (const part of raw.split(/[,，\s]+/)){
        const tag = normalizeTag(part);
        if (!tag || tags.includes(tag)) continue;
        if (charCount(tag) > maxLen) rejected.push(`标签「${tag}」超过 ${maxLen} 个字，没加上`);
        else if (tags.length >= maxTags) rejected.push(`标签最多 ${maxTags} 个，「${tag}」没加上`);
        else tags.push(tag);
    }
    return {
        tags,
        rejected
    };
}
export function isStaleItem(item, nowMs = Date.now()) {
    if (item.status !== "active") return false;
    const ref = item.lastUsedAt ?? item.updatedAt ?? item.createdAt;
    const ts = Date.parse(ref);
    if (!Number.isFinite(ts)) return false;
    return nowMs - ts >= STALE_DAYS * DAY_MS;
}
export function deriveProjects(items, reported = []) {
    const map = new Map();
    for (const p of reported){
        map.set(p.id, {
            id: p.id,
            ...p.name ? {
                name: p.name
            } : {},
            count: 0
        });
    }
    for (const item of items){
        if (item.scope !== "project" || !item.project) continue;
        const prev = map.get(item.project) ?? {
            id: item.project,
            ...item.projectName ? {
                name: item.projectName
            } : {},
            count: 0
        };
        if (!prev.name && item.projectName) prev.name = item.projectName;
        if (item.status === "active") prev.count++;
        map.set(item.project, prev);
    }
    return [
        ...map.values()
    ].sort((a, b)=>b.count - a.count || projectDisplayName(a.id, a.name).localeCompare(projectDisplayName(b.id, b.name)));
}
export function formatRelativeTime(iso, nowMs = Date.now()) {
    if (!iso) return "从未";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return iso;
    const diffSec = Math.floor((nowMs - ts) / 1000);
    if (diffSec < 60) return "刚刚";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) return "昨天";
    if (diffDay < 30) return `${diffDay} 天前`;
    const diffMonth = Math.floor(diffDay / 30);
    if (diffMonth < 12) return `${diffMonth} 个月前`;
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function formatAbsoluteTime(iso) {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return iso;
    const d = new Date(ts);
    const pad = (n)=>String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function formatBudgetNotice(budget, memoryChars = 0) {
    const remaining = Math.max(0, budget.limit - budget.used);
    const dropped = Array.isArray(budget.dropped) ? budget.dropped : [];
    if (dropped.length > 0) {
        const names = dropped.slice(0, 3).map((d)=>`「${String(d?.title ?? "").slice(0, 24)}」`).join("");
        const more = dropped.length > 3 ? ` 等 ${dropped.length} 条` : "";
        return {
            level: "danger",
            text: `开场带入放不下了（上限 ${budget.limit} 字）：${names}${more}对话开头不会带入，关掉别的或把正文写短些`
        };
    }
    if (budget.used > budget.limit) {
        return {
            level: "danger",
            text: `开场带入已超出上限（已用 ${budget.used} / ${budget.limit} 字，剩余 0 字），超出部分对话开头不会带入`
        };
    }
    if (remaining < 220 || memoryChars > 0 && budget.used + memoryChars > budget.limit) {
        return {
            level: "warn",
            text: `开场带入接近上限（已用 ${budget.used} / ${budget.limit} 字，还剩 ${remaining} 字），再开可能带不下`
        };
    }
    return {
        level: "ok",
        text: `已开启开场带入 · 当前预算 ${budget.used} / ${budget.limit} 字（还剩 ${remaining} 字）`
    };
}
export function scopeOptions(withMemories, host, current) {
    const out = [];
    const add = (p, fallbackName)=>{
        if (!p || !p.id || out.some((x)=>x.id === p.id)) return;
        const name = p.name ?? fallbackName;
        out.push({
            id: p.id,
            ...name ? {
                name
            } : {},
            label: projectDisplayName(p.id, name)
        });
    };
    const hostName = (id)=>host.find((h)=>h.id === id)?.name;
    add(current, current ? hostName(current.id) : undefined);
    for (const p of withMemories)add(p, hostName(p.id));
    for (const p of host)add(p);
    return out;
}
export function archivedReasonLabel(reason, titleOf) {
    if (!reason) return null;
    const by = /^superseded by (m-[0-9a-z]{6})$/.exec(reason);
    if (by?.[1]) return {
        text: "已被另一条取代",
        jumpId: by[1],
        jumpTitle: titleOf(by[1]) ?? by[1]
    };
    if (reason === "undone by owner") return {
        text: "你撤回了这次写入"
    };
    if (reason === "archived by owner") return {
        text: "你归档的"
    };
    if (reason === "archived on import") return {
        text: "导入时就是已归档的"
    };
    return {
        text: `原因：${reason}`
    };
}
export const IMPORT_MAX_FILES = 2000;
export const IMPORT_MAX_BYTES = 32 * 1024 * 1024;
export function importRefusal(files) {
    if (files.length > IMPORT_MAX_FILES) return `一次最多导入 ${IMPORT_MAX_FILES} 个文件，这次选了 ${files.length} 个，请分几次导`;
    const big = files.find((f)=>f.size > IMPORT_MAX_BYTES);
    if (big) return `「${big.name}」太大了（超过 32 MB），不像是记忆文件`;
    return null;
}
export function computeOrganizeNotice(items, projects, limits, status, nowMs = Date.now()) {
    const generalActive = items.filter((i)=>i.status === "active" && i.scope === "general").length;
    if (generalActive > limits.softGeneral) {
        return {
            kind: "softLimit",
            message: `非项目记忆已有 ${generalActive} 条（建议 ≤ ${limits.softGeneral} 条），可以归档或合并一部分`,
            actionLabel: "查看非项目",
            targetScope: {
                type: "general"
            }
        };
    }
    const overProject = projects.find((p)=>p.count > limits.softProject);
    if (overProject) {
        return {
            kind: "softLimit",
            message: `「${projectDisplayName(overProject.id, overProject.name)}」已有 ${overProject.count} 条活跃记忆（建议 ≤ ${limits.softProject} 条）`,
            actionLabel: "查看该项目",
            targetScope: {
                type: "project",
                project: overProject.id
            }
        };
    }
    if (status !== "stale") {
        const staleCount = items.filter((i)=>isStaleItem(i, nowMs)).length;
        if (staleCount > 0) {
            return {
                kind: "stale",
                message: `有 ${staleCount} 条活跃记忆已超过 ${STALE_DAYS} 天没用过`,
                actionLabel: "筛出整理"
            };
        }
    }
    return null;
}
export function renderMarkdownPreview(body, titleLookup) {
    const lines = body.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inCode = false;
    let inList = false;
    const inline = (raw)=>{
        let s = esc(raw);
        s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
        s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        s = s.replace(/\[\[(m-[0-9a-z]{6})\]\]/g, (_all, id)=>{
            const title = titleLookup(id);
            const label = title ? esc(title) : id;
            return `<button type="button" class="wiki-link" data-jump-id="${id}" title="跳转到 ${id}">${label}</button>`;
        });
        return s;
    };
    for (const line of lines){
        if (line.trimStart().startsWith("```")) {
            if (inList) {
                out.push("</ul>");
                inList = false;
            }
            out.push(inCode ? "</code></pre>" : "<pre><code>");
            inCode = !inCode;
            continue;
        }
        if (inCode) {
            out.push(`${esc(line)}\n`);
            continue;
        }
        const listMatch = /^\s*[-*]\s+(.*)$/.exec(line);
        if (listMatch) {
            if (!inList) {
                out.push("<ul>");
                inList = true;
            }
            out.push(`<li>${inline(listMatch[1] ?? "")}</li>`);
            continue;
        }
        if (inList) {
            out.push("</ul>");
            inList = false;
        }
        const hMatch = /^(#{1,3})\s+(.*)$/.exec(line);
        if (hMatch) {
            const lvl = Math.min(4, (hMatch[1]?.length ?? 1) + 2);
            out.push(`<h${lvl}>${inline(hMatch[2] ?? "")}</h${lvl}>`);
            continue;
        }
        if (!line.trim()) {
            out.push('<div class="md-gap"></div>');
            continue;
        }
        out.push(`<p>${inline(line)}</p>`);
    }
    if (inList) out.push("</ul>");
    if (inCode) out.push("</code></pre>");
    return out.join("");
}
