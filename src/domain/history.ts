import ExcelJS from "exceljs";
import {
  generateDailyOccurrences,
  getCurrentShiftWindow,
  getEligibleEmployeesForDailyTask,
} from "./dailySchedule";
import { getEligibleMaintenanceEmployees } from "./maintenanceSchedule";
import { generateScheduledDailyOccurrences } from "./scheduledMaintenance";
import {
  formatBucharestDateTime,
  formatDisplayDate,
  formatTimeInterval24h,
  getBucharestDate,
  getBucharestTime,
  getMonthsInRange,
  getNextCalendarDate,
  getPreviousCalendarDate,
  parseMonthKey,
} from "../shared/timezone";
import type {
  DailyTask,
  DowntimeMonthSchedule,
  DowntimeTask,
  HistoryCategory,
  HistoryItem,
  MaintenanceTask,
  MaintenanceWindow,
  RosterData,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
  TargetShift,
  TaskComment,
  TaskCompletion,
  TemplateLogEntry,
} from "../shared/types";

export interface HistoryFilterOptions {
  from: string; // YYYY-MM-DD inclusive
  to: string; // YYYY-MM-DD inclusive
  employee?: string;
  task?: string;
  category?: HistoryCategory;
  sortOrder?: "desc" | "asc";
}

export interface BuildHistoryInput {
  dailyCompletions: TaskCompletion[];
  maintenanceCompletions: TaskCompletion[];
  maintenanceTasks?: MaintenanceTask[];
  downtimeSchedules?: DowntimeMonthSchedule[];
  scheduledLogs?: ScheduledMaintenanceLog[];
  scheduledItems?: ScheduledMaintenanceItem[];
  templateLogs?: TemplateLogEntry[];
  taskComments?: TaskComment[];
  filters: HistoryFilterOptions;
}

/**
 * Official first day of using the app. Missed (overdue) tasks are reported
 * from this date onward; nothing before it is flagged as overdue/pending.
 */
export const APP_USAGE_START_DATE = "2026-11-27";

export interface DailyExportExtraData {
  /** Daily task definitions, used to report occurrences that were never completed. */
  dailyTasks?: DailyTask[];
  /** Earliest date from which overdue rows are reported (defaults to APP_USAGE_START_DATE). */
  overdueFromDate?: string;
  scheduledLogs?: ScheduledMaintenanceLog[];
  scheduledItems?: ScheduledMaintenanceItem[];
  templateLogs?: TemplateLogEntry[];
  taskComments?: TaskComment[];
  /** Monthly rosters keyed by YYYY-MM, used to populate the "Employees on Shift" tab. */
  rostersByMonth?: Record<string, RosterData | null>;
}

export interface ScheduledMaintenanceSlot {
  scheduledDate: string; // YYYY-MM-DD
  window: MaintenanceWindow;
}

/**
 * Returns the 1-based day of month for the nth occurrence (1 = first, 3 = third)
 * of `targetDayOfWeek` (0 = Sun .. 6 = Sat) in `(year, month1Based)`.
 */
function getNthWeekdayOfMonth(
  year: number,
  month1Based: number,
  targetDayOfWeek: number,
  nth: number
): number | null {
  const firstDayOfWeek = new Date(Date.UTC(year, month1Based - 1, 1)).getUTCDay();
  const offset = (targetDayOfWeek - firstDayOfWeek + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  const daysInMonth = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
  return day <= daysInMonth ? day : null;
}

function formatIsoDate(year: number, month1Based: number, day: number): string {
  return `${year}-${String(month1Based).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Calculates all scheduled maintenance dates for a given month:
 * - MORNING: 1st Monday, 1st Tuesday, 1st Wednesday
 * - NIGHT: 3rd Monday, 3rd Tuesday, 3rd Wednesday
 */
export function getMonthlyMaintenanceSlots(
  year: number,
  month1Based: number
): ScheduledMaintenanceSlot[] {
  const slots: ScheduledMaintenanceSlot[] = [];
  const weekdays = [1, 2, 3]; // Monday, Tuesday, Wednesday

  for (const wd of weekdays) {
    const morningDay = getNthWeekdayOfMonth(year, month1Based, wd, 1);
    if (morningDay !== null) {
      slots.push({
        scheduledDate: formatIsoDate(year, month1Based, morningDay),
        window: "MORNING",
      });
    }
  }

  for (const wd of weekdays) {
    const nightDay = getNthWeekdayOfMonth(year, month1Based, wd, 3);
    if (nightDay !== null) {
      slots.push({
        scheduledDate: formatIsoDate(year, month1Based, nightDay),
        window: "NIGHT",
      });
    }
  }

  slots.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
  return slots;
}

/**
 * Returns all scheduled maintenance slots whose scheduledDate falls within [from, to] inclusive.
 */
export function getMaintenanceSlotsInRange(
  from: string,
  to: string
): ScheduledMaintenanceSlot[] {
  const months = getMonthsInRange(from, to);
  const slots: ScheduledMaintenanceSlot[] = [];

  for (const monthKey of months) {
    const parsed = parseMonthKey(monthKey);
    if (!parsed) continue;
    const monthSlots = getMonthlyMaintenanceSlots(
      parsed.year,
      parsed.month1Based
    );
    for (const slot of monthSlots) {
      if (slot.scheduledDate >= from && slot.scheduledDate <= to) {
        slots.push(slot);
      }
    }
  }

  slots.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
  return slots;
}

export function completionToHistoryItem(completion: TaskCompletion): HistoryItem {
  return {
    id: completion.id,
    occurrenceId: completion.occurrenceId,
    taskId: completion.taskId,
    taskType: completion.taskType,
    taskTitle: completion.taskTitle,
    scheduledDate: completion.scheduledDate,
    scheduledTime: completion.scheduledTime,
    window: completion.window,
    completedBy: completion.completedBy,
    completedAt: completion.completedAt,
    status: "Completed",
  };
}

/**
 * Builds "Overdue" rows for daily task occurrences (and currently overdue scheduled
 * maintenance items) that were never completed, from `startDate` up to today.
 */
export function buildOverdueDailyItems(params: {
  tasks: DailyTask[];
  dailyCompletions: TaskCompletion[];
  scheduledItems?: ScheduledMaintenanceItem[];
  scheduledLogs?: ScheduledMaintenanceLog[];
  from: string;
  to: string;
  startDate?: string;
  nowDate?: string;
  nowTime?: string;
}): HistoryItem[] {
  const {
    tasks,
    dailyCompletions,
    scheduledItems = [],
    scheduledLogs = [],
    startDate = APP_USAGE_START_DATE,
    nowDate = getBucharestDate(),
    nowTime = getBucharestTime(),
  } = params;

  const rangeFrom = params.from > startDate ? params.from : startDate;
  const rangeTo = params.to < nowDate ? params.to : nowDate;
  const items: HistoryItem[] = [];

  let date = rangeFrom;
  while (date <= rangeTo) {
    const occurrences = generateDailyOccurrences({
      tasks,
      selectedDate: date,
      completions: dailyCompletions,
      nowDate,
      nowTime,
    });
    for (const occ of occurrences) {
      if (occ.completion !== null || occ.status !== "overdue") continue;
      const task = tasks.find((t) => t.id === occ.taskId);
      // Do not flag occurrences from before the task existed
      if (task && getBucharestDate(new Date(task.createdAt)) > date) continue;
      items.push({
        id: `overdue:${occ.occurrenceId}`,
        occurrenceId: occ.occurrenceId,
        taskId: occ.taskId,
        taskType: "DAILY",
        taskTitle: occ.taskTitle,
        scheduledDate: occ.scheduledDate,
        scheduledTime: occ.scheduledTime,
        completedBy: null,
        completedAt: null,
        status: "Overdue",
      });
    }
    date = getNextCalendarDate(date);
  }

  // Scheduled maintenance items that are overdue right now (reported on today's date)
  if (nowDate >= rangeFrom && nowDate <= params.to && nowDate >= startDate) {
    const scheduled = generateScheduledDailyOccurrences({
      items: scheduledItems,
      logs: scheduledLogs,
      selectedDate: nowDate,
      nowDate,
      nowTime,
    });
    for (const occ of scheduled) {
      if (occ.status !== "overdue" || occ.completion !== null) continue;
      items.push({
        id: `overdue:${occ.occurrenceId}`,
        occurrenceId: occ.occurrenceId,
        taskId: occ.taskId,
        taskType: "SCHEDULED",
        taskTitle: `${occ.taskTitle}${occ.category ? ` · ${occ.category}` : ""}`,
        scheduledDate: occ.scheduledDate,
        scheduledTime: occ.scheduledTime,
        completedBy: null,
        completedAt: null,
        status: "Overdue",
      });
    }
  }

  return items;
}

function formatDowntimeTaskTitle(task: DowntimeTask): string {
  const locPart = task.location ? ` (${task.location})` : "";
  return `P${task.phaseNumber} Studio ${task.studio}${locPart} · ${task.description}`;
}

/**
 * Builds maintenance history items for a date range [from, to], including:
 * - Every employee completion row for scheduled or historical maintenance
 * - Pending rows for enabled maintenance tasks with no completions on scheduled dates in [from, to]
 * - Pending/completed rows from imported monthly Downtime schedules in [from, to]
 */
export function buildMaintenanceRangeItems(
  maintenanceTasks: MaintenanceTask[],
  maintenanceCompletions: TaskCompletion[],
  from: string,
  to: string,
  downtimeSchedules?: DowntimeMonthSchedule[],
  pendingFromDate?: string
): HistoryItem[] {
  const items: HistoryItem[] = [];
  const pendingAllowed = (date: string): boolean =>
    pendingFromDate === undefined || date >= pendingFromDate;
  const emittedCompletionIds = new Set<string>();

  const completionsInRange = maintenanceCompletions.filter(
    (c) =>
      c.taskType === "MAINTENANCE" &&
      c.scheduledDate >= from &&
      c.scheduledDate <= to
  );

  const slots = getMaintenanceSlotsInRange(from, to);
  const enabledTasks = maintenanceTasks.filter((t) => t.enabled);

  for (const slot of slots) {
    const tasksForWindow = enabledTasks.filter((t) => t.window === slot.window);
    for (const task of tasksForWindow) {
      const matching = completionsInRange.filter(
        (c) =>
          c.taskId === task.id &&
          c.scheduledDate === slot.scheduledDate &&
          (c.window === undefined || c.window === slot.window)
      );

      if (matching.length > 0) {
        for (const completion of matching) {
          emittedCompletionIds.add(completion.id);
          items.push({
            ...completionToHistoryItem(completion),
            window: completion.window ?? slot.window,
          });
        }
      } else if (pendingAllowed(slot.scheduledDate)) {
        items.push({
          id: `pending:${task.id}:${slot.scheduledDate}:${slot.window}`,
          occurrenceId: `${task.id}:${slot.scheduledDate}:${slot.window}`,
          taskId: task.id,
          taskType: "MAINTENANCE",
          taskTitle: task.title,
          scheduledDate: slot.scheduledDate,
          window: slot.window,
          completedBy: null,
          completedAt: null,
          status: "Pending",
        });
      }
    }
  }

  if (Array.isArray(downtimeSchedules)) {
    for (const schedule of downtimeSchedules) {
      for (const task of schedule.tasks) {
        if (!task.enabled) continue;
        if (task.scheduledDate < from || task.scheduledDate > to) continue;

        const matching = completionsInRange.filter(
          (c) =>
            c.taskId === task.id &&
            c.scheduledDate === task.scheduledDate
        );

        if (matching.length > 0) {
          for (const completion of matching) {
            if (!emittedCompletionIds.has(completion.id)) {
              emittedCompletionIds.add(completion.id);
              items.push({
                ...completionToHistoryItem(completion),
                window: completion.window ?? task.window,
              });
            }
          }
        } else if (pendingAllowed(task.scheduledDate)) {
          items.push({
            id: `pending:downtime:${task.id}`,
            occurrenceId: task.id,
            taskId: task.id,
            taskType: "MAINTENANCE",
            taskTitle: formatDowntimeTaskTitle(task),
            scheduledDate: task.scheduledDate,
            window: task.window,
            completedBy: null,
            completedAt: null,
            status: "Pending",
          });
        }
      }
    }
  }

  // Preserve historical completions for tasks that were deleted, disabled, or renamed
  for (const completion of completionsInRange) {
    if (!emittedCompletionIds.has(completion.id)) {
      items.push(completionToHistoryItem(completion));
    }
  }

  return items;
}

function getSortableDayTime(item: HistoryItem): string {
  if (item.scheduledTime) {
    return `${item.scheduledDate}T${item.scheduledTime}`;
  }
  if (item.completedAt) {
    const dt = new Date(item.completedAt);
    if (!Number.isNaN(dt.getTime())) {
      return `${getBucharestDate(dt)}T${getBucharestTime(dt)}`;
    }
  }
  return "";
}

function compareHistoryItems(
  a: HistoryItem,
  b: HistoryItem,
  sortOrder: "desc" | "asc"
): number {
  const dir = sortOrder === "asc" ? 1 : -1;

  if (a.scheduledDate !== b.scheduledDate) {
    return a.scheduledDate.localeCompare(b.scheduledDate) * dir;
  }

  const aDayTime = getSortableDayTime(a);
  const bDayTime = getSortableDayTime(b);
  if (aDayTime !== bDayTime) {
    return aDayTime.localeCompare(bDayTime) * dir;
  }

  const aCompleted = a.completedAt ?? "";
  const bCompleted = b.completedAt ?? "";
  if (aCompleted !== bCompleted) {
    return aCompleted.localeCompare(bCompleted) * dir;
  }

  const titleCmp = a.taskTitle.localeCompare(b.taskTitle);
  if (titleCmp !== 0) return titleCmp;

  return (a.completedBy ?? "").localeCompare(b.completedBy ?? "");
}

/**
 * Filters and sorts HistoryItem[] according to inclusive date range, employee, task search, category, and sortOrder.
 */
export function filterHistoryItems(
  items: HistoryItem[],
  filters: HistoryFilterOptions
): HistoryItem[] {
  const category = filters.category ?? "ALL";
  const employeeQuery = filters.employee?.trim().toLowerCase() ?? "";
  const taskQuery = filters.task?.trim().toLowerCase() ?? "";
  const sortOrder = filters.sortOrder ?? "desc";

  const filtered = items.filter((item) => {
    if (item.scheduledDate < filters.from || item.scheduledDate > filters.to) {
      return false;
    }

    if (category !== "ALL" && item.taskType !== category) {
      return false;
    }

    if (employeeQuery) {
      if (!item.completedBy) return false;
      if (!item.completedBy.toLowerCase().includes(employeeQuery)) {
        return false;
      }
    }

    if (taskQuery) {
      if (!item.taskTitle.toLowerCase().includes(taskQuery)) {
        return false;
      }
    }

    return true;
  });

  return filtered.sort((a, b) => compareHistoryItems(a, b, sortOrder));
}

/**
 * Builds unified, filtered, and sorted history items from daily and maintenance data.
 */
export function buildUnifiedHistory(input: BuildHistoryInput): HistoryItem[] {
  const {
    dailyCompletions,
    maintenanceCompletions,
    maintenanceTasks,
    downtimeSchedules,
    scheduledLogs,
    scheduledItems,
    templateLogs,
    taskComments,
    filters,
  } = input;
  const category = filters.category ?? "ALL";
  const items: HistoryItem[] = [];

  if (category === "ALL" || category === "DAILY") {
    for (const completion of dailyCompletions) {
      if (completion.taskType === "DAILY") {
        items.push(completionToHistoryItem(completion));
      }
    }
  }

  if (category === "ALL" || category === "MAINTENANCE") {
    if (maintenanceTasks || downtimeSchedules) {
      items.push(
        ...buildMaintenanceRangeItems(
          maintenanceTasks ?? [],
          maintenanceCompletions,
          filters.from,
          filters.to,
          downtimeSchedules
        )
      );
    } else {
      for (const completion of maintenanceCompletions) {
        if (completion.taskType === "MAINTENANCE") {
          items.push(completionToHistoryItem(completion));
        }
      }
    }
  }

  if (
    (category === "ALL" || category === "SCHEDULED") &&
    Array.isArray(scheduledLogs)
  ) {
    const scheduledItemsById = new Map<string, ScheduledMaintenanceItem>();
    if (Array.isArray(scheduledItems)) {
      for (const si of scheduledItems) {
        scheduledItemsById.set(si.id, si);
      }
    }

    for (const log of scheduledLogs) {
      const matchedItem = scheduledItemsById.get(log.itemId);
      const changedDateObj = new Date(log.changedAt);
      const scheduledDate = getBucharestDate(changedDateObj);
      const scheduledTime = formatTimeInterval24h(
        matchedItem?.scheduledTime ?? getBucharestTime(changedDateObj)
      );
      const locPart = log.location ? ` (${log.location})` : "";
      const catPart =
        matchedItem?.category &&
        !log.itemName.toLowerCase().includes(matchedItem.category.toLowerCase())
          ? ` · ${matchedItem.category}`
          : "";
      const notesPart = log.notes ? ` · ${log.notes}` : "";
      items.push({
        id: log.id,
        occurrenceId: log.itemId,
        taskId: log.itemId,
        taskType: "SCHEDULED",
        taskTitle: `${log.itemName}${locPart}${catPart}${notesPart}`,
        scheduledDate,
        scheduledTime,
        completedBy: log.changedBy,
        completedAt: log.changedAt,
        status: "Completed",
      });
    }
  }

  if (
    (category === "ALL" || category === "TEMPLATE") &&
    Array.isArray(templateLogs)
  ) {
    for (const entry of templateLogs) {
      const snPart =
        entry.oldSerialNumber || entry.newSerialNumber
          ? ` · Old SN: ${entry.oldSerialNumber ?? "—"} → New SN: ${entry.newSerialNumber ?? "—"}`
          : "";
      const commentPart = entry.comment ? ` · ${entry.comment}` : "";
      items.push({
        id: entry.id,
        occurrenceId: entry.id,
        taskId: entry.templateId,
        taskType: "TEMPLATE",
        taskTitle: `${entry.category} · ${entry.optionName} (Studio ${entry.studio})${snPart}${commentPart}`,
        scheduledDate: entry.loggedDate,
        scheduledTime: getBucharestTime(new Date(entry.loggedAt)),
        completedBy: entry.completedBy.join(", "),
        completedAt: entry.loggedAt,
        status: "Completed",
        ...(entry.photos && entry.photos.length > 0
          ? { photos: entry.photos }
          : {}),
      });
    }
  }

  if (
    (category === "ALL" || category === "DAILY" || category === "SCHEDULED") &&
    Array.isArray(taskComments)
  ) {
    for (const c of taskComments) {
      const trimmedMessage = c.message?.trim() ?? "";
      const hasPhoto = Boolean(c.photoDataUrl?.trim());
      if (!trimmedMessage && !hasPhoto) {
        continue;
      }
      const isScheduledComment = c.occurrenceId.startsWith("scheduled:");
      const commentTaskType = isScheduledComment ? "SCHEDULED" : "DAILY";
      if (category !== "ALL" && category !== commentTaskType) {
        continue;
      }
      const occTimeMatch = /^daily:[^:]+:\d{4}-\d{2}-\d{2}:(\d{2}:\d{2})$/.exec(
        c.occurrenceId
      );
      const scheduledTime = occTimeMatch
        ? occTimeMatch[1]
        : getBucharestTime(new Date(c.createdAt));
      const msgPart = trimmedMessage ? `Comment: ${trimmedMessage}` : "Comment (photo)";
      items.push({
        id: `comment:${c.id}`,
        occurrenceId: c.occurrenceId,
        taskId: c.taskId,
        taskType: commentTaskType,
        taskTitle: `${c.taskTitle} · ${msgPart}`,
        scheduledDate: c.scheduledDate,
        scheduledTime,
        completedBy: c.author,
        completedAt: c.createdAt,
        status: "Completed",
        ...(c.photoDataUrl
          ? { photos: [{ dataUrl: c.photoDataUrl, label: "Comment Photo" }] }
          : {}),
      });
    }
  }

  return filterHistoryItems(items, filters);
}

function styleHeaderRow(worksheet: ExcelJS.Worksheet, columnCount: number): void {
  const headerRow = worksheet.getRow(1);
  headerRow.font = { bold: true, size: 11, color: { argb: "FFFFFFFF" } };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1E293B" },
  };
  headerRow.alignment = { vertical: "middle", horizontal: "left" };
  headerRow.height = 24;

  worksheet.views = [{ state: "frozen", ySplit: 1 }];
  worksheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: columnCount },
  };
}

function applyAutoColumnWidths(
  worksheet: ExcelJS.Worksheet,
  minWidth = 14,
  maxWidth = 48
): void {
  worksheet.columns.forEach((column) => {
    let maxLength = minWidth;
    if (column.eachCell) {
      column.eachCell({ includeEmpty: true }, (cell) => {
        const val = cell.value;
        const text = val === null || val === undefined ? "" : String(val);
        if (text.length + 3 > maxLength) {
          maxLength = text.length + 3;
        }
      });
    }
    column.width = Math.min(maxLength, maxWidth);
  });
}

function resolveItemShiftAndTime(
  item: HistoryItem,
  dailyTasksById: Map<string, DailyTask>,
  scheduledItemsById: Map<string, ScheduledMaintenanceItem>
): { targetShift: TargetShift; timeForLookup: string } {
  const rawTime = formatTimeInterval24h(item.scheduledTime ?? "");
  const hasValidTime = /^\d{2}:\d{2}$/.test(rawTime);

  if (item.taskType === "DAILY") {
    const task = dailyTasksById.get(item.taskId);
    if (task) {
      return {
        targetShift: task.targetShift,
        timeForLookup: hasValidTime ? rawTime : (task.times[0] ?? "08:00"),
      };
    }
  } else if (item.taskType === "SCHEDULED") {
    const si = scheduledItemsById.get(item.taskId);
    if (si?.targetShift) {
      return {
        targetShift: si.targetShift,
        timeForLookup: hasValidTime ? rawTime : (si.scheduledTime ?? "08:00"),
      };
    }
  }

  const timeForLookup = hasValidTime ? rawTime : "08:00";
  const inferred = getCurrentShiftWindow(timeForLookup).primaryShift;
  return { targetShift: inferred, timeForLookup };
}
function formatHistoryCategoryLabel(item: HistoryItem): string {
  if (item.id.startsWith("comment:")) return "Comment";
  switch (item.taskType) {
    case "DAILY":
      return "Daily Task";
    case "SCHEDULED":
      return "Scheduled Maintenance";
    case "TEMPLATE":
      return "Template";
    case "MAINTENANCE":
      return "Downtime";
  }
}

/**
 * Generates an Excel (.xlsx) workbook buffer for Daily Operations in [from, to],
 * including a combined "All Activity" sheet (Daily Tasks, Task Comments,
 * Scheduled Maintenance, and Templates) plus per-category sheets.
 * All dates use Romanian DD.MM.YYYY format and 24-hour HH:MM times.
 */
export async function generateDailyExportBuffer(
  dailyCompletions: TaskCompletion[],
  from: string,
  to: string,
  extra: DailyExportExtraData = {}
): Promise<Uint8Array> {
  const {
    dailyTasks = [],
    overdueFromDate = APP_USAGE_START_DATE,
    scheduledLogs = [],
    scheduledItems = [],
    templateLogs = [],
    taskComments = [],
    rostersByMonth = {},
  } = extra;

  const overdueItems = buildOverdueDailyItems({
    tasks: dailyTasks,
    dailyCompletions,
    scheduledItems,
    scheduledLogs,
    from,
    to,
    startDate: overdueFromDate,
  });

  const baseAllItems = buildUnifiedHistory({
    dailyCompletions,
    maintenanceCompletions: [],
    scheduledLogs,
    scheduledItems,
    templateLogs,
    taskComments,
    filters: {
      from,
      to,
      category: "ALL",
      sortOrder: "asc",
    },
  });

  const allItems = filterHistoryItems([...baseAllItems, ...overdueItems], {
    from,
    to,
    category: "ALL",
    sortOrder: "asc",
  });

  const dailyOnlyItems = filterHistoryItems(
    [
      ...buildUnifiedHistory({
        dailyCompletions,
        maintenanceCompletions: [],
        taskComments,
        filters: {
          from,
          to,
          category: "DAILY",
          sortOrder: "asc",
        },
      }),
      ...overdueItems.filter((i) => i.taskType === "DAILY"),
    ],
    { from, to, category: "DAILY", sortOrder: "asc" }
  );

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "EGMT-Activity";
  workbook.created = new Date();

  // 1. Primary Combined "All Activity" Worksheet
  const allSheet = workbook.addWorksheet("All Activity");
  allSheet.columns = [
    { header: "Category", key: "category", width: 22 },
    { header: "Task Title", key: "taskTitle", width: 42 },
    { header: "Scheduled Date", key: "scheduledDate", width: 16 },
    { header: "Scheduled Time", key: "scheduledTime", width: 16 },
    { header: "Completed By", key: "completedBy", width: 24 },
    {
      header: "Completed At (Europe/Bucharest)",
      key: "completedAt",
      width: 28,
    },
    { header: "Status", key: "status", width: 14 },
  ];

  for (const item of allItems) {
    allSheet.addRow({
      category: formatHistoryCategoryLabel(item),
      taskTitle: item.taskTitle,
      scheduledDate: formatDisplayDate(item.scheduledDate),
      scheduledTime: formatTimeInterval24h(item.scheduledTime ?? ""),
      completedBy: item.completedBy ?? "",
      completedAt: item.completedAt
        ? formatBucharestDateTime(item.completedAt)
        : "",
      status: item.status,
    });
  }
  styleHeaderRow(allSheet, 7);
  applyAutoColumnWidths(allSheet, 14, 60);

  // 2. "Daily Tasks" Worksheet (Daily completions & comments)
  const dailySheet = workbook.addWorksheet("Daily Tasks");
  dailySheet.columns = [
    { header: "Task Title", key: "taskTitle", width: 36 },
    { header: "Scheduled Date", key: "scheduledDate", width: 16 },
    { header: "Scheduled Time", key: "scheduledTime", width: 16 },
    { header: "Completed By", key: "completedBy", width: 24 },
    {
      header: "Completed At (Europe/Bucharest)",
      key: "completedAt",
      width: 28,
    },
    { header: "Status", key: "status", width: 14 },
  ];

  for (const item of dailyOnlyItems) {
    dailySheet.addRow({
      taskTitle: item.taskTitle,
      scheduledDate: formatDisplayDate(item.scheduledDate),
      scheduledTime: formatTimeInterval24h(item.scheduledTime ?? ""),
      completedBy: item.completedBy ?? "",
      completedAt: item.completedAt
        ? formatBucharestDateTime(item.completedAt)
        : "",
      status: item.status,
    });
  }
  styleHeaderRow(dailySheet, 6);
  applyAutoColumnWidths(dailySheet, 14, 56);

  // 3. "Scheduled Maintenance" Worksheet
  const scheduledItemsById = new Map<string, ScheduledMaintenanceItem>();
  for (const si of scheduledItems) {
    scheduledItemsById.set(si.id, si);
  }
  const scheduledLogsInRange = scheduledLogs
    .map((log) => ({
      log,
      bucharestDate: getBucharestDate(new Date(log.changedAt)),
      bucharestTime: getBucharestTime(new Date(log.changedAt)),
    }))
    .filter(
      (entry) => entry.bucharestDate >= from && entry.bucharestDate <= to
    )
    .sort((a, b) => {
      if (a.bucharestDate !== b.bucharestDate) {
        return a.bucharestDate.localeCompare(b.bucharestDate);
      }
      const timeCmp = a.log.changedAt.localeCompare(b.log.changedAt);
      if (timeCmp !== 0) return timeCmp;
      return a.log.itemName.localeCompare(b.log.itemName);
    });

  const scheduledSheet = workbook.addWorksheet("Scheduled Maintenance");
  scheduledSheet.columns = [
    { header: "Item", key: "itemName", width: 20 },
    { header: "Category", key: "category", width: 24 },
    { header: "Location", key: "location", width: 18 },
    { header: "Date", key: "scheduledDate", width: 16 },
    { header: "Time (24h)", key: "scheduledTime", width: 14 },
    { header: "Completed By", key: "completedBy", width: 24 },
    {
      header: "Completed At (Europe/Bucharest)",
      key: "completedAt",
      width: 28,
    },
    { header: "Notes", key: "notes", width: 32 },
  ];

  for (const { log, bucharestDate, bucharestTime } of scheduledLogsInRange) {
    const matchedItem = scheduledItemsById.get(log.itemId);
    scheduledSheet.addRow({
      itemName: log.itemName,
      category: matchedItem?.category ?? "Scheduled Maintenance",
      location: log.location,
      scheduledDate: formatDisplayDate(bucharestDate),
      scheduledTime: formatTimeInterval24h(
        matchedItem?.scheduledTime ?? bucharestTime
      ),
      completedBy: log.changedBy,
      completedAt: formatBucharestDateTime(log.changedAt),
      notes: log.notes ?? "",
    });
  }
  styleHeaderRow(scheduledSheet, 8);
  applyAutoColumnWidths(scheduledSheet, 14, 56);

  // 4. "Templates" Worksheet
  const templateLogsInRange = templateLogs
    .filter((entry) => entry.loggedDate >= from && entry.loggedDate <= to)
    .sort((a, b) => {
      if (a.loggedDate !== b.loggedDate) {
        return a.loggedDate.localeCompare(b.loggedDate);
      }
      const timeCmp = a.loggedAt.localeCompare(b.loggedAt);
      if (timeCmp !== 0) return timeCmp;
      return a.optionName.localeCompare(b.optionName);
    });

  const templatesSheet = workbook.addWorksheet("Templates");
  templatesSheet.columns = [
    { header: "Category", key: "category", width: 20 },
    { header: "Template", key: "optionName", width: 26 },
    { header: "Studio", key: "studio", width: 14 },
    { header: "Date", key: "loggedDate", width: 16 },
    { header: "Time (24h)", key: "loggedTime", width: 14 },
    { header: "Completed By", key: "completedBy", width: 26 },
    { header: "Old Serial Number", key: "oldSn", width: 20 },
    { header: "New Serial Number", key: "newSn", width: 20 },
    { header: "Comment", key: "comment", width: 32 },
    { header: "Photos", key: "photos", width: 24 },
  ];

  for (const entry of templateLogsInRange) {
    const photoSummary =
      entry.photos && entry.photos.length > 0
        ? `${entry.photos.length} (${entry.photos.map((p) => p.label).join(", ")})`
        : "";
    templatesSheet.addRow({
      category: entry.category,
      optionName: entry.optionName,
      studio: entry.studio,
      loggedDate: formatDisplayDate(entry.loggedDate),
      loggedTime: getBucharestTime(new Date(entry.loggedAt)),
      completedBy: entry.completedBy.join(", "),
      oldSn: entry.oldSerialNumber ?? "",
      newSn: entry.newSerialNumber ?? "",
      comment: entry.comment ?? "",
      photos: photoSummary,
    });
  }
  styleHeaderRow(templatesSheet, 10);
  applyAutoColumnWidths(templatesSheet, 14, 56);

  // 5. "Employees on Shift" Worksheet
  const dailyTasksById = new Map<string, DailyTask>();
  for (const dt of dailyTasks) {
    dailyTasksById.set(dt.id, dt);
  }

  const shiftSheet = workbook.addWorksheet("Employees on Shift");
  shiftSheet.columns = [
    { header: "Date", key: "date", width: 14 },
    { header: "Time (24h)", key: "time", width: 12 },
    { header: "Category", key: "category", width: 22 },
    { header: "Task Title", key: "taskTitle", width: 42 },
    { header: "Shift", key: "shift", width: 12 },
    { header: "Employees on Shift", key: "employeesOnShift", width: 48 },
    { header: "Status", key: "status", width: 12 },
    { header: "Completed By", key: "completedBy", width: 24 },
  ];

  for (const item of allItems) {
    const { targetShift, timeForLookup } = resolveItemShiftAndTime(
      item,
      dailyTasksById,
      scheduledItemsById
    );
    const prevDate = getPreviousCalendarDate(item.scheduledDate);
    const currentRoster = rostersByMonth[item.scheduledDate.slice(0, 7)] ?? null;
    const previousRoster = rostersByMonth[prevDate.slice(0, 7)] ?? currentRoster;
    const employees = getEligibleEmployeesForDailyTask({
      targetShift,
      scheduledDate: item.scheduledDate,
      scheduledTime: timeForLookup,
      currentRoster,
      previousRoster,
      previousDate: prevDate,
    });

    shiftSheet.addRow({
      date: formatDisplayDate(item.scheduledDate),
      time: formatTimeInterval24h(item.scheduledTime ?? ""),
      category: formatHistoryCategoryLabel(item),
      taskTitle: item.taskTitle,
      shift: targetShift === "ALL_ACTIVE" ? "All Active" : targetShift,
      employeesOnShift: employees.join(", "),
      status: item.status,
      completedBy: item.completedBy ?? "",
    });
  }
  styleHeaderRow(shiftSheet, 8);
  applyAutoColumnWidths(shiftSheet, 12, 60);

  const rawBuffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(rawBuffer);
}

/**
 * Generates an Excel (.xlsx) workbook buffer for Downtime Maintenance in [from, to],
 * including every employee completion row and pending scheduled occurrences.
 * All dates use Romanian DD.MM.YYYY format and 24-hour HH:MM times.
 */
export async function generateDowntimeExportBuffer(
  maintenanceTasks: MaintenanceTask[],
  maintenanceCompletions: TaskCompletion[],
  from: string,
  to: string,
  downtimeSchedules?: DowntimeMonthSchedule[],
  pendingFromDate?: string,
  rostersByMonth: Record<string, RosterData | null> = {}
): Promise<Uint8Array> {
  const rawItems = buildMaintenanceRangeItems(
    maintenanceTasks,
    maintenanceCompletions,
    from,
    to,
    downtimeSchedules,
    pendingFromDate
  );
  const items = filterHistoryItems(rawItems, {
    from,
    to,
    category: "MAINTENANCE",
    sortOrder: "asc",
  });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "EGMT-Activity";
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet("Downtime Maintenance");
  worksheet.columns = [
    { header: "Task Title", key: "taskTitle", width: 32 },
    { header: "Window (MORNING/NIGHT)", key: "window", width: 24 },
    { header: "Scheduled Date", key: "scheduledDate", width: 16 },
    { header: "Status (Completed/Pending)", key: "status", width: 24 },
    { header: "Completed By", key: "completedBy", width: 24 },
    {
      header: "Completed At (Europe/Bucharest)",
      key: "completedAt",
      width: 28,
    },
  ];

  for (const item of items) {
    worksheet.addRow({
      taskTitle: item.taskTitle,
      window: item.window ?? "",
      scheduledDate: formatDisplayDate(item.scheduledDate),
      status: item.status,
      completedBy: item.completedBy ?? "",
      completedAt: item.completedAt
        ? formatBucharestDateTime(item.completedAt)
        : "",
    });
  }

  styleHeaderRow(worksheet, 6);
  applyAutoColumnWidths(worksheet);

  const shiftSheet = workbook.addWorksheet("Employees on Shift");
  shiftSheet.columns = [
    { header: "Date", key: "date", width: 14 },
    { header: "Window (MORNING/NIGHT)", key: "window", width: 22 },
    { header: "Task Title", key: "taskTitle", width: 42 },
    { header: "Shift", key: "shift", width: 10 },
    { header: "Employees on Shift", key: "employeesOnShift", width: 48 },
    { header: "Status", key: "status", width: 12 },
    { header: "Completed By", key: "completedBy", width: 24 },
  ];

  for (const item of items) {
    const win: MaintenanceWindow = item.window ?? "MORNING";
    const roster = rostersByMonth[item.scheduledDate.slice(0, 7)] ?? null;
    const employees = getEligibleMaintenanceEmployees(
      roster,
      item.scheduledDate,
      win
    );
    shiftSheet.addRow({
      date: formatDisplayDate(item.scheduledDate),
      window: win,
      taskTitle: item.taskTitle,
      shift: win === "MORNING" ? "M" : "N",
      employeesOnShift: employees.join(", "),
      status: item.status,
      completedBy: item.completedBy ?? "",
    });
  }
  styleHeaderRow(shiftSheet, 7);
  applyAutoColumnWidths(shiftSheet, 12, 60);

  const rawBuffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(rawBuffer);
}
