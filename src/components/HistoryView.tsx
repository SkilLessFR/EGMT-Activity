import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Download,
  Edit2,
  History,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  deleteComment,
  deleteCompletion,
  deleteScheduledMaintenanceLog,
  deleteTemplateLog,
  downloadHistoryExport,
  fetchHistory,
  getErrorMessage,
  updateCompletionEmployee,
  updateScheduledMaintenanceLog,
} from "../api/client";
import { APP_USAGE_START_DATE } from "../domain/history";
import {
  bucharestDateTimeToIso,
  formatBucharestDateTime,
  formatDisplayDate,
  getBucharestDate,
  getBucharestNowParts,
} from "../shared/timezone";
import type {
  HistoryCategory,
  HistoryItem,
  RosterData,
  TemplateLogPhoto,
} from "../shared/types";
import { ADMIN_PIN } from "./AdminPinModal";
import { ConfirmDialog, Modal } from "./ui/Modal";
import {
  Button,
  EmptyState,
  SkeletonCard,
  StatusDot,
  Time24Input,
  inputClassName,
  selectClassName,
} from "./ui/Primitives";
import { useToast } from "./ui/Toast";

interface HistoryViewProps {
  roster: RosterData | null;
  isAdmin?: boolean;
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function HistoryView({ roster, isAdmin = false }: HistoryViewProps) {
  const { showToast } = useToast();
  const today = useMemo(() => getBucharestDate(), []);
  const monthStart = `${today.slice(0, 7)}-01`;

  const clampFromStart = (isoDate: string) =>
    isoDate && isoDate < APP_USAGE_START_DATE ? APP_USAGE_START_DATE : isoDate;

  const [fromDate, setFromDate] = useState(() => clampFromStart(monthStart));
  const [toDate, setToDate] = useState(() => clampFromStart(today));
  const [employeeFilter, setEmployeeFilter] = useState("");
  const [taskSearch, setTaskSearch] = useState("");
  const [category, setCategory] = useState<HistoryCategory>("ALL");

  const [items, setItems] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportingType, setExportingType] = useState<"daily" | "downtime" | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<TemplateLogPhoto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<HistoryItem | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);

  const [editTarget, setEditTarget] = useState<HistoryItem | null>(null);
  const [editBy, setEditBy] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editTime, setEditTime] = useState("00:00");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const canEditHistoryItem = (item: HistoryItem): boolean =>
    item.status === "Completed" &&
    !item.id.startsWith("comment:") &&
    item.taskType !== "TEMPLATE";

  const openEditModal = (item: HistoryItem) => {
    const parts = item.completedAt
      ? getBucharestNowParts(new Date(item.completedAt))
      : { date: item.scheduledDate, time: item.scheduledTime ?? "00:00" };
    setEditTarget(item);
    setEditBy(item.completedBy ?? "");
    setEditDate(parts.date);
    setEditTime(parts.time);
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditError(null);
    const trimmedBy = editBy.trim();
    if (!trimmedBy) {
      setEditError("Technician name is required.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editDate) || !/^\d{2}:\d{2}$/.test(editTime)) {
      setEditError("Please enter a valid date and 24-hour time.");
      return;
    }
    setSavingEdit(true);
    try {
      const nextCompletedAt = bucharestDateTimeToIso(editDate, editTime);
      if (editTarget.taskType === "SCHEDULED") {
        await updateScheduledMaintenanceLog({
          id: editTarget.id,
          changedBy: trimmedBy,
          changedAt: nextCompletedAt,
          adminPin: ADMIN_PIN,
        });
      } else {
        await updateCompletionEmployee({
          monthKey: editTarget.scheduledDate.slice(0, 7),
          id: editTarget.id,
          completedBy: trimmedBy,
          completedAt: nextCompletedAt,
          adminPin: ADMIN_PIN,
        });
      }
      setItems((prev) =>
        prev.map((entry) =>
          entry.id === editTarget.id
            ? { ...entry, completedBy: trimmedBy, completedAt: nextCompletedAt }
            : entry
        )
      );
      showToast({
        tone: "success",
        title: "Entry updated",
        description: editTarget.taskTitle,
      });
      setEditTarget(null);
    } catch (err) {
      setEditError(getErrorMessage(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeletingItem(true);
    try {
      const month = deleteTarget.scheduledDate.slice(0, 7);
      if (deleteTarget.id.startsWith("comment:")) {
        await deleteComment(deleteTarget.id.slice("comment:".length), month);
      } else if (deleteTarget.taskType === "SCHEDULED") {
        await deleteScheduledMaintenanceLog(deleteTarget.id);
      } else if (deleteTarget.taskType === "TEMPLATE") {
        await deleteTemplateLog(deleteTarget.id, month);
      } else {
        await deleteCompletion(deleteTarget.id, month);
      }
      setItems((prev) => prev.filter((entry) => entry.id !== deleteTarget.id));
      showToast({
        tone: "info",
        title: "Entry deleted",
        description: deleteTarget.taskTitle,
      });
      setDeleteTarget(null);
    } catch (err) {
      showToast({
        tone: "error",
        title: "Delete failed",
        description: getErrorMessage(err),
      });
    } finally {
      setDeletingItem(false);
    }
  };

  const loadHistory = useCallback(async () => {
    if (!fromDate || !toDate) return;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchHistory({
        from: fromDate,
        to: toDate,
        employee: employeeFilter || undefined,
        task: taskSearch.trim() || undefined,
        category,
      });
      setItems(data);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, employeeFilter, taskSearch, category]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const employeeOptions = useMemo(() => {
    const names = new Set<string>();
    if (roster) {
      for (const emp of roster.employees) names.add(emp);
    }
    for (const item of items) {
      if (item.completedBy) names.add(item.completedBy);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [roster, items]);

  const handleExport = async (type: "daily" | "downtime") => {
    const effectiveFrom = clampFromStart(fromDate);
    const effectiveTo = clampFromStart(toDate);
    setExportingType(type);
    try {
      await downloadHistoryExport({ type, from: effectiveFrom, to: effectiveTo });
      showToast({
        tone: "success",
        title: type === "daily" ? "Daily Tasks exported" : "Downtime exported",
        description: `${formatDisplayDate(effectiveFrom)} to ${formatDisplayDate(effectiveTo)} (.xlsx)`,
      });
    } catch (err) {
      showToast({
        tone: "error",
        title: "Excel export failed",
        description: getErrorMessage(err),
      });
    } finally {
      setExportingType(null);
    }
  };

  const applyPreset = (preset: "today" | "7d" | "month" | "all") => {
    if (preset === "today") {
      setFromDate(clampFromStart(today));
      setToDate(clampFromStart(today));
    } else if (preset === "7d") {
      setFromDate(clampFromStart(shiftIsoDate(today, -6)));
      setToDate(clampFromStart(today));
    } else if (preset === "month") {
      setFromDate(clampFromStart(monthStart));
      setToDate(clampFromStart(today));
    } else {
      setFromDate(APP_USAGE_START_DATE);
      setToDate(clampFromStart(today));
    }
  };

  const hasActiveFilters = Boolean(employeeFilter || taskSearch.trim() || category !== "ALL");

  return (
    <div className="space-y-6">
      {/* Page Header & Distinct Export Actions */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            Activity History
          </h1>
          <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-500">
            Search completed records and export Excel reports ({formatDisplayDate(fromDate)} → {formatDisplayDate(toDate)})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="md"
            disabled={exportingType !== null || !fromDate || !toDate}
            onClick={() => void handleExport("daily")}
          >
            {exportingType === "daily" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>Export Daily Tasks</span>
          </Button>

          <Button
            variant="secondary"
            size="md"
            disabled={exportingType !== null || !fromDate || !toDate}
            onClick={() => void handleExport("downtime")}
          >
            {exportingType === "downtime" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>Export Downtime</span>
          </Button>
        </div>
      </div>

      {/* Filters Section */}
      <div className="space-y-3 border-y border-white/[0.06] py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Category Segmented Filter */}
          <div className="inline-flex flex-wrap rounded-lg bg-white/[0.04] p-1">
            {(
              [
                { id: "ALL", label: "All Activity" },
                { id: "DAILY", label: "Daily Tasks" },
                { id: "MAINTENANCE", label: "Downtime" },
                { id: "SCHEDULED", label: "Scheduled" },
                { id: "TEMPLATE", label: "Templates" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCategory(opt.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  category === opt.id
                    ? "btn-primary-theme font-semibold"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Date Quick Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-zinc-500">Range:</span>
            <button
              type="button"
              onClick={() => applyPreset("today")}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                fromDate === today && toDate === today
                  ? "bg-white/[0.1] text-zinc-100"
                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => applyPreset("7d")}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                fromDate === shiftIsoDate(today, -6) && toDate === today
                  ? "bg-white/[0.1] text-zinc-100"
                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
              }`}
            >
              Last 7d
            </button>
            <button
              type="button"
              onClick={() => applyPreset("month")}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                fromDate === clampFromStart(monthStart) && toDate === clampFromStart(today)
                  ? "bg-white/[0.1] text-zinc-100"
                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
              }`}
            >
              This Month
            </button>
            <button
              type="button"
              onClick={() => applyPreset("all")}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                fromDate === APP_USAGE_START_DATE && toDate === clampFromStart(today)
                  ? "bg-white/[0.1] text-zinc-100"
                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
              }`}
            >
              Since {formatDisplayDate(APP_USAGE_START_DATE).slice(0, 5)}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">From Date</label>
            <input
              type="date"
              min={APP_USAGE_START_DATE}
              value={fromDate}
              onChange={(e) => setFromDate(clampFromStart(e.target.value))}
              className={`${inputClassName} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">To Date</label>
            <input
              type="date"
              min={APP_USAGE_START_DATE}
              value={toDate}
              onChange={(e) => setToDate(clampFromStart(e.target.value))}
              className={`${inputClassName} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">Technician</label>
            <select
              value={employeeFilter}
              onChange={(e) => setEmployeeFilter(e.target.value)}
              className={selectClassName}
            >
              <option value="">All Technicians</option>
              {employeeOptions.map((emp) => (
                <option key={emp} value={emp}>
                  {emp}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">Task Search</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
              <input
                type="text"
                value={taskSearch}
                onChange={(e) => setTaskSearch(e.target.value)}
                placeholder="Search by task title..."
                className={`${inputClassName} pl-9 pr-8`}
              />
              {taskSearch && (
                <button
                  type="button"
                  onClick={() => setTaskSearch("")}
                  className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-zinc-200"
                  aria-label="Clear search"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between pt-1 text-xs text-zinc-500">
          <span>
            <strong className="font-mono font-medium tabular-nums text-zinc-200">
              {items.length}
            </strong>{" "}
            record{items.length === 1 ? "" : "s"} found
          </span>
          <div className="flex items-center gap-2">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setEmployeeFilter("");
                  setTaskSearch("");
                  setCategory("ALL");
                }}
                className="text-xs font-medium text-zinc-300 underline-offset-2 hover:text-zinc-100 hover:underline"
              >
                Reset filters
              </button>
            )}
            <Button variant="ghost" onClick={() => void loadHistory()} disabled={loading}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2.5 rounded-xl bg-red-500/10 px-4 py-3 text-sm text-red-200">
          <AlertCircle className="h-5 w-5 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="border-t border-white/[0.06]">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<History className="h-5 w-5" />}
          title="No activity records match your filters"
          description="Try expanding the date range or clearing the technician/task filters."
        />
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-white/[0.06] text-xs font-medium text-zinc-500">
                <tr>
                  <th className="py-2.5 pr-4 font-medium">Scheduled</th>
                  <th className="px-4 py-2.5 font-medium">Category</th>
                  <th className="px-4 py-2.5 font-medium">Task</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Completed By</th>
                  <th className="py-2.5 pl-4 font-medium">Completed At (Bucharest)</th>
                  {isAdmin && <th className="w-16 py-2.5 pl-2 font-medium" aria-label="Actions" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {items.map((item) => {
                  const isCompleted = item.status === "Completed";
                  return (
                    <tr key={item.id} className="transition hover:bg-white/[0.02]">
                      <td className="whitespace-nowrap py-3 pr-4 font-mono text-xs tabular-nums text-zinc-300">
                        <div>{formatDisplayDate(item.scheduledDate)}</div>
                        <div className="text-zinc-500">
                          {item.scheduledTime ?? item.window ?? "—"}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-zinc-400">
                        {item.taskType === "DAILY"
                          ? "Daily"
                          : item.taskType === "SCHEDULED"
                            ? "Scheduled"
                            : item.taskType === "TEMPLATE"
                              ? "Template"
                              : "Downtime"}
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-zinc-100">
                        <div>{item.taskTitle}</div>
                        {item.photos && item.photos.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {item.photos.map((photo, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => setPreviewPhoto(photo)}
                                className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-white/[0.03] px-1.5 py-0.5 text-[11px] font-normal text-zinc-300 hover:border-white/[0.25]"
                              >
                                <img
                                  src={photo.dataUrl}
                                  alt={photo.label}
                                  className="h-5 w-5 rounded object-cover"
                                />
                                <span>{photo.label}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        {isCompleted ? (
                          <StatusDot tone="emerald">Completed</StatusDot>
                        ) : (
                          <StatusDot tone="neutral">Pending</StatusDot>
                        )}
                      </td>
                      <td className="px-4 py-3 text-sm text-zinc-300">
                        {item.completedBy ?? "—"}
                      </td>
                      <td className="whitespace-nowrap py-3 pl-4 font-mono text-xs tabular-nums text-zinc-500">
                        {item.completedAt ? formatBucharestDateTime(item.completedAt) : "—"}
                      </td>
                      {isAdmin && (
                        <td className="whitespace-nowrap py-3 pl-2 text-right">
                          {isCompleted && (
                            <div className="inline-flex items-center gap-1">
                              {canEditHistoryItem(item) && (
                                <button
                                  type="button"
                                  onClick={() => openEditModal(item)}
                                  className="rounded p-1 text-zinc-500 transition hover:bg-white/[0.08] hover:text-zinc-100"
                                  aria-label={`Edit ${item.taskTitle}`}
                                  title="Edit entry"
                                >
                                  <Edit2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(item)}
                                className="rounded p-1 text-zinc-500 transition hover:bg-red-500/15 hover:text-red-400"
                                aria-label={`Delete ${item.taskTitle}`}
                                title="Delete entry"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Row List */}
          <div className="divide-y divide-white/[0.06] border-t border-white/[0.06] md:hidden">
            {items.map((item) => {
              const isCompleted = item.status === "Completed";
              return (
                <div key={item.id} className="py-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono tabular-nums text-zinc-400">
                        {formatDisplayDate(item.scheduledDate)}
                        {item.scheduledTime
                          ? ` · ${item.scheduledTime}`
                          : item.window
                            ? ` · ${item.window}`
                            : ""}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span className="text-zinc-500">
                        {item.taskType === "DAILY"
                          ? "Daily"
                          : item.taskType === "SCHEDULED"
                            ? "Scheduled"
                            : item.taskType === "TEMPLATE"
                              ? "Template"
                              : "Downtime"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <StatusDot tone={isCompleted ? "emerald" : "neutral"}>
                        {item.status}
                      </StatusDot>
                      {isAdmin && isCompleted && canEditHistoryItem(item) && (
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          className="rounded p-1 text-zinc-500 transition hover:bg-white/[0.08] hover:text-zinc-100"
                          aria-label={`Edit ${item.taskTitle}`}
                          title="Edit entry"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {isAdmin && isCompleted && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(item)}
                          className="rounded p-1 text-zinc-500 transition hover:bg-red-500/15 hover:text-red-400"
                          aria-label={`Delete ${item.taskTitle}`}
                          title="Delete entry"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="mt-1.5 text-sm font-medium text-zinc-100">{item.taskTitle}</div>
                  {item.photos && item.photos.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {item.photos.map((photo, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setPreviewPhoto(photo)}
                          className="inline-flex items-center gap-1 rounded border border-white/[0.1] bg-white/[0.03] px-1.5 py-0.5 text-[11px] text-zinc-300"
                        >
                          <img
                            src={photo.dataUrl}
                            alt={photo.label}
                            className="h-5 w-5 rounded object-cover"
                          />
                          <span>{photo.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="mt-1.5 flex items-center justify-between text-xs text-zinc-500">
                    <span className="text-zinc-300">{item.completedBy ?? "—"}</span>
                    <span className="font-mono tabular-nums">
                      {item.completedAt ? formatBucharestDateTime(item.completedAt) : "—"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <Modal
        isOpen={previewPhoto !== null}
        onClose={() => setPreviewPhoto(null)}
        title={previewPhoto?.label ?? "Attachment"}
        maxWidthClass="max-w-3xl"
      >
        {previewPhoto && (
          <img
            src={previewPhoto.dataUrl}
            alt={previewPhoto.label}
            className="mx-auto max-h-[75vh] w-auto rounded-lg object-contain"
          />
        )}
      </Modal>

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title="Delete History Entry"
        description={`Delete "${deleteTarget?.taskTitle ?? ""}"? This cannot be undone.`}
        busy={deletingItem}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      <Modal
        isOpen={editTarget !== null}
        onClose={() => setEditTarget(null)}
        title="Edit History Entry"
        subtitle={editTarget?.taskTitle}
        icon={<Edit2 className="h-4 w-4" />}
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          {editError && (
            <div className="flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{editError}</span>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Completed by
            </label>
            <input
              type="text"
              list="edit-history-roster-list"
              value={editBy}
              onChange={(e) => setEditBy(e.target.value)}
              className={inputClassName}
              required
            />
            {employeeOptions.length > 0 && (
              <datalist id="edit-history-roster-list">
                {employeeOptions.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Completed Date & Time (24-hour, Bucharest)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                className={`${inputClassName} w-auto flex-1`}
                required
              />
              <Time24Input
                value={editTime}
                onChange={setEditTime}
                ariaLabel="Edit completed time"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-white/[0.06] pt-3">
            <Button type="button" variant="ghost" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={savingEdit}>
              {savingEdit ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
