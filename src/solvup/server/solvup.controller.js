/**
 * Solvup 门户接口（/internal/solvup/*）。跟 GSPN 的 gspn.controller.js 分开。
 * 失败统一返回 {success:false, message, code, debugArtifact}，message 带 [step: …]。
 */
import fs from 'node:fs';
import path from 'node:path';
import {solvupClient, SolvupError} from '../solvup-client.js';
import {getSolvupCase} from '../tasks/get-case.js';
import {listSolvupCases, LIST_TYPES} from '../tasks/list-cases.js';
import {exportSolvupCases} from '../tasks/export-cases.js';
import {setSolvupReference} from '../tasks/set-reference.js';
import {markReceived, acceptResolution, createQuote, rectify, sendToStore} from '../tasks/change-status.js';
import {addSolvupNote} from '../tasks/add-note.js';
import {dispatchAuspost} from '../tasks/dispatch-auspost.js';
import {getCourierDocument} from '../tasks/courier-document.js';
import {getNoteAttachment} from '../tasks/note-attachment.js';

const DEBUG_DIR = 'debug-solvup';
const DEBUG_FILE_PATTERN = /^[A-Za-z0-9_-]+\.(png|html|json)$/;
/** 已结束的 Solvup 状态（导出时 ?active=1 去掉这些） */
const CLOSED_CODES = new Set(['12', '26', '30', '31', '32', '33', '35', '36']);

function fail(res, error) {
    const status = error instanceof SolvupError
        ? ({BAD_INPUT: 400, NOT_FOUND: 404, NOT_AVAILABLE: 409, NOT_SAVED: 502, PARTIAL: 502, BOOKING_FAILED: 502, BOOKING_UNKNOWN: 502, NO_CREDENTIALS: 409, CAPTCHA_REQUIRED: 409}[error.code] ?? 502)
        : 502;
    console.error('[solvup]', error.message);
    return res.status(status).json({success: false, message: error.message, code: error.code ?? 'ERROR', debugArtifact: error.debugArtifact ?? null});
}

export function solvupStateController(req, res) {
    res.json({success: true, ...solvupClient.getState()});
}

export async function solvupLoginController(req, res) {
    try {
        await solvupClient.run('login', async (page, client) => {
            client.loggedIn = false;
            await client.login(page);
        });
        res.json({success: true, ...solvupClient.getState()});
    } catch (error) {
        fail(res, error);
    }
}

export async function solvupLogoutController(req, res) {
    await solvupClient.logout();
    res.json({success: true, ...solvupClient.getState()});
}

export async function solvupCaseController(req, res) {
    try {
        const data = await solvupClient.run(`case-${req.params.id}`, (page, client) => getSolvupCase(page, client, req.params.id));
        res.json({success: true, data});
    } catch (error) {
        fail(res, error);
    }
}

export async function solvupListController(req, res) {
    try {
        const types = String(req.query.type || 'atrepairer').split(',').map(s => s.trim()).filter(Boolean);
        const data = [];
        for (const type of types) {
            data.push(await solvupClient.run(`list-${type}`, (page, client) => listSolvupCases(page, client, type)));
        }
        res.json({success: true, types: LIST_TYPES, data});
    } catch (error) {
        fail(res, error);
    }
}

export async function solvupExportController(req, res) {
    req.setTimeout?.(15 * 60 * 1000);
    res.setTimeout?.(15 * 60 * 1000);
    try {
        const data = await solvupClient.run('export-csv', (page, client) => exportSolvupCases(page, client));
        const rows = req.query.active === '1' ? data.rows.filter(r => !CLOSED_CODES.has(String(r.StatusCode))) : data.rows;
        res.json({success: true, fileName: data.fileName, total: data.count, count: rows.length, rows, fetchedAt: data.fetchedAt});
    } catch (error) {
        fail(res, error);
    }
}

/** POST /case/:id/reference {reference}：填 Repair Reference Number（SO） */
export async function solvupSetReferenceController(req, res) {
    try {
        const data = await solvupClient.run(`reference-${req.params.id}`, (page, client) => setSolvupReference(page, client, req.params.id, req.body?.reference));
        res.json({success: true, data});
    } catch (error) {
        fail(res, error);
    }
}

/** 写操作统一包一层：排队跑、失败带 [step] 和现场 */
function writeController(name, task) {
    return async (req, res) => {
        try {
            const data = await solvupClient.run(`${name}-${req.params.id}`, (page, client) => task(page, client, req.params.id, req.body ?? {}));
            res.json({success: true, data});
        } catch (error) {
            fail(res, error);
        }
    };
}

export const solvupReceivedController = writeController('received', markReceived);
export const solvupAcceptController = writeController('accept', acceptResolution);
export const solvupQuoteController = writeController('quote', createQuote);
export const solvupRectifyController = writeController('rectify', rectify);
export const solvupSendController = writeController('send', sendToStore);
export const solvupNoteController = writeController('note', addSolvupNote);
export const solvupDispatchAuspostController = writeController('dispatch-auspost', dispatchAuspost);

/** 快递面单 / manifest 原样返回 PDF */
export async function solvupCourierDocumentController(req, res) {
    try {
        const doc = await solvupClient.run(`${req.params.kind}-${req.params.shipmentId}`, (page, client) => getCourierDocument(page, client, req.params.shipmentId, req.params.kind));
        res.set('Content-Type', doc.contentType);
        res.set('Content-Disposition', `inline; filename="${doc.kind}-${doc.shipmentId}.pdf"`);
        res.send(doc.data);
    } catch (error) {
        fail(res, error);
    }
}

/** note 附件原样返回 */
export async function solvupNoteAttachmentController(req, res) {
    try {
        const file = await solvupClient.run(`attachment ${req.query.path}`, (page, client) => getNoteAttachment(page, client, req.query.path));
        res.set('Content-Type', file.contentType);
        res.set('Content-Disposition', `inline; filename="${file.name.replace(/"/g, '')}"`);
        res.send(file.data);
    } catch (error) {
        fail(res, error);
    }
}

export function solvupDebugListController(req, res) {
    if (!fs.existsSync(DEBUG_DIR)) return res.json({success: true, files: []});
    const files = fs.readdirSync(DEBUG_DIR).filter(n => DEBUG_FILE_PATTERN.test(n))
        .map(name => ({name, size: fs.statSync(path.join(DEBUG_DIR, name)).size, mtime: fs.statSync(path.join(DEBUG_DIR, name)).mtime}))
        .sort((a, b) => b.mtime - a.mtime);
    res.json({success: true, files});
}

export function solvupDebugFileController(req, res) {
    const {file} = req.params;
    if (!DEBUG_FILE_PATTERN.test(file)) return res.status(400).json({success: false, message: 'Invalid file name'});
    const full = path.resolve(DEBUG_DIR, file);
    if (!full.startsWith(path.resolve(DEBUG_DIR) + path.sep) || !fs.existsSync(full)) return res.status(404).json({success: false, message: 'Not found'});
    res.sendFile(full);
}
