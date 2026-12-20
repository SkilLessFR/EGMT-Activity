import { buildUnifiedHistory } from "../../../src/domain/history";
import { DEFAULT_ROULETTE_ITEMS } from "../../../src/domain/scheduledMaintenance";
import {
  getBucharestDate,
  getMonthsInRange,
} from "../../../src/shared/timezone";
import type {
  DowntimeMonthSchedule,
  HistoryCategory,
  HistoryListResponse,
  MaintenanceTask,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
  TemplateLogEntry,
} from "../../../src/shared/types";
import { errorResponse, isValidIsoDate, jsonResponse } from "../_lib/http";
import {
  downtimeScheduleKey,
  type Env,
  getMonthComments,
  getMonthCompletions,
  KV_KEYS,
  templateLogsMonthKey,
} from "../_lib/kv";

const VALID_CATEGORIES = new Set<HistoryCategory>([
  "ALL",
  "DAILY",
  "MAINTENANCE",
  "SCHEDULED",
  "TEMPLATE",
]);

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const today = getBucharestDate();

  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");
  const employeeParam = url.searchParams.get("employee") ?? undefined;
  const taskParam = url.searchParams.get("task") ?? undefined;
  const categoryParam = (url.searchParams.get("category") ??
    "ALL") as HistoryCategory;

  const from = fromParam ?? `${today.slice(0, 7)}-01`;
  const to = toParam ?? today;

  if (!isValidIsoDate(from)) {
    return errorResponse("Invalid 'from' date. Expected YYYY-MM-DD.", 400);
  }
  if (!isValidIsoDate(to)) {
    return errorResponse("Invalid 'to' date. Expected YYYY-MM-DD.", 400);
  }
  if (from > to) {
    return errorResponse("'from' date must be on or before 'to' date.", 400);
  }
  if (!VALID_CATEGORIES.has(categoryParam)) {
    return errorResponse(
      "Invalid 'category'. Expected ALL, DAILY, MAINTENANCE, SCHEDULED, or TEMPLATE.",
      400
    );
  }

  const months = getMonthsInRange(from, to);
  const kv = context.env.EGMT_ACTIVIT;

  const includeDaily = categoryParam === "ALL" || categoryParam === "DAILY";
  const includeMaintenance =
    categoryParam === "ALL" || categoryParam === "MAINTENANCE";
  const includeScheduled =
    categoryParam === "ALL" || categoryParam === "SCHEDULED";
  const includeTemplate =
    categoryParam === "ALL" || categoryParam === "TEMPLATE";

  const [
    monthBatches,
    maintenanceTasks,
    rawDowntimeSchedules,
    scheduledLogs,
    scheduledItems,
    templateBatches,
    commentBatches,
  ] = await Promise.all([
    Promise.all(months.map((m) => getMonthCompletions(kv, m))),
    includeMaintenance
      ? kv.get<MaintenanceTask[]>(KV_KEYS.maintenanceTasks, "json")
      : Promise.resolve(null),
    includeMaintenance
      ? Promise.all(
          months.map((m) =>
            kv.get<DowntimeMonthSchedule>(downtimeScheduleKey(m), "json")
          )
        )
      : Promise.resolve([]),
    includeScheduled
      ? kv.get<ScheduledMaintenanceLog[]>(KV_KEYS.scheduledLogs, "json")
      : Promise.resolve(null),
    includeScheduled
      ? kv.get<ScheduledMaintenanceItem[]>(KV_KEYS.scheduledItems, "json")
      : Promise.resolve(null),
    includeTemplate
      ? Promise.all(
          months.map(async (m) => {
            const stored = await kv.get<TemplateLogEntry[]>(
              templateLogsMonthKey(m),
              "json"
            );
            return Array.isArray(stored) ? stored : [];
          })
        )
      : Promise.resolve([]),
    includeDaily || includeScheduled
      ? Promise.all(months.map((m) => getMonthComments(kv, m)))
      : Promise.resolve([]),
  ]);

  const allCompletions = monthBatches.flat();
  const dailyCompletions = includeDaily
    ? allCompletions.filter((c) => c.taskType === "DAILY")
    : [];
  const maintenanceCompletions = includeMaintenance
    ? allCompletions.filter((c) => c.taskType === "MAINTENANCE")
    : [];
  const downtimeSchedules = rawDowntimeSchedules.filter(
    (s): s is DowntimeMonthSchedule => s !== null && Array.isArray(s.tasks)
  );

  const items = buildUnifiedHistory({
    dailyCompletions,
    maintenanceCompletions,
    maintenanceTasks: includeMaintenance ? (maintenanceTasks ?? []) : undefined,
    downtimeSchedules: includeMaintenance ? downtimeSchedules : undefined,
    scheduledLogs: includeScheduled ? (scheduledLogs ?? []) : undefined,
    scheduledItems: includeScheduled
      ? Array.isArray(scheduledItems)
        ? scheduledItems
        : DEFAULT_ROULETTE_ITEMS
      : undefined,
    templateLogs: includeTemplate ? templateBatches.flat() : undefined,
    taskComments: includeDaily || includeScheduled ? commentBatches.flat() : undefined,
    filters: {
      from,
      to,
      employee: employeeParam,
      task: taskParam,
      category: categoryParam,
      sortOrder: "desc",
    },
  });

  const response: HistoryListResponse = { items };
  return jsonResponse(response);
};
