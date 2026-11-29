import type { PagesFunction } from "@cloudflare/workers-types";
import { generateDailyOccurrences } from "../../src/domain/dailySchedule";
import { generateScheduledDailyOccurrences } from "../../src/domain/scheduledMaintenance";
import {
  getBucharestDate,
  getBucharestTime,
  getPreviousCalendarDate,
} from "../../src/shared/timezone";
import type {
  DailyTask,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
} from "../../src/shared/types";
import { errorResponse, jsonResponse, parseJsonBody } from "./_lib/http";
import { type Env, getMonthCompletions, KV_KEYS } from "./_lib/kv";
import {
  dispatchWebPushToTargets,
  type StoredDeviceSubscription,
} from "./_webPush";

const LAST_PING_KEY = "push:last-cron-ping";

async function readSubscriptions(
  kv: Env["EGMT_ACTIVIT"]
): Promise<StoredDeviceSubscription[]> {
  const stored = await kv.get<StoredDeviceSubscription[]>(
    KV_KEYS.pushSubscriptions,
    "json"
  );
  return Array.isArray(stored) ? stored : [];
}

async function pruneExpiredSubscriptions(
  kv: Env["EGMT_ACTIVIT"],
  subs: StoredDeviceSubscription[],
  expiredEndpoints: string[]
): Promise<void> {
  if (expiredEndpoints.length === 0) return;
  const expiredSet = new Set(expiredEndpoints);
  const next = subs.filter((s) => !expiredSet.has(s.endpoint));
  await kv.put(KV_KEYS.pushSubscriptions, JSON.stringify(next));
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const kv = context.env.EGMT_ACTIVIT;
  const url = new URL(context.request.url);
  const now = new Date();
  const nowDate = getBucharestDate(now);
  const nowTime = getBucharestTime(now);
  const prevTime = getBucharestTime(new Date(now.getTime() - 60_000));

  if (url.searchParams.get("health") === "true") {
    const lastPing = await kv.get<{
      timestamp: string;
      bucharestTime: string;
    }>(LAST_PING_KEY, "json");
    const secondsAgo = lastPing?.timestamp
      ? Math.round((Date.now() - Date.parse(lastPing.timestamp)) / 1000)
      : null;
    return jsonResponse({
      ok: true,
      currentBucharestTime: nowTime,
      lastPing,
      secondsAgo,
      isHealthy: secondsAgo !== null && secondsAgo <= 180,
    });
  }

  await kv.put(
    LAST_PING_KEY,
    JSON.stringify({
      timestamp: now.toISOString(),
      bucharestTime: nowTime,
      userAgent: context.request.headers.get("user-agent") ?? "unknown",
    })
  );

  const subs = await readSubscriptions(kv);
  if (subs.length === 0) {
    return jsonResponse({
      ok: true,
      evaluatedTime: nowTime,
      bucharestDate: nowDate,
      matchedTasks: 0,
      message: "No desktop or work phone subscriptions registered",
    });
  }

  const monthKey = nowDate.slice(0, 7);
  const [dailyTasksRaw, scheduledItemsRaw, scheduledLogsRaw, completions] =
    await Promise.all([
      kv.get<DailyTask[]>(KV_KEYS.dailyTasks, "json"),
      kv.get<ScheduledMaintenanceItem[]>(KV_KEYS.scheduledItems, "json"),
      kv.get<ScheduledMaintenanceLog[]>(KV_KEYS.scheduledLogs, "json"),
      getMonthCompletions(kv, monthKey),
    ]);

  const dailyOccs = generateDailyOccurrences({
    tasks: Array.isArray(dailyTasksRaw) ? dailyTasksRaw : [],
    selectedDate: nowDate,
    completions,
    nowDate,
    nowTime,
  });
  const scheduledOccs = generateScheduledDailyOccurrences({
    items: Array.isArray(scheduledItemsRaw) ? scheduledItemsRaw : [],
    logs: Array.isArray(scheduledLogsRaw) ? scheduledLogsRaw : [],
    selectedDate: nowDate,
    nowDate,
    nowTime,
  });

  const allOccs = [...dailyOccs, ...scheduledOccs];
  const dueNowMatches = allOccs.filter(
    (occ) =>
      occ.status !== "completed" &&
      (occ.scheduledTime === nowTime || occ.scheduledTime === prevTime)
  );

  const results: Array<{
    occurrenceId: string;
    title: string;
    skipped?: boolean;
    delivered?: number;
    failed?: number;
  }> = [];
  const allExpired = new Set<string>();

  for (const occ of dueNowMatches) {
    const dedupKey = `dedup:push:${occ.occurrenceId}`;
    const alreadySent = await kv.get(dedupKey, "text");
    if (alreadySent) {
      results.push({
        occurrenceId: occ.occurrenceId,
        title: occ.taskTitle,
        skipped: true,
      });
      continue;
    }

    await kv.put(dedupKey, now.toISOString(), { expirationTtl: 180 });
    const dispatchRes = await dispatchWebPushToTargets(subs, {
      title: `Task Due · ${occ.scheduledTime}`,
      body: occ.taskTitle,
      tag: `task-${occ.occurrenceId}`,
      data: { url: "/", occurrenceId: occ.occurrenceId },
    });

    for (const ep of dispatchRes.expiredEndpoints) {
      allExpired.add(ep);
    }

    results.push({
      occurrenceId: occ.occurrenceId,
      title: occ.taskTitle,
      delivered: dispatchRes.delivered,
      failed: dispatchRes.failed,
    });
  }

  await pruneExpiredSubscriptions(kv, subs, Array.from(allExpired));

  return jsonResponse({
    ok: true,
    evaluatedTime: nowTime,
    prevTime,
    bucharestDate: nowDate,
    prevDate: getPreviousCalendarDate(nowDate),
    matchedTasks: dueNowMatches.length,
    results,
  });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const parsed = await parseJsonBody<Record<string, unknown>>(context.request);
  if (!parsed.ok) return parsed.response;

  const kv = context.env.EGMT_ACTIVIT;
  const subs = await readSubscriptions(kv);
  if (subs.length === 0) {
    return errorResponse("No desktop or work phone subscriptions registered", 404);
  }

  const endpoint =
    typeof parsed.data.endpoint === "string" ? parsed.data.endpoint.trim() : "";
  const targets = endpoint
    ? subs.filter((s) => s.endpoint === endpoint)
    : subs;

  if (targets.length === 0) {
    return errorResponse("Target subscription not found", 404);
  }

  const taskTitle =
    typeof parsed.data.taskTitle === "string" && parsed.data.taskTitle.trim()
      ? parsed.data.taskTitle.trim()
      : "EGMT Activity Alert";
  const body =
    typeof parsed.data.body === "string" && parsed.data.body.trim()
      ? parsed.data.body.trim()
      : "You have a scheduled task due.";
  const isManualTest = Boolean(parsed.data.isManualTest);

  const dispatchRes = await dispatchWebPushToTargets(targets, {
    title: taskTitle,
    body,
    tag: isManualTest
      ? `egmt-activity-test-${Date.now()}`
      : `egmt-activity-${Date.now()}`,
    data: { url: "/" },
  });

  await pruneExpiredSubscriptions(kv, subs, dispatchRes.expiredEndpoints);

  return jsonResponse({
    ok: true,
    delivered: dispatchRes.delivered,
    failed: dispatchRes.failed,
  });
};
