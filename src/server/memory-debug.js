import fs from 'node:fs';
import v8 from 'node:v8';
import {gspnClient, gspnQueryClient} from '../automation/gspn-client.js';
import {solvupClient} from '../solvup/solvup-client.js';

/**
 * 查 Node 主进程内存为什么越跑越大（2026-12-21：1 GB 机器跑 2.6 天 Node 涨到 417 MB，可用只剩 23 MB）。
 * GET  /internal/debug/memory          → Node 内存分项 + 每个浏览器开着几个 context / 页面
 * POST /internal/debug/heap-snapshot   → 堆快照写到 /tmp（之后用 fly ssh sftp 取回对比；写的时候会卡几秒，有任务在跑就拒绝）
 * 另外每 30 分钟在日志记一行 📊 memory，看增长曲线。
 */
const mb = (n) => Math.round(n / 1024 / 1024);

function availableMb() {
    try { return mb(Number(fs.readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+)\s+kB/m)[1]) * 1024); } catch { return null; }
}

function browserInfo(c) {
    if (!c?.browser) return null;
    try {
        const contexts = c.browser.contexts();
        return {connected: c.browser.isConnected(), contexts: contexts.length, pages: contexts.reduce((n, x) => n + x.pages().length, 0)};
    } catch (e) {
        return {error: e.message};
    }
}

/** Playwright 在 Node 里为这个浏览器留着的对象，按类型计数（Request / Response / Frame …）：页面开几天，这些会不会一直攒着 */
function playwrightObjects(c) {
    const objects = c?.browser?._connection?._objects;
    if (!objects) return null;
    const by = {};
    for (const o of objects.values()) by[o._type] = (by[o._type] ?? 0) + 1;
    return {total: objects.size, ...Object.fromEntries(Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 12))};
}

export function memoryReport() {
    const m = process.memoryUsage();
    const h = v8.getHeapStatistics();
    return {
        uptimeHours: Math.round(process.uptime() / 360) / 10,
        availableMb: availableMb(),
        node: {rss: mb(m.rss), heapUsed: mb(m.heapUsed), heapTotal: mb(m.heapTotal), external: mb(m.external), arrayBuffers: mb(m.arrayBuffers),
            heapLimit: mb(h.heap_size_limit), detachedContexts: h.number_of_detached_contexts},
        browsers: {workflow: browserInfo(gspnClient), query: browserInfo(gspnQueryClient), solvup: browserInfo(solvupClient)},
        playwrightObjects: {workflow: playwrightObjects(gspnClient), query: playwrightObjects(gspnQueryClient), solvup: playwrightObjects(solvupClient)},
    };
}

export async function memoryController(req, res) {
    res.json({success: true, ...memoryReport()});
}

export async function heapSnapshotController(req, res) {
    const busy = [gspnClient, gspnQueryClient].some((c) => (c.inflight ?? 0) > 0 || c.isBusy || c.isLoggingIn) || solvupClient.activity;
    if (busy) return res.status(409).json({success: false, message: 'A task is running; try again in a minute'});
    const avail = availableMb();
    const used = mb(process.memoryUsage().heapUsed);
    if (avail != null && avail < used + 60) return res.status(409).json({success: false, message: `Not enough free memory for a snapshot (${avail} MB free, heap ${used} MB)`});
    const file = `/tmp/heap-${new Date().toISOString().replace(/[:.]/g, '-')}.heapsnapshot`;
    const t = Date.now();
    v8.writeHeapSnapshot(file);
    res.json({success: true, file, seconds: (Date.now() - t) / 1000, sizeMb: mb(fs.statSync(file).size)});
}

export function startMemoryLog() {
    setInterval(() => {
        const r = memoryReport();
        const b = Object.entries(r.browsers).map(([k, v]) => `${k} ${v ? `${v.contexts}c/${v.pages}p` : '-'}`).join(', ');
        const objs = Object.entries(r.playwrightObjects).map(([k, v]) => `${k} ${v ? v.total : '-'}`).join(', ');
        console.log(`📊 memory: up ${r.uptimeHours}h, available ${r.availableMb} MB, node rss ${r.node.rss} heap ${r.node.heapUsed}/${r.node.heapTotal} ext ${r.node.external} buf ${r.node.arrayBuffers} detached ${r.node.detachedContexts}; ${b}; playwright objects ${objs}`);
    }, 30 * 60_000).unref();
}
