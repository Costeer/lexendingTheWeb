import { cpus } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

// With other work on 60% of the CPU, runs of the same code differed by up to 39%,
// more than the 30% timing tolerance. Warn well before that.
export const maximumBusyShare = 0.25;

const cpuTimes = () => cpus().reduce((total, { times }) => ({
  idle: total.idle + times.idle,
  all: total.all + Object.values(times).reduce((sum, time) => sum + time, 0)
}), { idle: 0, all: 0 });

// Share of all CPU time that other processes use. Call it while the benchmark's
// own browser is idle.
export async function measureBusyShare(durationMs = 3000) {
  const before = cpuTimes();
  await delay(durationMs);
  const after = cpuTimes();
  return 1 - (after.idle - before.idle) / (after.all - before.all);
}
