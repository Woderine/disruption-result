"use strict";

const publicReplay = (() => {
    const run = {id: "cap80_public", name: "80 窗口模型", featured: true, count: 0};
    const csvHeader = "shot,time_ms,ip_ka,ccip_ka,probability";
    let manifestPromise, metadataPromise, lastArchive, downloadUrl;

    async function readJson(file, priority = "auto") {
        const response = await fetch(file, {priority});
        if (!response.ok) throw new Error("无法读取 " + file);
        return response.json();
    }

    function getManifest() {
        if (!manifestPromise) {
            manifestPromise = readJson("shots.json").then(manifest => {
                if (manifest.shots.length !== manifest.entries.length) throw new Error("炮号索引不完整");
                manifest.offsetByShot = new Map(manifest.shots.map((shot, i) => [shot, manifest.entries[i]]));
                return manifest;
            }).catch(error => {manifestPromise = undefined; throw error;});
        }
        return manifestPromise;
    }

    function getMetadata() {
        if (!metadataPromise) {
            metadataPromise = readJson("shot_metadata.json").then(rows => ({
                rows, byShot: new Map(rows.map(row => [row.shot, row]))
            })).catch(error => {metadataPromise = undefined; throw error;});
        }
        return metadataPromise;
    }

    function setArchiveLinks(files) {
        const list = document.getElementById("archive-links");
        list.replaceChildren(...files.map((file, i) => {
            const link = document.createElement("a");
            link.href = file;
            link.download = file;
            link.textContent = "CSV 分卷 " + (i + 1);
            return link;
        }));
    }

    async function loadCsv(shot, manifest, priority) {
        const location = manifest.offsetByShot.get(shot);
        if (!location) throw new Error("没有找到 #" + shot + " 的 CSV");
        const [volume, offset, length] = location;
        const url = manifest.archives[volume];
        let bytes;
        if (lastArchive?.url === url) {
            bytes = lastArchive.bytes.subarray(offset, offset + length);
        } else {
            const response = await fetch(url, {
                headers: {Range: "bytes=" + offset + "-" + (offset + length - 1)}, priority
            });
            if (!response.ok) throw new Error("无法读取 #" + shot + " 的 CSV 分卷");
            const data = new Uint8Array(await response.arrayBuffer());
            if (response.status === 206) {
                bytes = data;
            } else {
                lastArchive = {url, bytes: data};
                bytes = data.subarray(offset, offset + length);
            }
        }
        if (bytes.length !== length) throw new Error("CSV 分卷数据不完整");
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return new Response(stream).text();
    }

    function parseCsv(csv, shot) {
        const signals = [{time: [], values: [], unit: "kA"}, {time: [], values: [], unit: "kA"},
            {time: [], values: []}];
        const lines = csv.trimEnd().split(/\r?\n/);
        if (lines.shift() !== csvHeader) throw new Error("CSV 表头不匹配");
        let last = -Infinity;
        for (const line of lines) {
            const fields = line.split(",");
            const t = Number(fields[1]);
            if (fields.length !== 5 || Number(fields[0]) !== shot || !Number.isFinite(t) || t <= last) {
                throw new Error("CSV 炮号或时间轴无效");
            }
            last = t;
            for (const [col, signal] of signals.entries()) {
                if (fields[col + 2] === "") continue;
                const number = Number(fields[col + 2]);
                if (!Number.isFinite(number)) throw new Error("CSV 信号数值无效");
                const prior = signal.time.at(-1);
                if (Number.isFinite(prior) && t - prior > 1.5) {
                    signal.time.push((prior + t) / 2);
                    signal.values.push(null);
                }
                signal.time.push(t);
                signal.values.push(number);
            }
        }
        return signals;
    }

    async function request(path, params, priority) {
        if (path === "/api/config") {
            const manifest = await getManifest();
            run.count = manifest.shots.length;
            setArchiveLinks(manifest.archives);
            return {runs: [run], inputs: [], additional: [], data_error: null};
        }
        if (path === "/api/shots") return (await getMetadata()).rows;
        if (path === "/api/shot") {
            const shot = Number(params.get("shot"));
            const [manifest, metadata] = await Promise.all([getManifest(), getMetadata()]);
            const csv = await loadCsv(shot, manifest, priority);
            const [IP, CCIP, probabilities] = parseCsv(csv, shot);
            const error = probabilities.time.length ? null : "没有有效概率窗口";
            return {shot, signals: {IP, CCIP}, models: [{
                ...probabilities, id: run.id, name: run.name, metadata: metadata.byShot.get(shot), error, csv
            }]};
        }
        if (path === "/api/signals") return {};
        throw new Error("找不到请求的数据");
    }

    function chooseDownload(model) {
        const link = document.getElementById("csv-download");
        if (model && String(model.metadata.shot) === link.dataset.shot) return;
        if (downloadUrl) URL.revokeObjectURL(downloadUrl);
        downloadUrl = undefined;
        link.hidden = !model;
        if (!model) {
            delete link.dataset.shot;
            link.removeAttribute("href");
            return;
        }
        link.dataset.shot = model.metadata.shot;
        link.download = "shot_" + model.metadata.shot + ".csv";
        downloadUrl = URL.createObjectURL(new Blob([model.csv], {type: "text/csv;charset=utf-8"}));
        link.href = downloadUrl;
    }

    return {request, chooseDownload};
})();
