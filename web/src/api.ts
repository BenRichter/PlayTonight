import type { Answers, AppStatus, FeedbackKind, PlayMode, RecommendResult, SyncReport } from '../../core/types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  status: () => call<AppStatus>('GET', '/api/status'),
  setup: (body: { mode: 'demo' } | { mode: 'steam'; steamId: string } | { mode: 'demo'; confirmReset: true }) =>
    call<{ report: SyncReport; status: AppStatus }>('POST', '/api/setup', body),
  sync: () => call<{ report: SyncReport; status: AppStatus }>('POST', '/api/sync'),
  reset: () => call<AppStatus>('POST', '/api/reset'),
  recommend: (body: { answers: Answers; shown: number[]; allowTentative: boolean; seed: string }) =>
    call<RecommendResult>('POST', '/api/recommend', body),
  feedback: (body: { appId: number; kind: FeedbackKind; answers: Answers; mode: PlayMode | null }) =>
    call<{ ok: true }>('POST', '/api/feedback', body),
  facts: (body: { appId: number; easyToStop?: boolean; minSessionMinutes?: number }) =>
    call<{ ok: true }>('POST', '/api/facts', body),
  retryLookups: () => call<{ queued: number; status: AppStatus }>('POST', '/api/enrichment/retry'),
  hidden: () => call<Array<{ appId: number; title: string }>>('GET', '/api/hidden'),
  unhide: (appId: number) => call<{ ok: true }>('POST', '/api/unhide', { appId }),
};
