import {
  getBucharestDate,
  getBucharestTime,
  getNextCalendarDate,
  getPreviousCalendarDate,
} from "../shared/timezone";
import type {
  DailyOccurrence,
  RosterData,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
  ScheduledMaintenanceStatus,
  ScheduledMaintenanceWithStatus,
  TargetShift,
  TaskCompletion,
} from "../shared/types";
import {
  computeDailyOccurrenceStatus,
  getCurrentShiftWindow,
  getEligibleEmployeesForDailyTask,
  parseTimeToMinutes,
} from "./dailySchedule";

export const DEFAULT_CYCLE_DAYS = 5;
export const DEFAULT_WARNING_DAYS = 1;

/**
 * Maps a Downtime (DT) studio identifier to the Scheduled Maintenance item IDs
 * or exact names whose cycle resets when that studio's DT task is completed.
 */
export const DOWNTIME_STUDIO_TO_SCHEDULED_ITEM_IDS: Record<string, string[]> = {
  "31": ["RA 31.3", "RA31.1"],
  "5": ["R5.1"],
  A25: ["A25.3", "A25.2", "A25.1"],
  A45: ["Dice Change A45 MSB"],
  "37": ["Dice Change MBC 37"],
  "7": ["Dice Change SB 7.1"],
};

/**
 * Extracts matching Scheduled Maintenance item IDs or exact names from a
 * Downtime task title (e.g. "P1 Studio 31 (B-1) · Ball change, cleaning",
 * "P1 Studio A25 (AFI-1) · Ball change, cleaning", or
 * "P2 Studio A45 (AFI-1) · Dice change").
 *
 * Word boundaries ensure "Studio A31", "Studio 50", "Studio 25", and
 * "Studio 45" do not false-match.
 */
export function getScheduledItemIdsForDowntimeTask(
  taskTitle: string
): string[] {
  const match = /\bstudio\s+(31|5|a25|a45|37|7)\b/i.exec(taskTitle);
  if (!match) return [];
  return DOWNTIME_STUDIO_TO_SCHEDULED_ITEM_IDS[match[1].toUpperCase()] ?? [];
}

/**
 * Default roulette ball-change machines recycled from Roulette-Tracker.
 */
export const DEFAULT_ROULETTE_ITEMS: ScheduledMaintenanceItem[] = [
  {
    id: "A25.1",
    name: "A25.1",
    category: "Roulette Ball Change",
    location: "Afi",
    cycleDays: DEFAULT_CYCLE_DAYS,
    warningDays: DEFAULT_WARNING_DAYS,
    inUse: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "A25.2",
    name: "A25.2",
    category: "Roulette Ball Change",
    location: "Afi",
    cycleDays: DEFAULT_CYCLE_DAYS,
    warningDays: DEFAULT_WARNING_DAYS,
    inUse: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "A25.3",
    name: "A25.3",
    category: "Roulette Ball Change",
    location: "Afi",
    cycleDays: DEFAULT_CYCLE_DAYS,
    warningDays: DEFAULT_WARNING_DAYS,
    inUse: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "RA31.1",
    name: "RA31.1",
    category: "Roulette Ball Change",
    location: "Rahova",
    cycleDays: DEFAULT_CYCLE_DAYS,
    warningDays: DEFAULT_WARNING_DAYS,
    inUse: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "RA 31.3",
    name: "RA 31.3",
    category: "Roulette Ball Change",
    location: "Rahova",
    cycleDays: DEFAULT_CYCLE_DAYS,
    warningDays: DEFAULT_WARNING_DAYS,
    inUse: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "R5.1",
    name: "R5.1",
    category: "Roulette Ball Change",
    location: "Rahova",
    cycleDays: DEFAULT_CYCLE_DAYS,
    warningDays: DEFAULT_WARNING_DAYS,
    inUse: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

function bucharestDayMs(isoTimestamp: string): number {
  const dateStr = getBucharestDate(new Date(isoTimestamp));
  return Date.parse(`${dateStr}T00:00:00Z`);
}

export function addDaysToIsoDate(isoTimestamp: string, days: number): string {
  const dateStr = getBucharestDate(new Date(isoTimestamp));
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

/**
 * Resolves the effective cycle-anchor calendar date (YYYY-MM-DD in Europe/Bucharest)
 * for a scheduled maintenance log entry.
 *
 * Night-shift items planned for the post-midnight half (00:00–05:59, default "00:00")
 * appear on the previous evening's Night shift tab (22:00–06:00). If someone logs
 * completion early between 22:00 and 23:59, anchor the next due date to the next
 * calendar day (D+1) so the cycle does not drift 1 day earlier.
 */
export function getEffectiveCycleAnchorDate(
  changedAtIso: string,
  item?: Pick<ScheduledMaintenanceItem, "targetShift" | "scheduledTime">
): string {
  const dt = new Date(changedAtIso);
  const dateStr = getBucharestDate(dt);
  const timeStr = getBucharestTime(dt);
  const mins = parseTimeToMinutes(timeStr);

  if (mins < 22 * 60) {
    return dateStr;
  }

  const effectiveShift: TargetShift =
    item?.targetShift ?? getCurrentShiftWindow(timeStr).primaryShift;
  if (effectiveShift !== "N") {
    return dateStr;
  }

  const effectiveScheduledTime =
    item?.scheduledTime ?? defaultScheduledTimeForShift("N");
  const isPostMidnightSchedule =
    parseTimeToMinutes(effectiveScheduledTime) < 6 * 60;

  return isPostMidnightSchedule ? getNextCalendarDate(dateStr) : dateStr;
}

export function getNextDueIsoFromAnchor(
  changedAtIso: string,
  cycleDays: number,
  item?: Pick<ScheduledMaintenanceItem, "targetShift" | "scheduledTime">
): string {
  const anchorDate = getEffectiveCycleAnchorDate(changedAtIso, item);
  const d = new Date(`${anchorDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + cycleDays);
  return d.toISOString();
}

export function calendarDaysBetweenBucharest(fromIso: string, toIso: string): number {
  return Math.round((bucharestDayMs(toIso) - bucharestDayMs(fromIso)) / 86_400_000);
}

export function calculateScheduledStatus(
  nextDueAt: string | null,
  nowIso: string = new Date().toISOString(),
  warningDays: number = DEFAULT_WARNING_DAYS
): ScheduledMaintenanceStatus {
  if (!nextDueAt) return "grey";
  const daysRemaining = calendarDaysBetweenBucharest(nowIso, nextDueAt);
  if (daysRemaining < 0) return "red";
  if (daysRemaining <= warningDays) return "amber";
  return "green";
}

export function getLatestLogForItem(
  itemId: string,
  logs: ScheduledMaintenanceLog[]
): ScheduledMaintenanceLog | null {
  let latest: ScheduledMaintenanceLog | null = null;
  let latestChangedMs = -Infinity;
  let latestCreatedMs = -Infinity;

  for (const log of logs) {
    if (log.itemId !== itemId) continue;
    const changedMs = Date.parse(log.changedAt);
    const createdMs = Date.parse(log.createdAt);
    if (
      changedMs > latestChangedMs ||
      (changedMs === latestChangedMs && createdMs > latestCreatedMs)
    ) {
      latest = log;
      latestChangedMs = changedMs;
      latestCreatedMs = createdMs;
    }
  }

  return latest;
}

export function computeScheduledMaintenanceStatus(
  item: ScheduledMaintenanceItem,
  logs: ScheduledMaintenanceLog[],
  nowIso: string = new Date().toISOString()
): ScheduledMaintenanceWithStatus {
  const lastLog = getLatestLogForItem(item.id, logs);

  if (!item.inUse) {
    return {
      item,
      status: "not_in_use",
      lastLog,
      nextDueAt: null,
      daysRemaining: null,
      daysElapsed: null,
      progressPercent: 0,
    };
  }

  const overrideDate =
    item.nextDueDateOverride && /^\d{4}-\d{2}-\d{2}$/.test(item.nextDueDateOverride)
      ? item.nextDueDateOverride
      : null;

  if (!lastLog && !overrideDate) {
    return {
      item,
      status: "grey",
      lastLog: null,
      nextDueAt: null,
      daysRemaining: null,
      daysElapsed: null,
      progressPercent: 0,
    };
  }

  const nextDueAt = overrideDate
    ? `${overrideDate}T00:00:00.000Z`
    : getNextDueIsoFromAnchor(lastLog!.changedAt, item.cycleDays, item);
  const daysRemaining = calendarDaysBetweenBucharest(nowIso, nextDueAt);
  const daysElapsed = lastLog
    ? calendarDaysBetweenBucharest(lastLog.changedAt, nowIso)
    : 0;
  const status = calculateScheduledStatus(nextDueAt, nowIso, item.warningDays);
  const clampedRemaining = Math.max(0, Math.min(item.cycleDays, daysRemaining));
  const progressPercent = Math.round(
    ((item.cycleDays - clampedRemaining) / Math.max(1, item.cycleDays)) * 100
  );

  return {
    item,
    status,
    lastLog,
    nextDueAt,
    daysRemaining,
    daysElapsed,
    progressPercent,
  };
}

function defaultScheduledTimeForShift(shift: TargetShift): string {
  switch (shift) {
    case "A":
      return "16:00";
    case "N":
      return "00:00";
    case "MID":
      return "12:00";
    case "M":
    case "ALL_ACTIVE":
    default:
      return "08:00";
  }
}

/**
 * Projects Scheduled Maintenance items onto Daily Tasks on the date they are due,
 * overdue (shown on today), or completed on `selectedDate`.
 */
export function generateScheduledDailyOccurrences(params: {
  items: ScheduledMaintenanceItem[];
  logs: ScheduledMaintenanceLog[];
  selectedDate: string;
  currentRoster?: RosterData | null;
  previousRoster?: RosterData | null;
  nowDate?: string;
  nowTime?: string;
}): DailyOccurrence[] {
  const {
    items,
    logs,
    selectedDate,
    currentRoster = null,
    previousRoster = null,
    nowDate = selectedDate,
    nowTime = "00:00",
  } = params;

  const prevDate = getPreviousCalendarDate(selectedDate);
  const occurrences: DailyOccurrence[] = [];

  for (const item of items) {
    if (!item.inUse) continue;

    const lastLog = getLatestLogForItem(item.id, logs);
    const lastLogDate = lastLog
      ? getBucharestDate(new Date(lastLog.changedAt))
      : null;
    const overrideDate =
      item.nextDueDateOverride && /^\d{4}-\d{2}-\d{2}$/.test(item.nextDueDateOverride)
        ? item.nextDueDateOverride
        : null;
    const nextDueDate = overrideDate
      ? overrideDate
      : lastLog
        ? getBucharestDate(
            new Date(
              getNextDueIsoFromAnchor(lastLog.changedAt, item.cycleDays, item)
            )
          )
        : null;

    const completedOnSelected = lastLog !== null && lastLogDate === selectedDate;
    const dueOnSelected = nextDueDate !== null && nextDueDate === selectedDate;
    const overdueShownToday =
      selectedDate === nowDate &&
      ((nextDueDate !== null && nextDueDate < selectedDate) ||
        (lastLog === null && overrideDate === null));

    if (!completedOnSelected && !dueOnSelected && !overdueShownToday) {
      continue;
    }

    const lastLogTime = lastLog
      ? getBucharestTime(new Date(lastLog.changedAt))
      : null;
    const inferredShift: TargetShift = lastLogTime
      ? getCurrentShiftWindow(lastLogTime).primaryShift
      : "M";

    const targetShift: TargetShift = completedOnSelected
      ? item.targetShift ?? inferredShift
      : item.targetShift ?? inferredShift;
    const scheduledTime = completedOnSelected
      ? (lastLogTime ?? item.scheduledTime ?? defaultScheduledTimeForShift(targetShift))
      : (item.scheduledTime ??
          (targetShift === "N"
            ? defaultScheduledTimeForShift("N")
            : (lastLogTime ?? defaultScheduledTimeForShift(targetShift))));
    const occurrenceId = `scheduled:${item.id}:${selectedDate}`;

    const completion: TaskCompletion | null = completedOnSelected
      ? {
          id: lastLog.id,
          occurrenceId,
          taskId: item.id,
          taskType: "SCHEDULED",
          taskTitle: `${item.name} (${item.location}) · ${item.category}`,
          scheduledDate: selectedDate,
          scheduledTime,
          completedBy: lastLog.changedBy,
          completedAt: lastLog.changedAt,
        }
      : null;

    const status = completedOnSelected
      ? "completed"
      : overdueShownToday && (nextDueDate === null || nextDueDate < selectedDate)
        ? "overdue"
        : computeDailyOccurrenceStatus({
            scheduledDate: selectedDate,
            scheduledTime,
            completion,
            nowDate,
            nowTime,
            dueWindowMinutes: 60,
          });

    const eligibleEmployees = getEligibleEmployeesForDailyTask({
      targetShift,
      scheduledDate: selectedDate,
      scheduledTime,
      currentRoster,
      previousRoster,
      previousDate: prevDate,
    });

    occurrences.push({
      occurrenceId,
      taskId: item.id,
      taskTitle: `${item.name} (${item.location})`,
      taskDescription: item.category,
      category: item.category,
      targetShift,
      scheduledDate: selectedDate,
      scheduledTime,
      eligibleEmployees,
      status,
      completion,
      source: "SCHEDULED",
      scheduledItemId: item.id,
    });
  }

  return occurrences;
}
