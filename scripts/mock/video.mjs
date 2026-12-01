// The mock's video (video.mp4), and the video jobs of Venice and OpenRouter: done on the third ask. Every
// video API mock refuses a prompt with "違反"
import { readFileSync } from 'node:fs';

export const VIDEO = readFileSync(new URL('./video.mp4', import.meta.url));
/** Video jobs: how many times each was asked about (done on the third ask) */
export const videoJobs = new Map();
/** Video jobs queued so far: in each job's id with the time, so no two are the same however many arrive at once */
let jobs = 0;
/** Queues a video job: its id, which starts with prefix */
export function queueVideo(prefix) {
  const id = `${prefix}-${Date.now().toString(36)}-${++jobs}`;
  videoJobs.set(id, 0);
  return id;
}
export function binaryVideo(res) {
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': VIDEO.length });
  res.end(VIDEO);
}
/** Ask about a job: false while running, true once it is done */
export function videoReady(id) {
  const n = (videoJobs.get(id) ?? 0) + 1;
  videoJobs.set(id, n);
  return n >= 3;
}
