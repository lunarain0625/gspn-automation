import express from 'express';
import {
    searchPartController,
    createJobController,
    updateJobController,
    updateCustomerController,
    completeJobController,
    deliverGoodController,
    addPartsController,
    getDeviceController, gspnStateController, gspnLoginController, gspnLogoutController, getJobStatusController,
    getJobInfoController, getJobSheetController, searchPartsByModelController, gspnLoginCaptchaController,
    debugListController, debugFileController, getJobListController, getCancelledJobsController, getJobsByStatusController, findJobsByAscJobNoController
} from '../controllers/gspn.controller.js';
import {requireApiKey} from '../middleware/auth.middleware.js';

const router = express.Router();
router.use(requireApiKey);
router.post('/search-part', searchPartController);
router.post('/search-parts-by-model', searchPartsByModelController);
router.post('/create-job', createJobController);
router.post('/update-job', updateJobController);
router.post('/update-customer', updateCustomerController);
router.post('/add-parts', addPartsController);
router.post('/complete-job', completeJobController);
router.post('/deliver-good', deliverGoodController);

router.get('/get-job-status', getJobStatusController);
router.get('/get-job-list', getJobListController);
router.get('/get-cancelled-jobs', getCancelledJobsController);
router.get('/get-jobs-by-status', getJobsByStatusController);
router.get('/find-jobs-by-asc-job-no', findJobsByAscJobNoController);
router.get('/get-job-info', getJobInfoController);
router.get('/get-job-sheet', getJobSheetController);

router.get('/get-device-info', getDeviceController);
router.get('/gspn-client-state', gspnStateController);
router.post('/login', gspnLoginController)
router.post('/login/captcha', gspnLoginCaptchaController)

router.get('/debug', debugListController);
router.get('/debug/:file', debugFileController);
router.post('/logout', gspnLogoutController)
export default router;
