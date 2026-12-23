/**
 * 工单页下方 SAW/WER 标签里的申请列表（只读）。
 * 列：No | SAW ID | Category | Status | RJT Reason | Request Date | Requester | Request Amt | Confirm Date | Confirmer | Confirm Amt
 * 平台用它看 Samsung 有没有批 "[VOID] W'ty Cost Full Cover"（OW 但 Samsung 全包）。
 *
 * 行按 SAW ID 的格式（SO_0001）认，不依赖表格 id。列表不在页面里就点一下标签再读。
 * 读不到不算任务失败：checked=false，读单的其他内容照常返回。
 */
const COLUMNS = ['no', 'sawId', 'category', 'status', 'rejectReason', 'requestDate', 'requester', 'requestAmount', 'confirmDate', 'confirmer', 'confirmAmount'];

function readTable(columns) {
    const clean = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const rows = [];
    let header = false;
    for (const tr of document.querySelectorAll('tr')) {
        const cells = [...tr.cells].map(clean);
        if (cells[1] === 'SAW ID' && cells[3] === 'Status') header = tr.getClientRects().length > 0 || header;
        if (cells.length >= 9 && /^\d{8,12}_\d{2,6}$/.test(cells[1] ?? '')) {
            rows.push(Object.fromEntries(columns.map((k, i) => [k, cells[i] ?? ''])));
        }
    }
    return {rows, header};
}

export async function readSawList(rightFrame) {
    try {
        const read = () => rightFrame.locator('body').evaluate((_, columns) => window.__readSaw(columns), COLUMNS);
        await rightFrame.locator('body').evaluate((_, src) => { window.__readSaw = new Function(`return (${src})`)(); }, readTable.toString());

        let found = await read();
        if (!found.rows.length) {
            await rightFrame.getByText('SAW/WER', {exact: true}).first().click({timeout: 5000});
            // 列表可能是点了标签才去取的：表头出来后再等一会儿，还是没有行才算没有申请
            for (let i = 0, quiet = 0; i < 20 && quiet < 5; i++) {
                await new Promise(r => setTimeout(r, 400));
                found = await read();
                if (found.rows.length) break;
                quiet = found.header ? quiet + 1 : 0;
            }
        }
        return {checked: found.rows.length > 0 || found.header, rows: found.rows};
    } catch (error) {
        const message = error.message.split('\n')[0];
        console.warn(`⚠️ SAW/WER list not read: ${message}`);
        return {checked: false, rows: [], error: message};
    }
}
