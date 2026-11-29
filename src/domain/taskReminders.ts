import { getNextCalendarDate } from "../shared/timezone";
import type { DailyOccurrence } from "../shared/types";
import { parseTimeToMinutes } from "./dailySchedule";

export type TaskReminderKind = "upcoming_15m" | "overdue";

export interface TaskReminder {
  dedupKey: string;
  kind: TaskReminderKind;
  occurrence: DailyOccurrence;
  title: string;
  body: string;
}

function calendarDayDiff(fromIsoDate: string, toIsoDate: string): number {
  const fromMs = Date.parse(`${fromIsoDate}T00:00:00Z`);
  const toMs = Date.parse(`${toIsoDate}T00:00:00Z`);
  return Math.round((toMs - fromMs) / 86_400_000);
}

/**
 * Evaluates which uncompleted occurrences should trigger a reminder right now:
 * - "upcoming_15m": 15 minutes before the task is due (scheduledTime, or dueUntil when set)
 * - "overdue": the minute the task transitions into overdue
 *
 * `toleranceMinutes` controls how many minutes after the exact trigger minute
 * a reminder is still eligible (e.g. 1 for 1-minute cron, 3 for 30s client polling).
 */
export function evaluateTaskReminders(params: {
  occurrences: DailyOccurrence[];
  nowDate: string;
  nowTime: string;
  toleranceMinutes?: number;
}): TaskReminder[] {
  const { occurrences, nowDate, nowTime, toleranceMinutes = 2 } = params;
  const nowMins = parseTimeToMinutes(nowTime);
  const reminders: TaskReminder[] = [];

  for (const occ of occurrences) {
    if (occ.status === "completed") continue;

    const dayDiff = calendarDayDiff(occ.scheduledDate, nowDate);
    if (dayDiff < -1 || dayDiff > 1) continue;

    const nowOffsetFromSchedDate = dayDiff * 1440 + nowMins;
    const schedMins = parseTimeToMinutes(occ.scheduledTime);
    const dueWindowMinutes = occ.source === "SCHEDULED" ? 60 : 30;

    let targetDueOffset: number;
    let overdueOffset: number;
    let timeLabel: string;

    if (occ.dueUntil) {
      const dueUntilMins = parseTimeToMinutes(occ.dueUntil);
      const crossesMidnight = dueUntilMins < schedMins;
      const deadlineOffset = (crossesMidnight ? 1440 : 0) + dueUntilMins;
      targetDueOffset = deadlineOffset;
      overdueOffset = deadlineOffset + 1;
      timeLabel = `until ${occ.dueUntil}`;
    } else {
      targetDueOffset = schedMins;
      overdueOffset = schedMins + dueWindowMinutes + 1;
      timeLabel = occ.scheduledTime;
    }

    const preDueOffset = targetDueOffset - 15;
    const preDiff = nowOffsetFromSchedDate - preDueOffset;
    if (preDiff >= 0 && preDiff <= toleranceMinutes) {
      reminders.push({
        dedupKey: `pre15:${occ.occurrenceId}`,
        kind: "upcoming_15m",
        occurrence: occ,
        title: `Due in 15 min · ${timeLabel}`,
        body: occ.taskTitle,
      });
    }

    const overdueDiff = nowOffsetFromSchedDate - overdueOffset;
    if (
      occ.status === "overdue" &&
      overdueDiff >= 0 &&
      overdueDiff <= toleranceMinutes
    ) {
      reminders.push({
        dedupKey: `overdue:${occ.occurrenceId}`,
        kind: "overdue",
        occurrence: occ,
        title: `Task Overdue · ${timeLabel}`,
        body: occ.taskTitle,
      });
    }
  }

  return reminders;
}

export function getReminderEvaluationDates(nowDate: string): string[] {
  return [nowDate, getNextCalendarDate(nowDate)];
}
