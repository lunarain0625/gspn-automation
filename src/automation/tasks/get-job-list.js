/**
 * 一次搜索列出所有未交付的 SO，代替逐条 findJob。
 *
 * 用 Service Order Management Light 的 Quick Search：
 *   status1=ALL    → "- Pending (NOT include Repair Completed) -"，所有未修完的
 *   status1=ST035  → Repair Completed，修完但未 Goods Delivered 的
 * 两次搜索合起来就是本地 gspnStatus != GOOD_DELIVERED 的那批 case。
 *
 * 结果表每条记录占两行。Status / Reason 列只有文字没有代码，
 * 代码从页面自己的 status2 / reason1 下拉里反查（选项文本形如 "Pending[ST030]"）。
 *
 * 注意：每页条数是 GSPN 账号级设置（robot2026 已设为 100），这里不做翻页。
 */

const STATUS_FILTERS = ['ALL', 'ST035'];

// Service Order Light 页面结果表的 Status / Reason 列只有文字没有代码。
// 这两张表来自页面 status2 / reason1 下拉（Samsung 固定码），用文字反查代码。
const STATUS_CODE_BY_LABEL = {
    'No Coverage (Can\'t Find ASC)': 'ST005',
    'Assigned to Service Center': 'ST010',
    'Acknowledged (ASC)': 'ST015',
    'Engineer Assigned': 'ST025',
    'Pending': 'ST030',
    'ASC Decline': 'ST033',
    'Repair Completed': 'ST035',
    'Goods Delivered': 'ST040',
    'Cancelled by Triage group': 'ST050',
    'Cancelled by Agent': 'ST051',
    'Cancelled by ASC': 'ST052',
    'Warranty Submitted': 'ST055',
    'Transferred to Other Detail Type': 'ST070',
};

const REASON_CODE_BY_LABEL = {
    'Monitoring/Aging or Not reproduced': 'HP005',
    'Request Tech support (Technical problem)': 'HP010',
    "Re-scheduling by Eng'r or ASC": 'HP015',
    'Re-scheduling by Customer': 'HP020',
    'Re-scheduled due to Environment Problem': 'HP023',
    'Customer not available': 'HP025',
    'Waiting for confirmation from customer': 'HP030',
    'Waiting for confirmation from SAMSUNG': 'HP035',
    'Parts Back Ordered (Samsung)': 'HP040',
    'Parts Allocated(Samsung)': 'HP041',
    'Parts In Transit (Samsung)': 'HP042',
    'Parts Arrived but no G/R yet(ASC)': 'HP043',
    'Parts not available (ASC)': 'HP045',
    'Parts DNA/SNA (ASC)': 'HP046',
    'Credit Block': 'HP050',
    'Parts P/O Cancellation': 'HP051',
    'Natural disaster': 'HP055',
    'Processing exchange': 'HP060',
    'Repair In Progress After Parts Receive': 'HP065',
    'Loaner set provide': 'HP066',
    'VIP Urgent Repair': 'HP068',
    'Waiting for repair price confirmation': 'HP070',
    'Repair price confirmed': 'HP071',
    'Repair price declined': 'HP072',
    'Price confirmation request expired': 'HP074',
    '[OOW] Waiting for repair price confirmation': 'HP080',
    '[OOW] Repair price confirmed': 'HP081',
    '[OOW] Repair price declined': 'HP082',
    'Re-scheduling (due to Part ETA)': 'HP091',
    'Re-visit required (Additional Part)': 'HP092',
    'Re-visit required (Defective Part)': 'HP093',
    'Re-visit required (Wrong information)': 'HP094',
    'Waiting for warranty documents (POP/BOS)': 'HP095',
    'Ready for pickup from customer': 'HPZ21',
    'Transportation not available': 'HPZ22',
    'Checking customer info (address, telephone etc.)': 'HPZ26',
    'Customer request (Product replaced by dealer)': 'HPZ37',
    'Waiting unit replace/refund/trade-in': 'HPZ38',
};

function getRightContentsFrame(businessPage) {
    return businessPage.locator('iframe[name="rightContents"]').contentFrame();
}

function getLeftMenuScrollFrame(businessPage) {
    return businessPage
        .locator('iframe[name="leftMenus"]')
        .contentFrame()
        .locator('iframe[name="b2BLeftMenuScroll"]')
        .contentFrame();
}

async function openServiceOrderManagementLight(businessPage) {
    await businessPage.waitForLoadState('domcontentloaded');
    await businessPage.waitForSelector('iframe[name="leftMenus"]');

    const leftMenuScrollFrame = getLeftMenuScrollFrame(businessPage);

    const display = await leftMenuScrollFrame
        .locator('[id="Service Tracking"]')
        .evaluate((el) => getComputedStyle(el).display);

    if (display !== 'block') {
        await leftMenuScrollFrame.getByRole('cell', {name: 'Service Tracking'}).click();
    }

    await leftMenuScrollFrame.getByRole('cell', {
        name: 'Service Order Management Light',
        exact: true,
    }).click();

    const rightFrame = getRightContentsFrame(businessPage);
    await rightFrame.locator('select[name="status1"]').waitFor({state: 'visible'});
    return rightFrame;
}

async function runQuickSearch(businessPage, rightFrame, statusFilter) {
    await rightFrame.locator('select[name="status1"]').selectOption(statusFilter);
    // --ALL-- 覆盖两个 ASC 账号
    await rightFrame.locator('select[name="asc_code"]').selectOption('');

    const loading = rightFrame.locator('#progressloading');
    // 页面上有两个 "Search" 链接：主搜索 displaySearch 和客户查询 searchPopCustomer，
    // 用 onclick 精确定位主搜索按钮
    await rightFrame.locator('a[onclick^="displaySearch"]').click();
    await loading.waitFor({state: 'visible', timeout: 3000}).catch(() => {});
    await loading.waitFor({state: 'hidden', timeout: 30000}).catch(() => {});
    await businessPage.waitForTimeout(1000);
}

async function parseResultTable(rightFrame) {
    // 用 for 循环而不是 Array 方法：页面加载了 prototype.js，会改写 Array.prototype
    return rightFrame.locator('body').evaluate(() => {
        const tables = document.querySelectorAll('table.tb_brdr.sortable');
        let table = null;
        for (let i = 0; i < tables.length; i++) {
            const t = tables[i];
            if (t.rows.length >= 2 && /Service Order No\./.test(t.rows[0].innerText)) {
                if (!table || t.rows.length > table.rows.length) table = t;
            }
        }

        const totalMatch = /Total\s*:\s*(\d+)/.exec(document.body.innerText);
        const total = totalMatch ? Number(totalMatch[1]) : null;

        if (!table) return {total, jobs: [], error: 'result table not found'};

        const text = (cell) => (cell ? cell.innerText.trim().replace(/\s+/g, ' ') : '');
        const jobs = [];

        // 前两行是表头，之后每两行一条记录
        for (let r = 2; r + 1 < table.rows.length; r += 2) {
            const a = table.rows[r].cells;
            const b = table.rows[r + 1].cells;
            if (!a || a.length < 9 || !b || b.length < 7) continue;

            const soMatch = /(\d{10})/.exec(text(a[1]));
            if (!soMatch) continue;

            jobs.push({
                vendorRa: soMatch[1],
                ascJobNo: text(a[2]),
                createDate: text(a[3]),
                model: text(a[6]),
                serial: text(a[7]),
                wtyStatus: text(a[8]),
                serviceType: text(b[4]),
                statusText: text(b[5]),
                reasonText: text(b[6]),
            });
        }

        return {total, jobs};
    });
}

export async function getJobList(businessPage, statusFilters = STATUS_FILTERS) {
    const rightFrame = await openServiceOrderManagementLight(businessPage);

    const jobsByVendorRa = new Map();
    const summary = {};

    for (const filter of statusFilters) {
        await runQuickSearch(businessPage, rightFrame, filter);
        const {total, jobs, error} = await parseResultTable(rightFrame);

        if (error) {
            throw new Error(`❌ ${error} (status1=${filter})`);
        }

        summary[filter] = {total, parsed: jobs.length};

        for (const job of jobs) {
            jobsByVendorRa.set(job.vendorRa, {
                ...job,
                status: STATUS_CODE_BY_LABEL[job.statusText] ?? null,
                reason: job.reasonText ? (REASON_CODE_BY_LABEL[job.reasonText] ?? null) : null,
                statusFilter: filter,
            });
        }
    }

    return {
        success: true,
        summary,
        jobs: [...jobsByVendorRa.values()],
    };
}
