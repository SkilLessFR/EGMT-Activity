import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROULETTE_ITEMS,
  computeScheduledMaintenanceStatus,
  generateScheduledDailyOccurrences,
  getEffectiveCycleAnchorDate,
  getScheduledItemIdsForDowntimeTask,
} from "../src/domain/scheduledMaintenance";
import type { ScheduledMaintenanceLog } from "../src/shared/types";

describe("scheduledMaintenance domain (Roulette-Tracker logic)", () => {
  it("includes the 6 default roulettes from Roulette-Tracker with A25.2 not in use", () => {
    expect(DEFAULT_ROULETTE_ITEMS.map((r) => r.id)).toEqual([
      "A25.1",
      "A25.2",
      "A25.3",
      "RA31.1",
      "RA 31.3",
      "R5.1",
    ]);
    const a252 = DEFAULT_ROULETTE_ITEMS.find((r) => r.id === "A25.2");
    expect(a252?.inUse).toBe(false);
    expect(a252?.cycleDays).toBe(5);
  });

  it("computes not_in_use, grey, green, amber, and red statuses with lastChangedBy", () => {
    const a251 = DEFAULT_ROULETTE_ITEMS[0];
    const a252 = DEFAULT_ROULETTE_ITEMS[1];

    expect(
      computeScheduledMaintenanceStatus(a252, [], "2026-11-15T10:00:00.000Z").status
    ).toBe("not_in_use");

    expect(
      computeScheduledMaintenanceStatus(a251, [], "2026-11-15T10:00:00.000Z").status
    ).toBe("grey");

    const logs: ScheduledMaintenanceLog[] = [
      {
        id: "log-1",
        itemId: "A25.1",
        itemName: "A25.1",
        location: "Afi",
        changedAt: "2026-11-10T10:00:00.000Z",
        changedBy: "Alex P",
        createdAt: "2026-11-10T10:00:00.000Z",
      },
    ];

    // Nov 12 -> 3 days remaining -> green
    const greenRes = computeScheduledMaintenanceStatus(
      a251,
      logs,
      "2026-11-12T10:00:00.000Z"
    );
    expect(greenRes.status).toBe("green");
    expect(greenRes.daysRemaining).toBe(3);
    expect(greenRes.lastLog?.changedBy).toBe("Alex P");

    // Nov 14 -> 1 day remaining (within warningDays=1) -> amber
    expect(
      computeScheduledMaintenanceStatus(a251, logs, "2026-11-14T10:00:00.000Z").status
    ).toBe("amber");

    // Nov 16 -> -1 days remaining -> red
    const redRes = computeScheduledMaintenanceStatus(
      a251,
      logs,
      "2026-11-16T10:00:00.000Z"
    );
    expect(redRes.status).toBe("red");
    expect(redRes.daysRemaining).toBe(-1);
  });

  it("defaults Night shift scheduled items without explicit scheduledTime to 00:00 instead of lastLogTime", () => {
    const diceItem = {
      ...DEFAULT_ROULETTE_ITEMS[0],
      id: "dice-1",
      name: "Dice 1",
      category: "Dice Change",
      cycleDays: 5,
      targetShift: "N" as const,
    };
    const logs: ScheduledMaintenanceLog[] = [
      {
        id: "log-prev",
        itemId: "dice-1",
        itemName: "Dice 1",
        location: "Afi",
        // 23:15 Bucharest time on Nov 25 (UTC+2)
        changedAt: "2026-11-25T21:15:00.000Z",
        changedBy: "Alex P",
        createdAt: "2026-11-25T21:15:00.000Z",
      },
    ];

    // 23:15 on Nov 25 anchors to Nov 26 (the post-midnight half of that night shift),
    // so +5 days lands on 2026-12-01 at 00:00 (shown on the Nov 30 Night shift tab).
    const occs = generateScheduledDailyOccurrences({
      items: [diceItem],
      logs,
      selectedDate: "2026-12-01",
      nowDate: "2026-12-01",
      nowTime: "00:10",
    });

    expect(occs).toHaveLength(1);
    expect(occs[0].targetShift).toBe("N");
    expect(occs[0].scheduledTime).toBe("00:00");
  });

  it("anchors early pre-midnight (22:00-23:59) clicks on post-midnight Night items to the next calendar day so the cycle never drifts", () => {
    const diceItem = {
      ...DEFAULT_ROULETTE_ITEMS[0],
      id: "dice-mbc",
      name: "Dice Change MBC 37",
      category: "Dice Change",
      cycleDays: 7,
      targetShift: "N" as const,
      scheduledTime: "00:00",
    };

    // Clicked early at 2026-12-13 23:21 Europe/Bucharest (UTC+2 -> 21:21Z)
    const earlyLogs: ScheduledMaintenanceLog[] = [
      {
        id: "log-early",
        itemId: "dice-mbc",
        itemName: "Dice Change MBC 37",
        location: "Rahova",
        changedAt: "2026-12-13T21:21:00.000Z",
        changedBy: "Test Tech",
        createdAt: "2026-12-13T21:21:00.000Z",
      },
    ];

    expect(getEffectiveCycleAnchorDate("2026-12-13T21:21:00.000Z", diceItem)).toBe(
      "2026-12-14"
    );

    const status = computeScheduledMaintenanceStatus(
      diceItem,
      earlyLogs,
      "2026-12-20T10:00:00.000Z"
    );
    expect(status.nextDueAt).toBe("2026-12-21T00:00:00.000Z");
    expect(status.daysRemaining).toBe(1);

    // Must NOT appear as due on 2026-12-20 (Dec 19 N tab)
    expect(
      generateScheduledDailyOccurrences({
        items: [diceItem],
        logs: earlyLogs,
        selectedDate: "2026-12-20",
        nowDate: "2026-12-20",
        nowTime: "10:00",
      })
    ).toHaveLength(0);

    // Must appear as due on 2026-12-21 (Dec 20 N tab)
    const dueOnDec21 = generateScheduledDailyOccurrences({
      items: [diceItem],
      logs: earlyLogs,
      selectedDate: "2026-12-21",
      nowDate: "2026-12-20",
      nowTime: "22:00",
    });
    expect(dueOnDec21).toHaveLength(1);
    expect(dueOnDec21[0].scheduledDate).toBe("2026-12-21");
    expect(dueOnDec21[0].scheduledTime).toBe("00:00");
  });

  it("also protects Night items with unset targetShift/scheduledTime and leaves pre-midnight schedules unchanged", () => {
    const unsetItem = {
      ...DEFAULT_ROULETTE_ITEMS[4], // RA 31.3 without targetShift/scheduledTime
      cycleDays: 5,
    };
    // 2026-12-09 23:51 Europe/Bucharest (21:51Z) -> anchors to 2026-12-10
    expect(getEffectiveCycleAnchorDate("2026-12-09T21:51:00.000Z", unsetItem)).toBe(
      "2026-12-10"
    );
    // 2026-12-10 00:10 Europe/Bucharest (22:10Z) -> stays 2026-12-10
    expect(getEffectiveCycleAnchorDate("2026-12-09T22:10:00.000Z", unsetItem)).toBe(
      "2026-12-10"
    );

    const preMidnightItem = {
      ...DEFAULT_ROULETTE_ITEMS[0],
      targetShift: "N" as const,
      scheduledTime: "22:30",
    };
    // Explicitly scheduled at 22:30 -> stays on the same calendar day
    expect(
      getEffectiveCycleAnchorDate("2026-12-13T20:30:00.000Z", preMidnightItem)
    ).toBe("2026-12-13");
  });

  it("maps Downtime tasks for Studio 31, 5, A25, A45, 37, and 7 to their scheduled items without false positives", () => {
    expect(
      getScheduledItemIdsForDowntimeTask(
        "P1 Studio 31 (B-1) · Ball change, cleaning"
      )
    ).toEqual(["RA 31.3", "RA31.1"]);

    expect(
      getScheduledItemIdsForDowntimeTask(
        "P1 Studio 5 (B-2) · Ball change, cleaning"
      )
    ).toEqual(["R5.1"]);

    expect(
      getScheduledItemIdsForDowntimeTask(
        "P1 Studio A25 (AFI-1) · Ball change, cleaning"
      )
    ).toEqual(["A25.3", "A25.2", "A25.1"]);

    expect(
      getScheduledItemIdsForDowntimeTask("P2 Studio A45 (AFI-1) · Dice change")
    ).toEqual(["Dice Change A45 MSB"]);

    expect(
      getScheduledItemIdsForDowntimeTask("P2 Studio 37 (B-1) · Dice change")
    ).toEqual(["Dice Change MBC 37"]);

    expect(
      getScheduledItemIdsForDowntimeTask("P2 Studio 7 (B-2) · Dice change")
    ).toEqual(["Dice Change SB 7.1"]);

    // Negative cases: must not match Studio 25, 45, A7, A31, 50, or other studios
    expect(
      getScheduledItemIdsForDowntimeTask(
        "P1 Studio 25 (PWR) (C-1) · Roulette check, rotate, leveling"
      )
    ).toEqual([]);
    expect(
      getScheduledItemIdsForDowntimeTask(
        "P1 Studio 25 VB (C-1) · Add 2 sets, cleaning"
      )
    ).toEqual([]);
    expect(
      getScheduledItemIdsForDowntimeTask("P2 Studio 45 (B-1) · Cleaning")
    ).toEqual([]);
    expect(
      getScheduledItemIdsForDowntimeTask(
        "P3 Studio A31 (AFI-2) · Roulette check, rotate, leveling"
      )
    ).toEqual([]);
    expect(
      getScheduledItemIdsForDowntimeTask(
        "P1 Studio 50 - MR 3000 (B-1) · Cleaning"
      )
    ).toEqual([]);
    expect(
      getScheduledItemIdsForDowntimeTask("P1 Studio 70 (B-1) · Cleaning")
    ).toEqual([]);
    expect(
      getScheduledItemIdsForDowntimeTask("P1 Studio 28 (B-1) · Cleaning")
    ).toEqual([]);
  });

  it("honors nextDueDateOverride in both status and daily occurrences", () => {
    const diceItem = {
      ...DEFAULT_ROULETTE_ITEMS[0],
      id: "dice-a45",
      name: "Dice Change A45 MSB",
      category: "Dice Change",
      cycleDays: 7,
      targetShift: "N" as const,
      scheduledTime: "00:00",
      nextDueDateOverride: "2026-12-21",
    };

    const logs: ScheduledMaintenanceLog[] = [
      {
        id: "log-old",
        itemId: "dice-a45",
        itemName: "Dice Change A45 MSB",
        location: "Afi",
        changedAt: "2026-12-14T20:00:00.000Z", // normally nextDue = 2026-12-22
        changedBy: "Auto (DT)",
        createdAt: "2026-12-14T20:00:00.000Z",
      },
    ];

    const status = computeScheduledMaintenanceStatus(
      diceItem,
      logs,
      "2026-12-20T20:00:00.000Z"
    );
    expect(status.nextDueAt).toBe("2026-12-21T00:00:00.000Z");
    expect(status.daysRemaining).toBe(1);

    const occs = generateScheduledDailyOccurrences({
      items: [diceItem],
      logs,
      selectedDate: "2026-12-21",
      nowDate: "2026-12-20",
      nowTime: "22:00",
    });
    expect(occs).toHaveLength(1);
    expect(occs[0].scheduledDate).toBe("2026-12-21");
    expect(occs[0].scheduledTime).toBe("00:00");
  });
});
