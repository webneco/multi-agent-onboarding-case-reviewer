import type { AgentDescriptor, ApiError, ApiResponse, AutonomyMode, CaseSummary, Fault, HumanDecisionInput, OnboardingCase, RunView } from '@reviewer/shared';

export class ApiCallError extends Error {
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers: { 'content-type': 'application/json' } });
  } catch {
    throw new ApiCallError({ code: 'INTERNAL', message: 'Cannot reach the server. Is it running?' });
  }
  let body: ApiResponse<T>;
  try {
    body = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new ApiCallError({ code: 'INTERNAL', message: `Unexpected response from the server (${res.status}).` });
  }
  if (!body.ok) throw new ApiCallError(body.error);
  return body.data;
}

export const listCases = () => call<CaseSummary[]>('/api/cases');
export const getCase = (id: string) => call<OnboardingCase>(`/api/cases/${id}`);
export const uploadCase = (c: unknown) => call<{ id: string }>('/api/cases', { method: 'POST', body: JSON.stringify(c) });
export const getAgents = () => call<{ agents: AgentDescriptor[]; config: { faultInjection: boolean; maxAttempts: number } }>('/api/agents');
export const startRun = (caseId: string, mode: AutonomyMode, fault?: Fault) => call<RunView>('/api/runs', { method: 'POST', body: JSON.stringify({ caseId, mode, fault }) });
export const decide = (runId: string, input: Pick<HumanDecisionInput, 'choice' | 'overrideTo' | 'reviewer' | 'note'>) => call<RunView>(`/api/runs/${runId}/decision`, { method: 'POST', body: JSON.stringify(input) });
