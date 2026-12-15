import { describe, expect, it } from "vitest";
import { generateDailyOccurrences } from "../src/domain/dailySchedule";
import { evaluateTaskReminders } from "../src/domain/taskReminders";
import type { DailyOccurrence, DailyTask } from "../src/shared/types";

function makeDailyTask(overrides: Partial<DailyTask> & { id: string }): DailyTask {
  return {
    title: `Task ${overrides.id}`,
    targetShift: "N",
    schedule: { type: "daily" },
    times: ["01:00"],
    enabled: true,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("evaluateTaskReminders", () => {
  it("fires 15 minutes before scheduledTime and once when hitting overdue", () => {
    const task = makeDailyTask({ id: "t1", times: ["01:00"] });

    // 00:44 -> too early
    const occ0044 = generateDailyOccurrences({
      tasks: [task],
      selectedDate: "2026-11-30",
      completions: [],
      nowDate: "2026-11-30",
      nowTime: "00:44",
    });
    expect(
      evaluateTaskReminders({
        occurrences: occ0044,
        nowDate: "2026-11-30",
        nowTime: "00:44",
      })
    ).toEqual([]);

    // 00:45 -> 15 min before 01:00
    const occ0045 = generateDailyOccurrences({
      tasks: [task],
      selectedDate: "2026-11-30",
      completions: [],
      nowDate: "2026-11-30",
      nowTime: "00:45",
    });
    const pre = evaluateTaskReminders({
      occurrences: occ0045,
      nowDate: "2026-11-30",
      nowTime: "00:45",
    });
    expect(pre).toHaveLength(1);
    expect(pre[0].kind).toBe("upcoming_15m");
    expect(pre[0].title).toBe("Due in 15 min · 01:00");

    // 01:00 -> at scheduledTime, no notification
    const occ0100 = generateDailyOccurrences({
      tasks: [task],
      selectedDate: "2026-11-30",
      completions: [],
      nowDate: "2026-11-30",
      nowTime: "01:00",
    });
    expect(
      evaluateTaskReminders({
        occurrences: occ0100,
        nowDate: "2026-11-30",
        nowTime: "01:00",
      })
    ).toEqual([]);

    // 01:31 -> transitions from dueNow (30m window) to overdue
    const occ0131 = generateDailyOccurrences({
      tasks: [task],
      selectedDate: "2026-11-30",
      completions: [],
      nowDate: "2026-11-30",
      nowTime: "01:31",
    });
    const overdue = evaluateTaskReminders({
      occurrences: occ0131,
      nowDate: "2026-11-30",
      nowTime: "01:31",
    });
    expect(overdue).toHaveLength(1);
    expect(overdue[0].kind).toBe("overdue");
    expect(overdue[0].title).toBe("Task Overdue · 01:00");
  });

  it("handles 00:00 tasks by firing 15 min reminder at 23:45 on previous day", () => {
    const midnightTask = makeDailyTask({ id: "t-mid", times: ["00:00"] });
    const occs = generateDailyOccurrences({
      tasks: [midnightTask],
      selectedDate: "2026-11-30",
      completions: [],
      nowDate: "2026-11-29",
      nowTime: "23:45",
    });

    const reminders = evaluateTaskReminders({
      occurrences: occs,
      nowDate: "2026-11-29",
      nowTime: "23:45",
    });
    expect(reminders).toHaveLength(1);
    expect(reminders[0].kind).toBe("upcoming_15m");
    expect(reminders[0].title).toBe("Due in 15 min · 00:00");
  });

  it("uses dueUntil deadline for shift-window tasks and ignores completed tasks", () => {
    const windowTask = makeDailyTask({
      id: "t-win",
      times: ["22:00"],
      dueUntil: "05:30",
    });

    const occ0515 = generateDailyOccurrences({
      tasks: [windowTask],
      selectedDate: "2026-11-29",
      completions: [],
      nowDate: "2026-11-30",
      nowTime: "05:15",
    });
    const pre = evaluateTaskReminders({
      occurrences: occ0515,
      nowDate: "2026-11-30",
      nowTime: "05:15",
    });
    expect(pre).toHaveLength(1);
    expect(pre[0].kind).toBe("upcoming_15m");
    expect(pre[0].title).toBe("Due in 15 min · until 05:30");

    const completedOcc: DailyOccurrence = {
      ...occ0515[0],
      status: "completed",
    };
    expect(
      evaluateTaskReminders({
        occurrences: [completedOcc],
        nowDate: "2026-11-30",
        nowTime: "05:15",
      })
    ).toEqual([]);
  });
});
