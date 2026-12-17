/**
 * 下载 Solvup note 的附件：/requests/show_attachment?filepath=case_note_attachment/caseid_<id>/<file>。
 * 要门户登录态：直接用浏览器会话拉文件，拉回登录页才开页面重登（client.fetchFile）。
 */
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError} from '../solvup-client.js';

const PATH = /^case_note_attachment\/caseid_\d{6,10}\/[\w.() -]{1,120}$/;

export async function getNoteAttachment(page, client, filepath) {
    const path = String(filepath ?? '').trim();
    if (!PATH.test(path) || path.includes('..')) throw new SolvupError(`Invalid attachment path: ${filepath}`, 'BAD_INPUT');

    step('Download attachment');
    const {res, type: t, body, loginPage} = await client.fetchFile(page, `${SOLVUP_BASE}/requests/show_attachment?filepath=${encodeURIComponent(path)}`, 90000);
    const type = t || 'application/octet-stream';
    // 重登后还是登录页，别把它当附件
    if (!res.ok() || !body.length || loginPage) {
        throw new SolvupError(`Solvup: attachment ${path} not available (HTTP ${res.status()}, ${type}, ${body.length} bytes)`, res.status() === 404 ? 'NOT_FOUND' : 'UNEXPECTED_PAGE');
    }
    return {path, name: path.split('/').pop(), contentType: type, data: body};
}
