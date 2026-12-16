import express from 'express';
import {requireApiKey} from '../../server/middleware/auth.middleware.js';
import {
    solvupStateController, solvupLoginController, solvupLogoutController,
    solvupCaseController, solvupListController, solvupExportController,
    solvupDebugListController, solvupDebugFileController, solvupSetReferenceController,
} from './solvup.controller.js';

/** Solvup 门户（plan B），挂在 /internal/solvup 下，跟 GSPN 的路由分开 */
const router = express.Router();
router.use(requireApiKey);

router.get('/state', solvupStateController);
router.post('/login', solvupLoginController);
router.post('/logout', solvupLogoutController);

router.get('/case/:id', solvupCaseController);
router.get('/cases', solvupListController);
router.get('/export', solvupExportController);

// 写操作（改生产 Solvup）
router.post('/case/:id/reference', solvupSetReferenceController);

router.get('/debug', solvupDebugListController);
router.get('/debug/:file', solvupDebugFileController);

export default router;
