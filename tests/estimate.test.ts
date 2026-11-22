import test from "node:test";
import assert from "node:assert/strict";
import { estimateWaits } from "../src/lib/queue/estimate";
import type { Job } from "../src/lib/queue/model";
const time = Date.parse("2026-01-01T12:00:00Z");
const job = (n: number, m: number): Job => ({
  number: n,
  minutes: m,
  status: "waiting",
  started_at: null,
  skip_after: null,
});
test("FIFO durations, service progress and parallel providers", () => {
  const a = {
    ...job(1, 20),
    status: "serving" as const,
    started_at: new Date(time - 10 * 60000).toISOString(),
  };
  const result = estimateWaits(
    [a, job(2, 8), job(3, 30), job(4, 5)],
    2,
    "open",
    time,
  );
  assert.deepEqual(result.estimates.get(2), { ahead: 1, minutes: 0 });
  assert.equal(result.estimates.get(3)?.minutes, 8);
  assert.equal(result.estimates.get(4)?.minutes, 10);
  assert.equal(result.newVisitMinutes, 15);
});
test("paused, closed, called grace, skipped jobs removed, and overdue services", () => {
  const called = {
    ...job(1, 15),
    status: "called" as const,
    skip_after: new Date(time + 3 * 60000).toISOString(),
  };
  assert.equal(
    estimateWaits([called, job(2, 8)], 1, "open", time).estimates.get(2)
      ?.minutes,
    18,
  );
  assert.equal(
    estimateWaits([job(2, 8)], 1, "open", time).estimates.get(2)?.minutes,
    0,
  );
  for (const state of ["paused", "closed"] as const)
    assert.equal(
      estimateWaits([job(2, 8)], 1, state, time).newVisitMinutes,
      null,
    );
  assert.equal(
    estimateWaits(
      [
        {
          ...job(1, 15),
          status: "serving",
          started_at: new Date(time - 20 * 60000).toISOString(),
        },
      ],
      1,
      "open",
      time,
    ).newVisitMinutes,
    1,
  );
});
