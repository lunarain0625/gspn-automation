/**
 * GSPN 默认账号（公司账号）从 main-app 的设置面板取，改密码不用再改 fly.io 的 env。
 * main-app 取不到（没存 / 连不上）才退回 env GSPN_USERNAME / GSPN_PASSWORD。
 * 用我们自己的 API_KEY 去调 —— main-app 调我们时用的是同一个值。
 */
const MAIN_APP_URL = (process.env.MAIN_APP_URL || 'https://geekdesk.up.railway.app').replace(/\/$/, '');
const CACHE_MS = 60 * 1000;

let cached = null; // {username, password, at}

export async function getDefaultCredentials() {
    if (cached && Date.now() - cached.at < CACHE_MS) return {username: cached.username, password: cached.password, source: 'portal'};

    try {
        const res = await fetch(`${MAIN_APP_URL}/api/internal/gspn-credentials`, {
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
            console.warn(`[credentials] main-app returned ${res.status}, using env`);
        }
    } catch (err) {
        console.warn(`[credentials] could not reach main-app (${err.message}), using env`);
    }
    return {username: process.env.GSPN_USERNAME, password: process.env.GSPN_PASSWORD, source: 'env'};
}
