import { runScheduledPromptWorker } from './schedule.mjs';

const jobPath = process.argv[2];
if (jobPath) {
  runScheduledPromptWorker(jobPath).catch(() => {
    process.exitCode = 1;
  });
}
