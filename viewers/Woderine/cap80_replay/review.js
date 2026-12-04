"use strict";

const el = id => document.getElementById(id);
const kind = {hazardous_disruption: "破裂炮", no_alarm: "正常炮", discard: "中间模糊炮"};
const outcomes = {TP: "及时报警", TD: "报警过晚", MA: "漏报", FP: "误报", TN: "正确未报警",
    MIDDLE_ALARM: "中间炮报警", MIDDLE_NO_ALARM: "中间炮未报警", UNAVAILABLE: "无有效概率",
    MISSING_EVENT: "缺少评估时刻"};
const colors = {IP: "#1272a7", CCIP: "#168475", probabilities: ["#8b358f", "#c4641d"], event: "#ad4745"};
const shotRangeSize = 1000;
const shotRangeStart = shot => Math.floor(shot / shotRangeSize) * shotRangeSize;
const shotCache = new Map();
const cacheSize = 8;
const preferencesKey = "dpv2.cap80-public.selection";
const tickFormat = new Intl.NumberFormat("zh-CN", {maximumSignificantDigits: 4, useGrouping: false});
const plotAxes = new WeakMap();
const attributionSelections = new WeakMap();
const state = {rows: [], filtered: [], shot: null, payload: null, channels: new Set(),
    domain: [0, 1000], view: null, vertical: new Map(), hover: null, drag: null, modelsRequest: 0,
    shotRequest: 0, loadingRun: false, auxiliary: []};
let prefetchTimer;

function node(tag, text, className) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
}

function request(path, params, priority = "auto") {
    return publicReplay.request(path, params, priority);
}

function saveSelection() {
    try {
        localStorage.setItem(preferencesKey, JSON.stringify({shot: state.shot, channels: [...state.channels],
            primary: el("primary").value, comparison: el("comparison").value}));
    } catch {
        // Storage may be unavailable in a restricted browser session.
    }
}

function restoreSelection(config) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(preferencesKey)); } catch { return; }
    if (!saved) return;
    const runs = new Map();
    for (const run of config.runs) {
        runs.set(run.id, run.id);
        for (const alias of run.aliases || []) runs.set(alias, run.id);
    }
    if (runs.has(saved.primary)) {
        el("primary").value = runs.get(saved.primary);
        if (Number.isInteger(saved.shot)) state.shot = saved.shot;
    }
    if (runs.has(saved.comparison) && runs.get(saved.comparison) !== el("primary").value) {
        el("comparison").value = runs.get(saved.comparison);
    }
    const channels = new Set([...config.inputs, ...config.additional]);
    if (Array.isArray(saved.channels)) state.channels = new Set(saved.channels.filter(name => channels.has(name)));
    if (config.additional.some(name => state.channels.has(name))) el("extra-group").open = true;
}

function alertMessage(message) {
    el("alert").textContent = message || "";
    el("alert").hidden = !message;
}

function statusTag(outcome) {
    const type = ({TP: "good", TN: "good", FP: "bad", MA: "bad", TD: "late"})[outcome];
    return node("span", outcomes[outcome] || outcome || "未记录", type ? `tag ${type}` : "tag");
}

function fillModels(runs) {
    for (const select of [el("primary"), el("comparison")]) {
        const featured = node("optgroup");
        featured.label = "基线与 Mirnov 对照";
        const historical = node("optgroup");
        historical.label = "其他保存了逐炮概率的模型";
        for (const run of runs) {
            const suffix = run.count ? ` · ${run.count} 炮` : "";
            const option = node("option", `${run.name}${suffix}${run.has_attribution ? " · 可看通道贡献" : ""}`);
            option.value = run.id;
            option.title = run.path;
            (run.featured ? featured : historical).append(option);
        }
        if (featured.children.length) select.append(featured);
        if (historical.children.length) select.append(historical);
    }
    if (runs.length) el("primary").value = runs[0].id;
}

function fillChannels(names, target) {
    for (const name of names) {
        const label = node("label", undefined, "channel-choice");
        const box = node("input");
        box.type = "checkbox";
        box.value = name;
        box.checked = state.channels.has(name);
        box.addEventListener("change", () => {
            if (box.checked) state.channels.add(name);
            else state.channels.delete(name);
            saveSelection();
            loadShot(false);
        });
        label.append(box, node("span", name));
        el(target).append(label);
    }
}

function shotSearch() {
    return el("search").value.trim().replace(/^#/, "");
}

function fillShotRanges() {
    const ranges = [...new Set(state.rows.map(row => shotRangeStart(row.shot)))].sort((a, b) => a - b);
    const select = el("shot-range");
    select.replaceChildren();
    for (const start of ranges) {
        const option = node("option", `${start}–${start + shotRangeSize - 1}`);
        option.value = start;
        select.append(option);
    }
    const preferred = shotRangeStart(state.shot);
    if (ranges.includes(preferred)) select.value = preferred;
}

function filterShots() {
    const type = el("class-filter").value;
    const outcome = el("outcome-filter").value;
    state.filtered = state.rows.filter(row => (!type || row.class === type) && (!outcome || row.outcome === outcome));
    el("shot-search-status").textContent = "";
    renderList();
    el("shots").scrollTop = 0;
}

function locateShot(submitted = false) {
    const search = shotSearch();
    const status = el("shot-search-status");
    status.textContent = "";
    if (!search || state.loadingRun) return;
    const exact = state.rows.find(row => String(row.shot) === search);
    if (exact && !state.filtered.includes(exact)) {
        if (submitted) status.textContent = `当前筛选隐藏了 #${exact.shot}`;
        return;
    }
    const match = exact || (submitted && state.filtered.find(row => String(row.shot).includes(search)));
    if (match) chooseShot(match.shot, true);
    else if (submitted) status.textContent = "当前模型和筛选下没有匹配的炮号";
}

function renderList() {
    const select = el("shot-range");
    select.disabled = !select.options.length;
    const visible = state.filtered.filter(row => shotRangeStart(row.shot) === Number(select.value));
    el("count").textContent = `${visible.length} / ${state.rows.length} 炮`;
    const list = el("shots");
    list.replaceChildren();
    for (const row of visible) {
        const button = node("button", undefined, "shot-button");
        button.type = "button";
        button.dataset.shot = row.shot;
        button.setAttribute("aria-pressed", "false");
        const text = node("span", undefined, "shot-label");
        text.append(node("span", `#${row.shot}`, "shot-number"), node("span", kind[row.class] || "未归类", "shot-sub"));
        button.append(text, statusTag(row.outcome));
        button.addEventListener("click", () => chooseShot(row.shot));
        list.append(button);
    }
    if (!list.children.length) list.append(node("div", "当前筛选下没有炮次", "empty"));
    updateListSelection();
}

function updateListSelection(scroll = false, center = false) {
    const list = el("shots");
    const previous = list.querySelector(".selected");
    const selected = list.querySelector(`[data-shot="${state.shot}"]`);
    if (previous !== selected) {
        previous?.classList.remove("selected");
        previous?.setAttribute("aria-pressed", "false");
        selected?.classList.add("selected");
        selected?.setAttribute("aria-pressed", "true");
    }
    if (scroll && selected) {
        if (center) {
            const bounds = selected.getBoundingClientRect();
            list.scrollTop += bounds.top - list.getBoundingClientRect().top - (list.clientHeight - bounds.height) / 2;
        } else {
            selected.scrollIntoView({block: "nearest"});
        }
    }
    const current = state.filtered.findIndex(row => row.shot === state.shot);
    el("prev").disabled = current <= 0;
    el("next").disabled = current < 0 || current >= state.filtered.length - 1;
}

async function loadRun() {
    const ticket = ++state.modelsRequest;
    state.shotRequest++;
    clearTimeout(prefetchTimer);
    const id = el("primary").value;
    if (!id) return;
    state.loadingRun = true;
    alertMessage(state.dataError);
    try {
        const rows = await request("/api/shots", new URLSearchParams({run: id}));
        if (ticket !== state.modelsRequest) return;
        state.loadingRun = false;
        state.rows = rows;
        fillShotRanges();
        filterShots();
        const preserved = state.filtered.find(row => row.shot === state.shot);
        const requested = state.filtered.find(row => String(row.shot) === shotSearch());
        const shot = preserved || requested || state.filtered.find(row => shotRangeStart(row.shot) === Number(el("shot-range").value))
            || state.filtered[0];
        if (shot) chooseShot(shot.shot);
        else {
            state.shot = null;
            state.payload = null;
            renderShot();
        }
    } catch (error) {
        if (ticket === state.modelsRequest) {
            state.loadingRun = false;
            alertMessage(error.message);
        }
    }
}

function chooseShot(shot, center = false) {
    const reset = state.shot !== shot;
    state.shot = shot;
    saveSelection();
    history.replaceState(null, "", "#shot=" + shot);
    const select = el("shot-range");
    const range = String(shotRangeStart(shot));
    if (select.value !== range) {
        select.value = range;
        renderList();
    }
    updateListSelection(true, center);
    loadShot(reset);
}

function cachedShot(shot) {
    const cached = shotCache.get(shot) || {signals: new Map(), models: new Map(), pending: new Map()};
    shotCache.delete(shot);
    shotCache.set(shot, cached);
    if (shotCache.size > cacheSize) shotCache.delete(shotCache.keys().next().value);
    return cached;
}

function loadMissing(shot, names, part, cached, priority) {
    const stored = part === "run" ? cached.models : cached.signals;
    const key = name => `${part}:${name}`;
    const missing = names.filter(name => !stored.has(name) && !cached.pending.has(key(name)));
    if (missing.length) {
        const params = new URLSearchParams({shot});
        for (const name of missing) params.append(part, name);
        const pending = request(part === "run" ? "/api/shot" : "/api/signals", params, priority).then(data => {
            if (part === "run") {
                for (const model of data.models) cached.models.set(model.id, model);
                data = data.signals;
            }
            for (const [name, signal] of Object.entries(data)) cached.signals.set(name, signal);
        }).finally(() => {
            for (const name of missing) cached.pending.delete(key(name));
        });
        for (const name of missing) cached.pending.set(key(name), pending);
    }
    return names.map(name => cached.pending.get(key(name))).filter(Boolean);
}

function mayReadHighRate(name) {
    return name.includes(" · ") || /^MIR\d+$/.test(name);
}

function shotRequests(shot, runs, channels, cached, priority) {
    const requests = loadMissing(shot, runs, "run", cached, priority);
    const standard = channels.filter(name => !mayReadHighRate(name));
    requests.push(...loadMissing(shot, standard, "channel", cached, priority));
    // A cold read of a high-rate file can take longer than the rest of the shot.
    for (const name of channels) {
        if (mayReadHighRate(name)) requests.push(...loadMissing(shot, [name], "channel", cached, priority));
    }
    return new Set(requests);
}

function prefetchNeighbors(shot, runs, ticket) {
    const index = state.filtered.findIndex(row => row.shot === shot);
    if (index < 0) return;
    const channels = [...state.channels].filter(name => !mayReadHighRate(name));
    prefetchTimer = setTimeout(async () => {
        for (const row of [state.filtered[index + 1], state.filtered[index - 1]]) {
            if (ticket !== state.shotRequest) break;
            if (row) await Promise.allSettled([...shotRequests(row.shot, runs, channels, cachedShot(row.shot), "low")]);
        }
    }, 200);
}

async function loadShot(resetZoom) {
    if (state.shot === null || state.loadingRun) return;
    clearTimeout(prefetchTimer);
    const ticket = ++state.shotRequest;
    const shot = state.shot;
    const runs = [el("primary").value];
    const comparison = el("comparison").value;
    if (comparison && comparison !== runs[0]) runs.push(comparison);
    const channels = [...state.channels];
    const cached = cachedShot(shot);
    let prefetchQueued = false;
    if (resetZoom) clearView();
    alertMessage(state.dataError);
    function renderCached() {
        if (ticket !== state.shotRequest) return;
        const models = runs.map(run => cached.models.get(run)).filter(Boolean);
        state.payload = cached.models.has(runs[0]) ? {shot, models, signals: Object.fromEntries(cached.signals)} : null;
        renderShot();
        const waiting = channels.filter(name => !cached.signals.has(name));
        if (!state.payload) el("shot-meta").textContent = "加载波形与保存的概率…";
        el("channel-loading").textContent = waiting.length ? `加载通道 ${waiting.join("、")}…` : "";
        if (state.payload && !prefetchQueued) {
            prefetchQueued = true;
            prefetchNeighbors(shot, runs, ticket);
        }
    }
    renderCached();
    const requests = shotRequests(shot, runs, channels, cached, "auto");
    const results = await Promise.allSettled([...requests].map(pending => pending.then(renderCached)));
    if (ticket !== state.shotRequest) return;
    const failure = results.find(result => result.status === "rejected");
    if (failure) {
        alertMessage(failure.reason.message);
        el("channel-loading").textContent = "";
        if (!state.payload) el("shot-meta").textContent = "加载失败";
    }
}

const format = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : "—";

function addLegend(text, color, dashed = false) {
    const item = node("span");
    const swatch = node("i", "", dashed ? "dashed" : "");
    swatch.style.setProperty("--swatch", color);
    item.append(swatch, document.createTextNode(text));
    el("legend").append(item);
}

function contributionList(title, entries, direction, maximum) {
    const group = node("div", undefined, `contribution-list ${direction}`);
    group.append(node("h3", title));
    if (!entries.length) {
        group.append(node("p", "无", "muted"));
        return group;
    }
    const list = node("ol");
    for (const [channel, value] of entries.slice(0, 3)) {
        const row = node("li");
        const bar = node("span", undefined, "contribution-bar");
        bar.setAttribute("aria-hidden", "true");
        bar.style.setProperty("--length", `${100 * Math.abs(value) / maximum}%`);
        row.append(node("b", channel), bar, node("span", `${value < 0 ? "−" : "+"}${format(Math.abs(value), 3)}`));
        list.append(row);
    }
    group.append(list);
    return group;
}

function renderAttribution(models) {
    const container = el("attribution-models");
    container.replaceChildren();
    const scored = models.filter(model => !model.error);
    el("attribution").hidden = scored.length === 0;
    for (const model of scored) {
        const section = node("div", undefined, "attribution-model");
        const header = node("div", undefined, "attribution-model-header");
        header.append(node("b", model.name));
        section.append(header);
        container.append(section);
        if (!model.attribution?.anchors.length) {
            section.append(node("p", "这条概率曲线没有对应的通道归因记录。", "muted"));
            continue;
        }
        const select = node("select");
        select.setAttribute("aria-label", `${model.name} · 归因时刻`);
        const points = [];
        for (const anchor of model.attribution.anchors) {
            const group = node("optgroup");
            group.label = anchor.label;
            for (const [i, point] of anchor.points.entries()) {
                const time = `${format(point.time_ms)} ms`;
                const option = node("option", i === 0 ? `${anchor.label} · ${time}` : time);
                option.value = String(points.length);
                points.push(point);
                group.append(option);
            }
            select.append(group);
        }
        select.selectedIndex = attributionSelections.get(model) ?? 0;
        header.append(select);
        const score = node("p", undefined, "attribution-score");
        const lists = node("div", undefined, "contribution-grid");
        section.append(score, lists, node("p", "数值为按通道汇总的 SHAP（对数几率），表示相对模型基准的贡献。", "muted"));
        function showPoint() {
            const point = points[select.selectedIndex];
            attributionSelections.set(model, select.selectedIndex);
            const ranked = Object.entries(point.channels).sort((a, b) => b[1] - a[1]);
            const maximum = Math.max(...ranked.map(([, value]) => Math.abs(value)));
            score.textContent = `${format(point.time_ms)} ms · 破裂概率 ${format(point.probability * 100, 2)}%`;
            lists.replaceChildren(contributionList("推高概率", ranked.filter(([, value]) => value > 0), "positive", maximum),
                contributionList("拉低概率", ranked.filter(([, value]) => value < 0).reverse(), "negative", maximum));
        }
        select.addEventListener("change", showPoint);
        showPoint();
    }
}

function renderShot() {
    const payload = state.payload;
    publicReplay.chooseDownload(payload?.models[0]);
    const row = payload?.models[0]?.metadata || state.rows.find(r => r.shot === state.shot) || {};
    el("shot-title").textContent = state.shot === null ? "选择一炮" : `#${state.shot}`;
    el("shot-class").textContent = kind[row.class] || "";
    el("shot-meta").textContent = state.shot === null ? "" :
        "危险分数 " + format(row.score, 3) + "  ·  破裂参考时刻（IP 最快降流） " +
        (Number.isFinite(row.event_ms) ? format(row.event_ms) + " ms" : "未取得");
    el("legend").replaceChildren();
    el("model-status").replaceChildren();
    renderAttribution(payload?.models || []);
    el("secondary").replaceChildren();
    const channelErrors = el("channel-errors");
    channelErrors.replaceChildren();
    state.auxiliary = [];
    if (payload) {
        const t = [];
        for (const signal of [payload.signals.IP, payload.signals.CCIP, ...payload.models]) {
            if (signal?.time?.length) t.push(signal.time[0], signal.time.at(-1));
        }
        if (t.length && Math.max(...t) > Math.min(...t)) state.domain = [Math.min(...t), Math.max(...t)];
        else state.domain = [0, 1000];
        for (const channel of ["IP", "CCIP"]) {
            addLegend(payload.signals[channel]?.error ? `${channel}（缺失）` : channel, colors[channel]);
        }
        for (const [index, model] of payload.models.entries()) {
            if (!model.error) addLegend(model.name, colors.probabilities[index]);
            const line = node("div", undefined, "model-line");
            line.append(node("b", model.name), statusTag(model.metadata.outcome));
            if (model.error) line.append(node("span", model.error));
            {
                const m = model.metadata;
                const lead = Number.isFinite(m.alarm_ms) && Number.isFinite(m.event_ms) ? m.event_ms - m.alarm_ms : null;
                line.append(node("span", `阈值 ${format(m.threshold, 3)} · 报警 ${format(m.alarm_ms)} ms · 提前 ${format(lead)} ms`));
            }
            el("model-status").append(line);
        }
        if (Number.isFinite(row.event_ms)) addLegend("破裂参考时刻", colors.event, true);
        for (const channel of state.channels) {
            const signal = payload.signals[channel];
            if (!signal) continue;
            if (signal.error) {
                channelErrors.append(node("li", `${channel} · ${signal.error}`));
                continue;
            }
            const canvas = node("canvas", undefined, "aux-canvas");
            canvas.setAttribute("aria-label", `${channel} 波形`);
            state.auxiliary.push({canvas, channel, signal});
            enableChart(canvas);
            el("secondary").append(canvas);
        }
    }
    channelErrors.hidden = channelErrors.childElementCount === 0;
    el("main-chart").toggleAttribute("data-time-axis", !state.auxiliary.length);
    state.auxiliary.at(-1)?.canvas.setAttribute("data-time-axis", "");
    drawAll();
}

function scaleBounds(series, domain) {
    let low = Infinity, high = -Infinity;
    for (const curve of series) {
        for (let i = 0; i < curve.values.length; i++) {
            const v = curve.values[i];
            if (Number.isFinite(v) && curve.time[i] >= domain[0] && curve.time[i] <= domain[1]) {
                low = Math.min(low, v);
                high = Math.max(high, v);
            }
        }
    }
    if (!Number.isFinite(low)) return [0, 1];
    const padding = high === low ? Math.max(.01, Math.abs(low) * .05) : (high - low) * .09;
    return [low - padding, high + padding];
}

function geometry(canvas) {
    const axisSpace = canvas.hasAttribute("data-time-axis") ? 37 : 0;
    return {left: 71, right: canvas.clientWidth - 71, top: canvas.id === "main-chart" ? 25 : 0,
        bottom: canvas.clientHeight - axisSpace};
}

function drawChart(canvas, leftSeries, rightSeries, leftLabel, rightLabel, marks, thresholds) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w < 200 || h < 80) return;
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
    }
    const {left, right, top, bottom} = geometry(canvas);
    const showTimeAxis = canvas.hasAttribute("data-time-axis");
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, w, h);
    const domain = state.view || state.domain;
    const leftKey = canvas.id === "main-chart" ? "current" : leftLabel;
    const bounds = state.vertical.get(leftKey) || scaleBounds(leftSeries, state.domain);
    const probability = state.vertical.get("probability") || [0, 1];
    plotAxes.set(canvas, {left: {key: leftKey, range: bounds},
        right: rightLabel ? {key: "probability", range: probability} : null});
    const x = time => left + (time - domain[0]) / (domain[1] - domain[0]) * (right - left);
    const y = (value, second) => {
        const [low, high] = second ? probability : bounds;
        return bottom - (value - low) / (high - low) * (bottom - top);
    };
    context.font = '12px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    context.textBaseline = "middle";
    context.strokeStyle = "#e1e8f0";
    context.fillStyle = "#52677b";
    for (let i = 0; i <= 5; i++) {
        const fraction = i / 5, gridY = bottom - fraction * (bottom - top);
        const gridX = left + fraction * (right - left);
        context.beginPath();
        context.moveTo(left, gridY);
        context.lineTo(right, gridY);
        context.moveTo(gridX, top);
        context.lineTo(gridX, bottom);
        context.stroke();
        // Keep the end labels inside their own row where the canvases meet.
        const labelY = Math.max(7, Math.min(gridY, h - 7));
        context.textAlign = "right";
        context.fillText(tickFormat.format(bounds[0] + fraction * (bounds[1] - bounds[0])), left - 6, labelY);
        if (rightLabel) {
            context.textAlign = "left";
            const value = probability[0] + fraction * (probability[1] - probability[0]);
            context.fillText(state.vertical.has("probability") ? tickFormat.format(value) : value.toFixed(1), right + 6, labelY);
        }
        if (showTimeAxis) {
            context.textAlign = "center";
            context.fillText(tickFormat.format(domain[0] + fraction * (domain[1] - domain[0])), gridX, bottom + 13);
        }
    }
    context.strokeStyle = "#a1b2c4";
    context.strokeRect(left, top, right - left, bottom - top);
    context.textAlign = "center";
    if (showTimeAxis) context.fillText("时间 (ms)", (left + right) / 2, h - 7);
    for (const [label, position, rotation] of [[leftLabel, 14, -Math.PI / 2], [rightLabel, w - 13, Math.PI / 2]]) {
        if (!label) continue;
        context.save();
        context.translate(position, (top + bottom) / 2);
        context.rotate(rotation);
        context.fillText(label, 0, 0);
        context.restore();
    }
    context.save();
    context.beginPath();
    context.rect(left, top, right - left, bottom - top);
    context.clip();
    const line = (x1, y1, x2, y2, color, dash) => {
        context.strokeStyle = color;
        context.setLineDash(dash);
        context.beginPath();
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
        context.stroke();
        context.setLineDash([]);
    };
    for (const mark of marks) line(x(mark.time), top, x(mark.time), bottom, mark.color, mark.dash);
    for (const target of thresholds) line(left, y(target.threshold, true), right, y(target.threshold, true), target.color, [3, 4]);
    for (const [curves, second] of [[leftSeries, false], [rightSeries, true]]) {
        for (const curve of curves) {
            let connected = false;
            context.beginPath();
            context.strokeStyle = curve.color;
            context.lineWidth = second ? 1.65 : 1.2;
            for (let i = 0; i < curve.values.length; i++) {
                const value = curve.values[i];
                if (!Number.isFinite(value)) {
                    connected = false;
                    continue;
                }
                if (connected) context.lineTo(x(curve.time[i]), y(value, second));
                else context.moveTo(x(curve.time[i]), y(value, second));
                connected = true;
            }
            context.stroke();
        }
    }
    if (state.hover !== null) line(x(state.hover), top, x(state.hover), bottom, "#7890a6", [3, 3]);
    if (state.drag?.canvas === canvas && state.drag.box) {
        context.fillStyle = "#2673a529";
        context.fillRect(Math.min(state.drag.start, state.drag.end), top, Math.abs(state.drag.end - state.drag.start), bottom - top);
    }
    context.restore();
}

function drawAll() {
    const p = state.payload;
    const left = [], right = [], marks = [], thresholds = [];
    if (p) {
        for (const name of ["IP", "CCIP"]) {
            const signal = p.signals[name];
            if (signal?.time?.length) left.push({...signal, name, color: colors[name]});
        }
        const event = p.models[0]?.metadata.event_ms;
        if (Number.isFinite(event)) marks.push({time: event, color: colors.event, dash: [5, 5]});
        for (const [index, model] of p.models.entries()) {
            const color = colors.probabilities[index];
            if (model.time.length) right.push({...model, color});
            if (Number.isFinite(model.metadata.alarm_ms)) marks.push({time: model.metadata.alarm_ms, color, dash: [2, 4]});
            if (Number.isFinite(model.metadata.threshold) && !model.error) thresholds.push({threshold: model.metadata.threshold, color});
        }
    }
    drawChart(el("main-chart"), left, right, "电流 (kA)", "破裂概率", marks, thresholds);
    for (const {canvas, channel, signal} of state.auxiliary) {
        drawChart(canvas, [{...signal, color: "#176b8a"}], [], channel, "", marks, []);
    }
    el("range").textContent = p ? (state.view || state.domain).map(v => format(v)).join("–") + " ms" : "";
}

function nearestValue(series, time) {
    const times = series.time;
    if (!times?.length || time < times[0] || time > times.at(-1)) return null;
    let lo = 0, hi = times.length - 1;
    while (hi - lo > 1) {
        const mid = Math.floor((hi + lo) / 2);
        if (times[mid] < time) lo = mid;
        else hi = mid;
    }
    return series.values[time - times[lo] < times[hi] - time ? lo : hi];
}

function pointerTime(canvas, position) {
    const {left, right} = geometry(canvas);
    const domain = state.view || state.domain;
    const fraction = Math.max(0, Math.min(1, (position - left) / (right - left)));
    return domain[0] + fraction * (domain[1] - domain[0]);
}

function axisAt(canvas, x, y) {
    const {left, right, top, bottom} = geometry(canvas);
    if (y < top) return null;
    if (y > bottom && !(canvas.hasAttribute("data-time-axis") && x >= left && x <= right)) return null;
    const axes = plotAxes.get(canvas);
    if (x < left) return axes?.left;
    if (x > right) return axes?.right;
    return {key: "time", range: state.view || state.domain};
}

function setView(key, start, span) {
    if (key === "time") {
        const [min, max] = state.domain;
        const edge = Math.max(min - span / 2, Math.min(max - span / 2, start));
        state.view = [edge, edge + span];
    } else {
        const edge = key === "probability" ? Math.max(0, Math.min(1 - span, start)) : start;
        state.vertical.set(key, [edge, edge + span]);
    }
}

function clearView() {
    state.view = null;
    state.vertical.clear();
    state.hover = null;
    state.drag = null;
    el("tooltip").hidden = true;
}

function resetView() {
    clearView();
    drawAll();
}

let drawFrame = 0;
function scheduleDraw() {
    if (drawFrame) return;
    drawFrame = requestAnimationFrame(() => {
        drawFrame = 0;
        drawAll();
    });
}

function enableChart(canvas) {
    canvas.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !state.payload) return;
        const axis = axisAt(canvas, event.offsetX, event.offsetY);
        if (!axis) return;
        const {left, right, top, bottom} = geometry(canvas);
        const horizontal = axis.key === "time";
        state.drag = {canvas, axis, horizontal, box: horizontal && event.shiftKey,
            origin: horizontal ? event.clientX : event.clientY, pixels: horizontal ? right - left : bottom - top,
            start: event.offsetX, end: event.offsetX};
        state.hover = null;
        el("tooltip").hidden = true;
        canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", event => {
        if (!state.payload) return;
        const {left, right, top, bottom} = geometry(canvas);
        const drag = state.drag;
        if (drag?.canvas === canvas) {
            if (drag.box) drag.end = event.offsetX;
            else {
                const [start, end] = drag.axis.range;
                const shift = drag.horizontal ? drag.origin - event.clientX : event.clientY - drag.origin;
                setView(drag.axis.key, start + shift * (end - start) / drag.pixels, end - start);
            }
            scheduleDraw();
            return;
        }
        const inPlot = event.offsetX >= left && event.offsetX <= right && event.offsetY >= top && event.offsetY <= bottom;
        state.hover = inPlot ? pointerTime(canvas, event.offsetX) : null;
        scheduleDraw();
        const tooltip = el("tooltip");
        tooltip.hidden = canvas.id !== "main-chart" || !inPlot;
        if (!tooltip.hidden) {
            const lines = [`${format(state.hover)} ms`];
            for (const name of ["IP", "CCIP"]) {
                lines.push(`${name}   ${format(nearestValue(state.payload.signals[name], state.hover))} kA`);
            }
            for (const [index, model] of state.payload.models.entries()) {
                lines.push(`${index ? "对照" : "主模型"}概率   ${format(nearestValue(model, state.hover), 4)}`);
            }
            tooltip.textContent = lines.join("\n");
            tooltip.style.left = `${Math.max(0, Math.min(canvas.clientWidth - tooltip.offsetWidth - 10, event.offsetX + 14))}px`;
            tooltip.style.top = `${Math.max(0, event.offsetY - tooltip.offsetHeight - 8)}px`;
        }
    });
    canvas.addEventListener("pointerup", event => {
        const drag = state.drag;
        if (drag?.canvas !== canvas) return;
        if (drag.box && Math.abs(event.offsetX - drag.start) > 8) {
            const view = [pointerTime(canvas, drag.start), pointerTime(canvas, event.offsetX)].sort((a, b) => a - b);
            if (view[1] - view[0] > 1) state.view = view;
        }
        state.drag = null;
        scheduleDraw();
    });
    canvas.addEventListener("lostpointercapture", () => {state.drag = null; scheduleDraw();});
    canvas.addEventListener("pointerleave", () => {state.hover = null; el("tooltip").hidden = true; scheduleDraw();});
    canvas.addEventListener("dblclick", event => {
        if (event.button === 0) resetView();
    });
    canvas.addEventListener("wheel", event => {
        if (!state.payload || event.ctrlKey || event.metaKey || !event.deltaY) return;
        const {left, right, top, bottom} = geometry(canvas);
        const {offsetX, offsetY} = event;
        if (offsetX < left || offsetX > right || offsetY < top || offsetY > bottom) return;
        event.preventDefault();
        const fraction = (offsetX - left) / (right - left);
        const [start, end] = state.view || state.domain;
        const oldSpan = end - start;
        const factor = event.deltaY < 0 ? .8 : 1.25;
        const fullSpan = state.domain[1] - state.domain[0];
        const span = Math.min(fullSpan, Math.max(1, oldSpan * factor));
        if (span === fullSpan) state.view = null;
        else setView("time", start + (oldSpan - span) * fraction, span);
        el("tooltip").hidden = true;
        state.hover = start + oldSpan * fraction;
        scheduleDraw();
    }, {passive: false});
}

function moveShot(direction) {
    const index = state.filtered.findIndex(item => item.shot === state.shot) + direction;
    if (index >= 0 && index < state.filtered.length) chooseShot(state.filtered[index].shot);
}

async function setup() {
    enableChart(el("main-chart"));
    new ResizeObserver(drawAll).observe(el("main-chart"));
    el("primary").addEventListener("change", loadRun);
    el("comparison").addEventListener("change", () => {
        saveSelection();
        loadShot(false);
    });
    el("search").addEventListener("input", () => locateShot());
    el("search").addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        locateShot(true);
    });
    for (const id of ["class-filter", "outcome-filter"]) el(id).addEventListener("change", () => filterShots());
    el("shot-range").addEventListener("change", () => {
        const start = Number(el("shot-range").value);
        renderList();
        el("shots").scrollTop = 0;
        const first = state.filtered.find(row => shotRangeStart(row.shot) === start);
        if (first) chooseShot(first.shot);
    });
    el("prev").addEventListener("click", () => moveShot(-1));
    el("next").addEventListener("click", () => moveShot(1));
    el("reset").addEventListener("click", resetView);
    el("clear").addEventListener("click", () => {
        for (const box of document.querySelectorAll(".channel-choice input")) box.checked = false;
        state.channels.clear();
        saveSelection();
        loadShot(false);
    });
    try {
        const config = await request("/api/config");
        state.dataError = config.data_error;
        fillModels(config.runs);
        restoreSelection(config);
        const requested = new URLSearchParams(location.hash.slice(1)).get("shot");
        if (requested && /^\d+$/.test(requested)) el("search").value = requested;
        if (requested && /^\d+$/.test(requested)) state.shot = Number(requested);
        fillChannels(config.inputs, "channels");
        fillChannels(config.additional, "extras");
        el("extra-group").hidden = !config.additional.length;
        if (config.runs.length) await loadRun();
        else alertMessage("没有找到保存了逐炮概率的模型");
    } catch (error) {
        alertMessage(error.message);
    }
}

setup();
