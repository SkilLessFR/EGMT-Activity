import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit2,
  History,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import {
  createScheduledItem,
  deleteComment,
  deleteScheduledItem,
  deleteScheduledMaintenanceLog,
  fetchComments,
  fetchScheduledMaintenance,
  getErrorMessage,
  logScheduledMaintenanceChange,
  updateScheduledItem,
  updateScheduledMaintenanceLog,
} from "../api/client";
import { computeScheduledMaintenanceStatus } from "../domain/scheduledMaintenance";
import { useRealtimeSync } from "../hooks/useRealtimeSync";
import {
  bucharestDateTimeToIso,
  formatBucharestDateTime,
  formatDisplayDate,
  getBucharestDate,
  getBucharestNowParts,
  getPreviousCalendarDate,
} from "../shared/timezone";
import type {
  RosterData,
  ScheduledMaintenanceItem,
  ScheduledMaintenanceLog,
  ScheduledMaintenanceStatus,
  ScheduledMaintenanceWithStatus,
  TargetShift,
  TaskComment,
} from "../shared/types";
import { ADMIN_PIN } from "./AdminPinModal";
import { ConfirmDialog, Modal } from "./ui/Modal";
import {
  Button,
  EmptyState,
  StatusBadge,
  StatusDot,
  Time24Input,
  inputClassName,
  selectClassName,
} from "./ui/Primitives";
import { useToast } from "./ui/Toast";

interface ScheduledMaintenanceViewProps {
  roster: RosterData | null;
  onOpenRosterModal: () => void;
  isAdmin?: boolean;
}

const STATUS_LABEL: Record<
  ScheduledMaintenanceStatus,
  { text: string; tone: "red" | "amber" | "emerald" | "neutral" }
> = {
  red: { text: "Overdue", tone: "red" },
  amber: { text: "Due soon", tone: "amber" },
  green: { text: "OK", tone: "emerald" },
  grey: { text: "No record", tone: "neutral" },
  not_in_use: { text: "Not in use", tone: "neutral" },
};

const PROGRESS_BAR_COLOR: Record<ScheduledMaintenanceStatus, string> = {
  red: "bg-red-500",
  amber: "bg-amber-500",
  green: "bg-emerald-500",
  grey: "bg-zinc-600",
  not_in_use: "bg-zinc-700",
};

function formatDaysDelta(daysRemaining: number | null): string {
  if (daysRemaining === null) return "Not scheduled";
  if (daysRemaining < 0) {
    const d = Math.abs(daysRemaining);
    return `Overdue by ${d}d`;
  }
  if (daysRemaining === 0) return "Due today";
  if (daysRemaining === 1) return "Due tomorrow";
  return `Due in ${daysRemaining}d`;
}

function toLocalDateTimeInputValue(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const SCHEDULED_CATEGORY_PRESETS = [
  "Roulette Ball Change",
  "Dice Change",
  "Ball Change",
] as const;

export function ScheduledMaintenanceView({
  roster,
  onOpenRosterModal,
  isAdmin = false,
}: ScheduledMaintenanceViewProps) {
  const { showToast } = useToast();
  const [items, setItems] = useState<ScheduledMaintenanceItem[]>([]);
  const [logs, setLogs] = useState<ScheduledMaintenanceLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [locationFilter, setLocationFilter] = useState<string>("ALL");
  const [expandedCategories, setExpandedCategories] = useState<
    Record<string, boolean>
  >({
    "Roulette Ball Change": true,
    "Dice Change": false,
    "Ball Change": false,
  });

  // Log Change Modal
  const [logTarget, setLogTarget] = useState<ScheduledMaintenanceItem | null>(null);
  const [changedBy, setChangedBy] = useState("");
  const [changedAtInput, setChangedAtInput] = useState(() => toLocalDateTimeInputValue());
  const [notes, setNotes] = useState("");
  const [savingLog, setSavingLog] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  // Item History Modal
  const [historyTarget, setHistoryTarget] = useState<ScheduledMaintenanceItem | null>(null);
  const [historyComments, setHistoryComments] = useState<TaskComment[]>([]);
  const [loadingHistoryComments, setLoadingHistoryComments] = useState(false);
  const [deleteHistoryTarget, setDeleteHistoryTarget] = useState<{
    kind: "log" | "comment";
    rawId: string;
    month: string;
    label: string;
  } | null>(null);
  const [deletingHistoryEntry, setDeletingHistoryEntry] = useState(false);

  // Edit History Log Modal (admin)
  const [editLogTarget, setEditLogTarget] = useState<{
    id: string;
    author: string;
    timestamp: string;
  } | null>(null);
  const [editLogBy, setEditLogBy] = useState("");
  const [editLogDate, setEditLogDate] = useState("");
  const [editLogTime, setEditLogTime] = useState("00:00");
  const [savingEditLog, setSavingEditLog] = useState(false);
  const [editLogError, setEditLogError] = useState<string | null>(null);

  // Add / Edit Item Modal
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ScheduledMaintenanceItem | null>(null);
  const [itemName, setItemName] = useState("");
  const [itemCategory, setItemCategory] = useState("Roulette Ball Change");
  const [itemLocation, setItemLocation] = useState("Afi");
  const [itemCycleDays, setItemCycleDays] = useState(5);
  const [itemWarningDays, setItemWarningDays] = useState(1);
  const [itemInUse, setItemInUse] = useState(true);
  const [itemTargetShift, setItemTargetShift] = useState<TargetShift>("M");
  const [itemScheduledTime, setItemScheduledTime] = useState("08:00");
  const [itemNextDueOverride, setItemNextDueOverride] = useState("");
  const [savingItem, setSavingItem] = useState(false);
  const [deletingItem, setDeletingItem] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const data = await fetchScheduledMaintenance();
      setItems(data.items);
      setLogs(data.logs);
    } catch (err) {
      if (!silent) setError(getErrorMessage(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeSync(
    useCallback(() => {
      void loadData(true);
    }, [loadData])
  );

  const rosterEmployees = useMemo(() => {
    if (!roster) return [];
    return [...roster.employees].sort((a, b) => a.localeCompare(b));
  }, [roster]);

  const statuses: ScheduledMaintenanceWithStatus[] = useMemo(() => {
    const nowIso = new Date().toISOString();
    return items.map((item) => computeScheduledMaintenanceStatus(item, logs, nowIso));
  }, [items, logs]);

  const locations = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.location) set.add(item.location);
    }
    return Array.from(set);
  }, [items]);

  const filteredStatuses = useMemo(() => {
    const list =
      locationFilter === "ALL"
        ? statuses
        : statuses.filter((s) => s.item.location === locationFilter);

    const rank: Record<ScheduledMaintenanceStatus, number> = {
      red: 0,
      amber: 1,
      grey: 2,
      green: 3,
      not_in_use: 4,
    };
    return [...list].sort((a, b) => {
      const r = rank[a.status] - rank[b.status];
      if (r !== 0) return r;
      return a.item.name.localeCompare(b.item.name);
    });
  }, [statuses, locationFilter]);

  const counts = useMemo(() => {
    let overdue = 0;
    let dueSoon = 0;
    let ok = 0;
    for (const s of filteredStatuses) {
      if (s.status === "red") overdue++;
      else if (s.status === "amber") dueSoon++;
      else if (s.status === "green") ok++;
    }
    return { overdue, dueSoon, ok };
  }, [filteredStatuses]);

  const groupedCategories = useMemo(() => {
    const groups = new Map<string, ScheduledMaintenanceWithStatus[]>();
    for (const preset of SCHEDULED_CATEGORY_PRESETS) {
      groups.set(preset, []);
    }
    for (const entry of filteredStatuses) {
      const rawCat = entry.item.category.trim() || "Other";
      const matchedPreset = SCHEDULED_CATEGORY_PRESETS.find(
        (p) => p.toLowerCase() === rawCat.toLowerCase()
      );
      const key = matchedPreset ?? rawCat;
      const list = groups.get(key) ?? [];
      list.push(entry);
      groups.set(key, list);
    }
    return Array.from(groups.entries()).map(([category, entries]) => ({
      category,
      entries,
    }));
  }, [filteredStatuses]);

  const toggleCategory = (category: string) => {
    setExpandedCategories((prev) => ({
      ...prev,
      [category]: !(prev[category] ?? true),
    }));
  };

  const openLogModal = (item: ScheduledMaintenanceItem) => {
    setLogTarget(item);
    setLogError(null);
    setChangedAtInput(toLocalDateTimeInputValue());
    setNotes("");
    setChangedBy(rosterEmployees[0] ?? "");
  };

  const handleSaveLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!logTarget) return;
    setLogError(null);

    if (!changedBy.trim()) {
      setLogError("Please select or enter the technician name.");
      return;
    }

    const parsedDate = changedAtInput ? new Date(changedAtInput) : new Date();
    if (Number.isNaN(parsedDate.getTime())) {
      setLogError("Please enter a valid date and time.");
      return;
    }

    setSavingLog(true);
    try {
      const created = await logScheduledMaintenanceChange({
        itemId: logTarget.id,
        changedBy: changedBy.trim(),
        changedAt: parsedDate.toISOString(),
        notes: notes.trim() || undefined,
      });
      setLogs((prev) =>
        [created, ...prev].sort((a, b) => b.changedAt.localeCompare(a.changedAt))
      );
      showToast({
        tone: "success",
        title: `Logged ${logTarget.name}`,
        description: `Changed by ${created.changedBy}`,
      });
      setLogTarget(null);
    } catch (err) {
      setLogError(getErrorMessage(err));
    } finally {
      setSavingLog(false);
    }
  };

  const openItemModal = (item: ScheduledMaintenanceItem | null) => {
    setEditingItem(item);
    setItemError(null);
    setConfirmDeleteOpen(false);
    if (item) {
      setItemName(item.name);
      setItemCategory(item.category);
      setItemLocation(item.location);
      setItemCycleDays(item.cycleDays);
      setItemWarningDays(item.warningDays);
      setItemInUse(item.inUse);
      setItemTargetShift(item.targetShift ?? "M");
      setItemScheduledTime(item.scheduledTime ?? "08:00");
      setItemNextDueOverride(item.nextDueDateOverride ?? "");
    } else {
      setItemName("");
      setItemCategory("Roulette Ball Change");
      setItemLocation("Afi");
      setItemCycleDays(5);
      setItemWarningDays(1);
      setItemInUse(true);
      setItemTargetShift("M");
      setItemScheduledTime("08:00");
      setItemNextDueOverride("");
    }
    setItemModalOpen(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setItemError(null);

    if (!itemName.trim() || !itemCategory.trim() || !itemLocation.trim()) {
      setItemError("Name, category, and location are required.");
      return;
    }
    if (!Number.isInteger(itemCycleDays) || itemCycleDays < 1 || itemCycleDays > 365) {
      setItemError("Cycle days must be between 1 and 365.");
      return;
    }

    setSavingItem(true);
    try {
      if (editingItem) {
        const updated = await updateScheduledItem({
          id: editingItem.id,
          name: itemName.trim(),
          category: itemCategory.trim(),
          location: itemLocation.trim(),
          cycleDays: itemCycleDays,
          warningDays: itemWarningDays,
          inUse: itemInUse,
          targetShift: itemTargetShift,
          scheduledTime: itemScheduledTime,
          ...(isAdmin
            ? { nextDueDateOverride: itemNextDueOverride || null }
            : {}),
        });
        setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
        showToast({ tone: "success", title: "Item updated" });
      } else {
        const created = await createScheduledItem({
          name: itemName.trim(),
          category: itemCategory.trim(),
          location: itemLocation.trim(),
          cycleDays: itemCycleDays,
          warningDays: itemWarningDays,
          inUse: itemInUse,
          targetShift: itemTargetShift,
          scheduledTime: itemScheduledTime,
          ...(isAdmin
            ? { nextDueDateOverride: itemNextDueOverride || null }
            : {}),
        });
        setItems((prev) => [...prev, created]);
        showToast({ tone: "success", title: "Scheduled item added" });
      }
      setItemModalOpen(false);
    } catch (err) {
      setItemError(getErrorMessage(err));
    } finally {
      setSavingItem(false);
    }
  };

  const handleDeleteItem = async () => {
    if (!editingItem) return;
    setDeletingItem(true);
    try {
      await deleteScheduledItem(editingItem.id);
      setItems((prev) => prev.filter((i) => i.id !== editingItem.id));
      showToast({ tone: "info", title: "Item deleted" });
      setConfirmDeleteOpen(false);
      setItemModalOpen(false);
    } catch (err) {
      setItemError(getErrorMessage(err));
    } finally {
      setDeletingItem(false);
    }
  };

  const targetHistoryLogs = useMemo(() => {
    if (!historyTarget) return [];
    return logs.filter((l) => l.itemId === historyTarget.id);
  }, [historyTarget, logs]);

  useEffect(() => {
    if (!historyTarget) {
      setHistoryComments([]);
      setLoadingHistoryComments(false);
      return;
    }

    let cancelled = false;
    setLoadingHistoryComments(true);

    const monthSet = new Set<string>();
    const today = getBucharestDate();
    monthSet.add(today.slice(0, 7));
    monthSet.add(getPreviousCalendarDate(`${today.slice(0, 7)}-01`).slice(0, 7));
    for (const l of logs) {
      if (l.itemId === historyTarget.id) {
        monthSet.add(getBucharestDate(new Date(l.changedAt)).slice(0, 7));
      }
    }

    Promise.all(
      Array.from(monthSet).map((month) => fetchComments({ month }).catch(() => []))
    )
      .then((batches) => {
        if (cancelled) return;
        const seen = new Set<string>();
        const matched: TaskComment[] = [];
        for (const c of batches.flat()) {
          if (seen.has(c.id)) continue;
          if (
            c.occurrenceId.startsWith("scheduled:") &&
            c.taskId === historyTarget.id
          ) {
            seen.add(c.id);
            matched.push(c);
          }
        }
        matched.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setHistoryComments(matched);
      })
      .finally(() => {
        if (!cancelled) setLoadingHistoryComments(false);
      });

    return () => {
      cancelled = true;
    };
  }, [historyTarget, logs]);

  const targetHistoryEntries = useMemo(() => {
    const logEntries = targetHistoryLogs.map((l) => ({
      kind: "log" as const,
      id: `log:${l.id}`,
      rawId: l.id,
      month: getBucharestDate(new Date(l.changedAt)).slice(0, 7),
      timestamp: l.changedAt,
      author: l.changedBy,
      text: l.notes,
    }));
    const commentEntries = historyComments.map((c) => ({
      kind: "comment" as const,
      id: `comment:${c.id}`,
      rawId: c.id,
      month: c.scheduledDate.slice(0, 7),
      timestamp: c.createdAt,
      author: c.author,
      text: c.message,
      photoDataUrl: c.photoDataUrl,
    }));
    return [...logEntries, ...commentEntries].sort((a, b) =>
      b.timestamp.localeCompare(a.timestamp)
    );
  }, [targetHistoryLogs, historyComments]);

  const openEditLogModal = (entry: { rawId: string; author: string; timestamp: string }) => {
    const parts = getBucharestNowParts(new Date(entry.timestamp));
    setEditLogTarget({
      id: entry.rawId,
      author: entry.author,
      timestamp: entry.timestamp,
    });
    setEditLogBy(entry.author);
    setEditLogDate(parts.date);
    setEditLogTime(parts.time);
    setEditLogError(null);
  };

  const handleSaveEditLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editLogTarget) return;
    setEditLogError(null);
    const trimmedBy = editLogBy.trim();
    if (!trimmedBy) {
      setEditLogError("Technician name is required.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editLogDate) || !/^\d{2}:\d{2}$/.test(editLogTime)) {
      setEditLogError("Please enter a valid date and 24-hour time.");
      return;
    }
    setSavingEditLog(true);
    try {
      const nextChangedAt = bucharestDateTimeToIso(editLogDate, editLogTime);
      const updated = await updateScheduledMaintenanceLog({
        id: editLogTarget.id,
        changedBy: trimmedBy,
        changedAt: nextChangedAt,
        adminPin: ADMIN_PIN,
      });
      setLogs((prev) =>
        prev
          .map((l) => (l.id === updated.id ? updated : l))
          .sort((a, b) => b.changedAt.localeCompare(a.changedAt))
      );
      showToast({
        tone: "success",
        title: "History entry updated",
      });
      setEditLogTarget(null);
    } catch (err) {
      setEditLogError(getErrorMessage(err));
    } finally {
      setSavingEditLog(false);
    }
  };

  const handleConfirmDeleteHistoryEntry = async () => {
    if (!deleteHistoryTarget) return;
    setDeletingHistoryEntry(true);
    try {
      if (deleteHistoryTarget.kind === "comment") {
        await deleteComment(deleteHistoryTarget.rawId, deleteHistoryTarget.month);
        setHistoryComments((prev) =>
          prev.filter((c) => c.id !== deleteHistoryTarget.rawId)
        );
      } else {
        await deleteScheduledMaintenanceLog(deleteHistoryTarget.rawId);
        setLogs((prev) => prev.filter((l) => l.id !== deleteHistoryTarget.rawId));
      }
      showToast({
        tone: "info",
        title:
          deleteHistoryTarget.kind === "comment"
            ? "Comment deleted"
            : "History entry deleted",
      });
      setDeleteHistoryTarget(null);
    } catch (err) {
      showToast({
        tone: "error",
        title: "Delete failed",
        description: getErrorMessage(err),
      });
    } finally {
      setDeletingHistoryEntry(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            Scheduled Maintenance
          </h1>
          <p className="mt-1 text-xs text-zinc-500">
            5-day roulette ball replacements & recurring equipment cycles.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button variant="primary" onClick={() => openItemModal(null)}>
            <Plus className="h-4 w-4" />
            Add Item
          </Button>
        </div>
      </div>

      {/* Summary + Location Filter */}
      {!loading && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-zinc-500">
            <span>
              <span className="font-mono tabular-nums text-zinc-200">{counts.ok}</span> ok
            </span>
            <span>·</span>
            <span>
              <span
                className={`font-mono tabular-nums ${
                  counts.dueSoon > 0 ? "text-amber-400" : "text-zinc-200"
                }`}
              >
                {counts.dueSoon}
              </span>{" "}
              due soon
            </span>
            {counts.overdue > 0 && (
              <>
                <span>·</span>
                <span className="text-red-400">
                  <span className="font-mono tabular-nums">{counts.overdue}</span> overdue
                </span>
              </>
            )}
          </div>

          <div className="inline-flex flex-wrap rounded-lg bg-white/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => setLocationFilter("ALL")}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                locationFilter === "ALL"
                  ? "btn-primary-theme font-semibold"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              All
            </button>
            {locations.map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => setLocationFilter(loc)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  locationFilter === loc
                    ? "btn-primary-theme font-semibold"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {loc}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2.5 rounded-xl bg-red-500/10 px-4 py-3 text-sm text-red-200">
          <AlertCircle className="h-5 w-5 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-white/[0.03]" />
          ))}
        </div>
      ) : filteredStatuses.length === 0 ? (
        <EmptyState
          icon={<CalendarClock className="h-6 w-6" />}
          title="No scheduled maintenance items"
          description="Add a machine or recurring equipment cycle to track when it was last changed."
          action={
            <Button variant="primary" onClick={() => openItemModal(null)}>
              <Plus className="h-4 w-4" />
              Add Item
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          {groupedCategories.map(({ category, entries }) => {
            const isExpanded =
              expandedCategories[category] ?? entries.length > 0;
            const redCount = entries.filter((e) => e.status === "red").length;
            const amberCount = entries.filter(
              (e) => e.status === "amber"
            ).length;

            return (
              <section
                key={category}
                className="overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.015]"
              >
                <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() => toggleCategory(category)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />
                    )}
                    <span className="truncate text-sm font-semibold text-zinc-100">
                      {category}
                    </span>
                    <span className="rounded-full bg-white/[0.06] px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300">
                      {entries.length}
                    </span>
                    {redCount > 0 && (
                      <span className="rounded-full bg-red-500/15 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-red-400">
                        {redCount} due
                      </span>
                    )}
                    {amberCount > 0 && (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-amber-400">
                        {amberCount} soon
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      openItemModal(null);
                      setItemCategory(category);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-xs text-zinc-300 transition hover:border-white/[0.2] hover:text-zinc-100"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Add</span>
                  </button>
                </div>

                {isExpanded && (
                  <div className="border-t border-white/[0.06] p-3">
                    {entries.length === 0 ? (
                      <p className="py-2 text-center text-xs text-zinc-500">
                        No items in {category} yet.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {entries.map((entry) => {
                          const {
                            item,
                            status,
                            lastLog,
                            nextDueAt,
                            daysRemaining,
                            progressPercent,
                          } = entry;
                          const statusMeta = STATUS_LABEL[status];

                          return (
                            <div
                              key={item.id}
                              className="flex flex-col justify-between gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3"
                            >
                              <div>
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <h3 className="text-sm font-semibold text-zinc-100">
                                        {item.name}
                                      </h3>
                                      <StatusBadge tone="sky">
                                        {item.location}
                                      </StatusBadge>
                                      <StatusDot tone={statusMeta.tone}>
                                        {statusMeta.text}
                                      </StatusDot>
                                    </div>
                                    <p className="mt-0.5 text-xs text-zinc-500">
                                      {item.category} · Every {item.cycleDays}d
                                    </p>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => openItemModal(item)}
                                    className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-100"
                                    aria-label={`Edit ${item.name}`}
                                  >
                                    <Edit2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>

                                {item.inUse && (
                                  <div className="mt-2">
                                    <div className="mb-1 flex items-center justify-between text-xs">
                                      <span className="font-mono tabular-nums text-zinc-400">
                                        {nextDueAt
                                          ? `Next: ${formatDisplayDate(getBucharestDate(new Date(nextDueAt)))}`
                                          : "Awaiting first log"}
                                      </span>
                                      <span
                                        className={`font-mono tabular-nums ${
                                          status === "red"
                                            ? "text-red-400"
                                            : status === "amber"
                                              ? "text-amber-400"
                                              : "text-zinc-300"
                                        }`}
                                      >
                                        {formatDaysDelta(daysRemaining)}
                                      </span>
                                    </div>
                                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                                      <div
                                        className={`h-full rounded-full transition-all ${PROGRESS_BAR_COLOR[status]}`}
                                        style={{ width: `${progressPercent}%` }}
                                      />
                                    </div>
                                  </div>
                                )}

                                <div className="mt-2 text-xs text-zinc-400">
                                  {lastLog ? (
                                    <div className="space-y-0.5">
                                      <div>
                                        Last changed:{" "}
                                        <span className="font-mono tabular-nums text-zinc-200">
                                          {formatBucharestDateTime(
                                            lastLog.changedAt
                                          )}
                                        </span>{" "}
                                        by{" "}
                                        <span className="font-semibold text-zinc-100">
                                          {lastLog.changedBy}
                                        </span>
                                      </div>
                                      {lastLog.notes && (
                                        <div className="text-zinc-500">
                                          Note: {lastLog.notes}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-zinc-500">
                                      No change recorded yet.
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
                                <Button
                                  variant="ghost"
                                  onClick={() => setHistoryTarget(item)}
                                  className="px-2"
                                >
                                  <History className="h-3.5 w-3.5" />
                                  History
                                </Button>
                                {item.inUse && (
                                  <Button
                                    variant="primary"
                                    onClick={() => openLogModal(item)}
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    Log Change
                                  </Button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Log Change Modal */}
      <Modal
        isOpen={logTarget !== null}
        onClose={() => setLogTarget(null)}
        title={logTarget ? `Log Change · ${logTarget.name}` : "Log Change"}
        subtitle={logTarget ? `${logTarget.category} (${logTarget.location})` : undefined}
        icon={<CheckCircle2 className="h-4 w-4" />}
      >
        <form onSubmit={handleSaveLog} className="space-y-4">
          {logError && (
            <div className="flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{logError}</span>
            </div>
          )}

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="block text-xs font-medium text-zinc-300">
                Changed by
              </label>
              {!roster && (
                <button
                  type="button"
                  onClick={() => {
                    setLogTarget(null);
                    onOpenRosterModal();
                  }}
                  className="text-[11px] text-zinc-400 underline-offset-2 hover:underline"
                >
                  Load Roster
                </button>
              )}
            </div>
            {rosterEmployees.length > 0 ? (
              <select
                value={changedBy}
                onChange={(e) => setChangedBy(e.target.value)}
                className={selectClassName}
              >
                {rosterEmployees.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={changedBy}
                onChange={(e) => setChangedBy(e.target.value)}
                placeholder="Technician name"
                className={inputClassName}
                required
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Date & Time (24-hour)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={changedAtInput.slice(0, 10)}
                onChange={(e) => {
                  const timePart = changedAtInput.slice(11, 16) || "00:00";
                  setChangedAtInput(`${e.target.value}T${timePart}`);
                }}
                className={`${inputClassName} w-auto flex-1`}
                required
              />
              <Time24Input
                value={changedAtInput.slice(11, 16) || "00:00"}
                onChange={(nextTime) => {
                  const datePart =
                    changedAtInput.slice(0, 10) ||
                    toLocalDateTimeInputValue().slice(0, 10);
                  setChangedAtInput(`${datePart}T${nextTime}`);
                }}
                ariaLabel="Change time"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Notes (optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Ball replaced & track cleaned"
              className={inputClassName}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-white/[0.06] pt-3">
            <Button type="button" variant="ghost" onClick={() => setLogTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={savingLog}>
              {savingLog ? "Saving..." : "Save Change"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Item History Modal */}
      <Modal
        isOpen={historyTarget !== null}
        onClose={() => setHistoryTarget(null)}
        title={historyTarget ? `History · ${historyTarget.name}` : "History"}
        subtitle={
          historyTarget ? `${historyTarget.category} (${historyTarget.location})` : undefined
        }
        icon={<History className="h-4 w-4" />}
      >
        {targetHistoryEntries.length === 0 ? (
          <p className="py-6 text-center text-xs text-zinc-500">
            {loadingHistoryComments
              ? "Loading history..."
              : "No changes or comments recorded for this item yet."}
          </p>
        ) : (
          <div className="max-h-80 divide-y divide-white/[0.06] overflow-y-auto">
            {targetHistoryEntries.map((entry) => (
              <div key={entry.id} className="py-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-zinc-100">
                      {entry.author}
                    </span>
                    {entry.kind === "comment" && (
                      <span className="rounded bg-white/[0.07] px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                        Comment
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums text-zinc-400">
                      {formatBucharestDateTime(entry.timestamp)}
                    </span>
                    {isAdmin && entry.kind === "log" && (
                      <button
                        type="button"
                        onClick={() => openEditLogModal(entry)}
                        className="rounded p-1 text-zinc-500 transition hover:bg-white/[0.08] hover:text-zinc-100"
                        aria-label={`Edit entry by ${entry.author}`}
                        title="Edit entry"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteHistoryTarget({
                            kind: entry.kind,
                            rawId: entry.rawId,
                            month: entry.month,
                            label: `${entry.author} (${formatBucharestDateTime(entry.timestamp)})`,
                          })
                        }
                        className="rounded p-1 text-zinc-500 transition hover:bg-red-500/15 hover:text-red-400"
                        aria-label={`Delete entry by ${entry.author}`}
                        title="Delete entry"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {entry.text && (
                  <p className="mt-1 text-zinc-400">{entry.text}</p>
                )}
                {entry.kind === "comment" && entry.photoDataUrl && (
                  <img
                    src={entry.photoDataUrl}
                    alt="Comment attachment"
                    className="mt-2 max-h-40 rounded-lg border border-white/[0.08] object-contain"
                  />
                )}
              </div>
            ))}
            {loadingHistoryComments && (
              <p className="py-2 text-center text-[11px] text-zinc-500">
                Loading comments...
              </p>
            )}
          </div>
        )}
      </Modal>

      {/* Add / Edit Item Modal */}
      <Modal
        isOpen={itemModalOpen}
        onClose={() => setItemModalOpen(false)}
        title={editingItem ? `Edit ${editingItem.name}` : "Add Scheduled Maintenance Item"}
        icon={<CalendarClock className="h-4 w-4" />}
      >
        <form onSubmit={handleSaveItem} className="space-y-4">
          {itemError && (
            <div className="flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{itemError}</span>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Machine / Item Name
            </label>
            <input
              type="text"
              value={itemName}
              onChange={(e) => setItemName(e.target.value)}
              placeholder="e.g. A25.1"
              className={inputClassName}
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Category
              </label>
              <div className="mb-1.5 flex flex-wrap gap-1">
                {SCHEDULED_CATEGORY_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setItemCategory(preset)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                      itemCategory.trim().toLowerCase() === preset.toLowerCase()
                        ? "btn-primary-theme border-transparent font-semibold"
                        : "border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.2]"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={itemCategory}
                onChange={(e) => setItemCategory(e.target.value)}
                placeholder="e.g. Roulette Ball Change"
                className={inputClassName}
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Location
              </label>
              <input
                type="text"
                value={itemLocation}
                onChange={(e) => setItemLocation(e.target.value)}
                placeholder="e.g. Afi or Rahova"
                className={inputClassName}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Daily Tasks Shift
              </label>
              <select
                value={itemTargetShift}
                onChange={(e) =>
                  setItemTargetShift(e.target.value as TargetShift)
                }
                className={selectClassName}
              >
                <option value="M">Morning (M · 06:00–14:00)</option>
                <option value="A">Afternoon (A · 14:00–22:00)</option>
                <option value="N">Night (N · 22:00–06:00)</option>
                <option value="ALL_ACTIVE">All Active Shifts</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Scheduled Time (24h)
              </label>
              <Time24Input
                value={itemScheduledTime}
                onChange={setItemScheduledTime}
                ariaLabel="Scheduled maintenance time"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Cycle (days)
              </label>
              <input
                type="number"
                min={1}
                max={365}
                value={itemCycleDays}
                onChange={(e) =>
                  setItemCycleDays(Math.max(1, Number.parseInt(e.target.value || "1", 10)))
                }
                className={inputClassName}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Warning (days before)
              </label>
              <input
                type="number"
                min={0}
                max={30}
                value={itemWarningDays}
                onChange={(e) =>
                  setItemWarningDays(Math.max(0, Number.parseInt(e.target.value || "0", 10)))
                }
                className={inputClassName}
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={itemInUse}
              onChange={(e) => setItemInUse(e.target.checked)}
              className="h-4 w-4 rounded"
            />
            <span>In active use</span>
          </label>

          {isAdmin && editingItem && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] p-3">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-amber-200">
                  Next Due Date (Admin override)
                </label>
                {itemNextDueOverride && (
                  <button
                    type="button"
                    onClick={() => setItemNextDueOverride("")}
                    className="text-[11px] text-amber-300/80 underline-offset-2 hover:text-amber-200 hover:underline"
                  >
                    Reset to auto
                  </button>
                )}
              </div>
              <input
                type="date"
                value={itemNextDueOverride}
                onChange={(e) => setItemNextDueOverride(e.target.value)}
                className={inputClassName}
              />
              <p className="mt-1.5 text-[11px] text-zinc-400">
                {itemTargetShift === "N" && itemScheduledTime < "06:00"
                  ? "For 00:00–05:59 night shift, pick the post-midnight date (e.g. Mon 21.12 shows on Sun 20.12 Night tab). Clears automatically when a new change is logged."
                  : "Overrides the calculated next due date until the next change is logged."}
              </p>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
            {editingItem ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => setConfirmDeleteOpen(true)}
              >
                Delete
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setItemModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={savingItem}>
                {savingItem ? "Saving..." : editingItem ? "Save Changes" : "Add Item"}
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={confirmDeleteOpen}
        title="Delete Scheduled Item"
        description={`Remove "${editingItem?.name ?? ""}" from scheduled maintenance?`}
        busy={deletingItem}
        onConfirm={() => void handleDeleteItem()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />

      <ConfirmDialog
        isOpen={deleteHistoryTarget !== null}
        title={
          deleteHistoryTarget?.kind === "comment"
            ? "Delete Comment"
            : "Delete History Entry"
        }
        description={`Delete ${deleteHistoryTarget?.label ?? "this entry"}? This cannot be undone.`}
        busy={deletingHistoryEntry}
        onConfirm={() => void handleConfirmDeleteHistoryEntry()}
        onCancel={() => setDeleteHistoryTarget(null)}
      />

      <Modal
        isOpen={editLogTarget !== null}
        onClose={() => setEditLogTarget(null)}
        title="Edit History Entry"
        subtitle={historyTarget ? `${historyTarget.name} (${historyTarget.location})` : undefined}
        icon={<Edit2 className="h-4 w-4" />}
      >
        <form onSubmit={handleSaveEditLog} className="space-y-4">
          {editLogError && (
            <div className="flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{editLogError}</span>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Changed by
            </label>
            <input
              type="text"
              list="edit-log-roster-list"
              value={editLogBy}
              onChange={(e) => setEditLogBy(e.target.value)}
              className={inputClassName}
              required
            />
            {rosterEmployees.length > 0 && (
              <datalist id="edit-log-roster-list">
                {rosterEmployees.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Date & Time (24-hour, Bucharest)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={editLogDate}
                onChange={(e) => setEditLogDate(e.target.value)}
                className={`${inputClassName} w-auto flex-1`}
                required
              />
              <Time24Input
                value={editLogTime}
                onChange={setEditLogTime}
                ariaLabel="Edit change time"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-white/[0.06] pt-3">
            <Button type="button" variant="ghost" onClick={() => setEditLogTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={savingEditLog}>
              {savingEditLog ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
