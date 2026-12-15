import {
  APP_USAGE_START_DATE,
  generateDailyExportBuffer,
  generateDowntimeExportBuffer,
} from "../../../src/domain/history";
import { DEFAULT_ROULETTE_ITEMS } from "../../../src/domain/scheduledMaintenance";
import {
  formatDisplayDate,
  getMonthsInRange,
  getPreviousCalendarDate,
} from "../../../src/shared/timezone";
import type {
  DailyTask,
  DowntimeMonthSchedule,
  MaintenanceTask,
  RosterData,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
  TemplateLogEntry,
} from "../../../src/shared/types";
import { errorResponse, isValidIsoDate } from "../_lib/http";
import {
  downtimeScheduleKey,
  type Env,
  getMonthComments,
  getMonthCompletions,
  KV_KEYS,
  rosterKey,
  templateLogsMonthKey,
} from "../_lib/kv";

const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const type = url.searchParams.get("type");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  if (type !== "daily" && type !== "downtime") {
    return errorResponse(
      "Invalid or missing 'type'. Expected 'daily' or 'downtime'.",
      400
    );
  }
  if (!from || !isValidIsoDate(from)) {
    return errorResponse(
      "Invalid or missing 'from' date. Expected YYYY-MM-DD.",
      400
    );
  }
  if (!to || !isValidIsoDate(to)) {
    return errorResponse(
      "Invalid or missing 'to' date. Expected YYYY-MM-DD.",
      400
    );
  }
  if (from > to) {
    return errorResponse("'from' date must be on or before 'to' date.", 400);
  }

  const months = getMonthsInRange(from, to);
  const rosterMonths = Array.from(
    new Set([getPreviousCalendarDate(from).slice(0, 7), ...months])
  );
  const kv = context.env.EGMT_ACTIVIT;

  const rosterEntries = await Promise.all(
    rosterMonths.map(async (m) => {
      const r = await kv.get<RosterData>(rosterKey(m), "json");
      return [m, r] as const;
    })
  );
  const rostersByMonth: Record<string, RosterData | null> =
    Object.fromEntries(rosterEntries);

  let buffer: Uint8Array;
  let filename: string;

  const fromDisplay = formatDisplayDate(from);
  const toDisplay = formatDisplayDate(to);

  if (type === "daily") {
    const [
      dailyBatches,
      commentBatches,
      scheduledLogs,
      scheduledItems,
      templateBatches,
      dailyTasks,
    ] = await Promise.all([
      Promise.all(months.map((m) => getMonthCompletions(kv, m, "DAILY"))),
      Promise.all(months.map((m) => getMonthComments(kv, m))),
      kv.get<ScheduledMaintenanceLog[]>(KV_KEYS.scheduledLogs, "json"),
      kv.get<ScheduledMaintenanceItem[]>(KV_KEYS.scheduledItems, "json"),
      Promise.all(
        months.map(async (m) => {
          const stored = await kv.get<TemplateLogEntry[]>(
            templateLogsMonthKey(m),
            "json"
          );
          return Array.isArray(stored) ? stored : [];
        })
      ),
      kv.get<DailyTask[]>(KV_KEYS.dailyTasks, "json"),
    ]);

    buffer = await generateDailyExportBuffer(dailyBatches.flat(), from, to, {
      dailyTasks: Array.isArray(dailyTasks) ? dailyTasks : [],
      overdueFromDate: APP_USAGE_START_DATE,
      scheduledLogs: Array.isArray(scheduledLogs) ? scheduledLogs : [],
      scheduledItems: Array.isArray(scheduledItems)
        ? scheduledItems
        : DEFAULT_ROULETTE_ITEMS,
      templateLogs: templateBatches.flat(),
      taskComments: commentBatches.flat(),
      rostersByMonth,
    });
    filename = `Daily_Tasks_${fromDisplay}_to_${toDisplay}.xlsx`;
  } else {
    const [maintenanceBatches, maintenanceTasks, rawDowntimeSchedules] =
      await Promise.all([
        Promise.all(
          months.map((m) => getMonthCompletions(kv, m, "MAINTENANCE"))
        ),
        kv.get<MaintenanceTask[]>(KV_KEYS.maintenanceTasks, "json"),
        Promise.all(
          months.map((m) =>
            kv.get<DowntimeMonthSchedule>(downtimeScheduleKey(m), "json")
          )
        ),
      ]);
    const downtimeSchedules = rawDowntimeSchedules.filter(
      (s): s is DowntimeMonthSchedule => s !== null && Array.isArray(s.tasks)
    );
    buffer = await generateDowntimeExportBuffer(
      maintenanceTasks ?? [],
      maintenanceBatches.flat(),
      from,
      to,
      downtimeSchedules,
      APP_USAGE_START_DATE,
      rostersByMonth
    );
    filename = `Downtimes_${fromDisplay}_to_${toDisplay}.xlsx`;
  }

  return new Response(buffer, {
    status: 200,
    headers: {
      "Content-Type": XLSX_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
};
