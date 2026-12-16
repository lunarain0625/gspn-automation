/**
 * 本机调试 Solvup 门户脚本用：只挂 /internal/solvup/*，不碰 GSPN（不恢复 GSPN 会话、不开 GSPN 浏览器）。
 *   PLAYWRIGHT_HEADLESS=false npm run dev:solvup   → http://localhost:3002
 * 账号照样从 main-app（MAIN_APP_URL，默认 Railway）取。
 */
import express from 'express';
import solvupRoutes from './server/solvup.routes.js';

const app = express();
const PORT = process.env.SOLVUP_DEV_PORT || 3002;
app.use(express.json());
app.use('/internal/solvup', solvupRoutes);
app.get('/health', (req, res) => res.json({ok: true, service: 'solvup-dev'}));
app.listen(PORT, () => console.log(`🧪 Solvup portal dev server on http://localhost:${PORT} (headless=${process.env.PLAYWRIGHT_HEADLESS !== 'false'})`));
