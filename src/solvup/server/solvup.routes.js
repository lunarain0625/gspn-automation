import express from 'express';
import {requireApiKey} from '../../server/middleware/auth.middleware.js';
import {
    solvupStateController, solvupLoginController, solvupLogoutController,
    solvupCaseController, solvupListController, solvupExportController,
    solvupDebugListController, solvupDebugFileController, solvupSetReferenceController,
    solvupReceivedController, solvupAcceptController, solvupQuoteController, solvupRectifyController, solvupSendController, solvupNoteController, solvupDispatchAuspostController, solvupCourierDocumentController, solvupNoteAttachmentController,
} from './solvup.controller.js';

/** Solvup 门户（plan B），挂在 /internal/solvup 下，跟 GSPN 的路由分开 */
const router = express.Router();
router.use(requireApiKey);
// 加 note 的附件是 base64，放宽到 30mb（挂在全局 express.json 之前，见 server/index.js）
router.use(express.json({limit: '30mb'}));

router.get('/state', solvupStateController);
router.post('/login', solvupLoginController);
router.post('/logout', solvupLogoutController);

router.get('/case/:id', solvupCaseController);
router.get('/cases', solvupListController);
router.get('/export', solvupExportController);

// 写操作（改生产 Solvup）
router.post('/case/:id/reference', solvupSetReferenceController);
router.post('/case/:id/received', solvupReceivedController);   // 3 → 4
router.post('/case/:id/accept', solvupAcceptController);       // 4 → 8  {reference, notes}
router.post('/case/:id/quote', solvupQuoteController);         // 4/6 → 5 {parts, labour, freight, reference, notes}
router.post('/case/:id/rectify', solvupRectifyController);     // 8 → 34 {outcome, faults, faultSource, notes}
router.post('/case/:id/send', solvupSendController);           // 34 → 9 {courier, connote, notes}
router.get('/attachment', solvupNoteAttachmentController);  // ?path=case_note_attachment/caseid_<id>/<file>
router.get('/shipment/:shipmentId/:kind', solvupCourierDocumentController);  // kind = label | manifest，返回 PDF
router.post('/case/:id/dispatch-auspost', solvupDispatchAuspostController); // 34 → 9 自动约 Auspost {length,width,height,weight,goodsValue?,pickupArea?}
router.post('/case/:id/note', solvupNoteController);           // {notes, files:[{name,data}], visibleToStore, visibleToVendor, sendEmail}

router.get('/debug', solvupDebugListController);
router.get('/debug/:file', solvupDebugFileController);

export default router;
