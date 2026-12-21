import { EventEmitter } from 'node:events';
import { getDb, newId } from '../db/schema.js';

export interface JobEvent {
  jobId: string;
  type: 'log' | 'status';
  message?: string;
  status?: string;
  timestamp: string;
}

export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(100);

export interface JobContext {
  jobId: string;
  log: (msg: string) => void;
}

export function createJobRecord(params: {
  jobType: string;
  pipelineId?: string | null;
  promotionId?: string | null;
  userStoryId?: string | null;
}): string {
  const db = getDb();
  const id = newId('job');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO jobs (id, pipeline_id, promotion_id, user_story_id, job_type, status, logs_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'QUEUED', '[]', ?, ?)`,
  ).run(
    id,
    params.pipelineId ?? null,
    params.promotionId ?? null,
    params.userStoryId ?? null,
    params.jobType,
    now,
    now,
  );
  return id;
}

const pipelineQueues = new Map<string, Promise<unknown>>();

export function enqueueJob<T>(
  params: {
    jobType: string;
    pipelineId?: string | null;
    promotionId?: string | null;
    userStoryId?: string | null;
  },
  fn: (ctx: JobContext) => Promise<T>,
): { jobId: string; promise: Promise<T> } {
  const jobId = createJobRecord(params);
  const db = getDb();
  const logs: string[] = [];

  const appendLog = (msg: string) => {
    const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
    logs.push(line);
    db.prepare(`UPDATE jobs SET logs_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(logs),
      new Date().toISOString(),
      jobId,
    );
    jobEvents.emit('event', {
      jobId,
      type: 'log',
      message: line,
      timestamp: new Date().toISOString(),
    } satisfies JobEvent);
  };

  const setStatus = (status: string, result?: unknown) => {
    db.prepare(`UPDATE jobs SET status = ?, result_json = ?, updated_at = ? WHERE id = ?`).run(
      status,
      result !== undefined ? JSON.stringify(result) : null,
      new Date().toISOString(),
      jobId,
    );
    jobEvents.emit('event', {
      jobId,
      type: 'status',
      status,
      timestamp: new Date().toISOString(),
    } satisfies JobEvent);
  };

  const runTask = async () => {
    setStatus('RUNNING');
    appendLog(`Started ${params.jobType} (${jobId})`);
    try {
      const result = await fn({ jobId, log: appendLog });
      const finalStatus =
        typeof result === 'object' && result !== null && (result as { waitingConflict?: boolean }).waitingConflict
          ? 'WAITING_CONFLICT'
          : 'SUCCEEDED';
      appendLog(`Finished ${params.jobType} with status ${finalStatus}`);
      setStatus(finalStatus, result);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendLog(`ERROR: ${message}`);
      setStatus('FAILED', { error: message });
      throw err;
    }
  };

  const queueKey = params.pipelineId || '__global__';
  const prev = pipelineQueues.get(queueKey) ?? Promise.resolve();
  const promise = prev.then(runTask, runTask);
  pipelineQueues.set(
    queueKey,
    promise.catch(() => {}),
  );

  // Prevent unhandled rejection if caller doesn't await immediately
  promise.catch(() => {});

  return { jobId, promise };
}
