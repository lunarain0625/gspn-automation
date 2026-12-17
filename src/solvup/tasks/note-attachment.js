/**
 * 下载 Solvup note 的附件：/requests/show_attachment?filepath=case_note_attachment/caseid_<id>/<file>。
 * 要门户登录态：先打开一个页面确认登录（会话过期会自动重登），再用同一个浏览器上下文的 request 拉文件。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';

const PATH = /^case_note_attachment\/caseid_\d{6,10}\/[\w.() -]{1,120}$/;

export async function getNoteAttachment(page, client, filepath) {
    const path = String(filepath ?? '').trim();
    if (!PATH.test(path) || path.includes('..')) throw new SolvupError(`Invalid attachment path: ${filepath}`, 'BAD_INPUT');

    step('Check login');
    await client.open(page, `${SOLVUP_BASE}/requests/lists`);

    step('Download attachment');
    const res = await page.context().request.get(`${SOLVUP_BASE}/requests/show_attachment?filepath=${encodeURIComponent(path)}`, {timeout: 90000});
    const type = (res.headers()['content-type'] ?? 'application/octet-stream').split(';')[0];
    const body = await res.body();
    // 会话丢了门户会回登录页（HTML），别把它当附件
    if (!res.ok() || !body.length || (type === 'text/html' && /<form[^>]+login/i.test(body.subarray(0, 4000).toString()))) {
        throw new SolvupError(`Solvup: attachment ${path} not available (HTTP ${res.status()}, ${type}, ${body.length} bytes)`, res.status() === 404 ? 'NOT_FOUND' : 'UNEXPECTED_PAGE');
    }
    return {path, name: path.split('/').pop(), contentType: type, data: body};
}
