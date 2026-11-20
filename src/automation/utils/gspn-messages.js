/**
 * 收集 GSPN 自己给出的报错，让 portal 上看到的错误和管理员在 GSPN 门户里看到的一致。
 *
 * GSPN 报错有两种出处：
 *   1. 弹窗（alert / confirm），例如 "Please make sure to click 'warranty check' button..."
 *   2. 页面顶部的错误栏 #errBody，例如 "[E] [1 : Pending ticket exists with same unit, ...]"
 *
 * 任务代码只认识少数几种成功提示，碰到别的就只会抛 "did not reach expected state" 之类的
 * 通用错误。这里在每次任务期间把弹窗都记下来，失败时再读一遍错误栏，拼进抛出的错误里。
 */

const MAX_KEPT = 20;
// 记录器不处理弹窗；如果任务代码也没人处理，过这么久后替它关掉（等同 Playwright 无监听时的默认行为）
const UNHANDLED_DIALOG_DISMISS_MS = 1000;

const attached = new WeakSet();

/** 成功 / 普通提示，不算报错 */
const NOT_AN_ERROR = [
    /Success update/i,
    /^Successed\.?$/i,
    /Order\s+was\s+created\s+by\s+No\./i,
    /Confirmation\s+SO\s+#\s+is\s+\d+/i,
    /PO created successfully/i,
];

export function isGspnErrorText(text) {
    const t = (text ?? '').trim();
    return t.length > 0 && !NOT_AN_ERROR.some((re) => re.test(t));
}

export function cleanGspnText(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 给页面挂上弹窗记录器（幂等），它打开的弹窗页也自动挂上。
 * sink 是这个 client 自己的数组：两个 client（写 / 查）并发跑，不能互相串。
 */
export function attachDialogRecorder(page, sink) {
    if (!page || attached.has(page)) return;
    attached.add(page);

    page.on('dialog', (dialog) => {
        sink.push({at: Date.now(), type: dialog.type(), message: cleanGspnText(dialog.message())});
        if (sink.length > MAX_KEPT) sink.splice(0, sink.length - MAX_KEPT);

        // 有监听器时 Playwright 不再自动关弹窗；任务代码通常立刻 accept / dismiss，
        // 已处理过的再 dismiss 会抛错，吞掉即可
        setTimeout(() => {
            dialog.dismiss().catch(() => {});
        }, UNHANDLED_DIALOG_DISMISS_MS);
    });

    page.on('popup', (popup) => attachDialogRecorder(popup, sink));
}

/** 读页面（及其所有 frame）上 GSPN 的错误栏 */
export async function readPageErrors(page) {
    if (!page || page.isClosed()) return [];
    const found = [];
    for (const frame of page.frames()) {
        const texts = await frame.evaluate(() => {
            const out = [];
            const errBody = document.getElementById('errBody');
            if (errBody) out.push(errBody.innerText || errBody.textContent || '');
            // GSPN 出错页
            if (document.body && /System Error/i.test(document.body.innerText || '')) {
                const t = (document.body.innerText || '').trim().split('\n').slice(0, 3).join(' ');
                out.push(t);
            }
            return out;
        }).catch(() => []);
        for (const t of texts) {
            const clean = cleanGspnText(t);
            if (isGspnErrorText(clean) && !found.includes(clean)) found.push(clean);
        }
    }
    return found;
}

/**
 * 任务开始以来 GSPN 说过的报错：弹窗 + 当前页面错误栏，去重、保持先后顺序。
 * staleErrors = 任务开始前页面上就挂着的错误栏文字（上一个任务留下的），不算这次的。
 */
export async function collectGspnErrors(pages, sink, sinceMs, staleErrors = []) {
    const out = [];
    for (const d of sink) {
        // 只算 alert：confirm 是 GSPN 在问"要不要继续"，不是报错
        if (d.type !== 'alert') continue;
        if (d.at >= sinceMs && isGspnErrorText(d.message) && !out.includes(d.message)) out.push(d.message);
    }
    for (const page of pages) {
        for (const t of await readPageErrors(page)) {
            if (!out.includes(t) && !staleErrors.includes(t)) out.push(t);
        }
    }
    return out;
}

/**
 * 把 GSPN 的原话放在最前面，我们自己的步骤说明放后面作为上下文。
 * 原错误里已经包含的 GSPN 文字不重复。
 */
export function withGspnMessages(ourMessage, gspnMessages) {
    const ours = cleanGspnText(ourMessage);
    const extra = gspnMessages.filter((m) => !ours.includes(m));
    if (!extra.length) return ours;
    return `GSPN: ${extra.join(' | ')} — ${ours}`;
}
