import type { PagesFunction } from "@cloudflare/workers-types";
import { generateDailyOccurrences } from "../../src/domain/dailySchedule";
import { generateScheduledDailyOccurrences } from "../../src/domain/scheduledMaintenance";
import {
  evaluateTaskReminders,
  getReminderEvaluationDates,
} from "../../src/domain/taskReminders";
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

  const evalDates = getReminderEvaluationDates(nowDate);
  const monthKeys = Array.from(new Set(evalDates.map((d) => d.slice(0, 7))));
  const [dailyTasksRaw, scheduledItemsRaw, scheduledLogsRaw, ...completionBatches] =
    await Promise.all([
      kv.get<DailyTask[]>(KV_KEYS.dailyTasks, "json"),
      kv.get<ScheduledMaintenanceItem[]>(KV_KEYS.scheduledItems, "json"),
      kv.get<ScheduledMaintenanceLog[]>(KV_KEYS.scheduledLogs, "json"),
      ...monthKeys.map((m) => getMonthCompletions(kv, m)),
    ]);

  const completions = completionBatches.flat();
  const dailyTasks = Array.isArray(dailyTasksRaw) ? dailyTasksRaw : [];
  const scheduledItems = Array.isArray(scheduledItemsRaw) ? scheduledItemsRaw : [];
  const scheduledLogs = Array.isArray(scheduledLogsRaw) ? scheduledLogsRaw : [];

  const allOccs = evalDates.flatMap((evalDate) => [
    ...generateDailyOccurrences({
      tasks: dailyTasks,
      selectedDate: evalDate,
      completions,
      nowDate,
      nowTime,
    }),
    ...generateScheduledDailyOccurrences({
      items: scheduledItems,
      logs: scheduledLogs,
      selectedDate: evalDate,
      nowDate,
      nowTime,
    }),
  ]);

  const reminders = evaluateTaskReminders({
    occurrences: allOccs,
    nowDate,
    nowTime,
    toleranceMinutes: 1,
  });

  const results: Array<{
    dedupKey: string;
    kind: string;
    title: string;
    skipped?: boolean;
    delivered?: number;
    failed?: number;
  }> = [];
  const allExpired = new Set<string>();

  for (const r of reminders) {
    const kvDedupKey = `dedup:push:${r.dedupKey}`;
    const alreadySent = await kv.get(kvDedupKey, "text");
    if (alreadySent) {
      results.push({
        dedupKey: r.dedupKey,
        kind: r.kind,
        title: r.body,
        skipped: true,
      });
      continue;
    }

    await kv.put(kvDedupKey, now.toISOString(), { expirationTtl: 600 });
    const dispatchRes = await dispatchWebPushToTargets(subs, {
      title: r.title,
      body: r.body,
      tag: r.dedupKey,
      data: { url: "/", occurrenceId: r.occurrence.occurrenceId },
    });

    for (const ep of dispatchRes.expiredEndpoints) {
      allExpired.add(ep);
    }

    results.push({
      dedupKey: r.dedupKey,
      kind: r.kind,
      title: r.body,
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
    matchedReminders: reminders.length,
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
  const includeWorkPhone = Boolean(parsed.data.includeWorkPhone);
  const targets = endpoint
    ? subs.filter(
        (s) =>
          s.endpoint === endpoint ||
          (includeWorkPhone && s.deviceRole === "work_phone")
      )
    : includeWorkPhone
      ? subs.filter((s) => s.deviceRole === "work_phone")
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
