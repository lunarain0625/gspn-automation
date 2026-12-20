import express from 'express';
import gspnRoutes from './routes/gspn.routes.js';
import solvupRoutes from '../solvup/server/solvup.routes.js';
import {restoreSessionsOnStartup} from '../automation/gspn-client.js';
import {startMemoryWatchdog} from './memory-watchdog.js';
import {heapSnapshotController, memoryController, startMemoryLog} from './memory-debug.js';
import {requireApiKey} from './middleware/auth.middleware.js';

// 某个任务里漏接的 Promise 拒绝不能把整个服务带走：一崩溃 fly 就重启，两个 GSPN 会话全掉，
// 要人重新过 MFA（2026-12-15 保修检查的 waitForResponse 漏接过一次）。只记日志，任务自己的报错照常返回。
process.on('unhandledRejection', reason => {
    console.error('⚠️ Unhandled promise rejection (kept running):', reason instanceof Error ? reason.stack : reason);
});

const app = express();
const PORT = process.env.PORT || 3001;


// Solvup 门户（plan B）先挂：/internal/solvup/* 不进 GSPN 的路由
app.get('/internal/debug/memory', requireApiKey, memoryController);
app.post('/internal/debug/heap-snapshot', requireApiKey, heapSnapshotController);
app.use('/internal/solvup', solvupRoutes);
app.use(express.json());
app.use('/internal', gspnRoutes);

app.get('/health', (req, res) => {
    res.json({ ok: true, service: 'gspn-automation' });
});

// app.listen(PORT, () => {
//     console.log(`🚀 GSPN automation API running on http://localhost:${PORT}`);
// });

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 GSPN automation API running on http://0.0.0.0:${PORT}`);
    // 重启 / 上线后把存在 main-app 的 GSPN 会话取回来，没过期就不用重新登录（不会触发 MFA）
    restoreSessionsOnStartup().catch(error => console.warn('⚠️ startup session restore failed:', error.message));
    startMemoryWatchdog();
    startMemoryLog();
});
