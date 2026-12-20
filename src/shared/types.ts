export type Shift = "M" | "A" | "N" | "MID";
export type TargetShift = Shift | "ALL_ACTIVE";
export type RosterShift = Shift | "OFF";

export type TaskSchedule =
  | { type: "once"; date: string } // YYYY-MM-DD
  | { type: "daily" }
  | { type: "weekly"; daysOfWeek: number[] } // 0 = Sun .. 6 = Sat
  | { type: "interval"; everyDays: number; startDate: string }; // every N days from YYYY-MM-DD

export interface DailyTask {
  id: string;
  title: string;
  description?: string;
  category?: string;
  targetShift: TargetShift;
  schedule: TaskSchedule;
  times: string[]; // HH:MM (24h)
  dueUntil?: string; // HH:MM (24h) — when set, task is due from shift start until this deadline
  enabled: boolean;
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
}

export type MaintenanceWindow = "MORNING" | "NIGHT";

export interface MaintenanceTask {
  id: string;
  title: string;
  description?: string;
  window: MaintenanceWindow;
  enabled: boolean;
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
}

export type TaskType = "DAILY" | "MAINTENANCE" | "SCHEDULED" | "TEMPLATE";

export interface TaskCompletion {
  id: string;
  occurrenceId: string;
  taskId: string;
  taskType: TaskType;
  taskTitle: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime?: string; // HH:MM for DAILY
  window?: MaintenanceWindow; // MORNING | NIGHT for MAINTENANCE
  completedBy: string; // employee name
  completedAt: string; // ISO timestamp
}

export type DailyOccurrenceStatus =
  | "overdue"
  | "dueNow"
  | "upcoming"
  | "completed";

export interface DailyOccurrence {
  occurrenceId: string;
  taskId: string;
  taskTitle: string;
  taskDescription?: string;
  category?: string;
  targetShift: TargetShift;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:MM
  dueUntil?: string; // HH:MM
  eligibleEmployees: string[];
  status: DailyOccurrenceStatus;
  completion: TaskCompletion | null;
  source?: "DAILY" | "SCHEDULED";
  scheduledItemId?: string;
}

export interface MaintenanceOccurrence {
  occurrenceId: string;
  taskId: string;
  taskTitle: string;
  taskDescription?: string;
  window: MaintenanceWindow;
  scheduledDate: string; // YYYY-MM-DD
  eligibleEmployees: string[];
  completions: TaskCompletion[];
  completionCount: number;
  status: "completed" | "pending";
}

export interface RosterDateColumn {
  index: number;
  date: string;
  isoDate: string; // YYYY-MM-DD
}

export interface RosterData {
  fileName: string;
  month: number; // 0-based JS month (0 = Jan, 10 = Nov)
  year: number;
  employees: string[];
  dateColumns: RosterDateColumn[];
  rows: Record<string, Record<string, RosterShift>>;
}

export type HistoryCategory = "ALL" | "DAILY" | "MAINTENANCE" | "SCHEDULED" | "TEMPLATE";

export interface TemplateLogPhoto {
  label: string;
  dataUrl: string;
}

export interface TemplateLogEntry {
  id: string;
  templateId: string;
  category: string;
  optionName: string;
  studio: string;
  completedBy: string[];
  oldSerialNumber?: string;
  newSerialNumber?: string;
  comment?: string;
  photos?: TemplateLogPhoto[];
  loggedDate: string; // YYYY-MM-DD (Bucharest)
  loggedAt: string; // ISO timestamp
}

export interface CreateTemplateLogRequest {
  templateId: string;
  category: string;
  optionName: string;
  studio: string;
  completedBy: string[];
  oldSerialNumber?: string;
  newSerialNumber?: string;
  comment?: string;
  photos?: TemplateLogPhoto[];
}

export interface TemplateLogResponse {
  log: TemplateLogEntry;
}

export interface HistoryItem {
  id: string;
  occurrenceId: string;
  taskId: string;
  taskType: TaskType;
  taskTitle: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime?: string; // HH:MM
  window?: MaintenanceWindow;
  completedBy: string | null;
  completedAt: string | null; // ISO timestamp
  status: "Completed" | "Pending" | "Overdue";
  photos?: TemplateLogPhoto[];
}

// --- API Request / Response DTOs ---

export interface ApiErrorResponse {
  error: string;
  details?: string[];
}

export interface TasksListResponse {
  tasks: DailyTask[];
}

export interface CreateDailyTaskRequest {
  title: string;
  description?: string;
  category?: string;
  targetShift: TargetShift;
  schedule: TaskSchedule;
  times: string[];
  dueUntil?: string;
  enabled?: boolean;
}

export type UpdateDailyTaskRequest = Partial<
  Omit<CreateDailyTaskRequest, "dueUntil" | "category">
> & {
  dueUntil?: string | null;
  category?: string | null;
};

export interface DailyTaskResponse {
  task: DailyTask;
}

export interface MaintenanceListResponse {
  tasks: MaintenanceTask[];
}

export interface CreateMaintenanceTaskRequest {
  title: string;
  description?: string;
  window: MaintenanceWindow;
  enabled?: boolean;
}

export type UpdateMaintenanceTaskRequest = Partial<CreateMaintenanceTaskRequest>;

export interface MaintenanceTaskResponse {
  task: MaintenanceTask;
}

export interface CompletionsListResponse {
  completions: TaskCompletion[];
}

export interface CreateCompletionRequest {
  occurrenceId: string;
  taskId: string;
  taskType: TaskType;
  taskTitle: string;
  scheduledDate: string;
  scheduledTime?: string;
  window?: MaintenanceWindow;
  completedBy: string;
  completedAt?: string;
  adminPin?: string;
}

export interface CreateCompletionResponse {
  completion: TaskCompletion;
}

export interface RosterUploadResponse {
  monthKey: string;
  roster: RosterData;
  summary: {
    monthKey: string;
    employeeCount: number;
    dateCount: number;
  };
}

export interface RosterGetResponse {
  monthKey: string;
  roster: RosterData;
}

export interface HistoryListResponse {
  items: HistoryItem[];
}

export interface DeleteResponse {
  deleted: true;
  id: string;
}

export interface TaskComment {
  id: string;
  occurrenceId: string;
  taskId: string;
  taskTitle: string;
  scheduledDate: string; // YYYY-MM-DD
  author: string;
  message: string;
  photoDataUrl?: string;
  createdAt: string; // ISO timestamp
}

export interface CreateCommentRequest {
  occurrenceId: string;
  taskId: string;
  taskTitle: string;
  scheduledDate: string; // YYYY-MM-DD
  author: string;
  message: string;
  photoDataUrl?: string;
}

export interface CommentsListResponse {
  comments: TaskComment[];
}

export interface CreateCommentResponse {
  comment: TaskComment;
}

export type ScheduledMaintenanceStatus =
  | "green"
  | "amber"
  | "red"
  | "grey"
  | "not_in_use";

export interface ScheduledMaintenanceItem {
  id: string;
  name: string;
  category: string;
  location: string;
  cycleDays: number;
  warningDays: number;
  inUse: boolean;
  targetShift?: TargetShift;
  scheduledTime?: string; // HH:MM
  nextDueDateOverride?: string | null; // YYYY-MM-DD manual admin override, cleared on next log
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledMaintenanceLog {
  id: string;
  itemId: string;
  itemName: string;
  location: string;
  changedAt: string; // ISO timestamp
  changedBy: string;
  notes?: string;
  createdAt: string; // ISO timestamp
}

export interface ScheduledMaintenanceWithStatus {
  item: ScheduledMaintenanceItem;
  status: ScheduledMaintenanceStatus;
  lastLog: ScheduledMaintenanceLog | null;
  nextDueAt: string | null;
  daysRemaining: number | null;
  daysElapsed: number | null;
  progressPercent: number;
}

export interface ScheduledMaintenanceListResponse {
  items: ScheduledMaintenanceItem[];
  logs: ScheduledMaintenanceLog[];
}

export interface CreateScheduledItemRequest {
  name: string;
  category: string;
  location: string;
  cycleDays: number;
  warningDays: number;
  inUse?: boolean;
  targetShift?: TargetShift;
  scheduledTime?: string;
  nextDueDateOverride?: string | null;
}

export interface CreateScheduledLogRequest {
  itemId: string;
  changedBy: string;
  changedAt?: string;
  notes?: string;
}

export interface DowntimePhase {
  phaseNumber: number;
  title: string;
  scheduledDate: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD (for overnight night shifts)
  shiftLabel: string; // e.g. "DAY SHIFT" | "NIGHT SHIFT"
  window: MaintenanceWindow; // "MORNING" | "NIGHT"
  defaultTeam: string[];
  notices: string[];
}

export interface DowntimeTask {
  id: string;
  monthKey: string; // YYYY-MM
  phaseNumber: number;
  scheduledDate: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  window: MaintenanceWindow;
  studio: string;
  accessInterval: string;
  idealTimeMin?: number;
  tablesCount?: number;
  location: string;
  description: string;
  isPass: boolean;
  sectionNote?: string;
  assignedPeople: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DowntimeMonthSchedule {
  monthKey: string; // YYYY-MM
  fileNames: string[];
  uploadedAt: string; // ISO timestamp
  includePassRows: boolean;
  phases: DowntimePhase[];
  tasks: DowntimeTask[];
}

export interface DowntimeScheduleResponse {
  schedule: DowntimeMonthSchedule | null;
}

export interface SaveDowntimeScheduleRequest {
  schedule: DowntimeMonthSchedule;
}

export interface UpdateDowntimeTaskRequest {
  monthKey: string;
  taskId: string;
  assignedPeople?: string[];
  enabled?: boolean;
  description?: string;
}

export interface UpdateDowntimePhaseTeamRequest {
  monthKey: string;
  phaseNumber: number;
  defaultTeam: string[];
  applyToAllTasks?: boolean;
}
