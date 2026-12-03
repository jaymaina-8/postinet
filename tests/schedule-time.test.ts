import assert from "node:assert/strict";
import test from "node:test";
import { formatScheduledTime, localScheduleFields, parseScheduledInstant, scheduleFromLocalTime, tomorrowLocalDate } from "../src/lib/schedule-time.ts";

test("the calendar and composer preserve local dates when UTC crosses midnight", () => {
  const prior = process.env.TZ;
  try {
    process.env.TZ = "Pacific/Auckland";
    const now = Date.parse("2026-12-01T11:30:00Z");
    assert.equal(tomorrowLocalDate(new Date(now)), "2026-12-03");
    const instant = scheduleFromLocalTime("2026-12-03", "00:05", now);
    assert.equal(instant, "2026-12-02T11:05:00.000Z");
    assert.deepEqual(localScheduleFields(new Date(instant)), { date: "2026-12-03", time: "00:05" });
    assert.ok(formatScheduledTime(instant).includes("2026"));
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});

test("nonexistent and repeated local DST times are rejected instead of shifted", () => {
  const prior = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    assert.throws(() => scheduleFromLocalTime("2026-03-08", "02:30", 0), /does not exist/);
    assert.throws(() => scheduleFromLocalTime("2026-11-01", "01:30", 0), /occurs twice/);
    assert.equal(scheduleFromLocalTime("2026-11-01", "02:30", 0), "2026-11-01T07:30:00.000Z");
    assert.throws(() => scheduleFromLocalTime("2026-11-01", "02:30", Date.parse("2026-11-01T07:29:00Z")), /2 minutes/);
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});

test("scheduler API accepts explicit offsets and rejects ambiguous or invalid timestamps", () => {
  assert.equal(parseScheduledInstant("2026-11-01T01:30:00-04:00")?.toISOString(), "2026-11-01T05:30:00.000Z");
  assert.equal(parseScheduledInstant("2026-11-01T01:30:00-05:00")?.toISOString(), "2026-11-01T06:30:00.000Z");
  for (const input of ["2026-11-01T01:30:00", "2026-02-29T09:00:00Z", "2026-12-01T24:00:00Z", 10]) {
    assert.equal(parseScheduledInstant(input), null);
  }
});
