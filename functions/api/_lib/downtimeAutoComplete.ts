import type { KVNamespace } from "@cloudflare/workers-types";
import { getEligibleMaintenanceEmployees } from "../../../src/domain/maintenanceSchedule";
import {
  DEFAULT_ROULETTE_ITEMS,
  getScheduledItemIdsForDowntimeTask,
} from "../../../src/domain/scheduledMaintenance";
import {
  bucharestDateTimeToIso,
  getBucharestDate,
  getBucharestNowParts,
  getNextCalendarDate,
} from "../../../src/shared/timezone";
import type {
  DowntimeMonthSchedule,
  DowntimeTask,
  MaintenanceWindow,
  RosterData,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
  TaskCompletion,
} from "../../../src/shared/types";
import {
  bumpSyncVersion,
  completionsMonthKey,
  downtimeScheduleKey,
  getMonthCompletionsMap,
  KV_KEYS,
  maintenanceCompletionKey,
  rosterKey,
} from "./kv";

const AUTO_COMPLETE_MIN_DATE = "2026-11-27";

function buildDowntimeTaskTitle(task: DowntimeTask): string {
  const locPart = task.location ? ` (${task.location})` : "";
  return `P${task.phaseNumber} Studio ${task.studio}${locPart} · ${task.description}`;
}

/**
 * Returns true once a Downtime task's shift window has ended in Europe/Bucharest:
 * - MORNING (06:00–14:00): ended at 14:00 on scheduledDate
 * - NIGHT (22:00–06:00): ended at 06:00 on scheduledDate + 1
 */
export function hasDowntimeShiftEnded(
  scheduledDate: string,
  window: MaintenanceWindow,
  nowDate: string,
  nowTime: string
): boolean {
  if (window === "MORNING") {
    return (
      nowDate > scheduledDate ||
      (nowDate === scheduledDate && nowTime >= "14:00")
    );
  }
  const nextDate = getNextCalendarDate(scheduledDate);
  return nowDate > nextDate || (nowDate === nextDate && nowTime >= "06:00");
}

/**
 * Writes ScheduledMaintenanceLog entries for any roulette ball-change items
 * mapped to a completed Downtime task (Studio 31, Studio 5, Studio A25).
 * Deduplicates per item, note, and Bucharest calendar date.
 */
export async function syncDowntimeScheduledLogs(params: {
  kv: KVNamespace;
  taskTitle: string;
  changedBy: string;
  changedAt: string;
  notePrefix?: string;
}): Promise<number> {
  const { kv, taskTitle, changedBy, changedAt, notePrefix = "DT" } = params;
  const targetItemIds = getScheduledItemIdsForDowntimeTask(taskTitle);
  if (targetItemIds.length === 0) return 0;

  const [itemsRaw, logsRaw] = await Promise.all([
    kv.get<ScheduledMaintenanceItem[]>(KV_KEYS.scheduledItems, "json"),
    kv.get<ScheduledMaintenanceLog[]>(KV_KEYS.scheduledLogs, "json"),
  ]);

  const items = itemsRaw ?? DEFAULT_ROULETTE_ITEMS;
  const existingLogs = logsRaw ?? [];
  const dtDate = getBucharestDate(new Date(changedAt));
  const note = `${notePrefix}: ${taskTitle}`;
  const now = new Date().toISOString();

  const newLogs: ScheduledMaintenanceLog[] = [];
  for (const targetId of targetItemIds) {
    const item = items.find((i) => i.id === targetId);
    if (!item) continue;

    // Avoid duplicating the same DT reset when multiple techs complete one occurrence
    const alreadyLogged = existingLogs.some(
      (l) =>
        l.itemId === item.id &&
        getBucharestDate(new Date(l.changedAt)) === dtDate &&
        (l.notes === note || l.notes === `DT: ${taskTitle}` || l.notes === `Auto (DT): ${taskTitle}`)
    );
    if (alreadyLogged) continue;

    newLogs.push({
      id: crypto.randomUUID(),
      itemId: item.id,
      itemName: item.name,
      location: item.location,
      changedAt,
      changedBy,
      notes: note,
      createdAt: now,
    });
  }

  if (newLogs.length === 0) return 0;

  const nextLogs = [...newLogs, ...existingLogs].sort((a, b) =>
    b.changedAt.localeCompare(a.changedAt)
  );
  await kv.put(KV_KEYS.scheduledLogs, JSON.stringify(nextLogs));
  return newLogs.length;
}

/**
 * Automatically completes past (ended-shift) Downtime tasks for roulette studios
 * (Studio 31, Studio 5, Studio A25) that nobody manually clicked Done on, assigning
 * every employee on shift that day and resetting the mapped 5-day ball-change cycle.
 */
export async function autoCompletePastRouletteDowntimeTasks(
  kv: KVNamespace,
  monthKey: string
): Promise<boolean> {
  const schedule = await kv.get<DowntimeMonthSchedule>(
    downtimeScheduleKey(monthKey),
    "json"
  );
  if (!schedule || !Array.isArray(schedule.tasks) || schedule.tasks.length === 0) {
    return false;
  }

  const nowParts = getBucharestNowParts();
  const candidates = schedule.tasks.filter((task) => {
    if (!task.enabled) return false;
    if (task.scheduledDate < AUTO_COMPLETE_MIN_DATE) return false;
    if (!hasDowntimeShiftEnded(task.scheduledDate, task.window, nowParts.date, nowParts.time)) {
      return false;
    }
    const title = buildDowntimeTaskTitle(task);
    return getScheduledItemIdsForDowntimeTask(title).length > 0;
  });

  if (candidates.length === 0) {
    return false;
  }

  const [monthMap, roster] = await Promise.all([
    getMonthCompletionsMap(kv, monthKey),
    kv.get<RosterData>(rosterKey(monthKey), "json"),
  ]);

  const existingTaskCompletions = Object.values(monthMap).filter(
    (c) => c.taskType === "MAINTENANCE"
  );

  let completionsChanged = false;
  let logsChanged = false;

  for (const task of candidates) {
    const alreadyCompleted = existingTaskCompletions.some(
      (c) => c.taskId === task.id && c.scheduledDate === task.scheduledDate
    );
    if (alreadyCompleted) continue;

    const taskTitle = buildDowntimeTaskTitle(task);
    const onShiftEmployees = getEligibleMaintenanceEmployees(
      roster,
      task.scheduledDate,
      task.window
    );
    const assignees =
      onShiftEmployees.length > 0
        ? onShiftEmployees
        : task.assignedPeople && task.assignedPeople.length > 0
          ? task.assignedPeople
          : ["Auto (DT)"];

    // MORNING: 14:00 on scheduledDate (anchors to scheduledDate -> +5d = scheduledDate + 5 at 00:00)
    // NIGHT: 22:00 on scheduledDate (anchors to scheduledDate + 1 -> +5d = scheduledDate + 6 at 00:00)
    const completedAt = bucharestDateTimeToIso(
      task.scheduledDate,
      task.window === "MORNING" ? "14:00" : "22:00"
    );

    for (const employee of assignees) {
      const kvKey = maintenanceCompletionKey(monthKey, task.id, employee);
      if (monthMap[kvKey] !== undefined) continue;
      const completion: TaskCompletion = {
        id: crypto.randomUUID(),
        occurrenceId: task.id,
        taskId: task.id,
        taskType: "MAINTENANCE",
        taskTitle,
        scheduledDate: task.scheduledDate,
        window: task.window,
        completedBy: employee,
        completedAt,
      };
      monthMap[kvKey] = completion;
      completionsChanged = true;
    }

    const addedLogs = await syncDowntimeScheduledLogs({
      kv,
      taskTitle,
      changedBy: assignees.join(", "),
      changedAt: completedAt,
      notePrefix: "Auto (DT)",
    });
    if (addedLogs > 0) {
      logsChanged = true;
    }
  }

  if (completionsChanged) {
    await kv.put(completionsMonthKey(monthKey), JSON.stringify(monthMap));
  }
  if (completionsChanged || logsChanged) {
    await bumpSyncVersion(kv);
    return true;
  }
  return false;
}
