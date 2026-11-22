import type { Job } from "./model";
// Each provider has a next-available minute. Dispatch waiting visits FIFO to
// the earliest free provider. Service durations are captured when a token is issued.
export function estimateWaits(
  jobs: readonly Job[],
  providers: number,
  state: "open" | "paused" | "closed",
  now: number,
) {
  const estimates = new Map<
    number,
    { ahead: number; minutes: number | null }
  >();
  const lanes = Array<number>(providers).fill(0);
  const occupied = jobs.filter((j) => j.status !== "waiting");
  occupied.forEach((job, i) => {
    const remaining =
      job.status === "serving" && job.started_at
        ? Math.max(1, job.minutes - (now - Date.parse(job.started_at)) / 60000)
        : job.minutes +
          Math.max(0, (Date.parse(job.skip_after ?? "") - now) / 60000 || 0);
    lanes[i] = remaining;
    estimates.set(job.number, { ahead: 0, minutes: 0 });
  });
  const waiting = jobs
    .filter((j) => j.status === "waiting")
    .sort((a, b) => a.number - b.number);
  waiting.forEach((job, i) => {
    const wait = Math.min(...lanes);
    estimates.set(job.number, {
      ahead: occupied.length + i,
      minutes: state === "open" ? Math.ceil(wait) : null,
    });
    lanes[lanes.indexOf(wait)] += job.minutes;
  });
  return {
    estimates,
    newVisitMinutes: state === "open" ? Math.ceil(Math.min(...lanes)) : null,
  };
}
