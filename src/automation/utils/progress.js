/**
 * 任务进度：脚本在关键处调 step('...')，记下"现在在做什么"，状态接口带给 portal 的队列页面。
 * 每步结束时打一行耗时日志（⏱），用来找慢在哪一步。
 *
 * 用 AsyncLocalStorage 找到当前任务属于哪个 client（写 / 查两个 client 会并发跑），
 * 任务代码不用传参。不在任务里调用时什么都不做。
 */
import {AsyncLocalStorage} from 'node:async_hooks';

const storage = new AsyncLocalStorage();
const MAX_STEPS = 30;

export function startActivity(task) {
    const now = Date.now();
    return {task, startedAt: now, step: 'Starting', stepAt: now, steps: []};
}

function closeStep(activity, now) {
    const ms = now - activity.stepAt;
    activity.steps.push({label: activity.step, ms});
    if (activity.steps.length > MAX_STEPS) activity.steps.shift();
    console.log(`⏱ [${activity.task}] ${activity.step}: ${(ms / 1000).toFixed(1)}s`);
}

export function runWithActivity(activity, fn) {
    return storage.run(activity, fn);
}

/** 进入下一步。label 用简短英文（portal 直接显示），例如 'Warranty check' */
export function step(label) {
    const activity = storage.getStore();
    if (!activity || activity.step === label) return;
    const now = Date.now();
    closeStep(activity, now);
    activity.step = label;
    activity.stepAt = now;
}

export function finishActivity(activity, ok) {
    const now = Date.now();
    closeStep(activity, now);
    console.log(`⏱ [${activity.task}] total ${((now - activity.startedAt) / 1000).toFixed(1)}s (${ok ? 'ok' : 'failed'})`);
    return {...activity, finishedAt: now, ok};
}

/** 给状态接口用的精简版 */
export function describeActivity(activity, now = Date.now()) {
    if (!activity) return null;
    return {
        task: activity.task,
        step: activity.finishedAt ? null : activity.step,
        stepSec: activity.finishedAt ? null : Math.round((now - activity.stepAt) / 1000),
        totalSec: Math.round(((activity.finishedAt ?? now) - activity.startedAt) / 1000),
        finishedAt: activity.finishedAt ? new Date(activity.finishedAt).toISOString() : null,
        ok: activity.ok ?? null,
        steps: activity.steps.map(s => ({label: s.label, sec: Math.round(s.ms / 100) / 10})),
    };
}
