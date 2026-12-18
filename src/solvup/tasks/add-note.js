/**
 * 在 Solvup 单上加 note（详情页底部 "Attach a note"，表单 /requests/attach_note/<id>）。= API 的 add-notes。
 * 附件走门户的 jQuery 上传控件：选一个文件它就先传上去，全部传完再点 "Add Note"。
 * 门户默认：Visible to store 勾、Visible to vendor 不勾、给门店发邮件 勾。
 * 防重复：最新一条 note 已经是同样的文字就不再提交（重试时不会发两遍）。提交后重新读 notes 核对。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {step} from '../../automation/utils/progress.js';
import {SOLVUP_BASE, SolvupError, submitAndWait} from '../solvup-client.js';
import {getSolvupCase, readSolvupCasePage} from './get-case.js';

/** 门户上传控件最多 5 个、每个 15MB */
const MAX_FILES = 5;
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** files: [{name, data}]，data 是 base64 或 data URL */
function writeTempFiles(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solvup-note-'));
    const paths = files.map((f, i) => {
        const raw = String(f.data ?? '');
        const b64 = raw.includes(',') && raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
        const buf = Buffer.from(b64, 'base64');
        if (!buf.length) throw new SolvupError(`Attachment ${i + 1} is empty`, 'BAD_INPUT');
        const name = path.basename(String(f.name || `attachment-${i + 1}`)).replace(/[^\w.\- ]/g, '_') || `attachment-${i + 1}`;
        const full = path.join(dir, `${i + 1}-${name}`);
        fs.writeFileSync(full, buf);
        return full;
    });
    return {dir, paths};
}

export async function addSolvupNote(page, client, caseId, {notes, files = [], visibleToStore = true, visibleToVendor = false, sendEmail = true} = {}) {
    const id = String(caseId).trim();
    if (!/^\d{6,10}$/.test(id)) throw new SolvupError(`Invalid Solvup case id: ${caseId}`, 'BAD_INPUT');
    const text = String(notes ?? '').trim();
    if (!text) throw new SolvupError('Note text is empty', 'BAD_INPUT');
    if (files.length > MAX_FILES) throw new SolvupError(`Too many attachments (${files.length}, max ${MAX_FILES})`, 'BAD_INPUT');

    const before = await getSolvupCase(page, client, id);
    const latest = before.notes[0];
    if (latest && norm(latest.notes) === norm(text) && latest.attachments.length >= files.length) {
        return {id, changed: false, channel: 'already', note: latest, case: before};
    }

    const form = page.locator('form[action*="/requests/attach_note/"]');
    if (!(await form.count())) throw new SolvupError(`Solvup: case ${id} has no "Attach a note" form`, 'NOT_AVAILABLE');

    const temp = files.length ? writeTempFiles(files) : null;
    try {
        if (temp) {
            // 上传控件和 "Add Note" 按钮不在 <form> 标签里（用 form 属性挂上去的），按 id / 值在整页找
            const input = page.locator('#fileupload, input[type=file][name="files[]"]').first();
            // 门户把上传的文件按服务器时间重命名、只精确到秒（20261218103107.jpg）：同一秒传的两张会同名，后一张覆盖前一张，
            // 门店看到两张一样的图（2026-12-18 12741182）。每张之间隔开 1.5 秒，传完再核对名字没重复。
            let lastDoneAt = 0;
            const uploadedNames = () => page.locator('input#RequestUploadPath').inputValue().catch(() => '').then((v) => v.split(';').filter(Boolean));
            for (const [i, file] of temp.paths.entries()) {
                step(`Upload ${i + 1}/${temp.paths.length}`);
                const gap = 1500 - (Date.now() - lastDoneAt);
                if (i > 0 && gap > 0) await page.waitForTimeout(gap);
                // 门户脚本（/js/request_note_upload.js）：选了文件自动传到 /requests/attach_note_file，
                // 成功后把服务器给的文件名追加进隐藏字段 #RequestUploadPath（; 分隔），提交 note 时靠它挂附件
                const uploaded = page.waitForResponse(r => /\/requests\/attach_note_file/.test(r.url()), {timeout: 90000});
                await input.setInputFiles(file);
                const res = await uploaded.catch(() => null);
                if (!res) throw new SolvupError(`Solvup: upload of attachment ${i + 1} did not finish`, 'UPLOAD_FAILED');
                if (!res.ok()) throw new SolvupError(`Solvup: upload of attachment ${i + 1} failed (HTTP ${res.status()})`, 'UPLOAD_FAILED');
                const ok = await page.waitForFunction(
                    (want) => (document.querySelector('input#RequestUploadPath')?.value ?? '').split(';').filter(Boolean).length >= want,
                    i + 1, {timeout: 30000},
                ).then(() => true).catch(() => false);
                if (!ok) {
                    const err = (await page.locator('#files .text-danger').allInnerTexts().catch(() => [])).join(' / ');
                    throw new SolvupError(`Solvup: attachment ${i + 1} uploaded but the portal did not register it${err ? ` (${err})` : ''}`, 'UPLOAD_FAILED');
                }
                lastDoneAt = Date.now();
                const names = await uploadedNames();
                if (new Set(names).size < names.length) {
                    // 不提交：提交了门店就会看到重复的图
                    throw new SolvupError(`Solvup: attachment ${i + 1} got the same file name as an earlier one (${names.at(-1)}), so it would replace it — note not added`, 'UPLOAD_FAILED');
                }
            }
        }

        step('Fill note');
        // 页面上有两个 #NoteAttachment，第一个属于 "Escalate Case" 表单：文本框一定要在 note 表单里找
        await form.locator('textarea[name="data[Request][notes]"]').fill(text);
        const setBox = async (name, on) => {
            const box = page.locator(`input[type=checkbox][name="${name}"]`);
            if (await box.count()) await box.setChecked(on);
        };
        await setBox('data[RequestNote][access_store]', visibleToStore);
        await setBox('data[RequestNote][access_vendor]', visibleToVendor);
        await setBox('data[Request][send_email]', sendEmail);

        step('Submit');
        // 跳回的详情页只要 HTML 到了就能读 notes（开单也只等 domcontentloaded），不等页面上的统计脚本等跑完
        await submitAndWait(page, () => page.locator('input[type=submit][value="Add Note"]').first().click(), 'note', 60000, {idle: false});
    } finally {
        if (temp) fs.rmSync(temp.dir, {recursive: true, force: true});
    }

    step('Check note');
    // 提交后门户跳回这张单的详情页：直接读当前页，不再开一次（2026-12-18 一条 note 要 40 秒，其中 11 秒是重开核对）
    const onCase = (() => { try { return new URL(page.url()).pathname.replace(/\/+$/, '') === `/requests/view/${id}`; } catch { return false; } })();
    const after = onCase
        ? await readSolvupCasePage(page, id).catch(() => getSolvupCase(page, client, id))
        : await getSolvupCase(page, client, id);
    const added = after.notes.find(n => norm(n.notes) === norm(text));
    if (!added || after.notes.length <= before.notes.length) {
        throw new SolvupError(`Solvup: the note is not on case ${id} after submitting (notes ${before.notes.length} → ${after.notes.length})`, 'NOT_SAVED');
    }
    if (added.attachments.length < files.length) {
        throw new SolvupError(`Solvup: the note was added to case ${id} but with ${added.attachments.length} of ${files.length} attachments`, 'PARTIAL');
    }
    // 把读到的整张单带回去：平台用它存 notes，不用再开一次单（又是 10 秒）
    return {id, changed: true, channel: 'portal', note: added, case: after};
}
