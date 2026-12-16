/**
 * Solvup 门户账号从 main-app 的设置面板取（Settings → Solvup portal account）。
 * main-app 取不到（没存 / 连不上）才退回 env SOLVUP_PORTAL_USERNAME / SOLVUP_PORTAL_PASSWORD。
 * 跟 GSPN 的 credentials.js 分开：两个系统的账号互不相干。
 */
const MAIN_APP_URL = (process.env.MAIN_APP_URL || 'https://geekdesk.up.railway.app').replace(/\/$/, '');
const CACHE_MS = 60 * 1000;

let cached = null; // {username, password, at}

export async function getSolvupCredentials() {
    if (cached && Date.now() - cached.at < CACHE_MS) return {username: cached.username, password: cached.password, source: 'portal'};

    try {
        const res = await fetch(`${MAIN_APP_URL}/api/internal/solvup-portal-credentials`, {
            headers: {'x-api-key': process.env.API_KEY ?? ''},
            signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
            const data = await res.json();
            if (data?.username && data?.password) {
                cached = {username: data.username, password: data.password, at: Date.now()};
                return {username: data.username, password: data.password, source: 'portal'};
            }
        } else if (res.status !== 404) {
            console.warn(`[solvup credentials] main-app returned ${res.status}, using env`);
        }
    } catch (err) {
        console.warn(`[solvup credentials] could not reach main-app (${err.message}), using env`);
    }
    return {username: process.env.SOLVUP_PORTAL_USERNAME, password: process.env.SOLVUP_PORTAL_PASSWORD, source: 'env'};
}

export function forgetSolvupCredentials() {
    cached = null;
}
