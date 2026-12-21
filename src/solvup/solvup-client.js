/**
 * Solvup 门户（apps.solvup.com）的 Playwright 客户端：plan B，Solvup API 不能用时 main-app 改走这里。
 *
 * 跟 GSPN 完全分开：自己的浏览器、自己的会话、自己的账号（Settings → Solvup portal account）、
 * 自己的失败现场目录（debug-solvup/）。只共用 automation/utils/progress.js 的步骤计时。
 *
 * 门户只要账号密码（没有 MFA），会话丢了就自动重新登录，所以会话只放在内存里。
 * 一次只跑一个任务（排队），一个页面来回用。
 */
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {getSolvupCredentials, forgetSolvupCredentials} from './utils/credentials.js';
import {startActivity, runWithActivity, finishActivity, describeActivity, step} from '../automation/utils/progress.js';

/** 页面最多用这么久就换新的，释放 Playwright 留在 Node 里的对象 */
const PAGE_MAX_AGE_MS = 30 * 60_000;

export const SOLVUP_BASE = 'https://apps.solvup.com';

const CONFIG = {
    defaultTimeoutMs: 30000,
    debugDir: 'debug-solvup',
    debugKeep: 20,
    /** 空闲时隔多久碰一下门户，免得会话过期（过期了也会自动重登，这只是省一次登录） */
    keepAliveMs: 15 * 60 * 1000,
    /** 一个任务最多跑多久（Export CSV 约 1.5–4 分钟）；超了强制结束、换新页面，免得整个队列被一个卡死的任务堵住 */
    taskTimeoutMs: 6 * 60 * 1000,
    /** 失败现场（截图 + HTML）最多花多久；页面卡在加载中时 page.content() 会一直等 */
    artifactTimeoutMs: 20 * 1000,
};

/** promise 超时就抛错（原来的 promise 继续在后台跑，结果被丢掉） */
function withTimeout(promise, ms, message) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new SolvupError(message, 'TASK_TIMEOUT')), ms); timer.unref?.(); }),
    ]).finally(() => clearTimeout(timer));
}

export class SolvupError extends Error {
    constructor(message, code = 'SOLVUP_ERROR') {
        super(message);
        this.code = code;
    }
}

/**
 * 点提交按钮，等表单提交后的新页面真的打开（门户的表单都是普通 POST + 跳转）。
 * 不能只等 waitForLoadState('domcontentloaded')：当前页本来就加载完了，它会立刻返回，
 * 接着检查就还在旧页面上（fly.io 上登录就这样被误判失败过）。
 */
export async function submitAndWait(page, click, what = 'form', timeout = 60000, {idle = true} = {}) {
    const navigated = page.waitForEvent('framenavigated', {predicate: (f) => f === page.mainFrame(), timeout});
    await click();
    try {
        await navigated;
    } catch {
        throw new SolvupError(`Solvup: no new page ${timeout / 1000}s after submitting the ${what}`, 'NO_RESPONSE');
    }
    // 分开计时：上一步 = Solvup 服务器处理提交（存 + 发邮件），这一步 = 加载跳转后的页面
    step('Load page after submit');
    await page.waitForLoadState('domcontentloaded');
    if (idle) {
        step('Wait for page to settle');
        await page.waitForLoadState('networkidle', {timeout: 20000}).catch(() => {});
    }
}

class SolvupClient {
    constructor(config) {
        this.config = config;
        this.browser = null;
        this.context = null;
        this.page = null;
        this.queue = Promise.resolve();
        this.loggedIn = false;
        this.username = null;
        this.lastLoginAt = null;
        this.lastError = null;
        this.activity = null;
        this.lastActivity = null;
        this.keepAliveTimer = null;
    }

    getState() {
        return {
            loggedIn: this.loggedIn,
            username: this.username,
            lastLoginAt: this.lastLoginAt,
            lastError: this.lastError,
            activity: {current: describeActivity(this.activity), last: describeActivity(this.lastActivity)},
        };
    }

    async ensurePage() {
        if (!this.browser || !this.browser.isConnected()) {
            this.browser = await chromium.launch({
                headless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
                args: ['--no-sandbox', '--disable-setuid-sandbox'],
            });
            this.context = null;
        }
        if (!this.context) {
            this.context = await this.browser.newContext({acceptDownloads: true, viewport: {width: 1400, height: 900}});
            this.page = null;
            this.loggedIn = false;
        }
        // 同一个页面开太久，Playwright 会把它每次导航的 Frame / 每个请求的 Request、Response 一直留在 Node 内存里，
        // 关页面才释放（2026-12-21 实测一小时攒 2000 个对象，堆每小时涨 20 多 MB，跑两天半把 1 GB 机器吃光）。
        // 任务是一个个排队跑的，这里没人在用页面：开了超过 30 分钟就换个新的（同一个 context，登录还在）
        if (this.page && !this.page.isClosed() && Date.now() - (this.pageSince ?? 0) > PAGE_MAX_AGE_MS) {
            const old = this.page;
            this.page = null;
            await withTimeout(old.close(), 10000, 'close').catch(() => {});
        }
        if (!this.page || this.page.isClosed()) {
            this.page = await this.context.newPage();
            this.pageSince = Date.now();
            this.page.setDefaultTimeout(this.config.defaultTimeoutMs);
            // 门户偶尔弹原生 confirm / alert：记下来再点掉，免得卡死整个任务
            this.page.on('dialog', async dialog => {
                console.log(`[solvup] dialog (${dialog.type()}): ${dialog.message()}`);
                this.lastDialog = dialog.message();
                await dialog.accept().catch(() => {});
            });
        }
        return this.page;
    }

    /** 当前页是不是登录页（没登录访问任何页面都会被跳到 /login） */
    static onLoginPage(page) {
        return /\/login(\b|$)/.test(new URL(page.url()).pathname);
    }

    /** 登录后的 "Important" 隐私声明，点 Continue（Harry 2026-12-17 同意脚本自动点） */
    async dismissDisclaimer(page) {
        const modal = page.locator('#disclaimer_modal');
        if (await modal.isVisible().catch(() => false)) {
            await modal.locator('button.continue').click().catch(() => {});
            await modal.waitFor({state: 'hidden', timeout: 5000}).catch(() => {});
        }
    }

    async login(page) {
        step('Login');
        const creds = await getSolvupCredentials();
        if (!creds.username || !creds.password) {
            throw new SolvupError('No Solvup portal account: save it in GEEKDESK Settings → Solvup portal account', 'NO_CREDENTIALS');
        }
        if (!SolvupClient.onLoginPage(page)) await page.goto(`${SOLVUP_BASE}/login`, {waitUntil: 'domcontentloaded'});

        // 密码连错几次后门户会要验证码（表单里一直有个隐藏的 captcha 字段），先不自动处理，交给人登录一次
        if (await page.locator('#UserCaptchaCode').isVisible().catch(() => false)) {
            throw new SolvupError('Solvup asks for a captcha on login (too many failed attempts?). Log in once by hand at apps.solvup.com, then retry.', 'CAPTCHA_REQUIRED');
        }

        await page.fill('#UserIdentifier', creds.username);
        await page.fill('#UserPassword', creds.password);
        await submitAndWait(page, () => page.click('#loginForm'), 'login form');

        if (SolvupClient.onLoginPage(page)) {
            const msg = (await page.locator('.alert, .message, #flashMessage, .error-message').allInnerTexts().catch(() => []))
                .map(t => t.trim()).filter(Boolean).join(' / ');
            forgetSolvupCredentials();
            const captcha = await page.locator('#UserCaptchaCode').isVisible().catch(() => false);
            throw new SolvupError(`Solvup: ${msg || 'still on the login page'} — login as ${creds.username}${captcha ? ' (captcha now required)' : ''}`,
                captcha ? 'CAPTCHA_REQUIRED' : 'LOGIN_FAILED');
        }

        await this.dismissDisclaimer(page);
        this.loggedIn = true;
        this.username = creds.username;
        this.lastLoginAt = new Date().toISOString();
        console.log(`🔐 Solvup portal: logged in as ${creds.username} (${creds.source})`);
    }

    /** 打开一个门户地址；被跳到登录页就登录后再开一次 */
    async open(page, url) {
        await page.goto(url, {waitUntil: 'domcontentloaded'});
        if (SolvupClient.onLoginPage(page)) {
            this.loggedIn = false;
            await this.login(page);
            await page.goto(url, {waitUntil: 'domcontentloaded'});
            if (SolvupClient.onLoginPage(page)) throw new SolvupError(`Solvup sent us back to the login page right after logging in (${url})`, 'LOGIN_FAILED');
        }
        await this.dismissDisclaimer(page);
        return page;
    }

    /**
     * 用浏览器会话直接拉一个文件（附件 / 面单），不先开页面：开列表页确认登录很重（10–30 秒，还抢 GSPN 的 CPU）。
     * 拉回来是登录页 = 会话过期，这时才开页面重登、再拉一次。
     */
    async fetchFile(page, url, timeout = 60000) {
        const get = async () => {
            const res = await page.context().request.get(url, {timeout});
            const type = (res.headers()['content-type'] ?? '').split(';')[0];
            const body = await res.body();
            const loginPage = /\/login(\b|$)/.test(new URL(res.url()).pathname)
                || (type === 'text/html' && /id="(UserIdentifier|UserPassword|loginForm)"/i.test(body.toString()));
            return {res, type, body, loginPage};
        };
        let r = await get();
        if (r.loginPage) {
            await this.open(page, `${SOLVUP_BASE}/requests/lists`);
            r = await get();
        }
        return r;
    }

    /**
     * 跑一个门户任务：排队（一次一个）→ 计时 / 记步骤 → 失败存现场。
     * fn(page, client) 自己用 client.open() 开页面（会自动处理登录）。
     */
    run(task, fn) {
        const job = async () => {
            const activity = startActivity(task);
            this.activity = activity;
            let ok = false;
            try {
                const page = await this.ensurePage();
                const result = await withTimeout(runWithActivity(activity, () => fn(page, this)), this.config.taskTimeoutMs,
                    `Solvup task ${task} took longer than ${this.config.taskTimeoutMs / 60000} min`);
                ok = true;
                this.lastError = null;
                return result;
            } catch (error) {
                const stepLabel = activity.step;
                if (!(error instanceof SolvupError) || !/\[step:/.test(error.message)) {
                    error.message = `${error.message} [step: ${stepLabel}]`;
                }
                this.lastError = {task, message: error.message, at: new Date().toISOString()};
                error.debugArtifact = await withTimeout(this.captureFailureArtifacts(task, error), this.config.artifactTimeoutMs, 'artifacts')
                    .catch(() => { console.warn('⚠️ Solvup failure artifacts skipped (page not responding)'); return null; });
                // 浏览器崩了 / 页面关了：下次重建
                if (!this.browser?.isConnected()) { this.browser = null; this.context = null; this.page = null; this.loggedIn = false; }
                // 超时（导航卡住 / 任务卡死）：这个页面可能还停在半路，关掉，下个任务用新页面（同一个 context，会话还在）
                else if (error?.name === 'TimeoutError' || error?.code === 'TASK_TIMEOUT') {
                    const stale = this.page;
                    this.page = null;
                    await withTimeout(stale?.close() ?? Promise.resolve(), 10000, 'close').catch(() => {});
                }
                throw error;
            } finally {
                this.lastActivity = finishActivity(activity, ok);
                this.activity = null;
                this.scheduleKeepAlive();
            }
        };
        const result = this.queue.then(job, job);
        this.queue = result.catch(() => {});
        return result;
    }

    scheduleKeepAlive() {
        clearTimeout(this.keepAliveTimer);
        if (!this.loggedIn) return;
        this.keepAliveTimer = setTimeout(() => {
            this.run('keep-alive', async (page, client) => {
                await client.open(page, `${SOLVUP_BASE}/requests/lists`);
            }).catch(err => console.warn('[solvup] keep-alive failed:', err.message));
        }, this.config.keepAliveMs);
        this.keepAliveTimer.unref?.();
    }

    async logout() {
        clearTimeout(this.keepAliveTimer);
        const close = async () => {
            if (this.context) await this.context.close().catch(() => {});
            this.context = null;
            this.page = null;
            this.loggedIn = false;
            this.username = null;
        };
        const result = this.queue.then(close, close);
        this.queue = result.catch(() => {});
        return result;
    }

    /** 失败现场：整页截图 + HTML + 错误信息，存 debug-solvup/，经 /internal/solvup/debug 取回 */
    async captureFailureArtifacts(label, error) {
        try {
            const page = this.page;
            if (!page || page.isClosed()) return null;
            const dir = this.config.debugDir;
            fs.mkdirSync(dir, {recursive: true});
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const base = `${stamp}_${label}`.replace(/[^A-Za-z0-9_-]/g, '_');
            await page.screenshot({path: path.join(dir, `${base}.png`), fullPage: true}).catch(e => console.warn('⚠️ screenshot failed:', e.message));
            fs.writeFileSync(path.join(dir, `${base}.html`), await page.content().catch(() => '<!-- unavailable -->'));
            fs.writeFileSync(path.join(dir, `${base}.json`), JSON.stringify({
                label, message: error?.message ?? String(error), stack: error?.stack ?? null, at: new Date().toISOString(), url: page.url(),
            }, null, 2));
            const files = fs.readdirSync(dir).map(name => ({name, time: fs.statSync(path.join(dir, name)).mtimeMs})).sort((a, b) => b.time - a.time);
            for (const file of files.slice(this.config.debugKeep * 3)) fs.unlinkSync(path.join(dir, file.name));
            console.error(`📸 Solvup failure artifacts: ${base}.png / .html`);
            return base;
        } catch (e) {
            console.warn('⚠️ Could not capture Solvup failure artifacts:', e.message);
            return null;
        }
    }
}

export const solvupClient = new SolvupClient(CONFIG);
