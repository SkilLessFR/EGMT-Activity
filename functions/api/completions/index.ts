import type { PagesFunction } from "@cloudflare/workers-types";
import {
  DEFAULT_ROULETTE_ITEMS,
  getScheduledItemIdsForDowntimeTask,
} from "../../../src/domain/scheduledMaintenance";
import { getBucharestDate } from "../../../src/shared/timezone";
import type {
  CompletionsListResponse,
  CreateCompletionRequest,
  CreateCompletionResponse,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
  TaskCompletion,
  TaskType,
} from "../../../src/shared/types";
import {
  errorResponse,
  isNonEmptyString,
  isValidIsoDate,
  isValidMaintenanceWindow,
  isValidMonthKey,
  isValidTimeHHMM,
  jsonResponse,
  parseJsonBody,
} from "../_lib/http";
import {
  bumpSyncVersion,
  completionsMonthKey,
  dailyCompletionKey,
  type Env,
  getMonthCompletions,
  getMonthCompletionsMap,
  KV_KEYS,
  maintenanceCompletionKey,
} from "../_lib/kv";

async function syncDowntimeScheduledLogs(params: {
  kv: KVNamespace;
  taskTitle: string;
  changedBy: string;
  changedAt: string;
}): Promise<void> {
  const { kv, taskTitle, changedBy, changedAt } = params;
  const targetItemIds = getScheduledItemIdsForDowntimeTask(taskTitle);
  if (targetItemIds.length === 0) return;

  const [itemsRaw, logsRaw] = await Promise.all([
    kv.get<ScheduledMaintenanceItem[]>(KV_KEYS.scheduledItems, "json"),
    kv.get<ScheduledMaintenanceLog[]>(KV_KEYS.scheduledLogs, "json"),
  ]);

  const items = itemsRaw ?? DEFAULT_ROULETTE_ITEMS;
  const existingLogs = logsRaw ?? [];
  const dtDate = getBucharestDate(new Date(changedAt));
  const note = `DT: ${taskTitle}`;
  const now = new Date().toISOString();

  const newLogs: ScheduledMaintenanceLog[] = [];
  for (const targetId of targetItemIds) {
    const item = items.find((i) => i.id === targetId);
    if (!item) continue;

    // Avoid duplicating the same DT reset when multiple techs complete one occurrence
    const alreadyLogged = existingLogs.some(
      (l) =>
        l.itemId === item.id &&
        l.notes === note &&
        getBucharestDate(new Date(l.changedAt)) === dtDate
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

  if (newLogs.length === 0) return;

  const nextLogs = [...newLogs, ...existingLogs].sort((a, b) =>
    b.changedAt.localeCompare(a.changedAt)
  );
  await kv.put(KV_KEYS.scheduledLogs, JSON.stringify(nextLogs));
}

function isValidTaskType(val: unknown): val is TaskType {
  return val === "DAILY" || val === "MAINTENANCE";
}

function validateCreateCompletion(body: Record<string, unknown>): {
  errors: string[];
  data?: CreateCompletionRequest;
} {
  const errors: string[] = [];

  if (!isNonEmptyString(body.occurrenceId)) {
    errors.push("occurrenceId is required and must be a non-empty string");
  }
  if (!isNonEmptyString(body.taskId)) {
    errors.push("taskId is required and must be a non-empty string");
  }
  if (!isValidTaskType(body.taskType)) {
    errors.push("taskType must be 'DAILY' or 'MAINTENANCE'");
  }
  if (!isNonEmptyString(body.taskTitle)) {
    errors.push("taskTitle is required and must be a non-empty string");
  }
  if (!isValidIsoDate(body.scheduledDate)) {
    errors.push("scheduledDate must be a valid YYYY-MM-DD date");
  }
  if (!isNonEmptyString(body.completedBy)) {
    errors.push("completedBy is required and must be a non-empty string");
  }

  if (body.taskType === "DAILY") {
    if (!isValidTimeHHMM(body.scheduledTime)) {
      errors.push("scheduledTime is required for DAILY completions (HH:MM)");
    }
  } else if (body.taskType === "MAINTENANCE") {
    if (!isValidMaintenanceWindow(body.window)) {
      errors.push(
        "window is required for MAINTENANCE completions ('MORNING' or 'NIGHT')"
      );
    }
  }

  if (errors.length > 0) {
    return { errors };
  }

  return {
    errors: [],
    data: {
      occurrenceId: (body.occurrenceId as string).trim(),
      taskId: (body.taskId as string).trim(),
      taskType: body.taskType as TaskType,
      taskTitle: (body.taskTitle as string).trim(),
      scheduledDate: body.scheduledDate as string,
      ...(body.taskType === "DAILY"
        ? { scheduledTime: body.scheduledTime as string }
        : { window: body.window as CreateCompletionRequest["window"] }),
      completedBy: (body.completedBy as string).trim(),
    },
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const dateParam = url.searchParams.get("date");
  const monthParam = url.searchParams.get("month");
  const taskTypeParam = url.searchParams.get("taskType");

  let monthKey: string;
  if (dateParam !== null) {
    if (!isValidIsoDate(dateParam)) {
      return errorResponse("Invalid date parameter; expected YYYY-MM-DD", 400);
    }
    monthKey = dateParam.slice(0, 7);
  } else if (monthParam !== null) {
    if (!isValidMonthKey(monthParam)) {
      return errorResponse("Invalid month parameter; expected YYYY-MM", 400);
    }
    monthKey = monthParam;
  } else {
    monthKey = getBucharestDate().slice(0, 7);
  }

  if (taskTypeParam !== null && !isValidTaskType(taskTypeParam)) {
    return errorResponse(
      "Invalid taskType parameter; expected DAILY or MAINTENANCE",
      400
    );
  }

  const kv = context.env.EGMT_ACTIVIT;
  let completions = await getMonthCompletions(
    kv,
    monthKey,
    taskTypeParam === "DAILY" || taskTypeParam === "MAINTENANCE"
      ? taskTypeParam
      : undefined
  );
  if (dateParam !== null) {
    completions = completions.filter((c) => c.scheduledDate === dateParam);
  }

  completions.sort((a, b) => b.completedAt.localeCompare(a.completedAt));

  const response: CompletionsListResponse = { completions };
  return jsonResponse(response, 200);
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const parsed = await parseJsonBody<Record<string, unknown>>(context.request);
  if (!parsed.ok) {
    return parsed.response;
  }

  const validation = validateCreateCompletion(parsed.data);
  if (validation.errors.length > 0 || !validation.data) {
    return errorResponse("Validation failed", 400, validation.errors);
  }

  const req = validation.data;
  const isAdmin = parsed.data.adminPin === ADMIN_PIN;
  const customCompletedAt =
    isAdmin &&
    typeof parsed.data.completedAt === "string" &&
    !Number.isNaN(Date.parse(parsed.data.completedAt))
      ? new Date(parsed.data.completedAt).toISOString()
      : null;
  const monthKey = req.scheduledDate.slice(0, 7);
  const kv = context.env.EGMT_ACTIVIT;

  const kvKey =
    req.taskType === "DAILY"
      ? dailyCompletionKey(monthKey, req.occurrenceId)
      : maintenanceCompletionKey(monthKey, req.occurrenceId, req.completedBy);

  const monthMap = await getMonthCompletionsMap(kv, monthKey);
  if (monthMap[kvKey] !== undefined && !isAdmin) {
    const message =
      req.taskType === "DAILY"
        ? "This daily task occurrence has already been completed"
        : "This employee has already completed this maintenance occurrence";
    return errorResponse(message, 409);
  }

  const completion: TaskCompletion = {
    id: crypto.randomUUID(),
    occurrenceId: req.occurrenceId,
    taskId: req.taskId,
    taskType: req.taskType,
    taskTitle: req.taskTitle,
    scheduledDate: req.scheduledDate,
    ...(req.taskType === "DAILY"
      ? { scheduledTime: req.scheduledTime }
      : { window: req.window }),
    completedBy: req.completedBy,
    completedAt: customCompletedAt ?? new Date().toISOString(),
  };

  monthMap[kvKey] = completion;
  await kv.put(completionsMonthKey(monthKey), JSON.stringify(monthMap));

  if (req.taskType === "MAINTENANCE") {
    await syncDowntimeScheduledLogs({
      kv,
      taskTitle: completion.taskTitle,
      changedBy: completion.completedBy,
      changedAt: completion.completedAt,
    });
  }

  await bumpSyncVersion(kv);

  const response: CreateCompletionResponse = { completion };
  return jsonResponse(response, 201);
};

const ADMIN_PIN = "12235";
const CORRECTION_WINDOW_MS = 30 * 60 * 1000;

export const onRequestPut: PagesFunction<Env> = async (context) => {
  const parsed = await parseJsonBody<{
    monthKey?: string;
    id?: string;
    completedBy?: string;
    completedAt?: string;
    adminPin?: string;
  }>(context.request);
  if (!parsed.ok) {
    return parsed.response;
  }

  const { monthKey, id, completedBy, completedAt, adminPin } = parsed.data;
  const isAdmin = adminPin === ADMIN_PIN;
  if (!isValidMonthKey(monthKey)) {
    return errorResponse("Invalid monthKey; expected YYYY-MM", 400);
  }
  if (!isNonEmptyString(id)) {
    return errorResponse("id is required", 400);
  }
  if (!isNonEmptyString(completedBy)) {
    return errorResponse("completedBy is required", 400);
  }

  const kv = context.env.EGMT_ACTIVIT;
  const monthMap = await getMonthCompletionsMap(kv, monthKey);
  const targetId = id.trim();
  const entry = Object.entries(monthMap).find(([, c]) => c.id === targetId);
  if (!entry) {
    return errorResponse("Completion not found", 404);
  }

  const [existingKey, existing] = entry;
  if (!isAdmin) {
    const elapsedMs = Date.now() - Date.parse(existing.completedAt);
    if (Number.isNaN(elapsedMs) || elapsedMs > CORRECTION_WINDOW_MS) {
      return errorResponse(
        "Correction window (30 minutes) has expired",
        403
      );
    }
  }

  const nextCompletedAt =
    isAdmin &&
    typeof completedAt === "string" &&
    !Number.isNaN(Date.parse(completedAt))
      ? new Date(completedAt).toISOString()
      : existing.completedAt;

  const nextEmployee = completedBy.trim();
  const updated: TaskCompletion = {
    ...existing,
    completedBy: nextEmployee,
    completedAt: nextCompletedAt,
  };

  if (existing.taskType === "MAINTENANCE") {
    const newKey = maintenanceCompletionKey(
      monthKey,
      existing.occurrenceId,
      nextEmployee
    );
    delete monthMap[existingKey];
    monthMap[newKey] = updated;
  } else {
    monthMap[existingKey] = updated;
  }

  await Promise.all([
    kv.put(completionsMonthKey(monthKey), JSON.stringify(monthMap)),
    bumpSyncVersion(kv),
  ]);

  const response: CreateCompletionResponse = { completion: updated };
  return jsonResponse(response, 200);
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const month = url.searchParams.get("month");
  const id = url.searchParams.get("id");

  if (!isValidMonthKey(month)) {
    return errorResponse("Invalid month parameter; expected YYYY-MM", 400);
  }
  if (!isNonEmptyString(id)) {
    return errorResponse("id query parameter is required", 400);
  }

  const kv = context.env.EGMT_ACTIVIT;
  const monthMap = await getMonthCompletionsMap(kv, month);
  const targetId = id.trim();
  const entry = Object.entries(monthMap).find(([, c]) => c.id === targetId);
  if (!entry) {
    return errorResponse("Completion not found", 404);
  }

  delete monthMap[entry[0]];
  await Promise.all([
    kv.put(completionsMonthKey(month), JSON.stringify(monthMap)),
    bumpSyncVersion(kv),
  ]);

  return jsonResponse({ deleted: true, id: targetId }, 200);
};
