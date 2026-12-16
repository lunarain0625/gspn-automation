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

/**
 * 取消单不在 Quick Search 的任何选项里，要走同一页面的「详细搜索」模式：
 * 页面全局 searchOption=0，用 status2 + req_date_from1/to1（窗口最长 31 天，
 * 超了页面会 alert 并中止），displaySearch(page, 0) 的第一个参数是页码。
 * 详细模式会分页，所以要翻页直到凑够 Total。
 */
const CANCELLED_STATUSES = ['ST050', 'ST051', 'ST052'];
const DETAILED_MAX_WINDOW_DAYS = 31;
const DETAILED_MAX_PAGES = 20;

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

/**
 * 搜索是表单提交：整个 rightContents 重新加载，新页面一到结果就在里面（2026-12-15 实测：
 * 遮罩消失和 Total 出现是同一时刻）。所以等这一次导航 + DOM 解析完就读，不再固定等 1 秒。
 * 没看到导航（比如页面 alert 中止了搜索）就退回老办法：等遮罩 + 1 秒。
 */
async function searchAndWait(businessPage, rightFrame, run) {
    const navigation = businessPage
        .waitForEvent('framenavigated', {predicate: f => f.name() === 'rightContents', timeout: 30000})
        .catch(() => null);
    await run();
    const frame = await navigation;
    const loading = rightFrame.locator('#progressloading');
    if (frame) {
        await frame.waitForLoadState('domcontentloaded').catch(() => {});
        await loading.waitFor({state: 'hidden', timeout: 30000}).catch(() => {});
        return;
    }
    await loading.waitFor({state: 'hidden', timeout: 30000}).catch(() => {});
    await businessPage.waitForTimeout(1000);
}

async function runQuickSearch(businessPage, rightFrame, statusFilter) {
    await rightFrame.locator('select[name="status1"]').selectOption(statusFilter);
    // --ALL-- 覆盖两个 ASC 账号
    await rightFrame.locator('select[name="asc_code"]').selectOption('');

    // 页面上有两个 "Search" 链接：主搜索 displaySearch 和客户查询 searchPopCustomer，
    // 用 onclick 精确定位主搜索按钮
    await searchAndWait(businessPage, rightFrame, () => rightFrame.locator('a[onclick^="displaySearch"]').click());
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

function toGspnDate(value) {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) throw new Error(`❌ Invalid date: ${value}`);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

async function runDetailedSearch(businessPage, rightFrame, status2, fromStr, toStr, page) {
    await rightFrame.locator('body').evaluate(({status2, fromStr, toStr, page}) => {
        const w = window;
        w.searchOption = 0;                                  // 切到详细模式
        const panel = document.getElementById('table02');    // 详细面板默认隐藏
        if (panel) panel.style.display = '';
        document.querySelector('select[name="asc_code"]').value = '';   // --ALL-- 两个账号
        document.querySelector('select[name="status2"]').value = status2;
        document.querySelector('[name="req_date_from1"]').value = fromStr;
        document.querySelector('[name="req_date_to1"]').value = toStr;
        w.displaySearch(page, 0);
    }, {status2, fromStr, toStr, page});

    // 详细搜索（取消单 / 按状态查）保持原来的等法
    const loading = rightFrame.locator('#progressloading');
    await loading.waitFor({state: 'visible', timeout: 3000}).catch(() => {});
    await loading.waitFor({state: 'hidden', timeout: 30000}).catch(() => {});
    await businessPage.waitForTimeout(1000);
}

/**
 * 列出一段时间内被取消的 SO（ST050 Triage / ST051 Agent / ST052 ASC）。
 * 用途：对账时发现 GSPN 侧的取消 —— 这些单既不在 ALL 也不在 ST035 里，
 * 以前被 get-job-status 映射成 GOOD_DELIVERED 丢掉了。
 */
export async function getCancelledJobs(businessPage, {from, to} = {}) {
    return getJobsByStatus(businessPage, {from, to, statuses: CANCELLED_STATUSES});
}

const KNOWN_STATUS_CODES = new Set(Object.values(STATUS_CODE_BY_LABEL));

/**
 * 详细搜索：时间窗（按 Request Date，最长 31 天）内指定状态的 SO，两个 ASC 账号都查。
 * 例：statuses=['ST040'] 查已交付的（快速搜索的 ALL / ST035 不含交付后的单）。
 */
/** 调试用（只读）：详细搜索的表单字段、页面提示、弹窗，看清楚搜索为什么查不到 */
async function snapshotSearchPage(rightFrame) {
    return rightFrame.locator('body').evaluate(() => {
        const fields = [];
        const els = document.querySelectorAll('input, select');
        for (let i = 0; i < els.length; i++) {
            const el = els[i];
            if (!el.name || el.type === 'hidden' && !/date|status|reason|search|page|asc/i.test(el.name)) continue;
            const f = {name: el.name, type: el.type, value: el.value};
            if (el.tagName === 'SELECT') {
                const opts = [];
                for (let j = 0; j < Math.min(el.options.length, 12); j++) opts.push(el.options[j].value + '=' + el.options[j].text.trim());
                f.options = opts;
            }
            fields.push(f);
        }
        const fn = typeof window.displaySearch === 'function' ? String(window.displaySearch).slice(0, 3000) : null;
        return {fields, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 1500), displaySearch: fn};
    });
}

export async function getJobsByStatus(businessPage, {from, to, statuses = CANCELLED_STATUSES, debug = false} = {}) {
    const bad = statuses.filter((s) => !KNOWN_STATUS_CODES.has(s));
    if (!statuses.length || bad.length) {
        throw new Error(`❌ Unknown GSPN status code(s): ${bad.join(', ') || '(none given)'}`);
    }

    const toDate = to ? new Date(to) : new Date();
    const fromDate = from ? new Date(from) : new Date(toDate.getTime() - 30 * 86400000);
    const days = Math.round((toDate - fromDate) / 86400000);

    if (days < 0 || days > DETAILED_MAX_WINDOW_DAYS) {
        throw new Error(`❌ Date window must be 0-${DETAILED_MAX_WINDOW_DAYS} days (got ${days})`);
    }

    const fromStr = toGspnDate(fromDate);
    const toStr = toGspnDate(toDate);

    const rightFrame = await openServiceOrderManagementLight(businessPage);

    const jobsByVendorRa = new Map();
    const summary = {};

    for (const status2 of statuses) {
        let total = null;
        let parsed = 0;

        for (let page = 1; page <= DETAILED_MAX_PAGES; page++) {
            const dialogs = [];
            const onDialog = (dialog) => { dialogs.push(dialog.message()); };
            if (debug) businessPage.on('dialog', onDialog);
            const before = debug ? await snapshotSearchPage(rightFrame).catch((e) => ({error: e.message})) : null;
            await runDetailedSearch(businessPage, rightFrame, status2, fromStr, toStr, page);
            const result = await parseResultTable(rightFrame);
            if (debug) {
                businessPage.off('dialog', onDialog);
                const after = await snapshotSearchPage(rightFrame).catch((e) => ({error: e.message}));
                return {success: true, debug: {status2, fromStr, toStr, before, after: {fields: after.fields, text: after.text}, dialogs, result: {total: result.total, n: result.jobs.length, error: result.error}}};
            }

            if (result.error) throw new Error(`❌ ${result.error} (status2=${status2})`);

            total = result.total ?? 0;
            let added = 0;

            for (const job of result.jobs) {
                if (jobsByVendorRa.has(job.vendorRa)) continue;
                jobsByVendorRa.set(job.vendorRa, {
                    ...job,
                    status: STATUS_CODE_BY_LABEL[job.statusText] ?? null,
                    reason: job.reasonText ? (REASON_CODE_BY_LABEL[job.reasonText] ?? null) : null,
                    statusFilter: status2,
                });
                added++;
            }
            parsed += added;

            // 空页 / 凑够了 / 这页没新东西 → 不用再翻
            if (result.jobs.length === 0 || parsed >= total || added === 0) break;
        }

        summary[status2] = {total, parsed};
    }

    return {
        success: true,
        window: {from: fromStr, to: toStr},
        summary,
        jobs: [...jobsByVendorRa.values()],
    };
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


/**
 * 按 ASC Job No 逐个 Unique Search（不限状态 / 日期，已交付的也能搜到），只读。
 * 例：Solvup 单在 GSPN 里开活用的 ASC Job No 是 SOLVUP<单号>，对不上平台时拿它查 GSPN 实际状态。
 * 注：详细搜索（getJobsByStatus）GSPN 限制日期跨度（超了弹 "Please check Date :"），status2 下拉也是空的，目前不可用。
 */
export async function findJobsByAscJobNo(businessPage, ascJobNos, {account} = {}) {
    const rightFrame = await openServiceOrderManagementLight(businessPage);
    // Unique Search 必须选一个 Ship-to-Branch（--ALL-- 会弹 "Please Input the Ship-to-Branch"），默认每个账号各搜一次；
    // 传 account 只搜那一个（建活都在 0003898099，另一个是 B2B 买配件用的）
    const allAccounts = await rightFrame.locator('select[name="asc_code"] option').evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean));
    if (account && !allAccounts.includes(account)) throw new Error(`❌ Unknown Ship-to-Branch account ${account} (have ${allAccounts.join(', ')})`);
    const accounts = account ? [account] : allAccounts;
    const results = [];
    for (const ascJobNo of ascJobNos) {
        const entry = {ascJobNo, jobs: [], dialogs: [], notes: []};
        for (const account of accounts) {
          const onDialog = (dialog) => { entry.dialogs.push(`${account}: ${dialog.message()}`); };
          try {
            // 上一次搜索的 loading 遮罩还在会挡住点击（2026-12-16 线上一次整批失败）
            await rightFrame.locator('#progressloading').waitFor({state: 'hidden', timeout: 60000}).catch(() => {});
            await rightFrame.locator('#service_order_no').fill('');
            await rightFrame.locator('[name="asc_job_no"]').fill(ascJobNo);
            await rightFrame.locator('select[name="asc_code"]').selectOption(account);
            businessPage.on('dialog', onDialog);
            // 跟 find-job 一样：结果是 Ajax 填进表格的，以出现 Edit 链接为准（搜不到就等满 10 秒）
            await rightFrame.getByRole('link', {name: 'Unique Search'}).click();
            await rightFrame.getByRole('link', {name: 'Edit'}).first().waitFor({state: 'visible', timeout: 10000}).catch(() => {});
            await rightFrame.locator('#progressloading').waitFor({state: 'hidden', timeout: 60000}).catch(() => {});
            businessPage.off('dialog', onDialog);
            const result = await parseResultTable(rightFrame);
            if (result.error) entry.notes.push(`${account}: ${result.error}`);
            for (const job of result.jobs) {
                // 搜不到时表格里可能还是上一次的结果，只认 ASC Job No 一致的行
                if (job.ascJobNo.toUpperCase() !== ascJobNo.toUpperCase()) continue;
                entry.jobs.push({
                    ...job,
                    account,
                    status: STATUS_CODE_BY_LABEL[job.statusText] ?? null,
                    reason: job.reasonText ? (REASON_CODE_BY_LABEL[job.reasonText] ?? null) : null,
                });
            }
          } catch (error) {
            entry.notes.push(`${account}: ${error.message.split('\n')[0]}`);
            businessPage.off('dialog', onDialog);
          }
            if (entry.jobs.length) break;
        }
        results.push(entry);
    }
    return {success: true, accounts, results};
}
