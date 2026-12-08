"use strict";

const holder = document.getElementById("evaluation-results");
const fraction = (n, d) => d ? `${n}/${d} (${(100 * n / d).toFixed(1)}%)` : "—";

function node(tag, text) {
    const out = document.createElement(tag);
    if (text !== undefined) out.textContent = text;
    return out;
}

function row(name, scope, result) {
    const {coverage: c, metrics: m} = result;
    const e = m?.events;
    const group = name => m?.false_by_group[name];
    const range = c.shot_range ? `${c.shot_range[0]}–${c.shot_range[1]}` : "—";
    return [name, scope, range, `${c.scored_shots}/${c.requested_shots}`, `${c.scored_points}/${c.eligible_points}`,
        e ? fraction(e.before_peak, e.shots) : "—", e ? fraction(e.early16, e.shots) : "—",
        e?.median_lead_ms == null ? "—" : `${e.median_lead_ms} ms`,
        ...["low", "middle", "high"].map(g => group(g) ? fraction(group(g).false_shots, group(g).shots) : "—"),
        m ? fraction(m.false_shots, c.scored_shots) : "—"];
}

function displayTable(rows) {
    const wrap = node("div");
    wrap.className = "scroll";
    const table = node("table");
    const head = node("tr");
    const headings = ["模型", "评估口径", "实际评分炮号范围", "炮数", "有效预测点", "峰前检出", "提前 ≥16 ms", "提前量中位数",
        "低烈度误报", "中烈度误报", "高烈度误报", "总误报"];
    for (const h of headings) head.append(node("th", h));
    const thead = node("thead");
    thead.append(head);
    const body = node("tbody");
    for (const values of rows) {
        const tr = node("tr");
        for (const value of values) tr.append(node("td", value));
        body.append(tr);
    }
    table.append(thead, body);
    wrap.append(table);
    return wrap;
}

async function show() {
    const response = await fetch("results.json", {cache: "no-cache"});
    if (!response.ok) throw new Error("Cannot load evaluation results");
    const data = await response.json();
    const reports = new Map(data.reports.filter(r => r.id !== "baseline").map(r => [r.id, r]));
    const general = [...reports.values()].flatMap(r => [row(r.model, "全名单回放", r.all_shots), row(r.model, "申报的独立测试", r.declared_test)]);
    holder.replaceChildren(general.length ? displayTable(general) : node("p", "暂时没有公开的提交评分。"));
    for (const ref of (data.references ?? []).filter(ref => ref.id !== "reference-e56")) {
        holder.append(node("h3", "参考结果"), node("p", ref.note), displayTable([row(ref.model, "既有测试回放", ref.all_shots)]));
    }
    const comparisons = data.comparisons.filter(r => reports.has(r.left_id) && reports.has(r.right_id));
    if (comparisons.length) {
        holder.append(node("h3", "双方共同的独立测试"));
        for (const e of comparisons) {
            holder.append(displayTable([row(reports.get(e.left_id).model, "相同炮与时刻", e.left),
                row(reports.get(e.right_id).model, "相同炮与时刻", e.right)]));
        }
    }
    if (data.submissions.length) {
        const labels = {scored: "已评分", waiting: "等待维护者确认", invalid: "提交格式或有效覆盖不足"};
        const list = node("ul");
        for (const status of data.submissions) {
            const item = node("li");
            const link = node("a", `请求 #${status.number}`);
            link.href = `https://github.com/Woderine/disruption-result/pull/${status.number}`;
            item.append(link, `　${labels[status.state]}`);
            list.append(item);
        }
        holder.append(node("h3", "提交状态"), list);
    }
}

show().catch(() => { holder.textContent = "暂时无法读取汇总。请刷新后重试。"; });
