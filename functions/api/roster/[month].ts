import type { PagesFunction } from "@cloudflare/workers-types";
import type { RosterData, RosterGetResponse, RosterShift } from "../../../src/shared/types";
import { rosterMonthToKey } from "../../../src/shared/timezone";
import {
  errorResponse,
  isValidMonthKey,
  isValidRosterShift,
  jsonResponse,
} from "../_lib/http";
import { type Env, rosterKey } from "../_lib/kv";

function normalizeShift(val: unknown): RosterShift {
  if (isValidRosterShift(val)) return val;
  if (typeof val === "string" && val.trim().length > 0) {
    const upper = val.trim().toUpperCase();
    if (isValidRosterShift(upper)) return upper;
  }
  return "OFF";
}

function normalizeRosterForMonth(raw: RosterData, monthKey: string): RosterData {
  const [yearStr, monthStr] = monthKey.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr) - 1; // 0-based JS month

  const matchingColumns = raw.dateColumns
    .filter((col) => col.isoDate.startsWith(`${monthKey}-`))
    .map((col, idx) => ({
      index: idx,
      date: col.date,
      isoDate: col.isoDate,
    }));

  const rows: Record<string, Record<string, RosterShift>> = {};
  for (const emp of raw.employees) {
    const empRow: Record<string, RosterShift> = {};
    const sourceRow = raw.rows[emp] ?? {};
    for (const [dateKey, val] of Object.entries(sourceRow)) {
      if (dateKey.startsWith(`${monthKey}-`)) {
        empRow[dateKey] = normalizeShift(val);
      }
    }
    rows[emp.trim()] = empRow;
  }

  return {
    fileName: raw.fileName,
    year,
    month,
    employees: raw.employees.map((e) => e.trim()),
    dateColumns: matchingColumns,
    rows,
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const rawMonth = context.params.month;
  const monthKey = Array.isArray(rawMonth) ? rawMonth[0] : rawMonth;

  if (!isValidMonthKey(monthKey)) {
    return errorResponse("Invalid month parameter; expected YYYY-MM", 400);
  }

  // Prefer live daily shift schedule from egmt-schedule's EGMT_ROSTER KV.
  // active_roster can span multiple months, so match by dateColumns or year/month.
  if (context.env.EGMT_ROSTER) {
    const liveRoster = await context.env.EGMT_ROSTER.get<RosterData>(
      "active_roster",
      "json"
    );
    if (
      liveRoster &&
      Array.isArray(liveRoster.employees) &&
      Array.isArray(liveRoster.dateColumns) &&
      liveRoster.rows
    ) {
      const hasMonthDates = liveRoster.dateColumns.some((col) =>
        col?.isoDate?.startsWith(`${monthKey}-`)
      );
      const matchesHeaderMonth =
        typeof liveRoster.year === "number" &&
        typeof liveRoster.month === "number" &&
        rosterMonthToKey(liveRoster.year, liveRoster.month) === monthKey;

      if (hasMonthDates || matchesHeaderMonth) {
        const response: RosterGetResponse = {
          monthKey,
          roster: normalizeRosterForMonth(liveRoster, monthKey),
        };
        return jsonResponse(response, 200);
      }
    }
  }

  const roster = await context.env.EGMT_ACTIVIT.get<RosterData>(
    rosterKey(monthKey),
    "json"
  );

  if (!roster) {
    return errorResponse(`No roster uploaded for ${monthKey}`, 404);
  }

  const response: RosterGetResponse = {
    monthKey,
    roster,
  };

  return jsonResponse(response, 200);
};
