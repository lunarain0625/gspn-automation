/**
 * GSPN 登录状态（Playwright storageState）存到 main-app（加密落库，/api/internal/gspn-session）。
 * 用途：两个 client 共用一次 MFA；fly.io 重启 / 上线后取回来接着用，不用重新登录。
 * main-app 连不上时只打日志，不影响登录本身。
 */
const MAIN_APP_URL = (process.env.MAIN_APP_URL || 'https://geekdesk.up.railway.app').replace(/\/$/, '');
const URL = `${MAIN_APP_URL}/api/internal/gspn-session`;
const headers = () => ({'x-api-key': process.env.API_KEY ?? '', 'Content-Type': 'application/json'});

let lastSaved = null;

export async function loadSharedSession() {
    try {
        const res = await fetch(URL, {headers: headers(), signal: AbortSignal.timeout(8000)});
        if (res.status === 404) return null;
        if (!res.ok) {
            console.warn(`[session] main-app returned ${res.status} when loading the saved session`);
            return null;
        }
        const data = await res.json();
        return data?.state ? {state: data.state, username: data.username ?? null, personal: data.personal === true, savedAt: data.savedAt} : null;
    } catch (err) {
        console.warn(`[session] could not load the saved session (${err.message})`);
        return null;
    }
}

export async function saveSharedSession({state, username, personal}) {
    // 内容没变就不重复写（保活每 5 分钟一次，两个 client 共用一份会话）
    const fingerprint = JSON.stringify(state.cookies.map(c => [c.domain, c.name, c.value]));
    if (fingerprint === lastSaved) return;
    try {
        const res = await fetch(URL, {method: 'PUT', headers: headers(), body: JSON.stringify({state, username, personal}), signal: AbortSignal.timeout(8000)});
        if (!res.ok) {
            console.warn(`[session] main-app returned ${res.status} when saving the session`);
            return;
        }
        lastSaved = fingerprint;
        console.log('💾 GSPN session saved to main-app');
    } catch (err) {
        console.warn(`[session] could not save the session (${err.message})`);
    }
}

export async function clearSharedSession() {
    lastSaved = null;
    try {
        await fetch(URL, {method: 'DELETE', headers: headers(), signal: AbortSignal.timeout(8000)});
    } catch (err) {
        console.warn(`[session] could not clear the saved session (${err.message})`);
    }
}
