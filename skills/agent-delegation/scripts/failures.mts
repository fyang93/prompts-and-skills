// Only call these classifiers on native error fields of a verified turn.
// No prompt, response text, account ID or raw API error goes into a receipt.
export type Failure = {
  reason: 'quota_exhausted' | 'rate_limited' | 'insufficient_balance' | 'auth_failed' | 'service_unavailable';
  quota?: string;
  resetAt?: string;
};

export class TurnFailure extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.reason);
    this.failure = failure;
  }
}

export function future(ms: number) {
  return ms > Date.now() && ms <= 8.64e15 ? new Date(ms).toISOString() : undefined;
}

export function rejectApi(status: unknown, codes: unknown[], resetAt?: string): never {
  const has = (...names: string[]) => codes.some(code => typeof code === 'string' && names.includes(code));
  let reason: Failure['reason'];
  if (status === 401 || has('authentication_error', 'authentication_failed', 'unauthorized', 'invalid_api_key'))
    reason = 'auth_failed';
  else if (status === 402 || has('insufficient_balance', 'insufficient_credits', 'credits_exhausted'))
    reason = 'insufficient_balance';
  else if (has('insufficient_quota', 'quota_exhausted', 'quota_exceeded', 'usage_limit_exceeded'))
    reason = 'quota_exhausted';
  else if (status === 429 || has('rate_limit', 'rate_limit_error', 'rate_limit_exceeded'))
    reason = 'rate_limited';
  else if ([500, 502, 503, 504, 529].includes(Number(status)) || has('overloaded_error', 'service_unavailable'))
    reason = 'service_unavailable';
  else throw Error('session_unconfirmed');
  throw new TurnFailure({ reason, resetAt });
}

export function rejectOpenCode(error: { name: string; data: {
  statusCode?: number; responseBody?: string; isRetryable?: boolean; responseHeaders?: Record<string, string>;
} }, completed: number): never {
  if (error.name === 'ProviderAuthError') return rejectApi(401, []);
  const data = error.data;
  if (error.name !== 'APIError' || data?.isRetryable !== false) throw Error('session_unconfirmed');
  let body;
  try { body = JSON.parse(data.responseBody ?? '').error; } catch { /* Status alone may suffice. */ }
  const retry = data.responseHeaders?.['retry-after'];
  const ms = retry && /^\d+$/.test(retry) ? completed + Number(retry) * 1000 : Date.parse(retry ?? '');
  rejectApi(data.statusCode, [body?.code, body?.type], future(ms));
}

// agy 1.6.4 persists only USER_INPUT on quota refusal. Require the executor
// diagnostic, not e.g. a failed tool, a quoted message or a transport retry.
export function agyFailure(log: string, launched: number): Failure | undefined {
  const line = log.split('\n').findLast(l =>
    /^E\d{4} \d\d:\d\d:\d\d\.\d+ +\d+ errorreport\.go:\d+\] agent executor error: /.test(l));
  if (!line?.includes('generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached.') ||
      !line.includes('RESOURCE_EXHAUSTED (code 429): Individual quota reached.')) return;
  const time = line.match(/^E(\d\d)(\d\d) (\d\d):(\d\d):(\d\d)/)!;
  const stamp = new Date(launched);
  stamp.setMonth(+time[1] - 1, +time[2]);
  stamp.setHours(+time[3], +time[4], +time[5], 0);
  if (stamp.getTime() < launched - 1000) stamp.setFullYear(stamp.getFullYear() + 1);
  if (!(stamp.getTime() >= launched - 1000 && stamp.getTime() <= Date.now())) return;
  const delay = line.match(/Resets in (?:(\d+)h)?(?:(\d+)m)?(\d+)s\b/);
  const seconds = delay && (Number(delay[1] ?? 0) * 3600 + Number(delay[2] ?? 0) * 60 + Number(delay[3]));
  return { reason: 'quota_exhausted', resetAt: seconds ? future(stamp.getTime() + seconds * 1000) : undefined };
}
