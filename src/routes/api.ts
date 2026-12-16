import express from 'express';
import {
    getLogs, countLogs, getLogById, getMetrics, getStatusDistribution, getSystemStats, getStatusTrends, getSlowEndpoints,
    getExportFormats, exportLogsHandler, deleteLogsHandler, getSummariesInfo, deleteSummariesHandler,
    getMaskOldLogs, startMaskOldLogsHandler, getMasking, saveMasking,
} from '../controllers/api';
import { listJobs, getJob, getLogJobs } from '../controllers/jobs';
import {
    getAlertSettings, getAlertStatus, saveAlertSettings, sendTestEmail,
    listRules, createRule, updateRule, deleteRule, getDigest, setDigest,
} from '../controllers/alerts';
import { verifyToken, requireAdmin, requireExporter } from '../middleware/auth';
import { audit, queryDetails } from '../core/access';
import { listAccess } from '../controllers/access';

const idDetails = (req: express.Request) => ({ id: req.params.id });
const bodyDetails = (req: express.Request) => ({ ...(req.body || {}) });

const router = express.Router();
router.use(express.json({ limit: '100kb' }));

router.get('/logs', verifyToken, audit('view-requests', queryDetails), getLogs);
router.get('/logs/count', verifyToken, countLogs);
router.get('/logs/:id', verifyToken, audit('view-request', idDetails), getLogById);
router.get('/logs/:id/jobs', verifyToken, getLogJobs);
router.get('/metrics', verifyToken, getMetrics);
router.get('/status-dist', verifyToken, getStatusDistribution);
router.get('/system', verifyToken, getSystemStats);
router.get('/status-trends', verifyToken, getStatusTrends);
router.get('/slow-endpoints', verifyToken, getSlowEndpoints);

// Export (the owner, or the `exporters` list) and deleting (admins)
router.get('/export/formats', verifyToken, requireExporter, getExportFormats);
router.get('/export', verifyToken, audit('export', queryDetails), requireExporter, exportLogsHandler);
router.post('/logs/delete', verifyToken, audit('delete-requests', bodyDetails), requireAdmin, deleteLogsHandler);
router.get('/summaries', verifyToken, getSummariesInfo);
router.post('/summaries/delete', verifyToken, audit('delete-summaries', bodyDetails), requireAdmin, deleteSummariesHandler);
router.get('/masking', verifyToken, requireAdmin, getMasking);
router.put('/masking', verifyToken, audit('change-masked-fields', req => ({ add: (req.body?.add || []).join?.(', '), remove: (req.body?.remove || []).join?.(', ') })), requireAdmin, saveMasking);
router.get('/maintenance/mask-old-logs', verifyToken, requireAdmin, getMaskOldLogs);
router.post('/maintenance/mask-old-logs', verifyToken, audit('mask-old-logs'), requireAdmin, startMaskOldLogsHandler);

// Queued jobs
router.get('/jobs', verifyToken, audit('view-jobs', queryDetails), listJobs);
router.get('/jobs/:id', verifyToken, audit('view-job', idDetails), getJob);

// Alerts: email settings (admins), rules (personal; team rules by admins), daily summary
router.get('/alerts/status', verifyToken, getAlertStatus);
router.get('/alerts/settings', verifyToken, requireAdmin, getAlertSettings);
router.put('/alerts/settings', verifyToken, audit('change-email-settings'), requireAdmin, saveAlertSettings);
router.post('/alerts/test', verifyToken, requireAdmin, sendTestEmail);
router.get('/alerts/rules', verifyToken, listRules);
router.post('/alerts/rules', verifyToken, audit('create-alert'), createRule);
router.put('/alerts/rules/:id', verifyToken, audit('change-alert', idDetails), updateRule);
router.delete('/alerts/rules/:id', verifyToken, audit('delete-alert', idDetails), deleteRule);
router.get('/alerts/digest', verifyToken, getDigest);
router.put('/alerts/digest', verifyToken, setDigest);

// Who did what in the dashboard (admins); nothing here deletes it
router.get('/access', verifyToken, requireAdmin, audit('view-access-log', queryDetails), listAccess);

export default router;
