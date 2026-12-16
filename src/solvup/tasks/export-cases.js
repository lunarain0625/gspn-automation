/**
 * 门户首页的 "Export CSV"：我们经手过的全部单（2026-12-17 有 2098 张、79 列，跟 API detail 字段差不多，
 * 没有更新时间和 notes）。门户在后台生成，要等 3–4 分钟才开始下载。
 */
import fs from 'node:fs';
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';
import {parseCsv} from '../utils/csv.js';

const EXPORT_TIMEOUT_MS = 10 * 60 * 1000;

export async function exportSolvupCases(page, client) {
    step('Open case list');
    await client.open(page, `${SOLVUP_BASE}/requests/lists`);

    const button = page.locator('#RequestUserExportForm [type=submit], #RequestUserExportForm button').first();
    if (!(await button.count())) throw new SolvupError('Solvup: no "Export CSV" button on the case list', 'UNEXPECTED_PAGE');

    step('Wait for CSV export');
    const [download] = await Promise.all([
        page.waitForEvent('download', {timeout: EXPORT_TIMEOUT_MS}),
        button.click(),
    ]);
    const file = await download.path();
    if (!file) throw new SolvupError(`Solvup: CSV download failed (${await download.failure()})`, 'DOWNLOAD_FAILED');

    step('Parse CSV');
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    await download.delete().catch(() => {});
    return {fileName: download.suggestedFilename(), count: rows.length, rows, fetchedAt: new Date().toISOString()};
}
