import {chromium} from 'playwright';
import fs from 'fs';
import path from 'path';
import {searchPart} from './tasks/search-part.js';
import {createJob} from './tasks/create-job.js';
import {findJob} from './tasks/find-job.js';
import {updateJobRepairInfo} from './tasks/update-job-repair-info.js';
import {completeJob} from "./tasks/complete-job.js";
import {deliverGood} from "./tasks/deliver-good.js";
import {addParts} from "./tasks/add-parts.js";
import {createPo} from "./tasks/create-po.js";
import {getDeviceInfoBySn} from "./tasks/get-device-info-by-sn.js";
import {updateJobStatus} from "./tasks/update-job-status.js";
import {billingJob, ensureBilled} from "./tasks/billing-job.js";
import {getJobStatus} from "./tasks/get-job-status.js";
import {getJobInfo} from "./tasks/get-job-info.js";
import {uploadJobAttachments} from "./tasks/upload-job-attachments.js";
import {searchPartsByModel} from "./tasks/search-parts-by-model.js";
import {getJobSheet} from "./tasks/get-job-sheet.js";
import {getJobList, getCancelledJobs, getJobsByStatus, findJobsByAscJobNo} from "./tasks/get-job-list.js";
import {resetJob} from "./tasks/reset-job.js";
import {overwriteJobCustomer} from "./tasks/customer-popup.js";
import {applyInspectionFee} from "./tasks/apply-inspection-fee.js";
import {getDefaultCredentials} from './utils/credentials.js';
import {describeActivity, finishActivity, runWithActivity, startActivity, step} from './utils/progress.js';
import {attachDialogRecorder, collectGspnErrors, readPageErrors, withGspnMessages} from "./utils/gspn-messages.js";
import {detectLoginTerms, waitForDashboardAcceptingTerms} from './utils/login-terms.js';
import {clearSharedSession, loadSharedSession, saveSharedSession} from './utils/session-store.js';

const CONFIG = {
    baseUrl: 'https://gspn2.samsungcsportal.com',
    loginUrl: 'https://gspn2.samsungcsportal.com/index.jsp',
    dashboardUrl: 'https://gspn2.samsungcsportal.com/main.jsp',
    partsSearchUrl: 'https://biz2.samsungcsportal.com/master/part/GeneralPartInfo.jsp',
    storagePath: 'state.json',
    sessionCheckIntervalMs: 5 * 60 * 1000,
    loginTimeoutMs: 180000,
    defaultTimeoutMs: 30000,
    captchaTtlMs: 5 * 60 * 1000,
    debugDir: 'debug',
    debugKeep: 20,
    credentials: {
        username: process.env.GSPN_USERNAME,
        password: process.env.GSPN_PASSWORD
    }
};

const LOGIN_SELECTORS = {
    loginId: '#login_form_all input[name="LOGIN_ID"]',
    password: 'input[type="password"]',
    captchaImage: '#recaptcha_challenge_image',
    captchaResponse: '#recaptcha_response_field'
};

/** 首页最多用这么久就换新的（在保活里做），释放 Playwright 留在 Node 里的对象 */
const MAIN_PAGE_MAX_AGE_MS = 30 * 60_000;

class GspnClient {
    constructor(config = CONFIG, name = 'client') {
        this.config = config;
        this.name = name;
        // 另一个 client（写 / 查各一个）。两边共用同一个 GSPN 会话：一个登上了另一个直接复制 cookie，只过一次 MFA
        this.peer = null;
        this.browser = null;
        this.context = null;
        this.page = null;
        this.businessPage = null;
        this.keepAliveTimer = null;
        this.isBusy = false;
        this.isLoggedIn = false;
        // 等待人工输入验证码的登录。页面必须保持存活，所以状态挂在实例上。
        this.pendingLogin = null;
        // 登录尝试用的独立 context，成功后才替换掉正在用的会话
        this.loginContext = null;
        this.loginPage = null;
        this.isLoggingIn = false;
        // 业务页及其弹窗里 GSPN 弹过的提示，失败时拼进报错（见 utils/gspn-messages.js）
        this.gspnDialogs = [];
        this.currentCredentials = {
            username: this.config.credentials.username,
            password: this.config.credentials.password
        };
        // 当前会话是不是个人账号登的：个人账号不去面板取默认账号
        this.usingPersonal = false;
        this.loginIsPersonal = false;
        // 当前任务在做什么 / 上一个任务各步耗时（状态接口给 portal 队列页面看）
        this.activity = null;
        this.lastActivity = null;
    }

    activityState() {
        return {current: describeActivity(this.activity), last: describeActivity(this.lastActivity)};
    }

    async initBrowser() {
        if (this.browser) return;
        this.browser = await chromium.launch({
            headless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });
    }

    async createContext(storageState = undefined) {
        this.context = await this.browser.newContext({storageState});
        this.page = await this.context.newPage();
        this.page.setDefaultTimeout(this.config.defaultTimeoutMs);
    }

    /**
     * 登录用的干净 context。必须不带旧 cookie，否则 GSPN 会直接跳回 main.jsp，
     * 也就没法换账号登录。
     */
    async openLoginContext() {
        await this.initBrowser();
        await this.closeLoginContext();

        this.loginContext = await this.browser.newContext();
        this.loginPage = await this.loginContext.newPage();
        this.loginPage.setDefaultTimeout(this.config.defaultTimeoutMs);

        return this.loginPage;
    }

    async closeLoginContext() {
        if (this.loginPage) {
            await this.loginPage.close().catch(() => {
            });
            this.loginPage = null;
        }

        if (this.loginContext) {
            await this.loginContext.close().catch(() => {
            });
            this.loginContext = null;
        }
    }

    /**
     * 登录成功后才用新会话顶掉旧的。
     * 反过来说：登录失败时旧会话原封不动，不会因为试错密码就把人踢下线。
     */
    async promoteLoginContext() {
        const newContext = this.loginContext;
        const newPage = this.loginPage;

        this.loginContext = null;
        this.loginPage = null;

        if (this.businessPage) {
            await this.businessPage.close().catch(() => {
            });
            this.businessPage = null;
        }

        if (this.context && this.context !== newContext) {
            await this.context.close().catch(() => {
            });
        }

        this.context = newContext;
        this.page = newPage;

        await this.context.storageState({path: this.config.storagePath});
    }

    async init() {
        if (this.page && !this.page.isClosed()) {
            console.log('🚀 Already initialized');
            return;
        }

        this.businessPage = null;
        this.page = null;
        this.context = null;

        await this.initBrowser();

        const storageState = fs.existsSync(this.config.storagePath)
            ? this.config.storagePath
            : undefined;

        await this.createContext(storageState);

        await this.ensureLoggedIn();
        this.startKeepAlive();
    }

    async ensureLoggedIn() {
        const alive = await this.checkSessionAlive();

        // 会话是活的就把标志位补上 —— 进程重启后 state.json 还在、
        // 但 isLoggedIn 是 false，portal 会误显示成 OFFLINE。
        this.isLoggedIn = alive;

        if (alive) return;

        // 真登录要人去点 MFA：先试试另一个 client 的会话 / main-app 里存的会话
        if (await this.restoreSharedSession('session expired')) return;

        const result = await this.performLogin();

        // 自动续登录失败时直接抛出原因，否则后面会在找 frame 时报一个看不懂的错
        if (!result.success) {
            throw new Error(
                `GSPN auto login failed [${result.code ?? 'UNKNOWN'}]: ${result.message}`
            );
        }
    }

    async ensureBusinessPage() {
        await this.ensureLoggedIn();

        const pageAlive = this.page && !this.page.isClosed();
        const businessAlive = this.businessPage && !this.businessPage.isClosed();

        if (!pageAlive) {
            this.businessPage = null;
            this.page = null;
            this.context = null;
            this.browser = null;
            await this.init();
        }

        if (businessAlive) {
            try {
                await this.businessPage.waitForLoadState('domcontentloaded');
                const rightFrame = this.businessPage
                    .locator('iframe[name="rightFrame"]')
                    .contentFrame();
                const isSystemError = await rightFrame
                    .locator('text=System Error')
                    .isVisible()
                    .catch(() => false);
                if (isSystemError) {
                    console.warn('⚠️ Business page is on System Error page, reopening...');
                    this.businessPage = null;
                } else {
                    return this.businessPage;
                }
            } catch (error) {
                this.businessPage = null;
            }
        }

        const menuFrame = this.page.locator('frame[name="menu"]').contentFrame();
        const popupPromise = this.page.waitForEvent('popup');

        await menuFrame.getByText('Business').click();

        const businessPage = await popupPromise;
        await businessPage.waitForLoadState('domcontentloaded');
        await businessPage.waitForSelector('iframe[name="leftMenus"]');

        this.businessPage = businessPage;
        attachDialogRecorder(businessPage, this.gspnDialogs);
        return this.businessPage;
    }

    async withBusinessPage(task, label = 'task') {
        const activity = startActivity(label);
        this.activity = activity;
        this.inflight = (this.inflight ?? 0) + 1;
        let ok = false;
        try {
            const result = await runWithActivity(activity, () => this.runOnBusinessPage(task, label));
            ok = !(result && typeof result === 'object' && result.success === false);
            return result;
        } finally {
            this.lastActivity = finishActivity(activity, ok);
            if (this.activity === activity) this.activity = null;
            this.inflight -= 1;
            // 查询 client 可能同时跑几个任务，只在最后一个结束时清场，免得关掉别人正在用的弹窗
            if (this.inflight === 0) await this.sweepStrayPages(label);
        }
    }

    /**
     * 关掉没人用的页面：任务里 GSPN 自己弹出的窗口、任务出错时没关的弹窗、
     * 失败的会话恢复留下的 context。每个页面一个渲染进程（45–120 MB），
     * fly.io 1 GB 的机器跑 4–5 小时就会被塞满（2026-12-15：21 个 Chrome 进程、只剩 68 MB）。
     * 只留主页面和业务页；正在登录时不动。
     */
    async sweepStrayPages(reason = '') {
        if (!this.browser || this.isLoggingIn || this.adopting || (this.inflight ?? 0) > 0) return 0;
        let closed = 0;
        const urls = [];
        for (const ctx of this.browser.contexts()) {
            if (ctx === this.loginContext) continue;
            if (ctx !== this.context) {
                urls.push('(old context)');
                await ctx.close().catch(() => {});
                closed++;
                continue;
            }
            for (const p of ctx.pages()) {
                if (p === this.page || p === this.businessPage || p.isClosed()) continue;
                urls.push(p.url().replace(/\?.*$/, '').slice(-60));
                await p.close().catch(() => {});
                closed++;
            }
        }
        if (closed) console.log(`🧹 [${this.name}] closed ${closed} stray page(s) after ${reason}: ${urls.join(', ')}`);
        return closed;
    }

    pageCount() {
        if (!this.browser) return 0;
        return this.browser.contexts().reduce((n, c) => n + c.pages().length, 0);
    }

    async runOnBusinessPage(task, label) {
        step('Opening GSPN business page');
        const businessPage = await this.ensureBusinessPage();
        attachDialogRecorder(businessPage, this.gspnDialogs);
        const startedAt = Date.now();
        // 业务页是复用的，上一个任务的错误栏可能还挂着，先记下来免得算到这次头上
        const staleErrors = await readPageErrors(businessPage).catch(() => []);
        const gspnErrors = () => collectGspnErrors([businessPage], this.gspnDialogs, startedAt, staleErrors).catch(() => []);

        try {
            const result = await task(businessPage);
            // 任务自己返回失败（没抛错）时，也把 GSPN 当时的原话补上
            if (result && typeof result === 'object' && result.success === false) {
                const message = result.message ?? result.error ?? `${label} failed`;
                return {...result, message: withGspnMessages(message, await gspnErrors())};
            }
            return result;
        } catch (error) {
            // 先读 GSPN 的报错（截图前页面还在出错现场），放在错误信息最前面
            const gspn = await gspnErrors();
            if (gspn.length && error instanceof Error) {
                error.message = withGspnMessages(error.message, gspn);
                error.gspnMessages = gspn;
            }
            // 带上失败时在做哪一步，portal 上一眼能看出卡在哪
            const failedStep = this.activity?.step;
            if (failedStep && error instanceof Error && !error.message.includes(`[step: `)) {
                error.message = `${error.message} [step: ${failedStep}]`;
            }
            const artifact = await this.captureFailureArtifacts(label, error);
            if (artifact) {
                error.debugArtifact = artifact;
            }
            throw error;
        }
    }

    /**
     * 任务失败时把现场存下来：整页截图 + 每个 frame 的 HTML。
     * fly.io 上是无头运行、文件系统还是临时的，所以这些文件是出问题后
     * 唯一能看到页面长什么样的东西，通过 /internal/debug 取回。
     */
    async captureFailureArtifacts(label, error) {
        try {
            const page = (this.businessPage && !this.businessPage.isClosed())
                ? this.businessPage
                : this.page;

            if (!page || page.isClosed()) return null;

            const dir = this.config.debugDir;
            fs.mkdirSync(dir, {recursive: true});

            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const base = `${stamp}_${label}`.replace(/[^A-Za-z0-9_-]/g, '_');

            // 表单在 iframe 里各自滚动，fullPage 只管顶层；GSPN 的报错在 iframe 顶部，
            // 不先滚回去的话截图里看不到
            for (const frame of page.frames()) {
                await frame.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
            }
            await page.screenshot({
                path: path.join(dir, `${base}.png`),
                fullPage: true
            }).catch((e) => console.warn('⚠️ screenshot failed:', e.message));

            // 表单都在 iframe 里，顶层 HTML 不含内容，所以逐个 frame dump
            const chunks = [`<!-- label: ${label} -->`, `<!-- error: ${error?.message} -->`];
            for (const frame of page.frames()) {
                const html = await frame.content().catch(() => '<!-- unavailable -->');
                chunks.push(`\n<!-- ===== frame name="${frame.name()}" url="${frame.url()}" ===== -->\n${html}`);
            }
            fs.writeFileSync(path.join(dir, `${base}.html`), chunks.join('\n'));

            // 错误信息单独存一份，列表接口读这个就够了，不用去翻几百 KB 的 HTML
            fs.writeFileSync(path.join(dir, `${base}.json`), JSON.stringify({
                label,
                message: error?.message ?? String(error),
                gspnMessages: error?.gspnMessages ?? [],
                stack: error?.stack ?? null,
                at: new Date().toISOString(),
                url: page.url()
            }, null, 2));

            this.pruneDebugDir(dir);

            console.error(`📸 Saved failure artifacts: ${base}.png / ${base}.html`);
            return base;
        } catch (e) {
            console.warn('⚠️ Could not capture failure artifacts:', e.message);
            return null;
        }
    }

    /** 磁盘是临时的但也别撑爆，只留最近的 debugKeep 组。 */
    pruneDebugDir(dir) {
        try {
            const files = fs.readdirSync(dir)
                .map((name) => ({name, time: fs.statSync(path.join(dir, name)).mtimeMs}))
                .sort((a, b) => b.time - a.time);

            for (const file of files.slice(this.config.debugKeep * 3)) {
                fs.unlinkSync(path.join(dir, file.name));
            }
        } catch (e) {
            console.warn('⚠️ Could not prune debug dir:', e.message);
        }
    }

    async searchPart(keyword) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async () => {
                return await searchPart(this.context, this.config, keyword);
            }, 'searchPart');
        } finally {
            this.isBusy = false;
        }
    }

    async searchPartsByModel(data) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                return await searchPartsByModel(businessPage, data);
            }, 'searchPartsByModel');
        } finally {
            this.isBusy = false;
        }
    }

    async getDeviceInfoBySn(serialNumber, purchaseDate = null, checkWarranty = false) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async () => {
                return await getDeviceInfoBySn(this.page, serialNumber, purchaseDate, checkWarranty, {dialogs: this.gspnDialogs});
            }, 'getDeviceInfoBySn');
        } finally {
            this.isBusy = false;
        }
    }

    async getJobStatus(data) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                await findJob(businessPage, data);
                return await getJobStatus(businessPage);
            }, 'getJobStatus');
        } finally {
            this.isBusy = false;
        }
    }

    async getJobInfo(data) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                await findJob(businessPage, data);
                return await getJobInfo(businessPage);
            }, 'getJobInfo');
        } finally {
            this.isBusy = false;
        }
    }

    /** 一次搜索拿全部未交付 SO 的状态，供状态对账用（代替逐条 getJobStatus）。 */
    async getJobList(statusFilters) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                return await getJobList(businessPage, statusFilters);
            }, 'getJobList');
        } finally {
            this.isBusy = false;
            // 搜索结果页比较重，顺手换一个干净的 business page
            await this.keepAliveOnce('[getJobList]');
        }
    }

    /** 列出时间窗内被取消的 SO（ST050/051/052），补对账的盲区。 */
    async getCancelledJobs(range) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                return await getCancelledJobs(businessPage, range);
            }, 'getCancelledJobs');
        } finally {
            this.isBusy = false;
            await this.keepAliveOnce('[getCancelledJobs]');
        }
    }

    /** 按 ASC Job No 逐个 Unique Search（任何状态），只读。 */
    async findJobsByAscJobNo(ascJobNos, options) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                return await findJobsByAscJobNo(businessPage, ascJobNos, options);
            }, 'findJobsByAscJobNo');
        } finally {
            this.isBusy = false;
            await this.keepAliveOnce('[findJobsByAscJobNo]');
        }
    }

    /** 列出时间窗内指定状态的 SO（例：ST040 已交付），只读。 */
    async getJobsByStatus(query) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                return await getJobsByStatus(businessPage, query);
            }, 'getJobsByStatus');
        } finally {
            this.isBusy = false;
            await this.keepAliveOnce('[getJobsByStatus]');
        }
    }

    async getJobSheet(data) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                await findJob(businessPage, data);
                return await getJobSheet(businessPage);
            }, 'getJobSheet');
        } finally {
            this.isBusy = false;
        }
    }

    async uploadJobAttachments(data) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                await findJob(businessPage, data);
                return await uploadJobAttachments(businessPage, data);
            }, 'uploadJobAttachments');
        } finally {
            this.isBusy = false;
        }
    }


    async createJob(data) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                return await createJob(businessPage, data, false);
            }, 'createJob');
        } finally {
            this.isBusy = false;
            await this.keepAliveOnce("[createJob]");
        }
    }

    async updateJob(action, data) {
        this.isBusy = true;

        try {
            return await this.withBusinessPage(async (businessPage) => {

                // 1️⃣ 先找到 job
                step('Opening the job');
                await findJob(businessPage, data);
                // 2️⃣ 根据 action 分发
                switch (action) {
                    case 'repair_info':
                        step('Resetting the job');
                        await resetJob(businessPage, data);
                        step('Filling repair info');
                        const result = await updateJobRepairInfo(businessPage, data);
                        if (data.attachments && data.attachments.length > 0) {
                            step('Uploading attachments');
                            await findJob(businessPage, data);
                            await uploadJobAttachments(businessPage, data);
                        }

                        //报价被拒且管理员勾了"申请 SAW"才向三星申请 inspection fee（默认不申请，Harry 2026-12-15）
                        if (data.quoteRejected && data.requestSaw === true) {
                            step('Applying inspection fee');
                            await findJob(businessPage, data);
                            await applyInspectionFee(businessPage, data);
                        }
                        return result
                    default:
                        throw new Error(`Unknown action: ${action}`);
                }
            }, 'updateJob');

        } finally {
            this.isBusy = false;
            await this.keepAliveOnce("[updateJob]");
        }
    }

    /** 工单客户的邮箱 / 地址改成平台的（管理员点 Overwrite GSPN） */
    async updateCustomer(data) {
        this.isBusy = true;
        try {
            return await this.withBusinessPage(async (businessPage) => {
                step('Opening the job');
                await findJob(businessPage, data);
                return await overwriteJobCustomer(businessPage, data);
            }, 'updateCustomer');
        } finally {
            this.isBusy = false;
            await this.keepAliveOnce("[updateCustomer]");
        }
    }

    async addParts(data) {
        this.isBusy = true;

        try {
            return await this.withBusinessPage(async (businessPage) => {
                step('Opening the job');
                await findJob(businessPage, data);
                step('Adding parts');
                const addPartResult = await addParts(businessPage, data);
                if (!data.partsPoPrefix) {
                    return addPartResult;
                }
                if (addPartResult.message === 'No parts to add') {
                    return addPartResult;
                }
                step('Creating parts PO');
                // 建完 PO 工单页会自己重载（约 1.4 秒后，2026-12-14 实测），等它重载完直接改状态，
                // 不用再搜一遍工单；没等到重载才退回重新打开。
                const jobReloaded = businessPage.waitForEvent('framenavigated', {
                    predicate: frame => frame.name() === 'rightContents',
                    timeout: 20000
                }).then(() => true).catch(() => false);
                const po = await createPo(businessPage, data);
                if (po?.success === false) return po;
                step('Setting status to parts ordered');
                const rightFrame = businessPage.locator('iframe[name="rightContents"]').contentFrame();
                const ready = await Promise.race([jobReloaded, businessPage.waitForTimeout(6000).then(() => false)])
                    && await rightFrame.locator('#STATUS').waitFor({state: 'visible', timeout: 10000}).then(() => true).catch(() => false);
                if (!ready) {
                    console.log('↩️ Job page did not reload after the PO, opening it again');
                    await findJob(businessPage, data);
                }
                await updateJobStatus(businessPage, 'ST030', 'HP045');
                return po;
            }, 'addParts');

        } finally {
            this.isBusy = false;
            await this.keepAliveOnce("[addParts]");
        }
    }


    async completeJob(data) {
        this.isBusy = true;

        try {
            return await this.withBusinessPage(async (businessPage) => {

                step('Opening the job');
                await findJob(businessPage, data);
                step('Saving repair completed');
                // 完工保存后工单页会自己重载，等它重载完直接 Billing，不用再搜一遍工单；没等到才重新打开
                const jobReloaded = businessPage.waitForEvent('framenavigated', {
                    predicate: frame => frame.name() === 'rightContents',
                    timeout: 20000
                }).then(() => true).catch(() => false);
                await completeJob(businessPage, data);
                step('Billing');
                const rightFrame = businessPage.locator('iframe[name="rightContents"]').contentFrame();
                const ready = await Promise.race([jobReloaded, businessPage.waitForTimeout(6000).then(() => false)])
                    && await rightFrame.locator('#STATUS').waitFor({state: 'visible', timeout: 10000}).then(() => true).catch(() => false);
                if (!ready) {
                    console.log('↩️ Job page did not reload after completing, opening it again');
                    await findJob(businessPage, data);
                }
                return await billingJob(businessPage, data, {reopen: () => findJob(businessPage, data)});
            }, 'completeJob');

        } finally {
            this.isBusy = false;
            await this.keepAliveOnce("[completeJob]");
        }
    }

    async deliverGood(data) {
        this.isBusy = true;

        try {
            return await this.withBusinessPage(async (businessPage) => {

                // 1️⃣ 先找到 job
                step('Opening the job');
                await findJob(businessPage, data);
                // 完工时 Billing 没存上的话 GSPN 不让交付：先补上
                step('Checking billing');
                if (await ensureBilled(businessPage)) await findJob(businessPage, data);
                step('Saving goods delivered');
                return await deliverGood(businessPage, data);
            }, 'deliverGood');

        } finally {
            this.isBusy = false;
            await this.keepAliveOnce("[deliverGood]");
        }
    }

    /**
     * 每个任务开始前都要开一次首页确认登录还在。查询 client 会同时跑几个任务（查价 + 对账 + 查机器），
     * 各自对同一个页面 goto main.jsp 会互相打断（"interrupted by another navigation"，2026-12-18 查价一下失败 12 个）：
     * 同时来的检查共用一次。
     */
    async checkSessionAlive() {
        if (this.sessionCheck) return this.sessionCheck;
        this.sessionCheck = (async () => {
            const alive = await this.isDashboard(this.page);
            if (!alive) {
                this.businessPage = null;
            }
            return alive;
        })().finally(() => { this.sessionCheck = null; });
        return this.sessionCheck;
    }

    /** 打开首页，看是不是还登录着（被踢回登录页 = 会话没了） */
    async isDashboard(page) {
        await page.goto(this.config.dashboardUrl, {
            waitUntil: 'domcontentloaded'
        });
        await page.waitForLoadState('networkidle').catch(() => {
        });
        const loginIdInput = page.locator('#login_form_all input[name="LOGIN_ID"]');
        const isLoginPage = await loginIdInput.isVisible().catch(() => false);
        return !isLoginPage && /main\.jsp/.test(page.url());
    }

    /**
     * 用别人的登录状态（cookie）开一个新 context，确认真的登录着才换上；不行就丢掉，旧会话不动。
     * 2026-12-15 实测：同一个 GSPN 会话两个浏览器同时用没问题，全新浏览器带上 cookie 直接进首页。
     */
    async adoptSession(storageState, {username = null, password = null, personal = false} = {}, source = 'shared') {
        await this.initBrowser();
        this.adopting = true;
        try {
            return await this.adoptSessionInner(storageState, {username, password, personal}, source);
        } finally {
            this.adopting = false;
        }
    }

    async adoptSessionInner(storageState, {username, password, personal}, source) {
        const context = await this.browser.newContext({storageState});
        const page = await context.newPage();
        page.setDefaultTimeout(this.config.defaultTimeoutMs);

        const alive = await this.isDashboard(page).catch(() => false);
        if (!alive) {
            await context.close().catch(() => {});
            console.log(`🔁 [${this.name}] ${source} session is not logged in any more`);
            return false;
        }

        if (this.businessPage) await this.businessPage.close().catch(() => {});
        this.businessPage = null;
        if (this.context && this.context !== context) await this.context.close().catch(() => {});
        this.context = context;
        this.page = page;
        this.isLoggedIn = true;
        this.usingPersonal = personal;
        this.currentCredentials = {username: username ?? this.currentCredentials.username, password: password ?? null};
        await context.storageState({path: this.config.storagePath}).catch(() => {});
        console.log(`🔗 [${this.name}] using the ${source} GSPN session (${username ?? 'unknown account'}) — no MFA needed`);
        this.startKeepAlive();
        return true;
    }

    /** 先复制另一个 client 的会话，不行再取 main-app 里存的。都不行返回 false（要真登录） */
    async restoreSharedSession(reason = '', {peerOnly = false} = {}) {
        if (this.isLoggingIn) return false;
        this.isLoggingIn = true;   // 挡住 keep alive
        try {
            const peer = this.peer;
            if (peer?.isLoggedIn && peer.context) {
                const state = await peer.context.storageState().catch(() => null);
                if (state && await this.adoptSession(state, {...peer.currentCredentials, personal: peer.usingPersonal}, `${peer.name} client's`)) return true;
            }
            if (peerOnly) return false;
            const saved = await loadSharedSession();
            if (saved && await this.adoptSession(saved.state, {username: saved.username, personal: saved.personal}, `saved (${saved.savedAt})`)) return true;
            if (reason) console.log(`🔐 [${this.name}] no usable shared session (${reason})`);
            return false;
        } catch (error) {
            console.warn(`⚠️ [${this.name}] restoring the shared session failed: ${error.message}`);
            return false;
        } finally {
            this.isLoggingIn = Boolean(this.pendingLogin);
        }
    }

    /** 把当前会话存到 main-app，给另一个 client / 重启后用 */
    async publishSession() {
        if (!this.isLoggedIn || !this.context) return;
        const state = await this.context.storageState().catch(() => null);
        if (!state?.cookies?.length) return;
        await saveSharedSession({state, username: this.currentCredentials.username ?? null, personal: this.usingPersonal});
    }

    async performLogin(username = null, password = null) {
        console.log('🔐 Need to login...');
        let loginUsername;
        let loginPassword;

        if (arguments.length === 0) {
            // 自动续登录，使用当前账号；默认账号每次都去面板取最新的（GSPN 经常要求改密码）
            if (!this.usingPersonal) {
                const {username: u, password: p} = await getDefaultCredentials();
                this.currentCredentials = {username: u, password: p};
            }
            this.loginIsPersonal = this.usingPersonal;
            loginUsername = this.currentCredentials.username;
            loginPassword = this.currentCredentials.password;
        } else {
            this.loginIsPersonal = true;
            // 指定账号登录。凭据要等登录成功才落到 currentCredentials，
            // 否则一次失败的个人账号登录会把它污染，后续自动续登录会一直拿错密码去试。
            loginUsername = username;
            loginPassword = password;
        }

        this.pendingLogin = null;

        const loginPage = await this.openLoginContext();

        await loginPage.goto(this.config.loginUrl, {
            waitUntil: 'domcontentloaded'
        });

        return await this.submitLoginForm(loginUsername, loginPassword);
    }

    /**
     * 填表 → 点登录 → 处理弹窗 → 等 MFA。
     * 首次登录和补交验证码后的重试都走这里，保证两条路径行为一致。
     */
    async submitLoginForm(loginUsername, loginPassword, captchaText = null) {
        const page = this.loginPage;

        if (!page || page.isClosed()) {
            return {
                success: false,
                code: 'LOGIN_PAGE_LOST',
                message: 'The login page was closed, please start the login again'
            };
        }

        await page.locator(LOGIN_SELECTORS.loginId).fill(loginUsername);
        await page.locator(LOGIN_SELECTORS.password).fill(loginPassword);

        if (captchaText !== null) {
            await page.locator(LOGIN_SELECTORS.captchaResponse).fill(captchaText);
        }

        const dialogPromise = page.waitForEvent('dialog', {timeout: 3000}).catch(() => null);
        await page.getByRole('img', {name: 'Login'}).click();
        const dialog = await dialogPromise;

        if (dialog) {
            const message = dialog.message();
            await dialog.accept();

            // 连错两次后 GSPN 会先要验证码，验证码通过了才去校验密码。
            // 所以这里不能当成密码错误处理，得把图捞出来交给人。
            if (/captcha/i.test(message)) {
                console.log('🖼️ GSPN is asking for a captcha');
                const captchaImage = await this.captureCaptcha();

                if (!captchaImage) {
                    return {
                        success: false,
                        code: 'CAPTCHA_UNAVAILABLE',
                        message: `${message} (captcha image could not be captured)`
                    };
                }

                this.pendingLogin = {
                    username: loginUsername,
                    password: loginPassword,
                    createdAt: Date.now()
                };

                return {
                    success: false,
                    code: 'CAPTCHA_REQUIRED',
                    message,
                    captchaImage
                };
            }

            // GSPN 用弹窗报所有登录失败原因。已知的单独归类，未知的原样透传，
            // 这样密码过期之类没见过的情况也能在 portal 上看到 Samsung 原话。
            const code = message.includes('GSPN ID or password is not matched')
                ? 'INVALID_CREDENTIALS'
                : 'LOGIN_REJECTED';

            console.error(`❌ Login rejected by GSPN [${code}]: ${message}`);
            this.pendingLogin = null;
            await this.closeLoginContext();

            return {
                success: false,
                code,
                message
            };
        }

        // await page.getByRole('link', {name: 'MFA (Multi-Factor'}).click();
        await page.getByText('SingleID Authenticator - PIN').click();

        console.log('⏳ Waiting for MFA...');

        // 大约每月一次，MFA 过了以后 GSPN 先要求重新同意条款（NDA / 隐私政策）才进首页，
        // 这里自动同意，不然会一直等到超时。
        const mfa = await waitForDashboardAcceptingTerms(page, this.config.loginTimeoutMs);

        if (!mfa.ok) {
            const stuckOnTerms = mfa.accepted.length > 0 || await detectLoginTerms(page).catch(() => null);
            console.error(stuckOnTerms ? '❌ Stuck on the GSPN terms page after MFA' : '❌ MFA verification timed out');
            this.pendingLogin = null;
            await this.closeLoginContext();
            return stuckOnTerms ? {
                success: false,
                code: 'TERMS_NOT_ACCEPTED',
                message: `GSPN asked to accept terms after MFA and did not go on to the dashboard`
                    + (mfa.messages.length ? ` (GSPN: ${mfa.messages.join(' / ')})` : '')
            } : {
                success: false,
                code: 'MFA_TIMEOUT',
                message: `MFA verification timed out after ${this.config.loginTimeoutMs / 1000}s`
            };
        }

        if (mfa.accepted.length) {
            console.log(`📜 Accepted GSPN terms during login: ${mfa.accepted.join(', ')}`);
        }

        this.pendingLogin = null;
        // 到这一步才动旧会话
        await this.promoteLoginContext();
        this.currentCredentials = {
            username: loginUsername,
            password: loginPassword
        };
        this.usingPersonal = this.loginIsPersonal;
        this.isLoggedIn = true;
        console.log('✅ Login success');
        await this.publishSession();
        return {
            success: true,
            message: mfa.accepted.length
                ? `Login success (accepted GSPN terms: ${mfa.accepted.join(', ')})`
                : 'Login success'
        };
    }

    /** 把验证码图片截成 data URL。截图而不是读 src，因为图片地址依赖会话 cookie。 */
    async captureCaptcha() {
        const image = this.loginPage.locator(LOGIN_SELECTORS.captchaImage);

        try {
            await image.waitFor({state: 'visible', timeout: 15000});
            const buffer = await image.screenshot();
            return `data:image/png;base64,${buffer.toString('base64')}`;
        } catch (error) {
            console.warn('⚠️ Could not capture captcha image:', error.message);
            return null;
        }
    }

    /** 人工输入验证码后继续登录。验证码错会再给一张新图，可以反复提交。 */
    async submitCaptcha(captchaText) {
        if (!this.pendingLogin) {
            return {
                success: false,
                code: 'NO_PENDING_LOGIN',
                message: 'No login is waiting for a captcha'
            };
        }

        if (Date.now() - this.pendingLogin.createdAt > this.config.captchaTtlMs) {
            this.pendingLogin = null;
            await this.closeLoginContext();
            return {
                success: false,
                code: 'CAPTCHA_EXPIRED',
                message: 'The captcha expired, please start the login again'
            };
        }

        if (!this.loginPage || this.loginPage.isClosed()) {
            this.pendingLogin = null;
            await this.closeLoginContext();
            return {
                success: false,
                code: 'LOGIN_PAGE_LOST',
                message: 'The login page was closed, please start the login again'
            };
        }

        const {username, password} = this.pendingLogin;

        this.isLoggingIn = true;
        let result;
        try {
            result = await this.submitLoginForm(username, password, captchaText);
        } finally {
            // 验证码输错会再要一次，那就继续挡着
            this.isLoggingIn = Boolean(this.pendingLogin);
        }

        if (result.success) {
            this.startKeepAlive();
        }

        return result;
    }

    async keepAliveOnce(label = "[trigger by timer]") {
        console.log(label, "isBusy:", this.isBusy, "isLoggingIn:", this.isLoggingIn, "page alive:", this.page && !this.page.isClosed());
        if (this.isBusy || this.isLoggingIn || (this.inflight ?? 0) > 0 || !this.page || this.page.isClosed()) return;

        try {
            await this.refreshMainPageIfOld();
            // 跟任务开头的登录检查共用（同时开首页会互相打断）
            await this.checkSessionAlive();
            console.log('🫀 keep alive: dashboard refreshed');
            // 刷首页的这几秒里可能有任务开始了：它正在用业务页，别关
            if ((this.inflight ?? 0) > 0 || this.isBusy) {
                console.log('🫀 keep alive: a task started meanwhile, keeping the business page');
                return;
            }

            if (this.businessPage && !this.businessPage.isClosed()) {
                try {
                    await this.businessPage.close();
                    console.log('🔄 keep alive: old business page closed');
                } catch (closeError) {
                    console.warn('⚠️ keep alive: failed to close business page:', closeError.message);
                }
            }
            this.businessPage = null;
            await this.ensureBusinessPage();
            console.log('🚀 keep alive: fresh business page opened');
            await this.sweepStrayPages('keep alive');
            console.log(`📄 [${this.name}] open pages: ${this.pageCount()}`);
            await this.publishSession();
        } catch (e) {
            this.businessPage = null;
            console.log('⚠️ keep alive failed');
        }
    }

    /**
     * 首页开太久就换个新页面（同一个 context，登录还在）。Playwright 会把这个页面每次导航的 Frame、每个请求的
     * Request / Response 一直留在 Node 内存里，关页面才释放；首页每次登录检查 / 保活都导航一次 main.jsp（frameset），
     * 2026-12-21 实测一小时攒 2000 个对象，跑两天半把 1 GB 机器吃光。只在保活里、没任务时做。
     */
    async refreshMainPageIfOld() {
        if (this.page !== this.mainPageRef) {
            this.mainPageRef = this.page;
            this.mainPageSince = Date.now();
            return;
        }
        if (!this.context || !this.page || Date.now() - this.mainPageSince < MAIN_PAGE_MAX_AGE_MS) return;
        const fresh = await this.context.newPage();
        fresh.setDefaultTimeout(this.config.defaultTimeoutMs);
        // 开新页的这一下有任务开始了：它可能正在用首页，这次不换
        if ((this.inflight ?? 0) > 0 || this.isBusy || this.isLoggingIn) {
            await fresh.close().catch(() => {});
            return;
        }
        const old = this.page;
        this.page = fresh;
        this.mainPageRef = fresh;
        this.mainPageSince = Date.now();
        await old.close().catch(() => {});
        console.log(`♻️ [${this.name}] main page replaced (releases what Playwright kept for the old one)`);
    }

    startKeepAlive() {
        if (this.keepAliveTimer) return;
        this.keepAliveTimer = setInterval(async () => {
            await this.keepAliveOnce();
        }, this.config.sessionCheckIntervalMs);
    }

    async close() {
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }

        if (this.businessPage) {
            await this.businessPage.close().catch(() => {
            });
            this.businessPage = null;
        }

        if (this.page) {
            await this.page.close().catch(() => {
            });
            this.page = null;
        }

        if (this.context) {
            await this.context.close().catch(() => {
            });
            this.context = null;
        }

        if (this.browser) {
            await this.browser.close().catch(() => {
            });
            this.browser = null;
        }
    }

    async logout() {
        console.log('🚪 Logging out...');

        this.isLoggedIn = false;
        this.isBusy = false;
        // 页面即将销毁，等待验证码的登录也就作废了
        this.pendingLogin = null;
        this.isLoggingIn = false;
        await this.closeLoginContext();

        // 停止 keep alive
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }

        // 删除持久化登录状态（本地文件 + main-app 里共用的那份）
        if (fs.existsSync(this.config.storagePath)) {
            fs.unlinkSync(this.config.storagePath);
        }
        await clearSharedSession();

        // 关闭旧的 popup
        if (this.businessPage && !this.businessPage.isClosed()) {
            await this.businessPage.close().catch(() => {
            });
        }
        this.businessPage = null;

        // 重建 BrowserContext，彻底清除 Cookie / Storage
        if (this.context) {
            await this.context.close().catch(() => {
            });
        }

        await this.initBrowser();

        await this.createContext();

        console.log('✅ Logout complete');
    }

    async login(usePersonalAccount = false, username = null, password = null) {
        await this.initBrowser();

        // 注意：这里**不能**先 logout()。登录跑在独立 context 里，
        // 成功了才由 promoteLoginContext() 替换旧会话 —— 密码试错不会把人踢下线。
        if (!usePersonalAccount) {
            // 默认账号：performLogin() 会去面板取（取不到用 env）
            this.usingPersonal = false;
        }

        this.isLoggingIn = true;
        let result;
        try {
            result = usePersonalAccount
                ? await this.performLogin(username, password)
                : await this.performLogin();
        } finally {
            // 等验证码期间要继续挡住 keep alive，别让它把登录页搅了
            this.isLoggingIn = Boolean(this.pendingLogin);
        }

        console.log('Login result:', result);
        if (!result.success) {
            return result;
        }

        this.startKeepAlive();
        return result;
    }
}

export const gspnClient = new GspnClient(CONFIG, 'workflow');
export const gspnQueryClient = new GspnClient(CONFIG, 'query');
gspnClient.peer = gspnQueryClient;
gspnQueryClient.peer = gspnClient;

/**
 * 启动时（fly.io 重启 / 上线后）把 main-app 里存的会话取回来，GSPN 那边没过期就不用重新登录。
 * 只恢复，不登录：这时候没人去点 MFA。
 */
export async function restoreSessionsOnStartup() {
    for (const client of [gspnClient, gspnQueryClient]) {
        try {
            if (!(await client.restoreSharedSession('startup'))) {
                console.log(`🔐 [${client.name}] not logged in after startup — log in from the portal`);
            }
        } catch (error) {
            console.warn(`⚠️ [${client.name}] startup restore failed: ${error.message}`);
        }
    }
}
export {GspnClient};
