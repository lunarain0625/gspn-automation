import fs from 'node:fs';
import {gspnClient, gspnQueryClient} from '../automation/gspn-client.js';
import {solvupClient} from '../solvup/solvup-client.js';

/**
 * 内存看门狗（2026-12-21）：机器 1 GB、没有 swap，连跑两三天后 Node 主进程涨到 400+ MB，
 * 可用内存只剩 20 多 MB，所有任务慢到超时（一步 10 多分钟）。
 * 可用内存连续 3 分钟低于阈值、而且没有任务在跑（GSPN 两个客户端空闲、没在登录、Solvup 没任务）时，
 * 主动退出进程 → fly 重启机器。GSPN 会话每次保活都存在 main-app，重启后自动取回，不用重新过 MFA。
 * 有任务在跑就等它跑完（GSPN 写操作 / Auspost 约快递不能中途打断）。
 */
const LOW_MB = Number(process.env.MEMORY_LOW_MB || 120);
const CHECK_MS = 60_000;
const NEED_LOW_CHECKS = 3;

function availableMb() {
    try {
        const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+)\s+kB/m);
        return m ? Math.round(Number(m[1]) / 1024) : null;
    } catch {
        return null; // 本机 macOS 没有 /proc：不管
    }
}

function busyReason() {
    for (const [name, c] of [['workflow', gspnClient], ['query', gspnQueryClient]]) {
        if ((c.inflight ?? 0) > 0) return `GSPN ${name} task running`;
        if (c.isBusy) return `GSPN ${name} busy`;
        if (c.isLoggingIn) return `GSPN ${name} logging in`;
    }
    if (solvupClient.activity) return 'Solvup task running';
    return null;
}

export function startMemoryWatchdog() {
    if (availableMb() == null) return;
    let low = 0;
    setInterval(() => {
        const avail = availableMb();
        const rss = Math.round(process.memoryUsage().rss / 1024 / 1024);
        if (avail == null || avail >= LOW_MB) { low = 0; return; }
        low += 1;
        const busy = busyReason();
        console.warn(`⚠️ Low memory: ${avail} MB available (node rss ${rss} MB), ${low}/${NEED_LOW_CHECKS}${busy ? `, waiting: ${busy}` : ''}`);
        if (low >= NEED_LOW_CHECKS && !busy) {
            console.error(`🔁 Restarting to free memory (${avail} MB available, node rss ${rss} MB). GSPN sessions are restored after the restart.`);
            process.exit(1);
        }
    }, CHECK_MS).unref();
}
