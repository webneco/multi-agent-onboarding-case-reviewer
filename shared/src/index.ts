import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Case (synthetic onboarding data)                                    */
/* ------------------------------------------------------------------ */
/** A real calendar date in YYYY-MM-DD form: the regex alone accepted values such as 9999-99-99 or 2027-02-31. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Not a real calendar date');

export const AddressSchema = z.object({ line1: z.string().min(1).max(120), city: z.string().min(1).max(60), postcode: z.string().min(3).max(12), country: z.string().min(2).max(60) });

export const DocumentTypeSchema = z.enum(['identity', 'proof_of_address', 'income_proof', 'company_registration', 'director_ids', 'ubo_declaration']);
export type DocumentType = z.infer<typeof DocumentTypeSchema>;

export const OnboardingCaseSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{3,40}$/, 'Case id must be 3 to 40 letters, digits, - or _'),
  title: z.string().min(3).max(120),
  applicantType: z.enum(['individual', 'company']),
  customer: z.object({
    fullName: z.string().min(2).max(100),
    dateOfBirth: isoDate,
    nationality: z.string().min(2).max(60),
    residenceCountry: z.string().min(2).max(60),
    pepDeclared: z.boolean(),
  }),
  identity: z.object({
    documentType: z.enum(['passport', 'national_id', 'driving_licence']),
    documentNumber: z.string().min(4).max(30),
    nameOnDocument: z.string().min(2).max(100),
    dateOfBirthOnDocument: isoDate,
    expiryDate: isoDate,
    issuingCountry: z.string().min(2).max(60),
  }),
  address: z.object({
    declared: AddressSchema,
    proof: z.object({ type: z.enum(['utility_bill', 'bank_statement', 'lease']), addressOnDocument: z.string().min(3).max(250), issuedDate: isoDate }).optional(),
  }),
  employment: z.object({
    status: z.enum(['employed', 'self_employed', 'business_owner', 'retired', 'student', 'unemployed']),
    employer: z.string().max(100).optional(),
    annualIncome: z.number().nonnegative().max(1e12).optional(),
    sourceOfFunds: z.string().max(200),
  }),
  company: z
    .object({
      legalName: z.string().min(2).max(120),
      registryName: z.string().min(2).max(120),
      registrationNumber: z.string().min(3).max(30),
      incorporationDate: isoDate,
      directors: z.array(z.string().min(2).max(100)).max(20),
      registryDirectors: z.array(z.string().min(2).max(100)).max(20),
    })
    .optional(),
  documents: z.array(z.object({ type: DocumentTypeSchema, provided: z.boolean(), issuedDate: isoDate.optional(), expiryDate: isoDate.optional() })).max(20),
  riskIndicators: z.object({
    sanctionsScreening: z.enum(['clear', 'potential_match', 'confirmed_match']),
    adverseMedia: z.boolean(),
    highRiskCountryExposure: z.boolean(),
    expectedMonthlyVolume: z.number().nonnegative().max(1e12),
    productRequested: z.string().min(2).max(60),
    channel: z.enum(['branch', 'online', 'agent']),
  }),
}).superRefine((c, ctx) => {
  // A company applicant without registry data would otherwise skip every company check and could be approved.
  if (c.applicantType !== 'company') return;
  if (!c.company) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['company'], message: 'Company details are required when applicantType is company.' });
  else if (c.company.directors.length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['company', 'directors'], message: 'At least one director is required for a company.' });
});
export type OnboardingCase = z.infer<typeof OnboardingCaseSchema>;

/* ------------------------------------------------------------------ */
/* Agent contracts                                                     */
/* ------------------------------------------------------------------ */
export const AGENT_IDS = ['completeness', 'identity', 'risk', 'recommendation'] as const;
export const AgentIdSchema = z.enum(AGENT_IDS);
export type AgentId = z.infer<typeof AgentIdSchema>;

export const SeveritySchema = z.enum(['info', 'low', 'medium', 'high']);
export type Severity = z.infer<typeof SeveritySchema>;

export const FindingSchema = z.object({ code: z.string().max(60), severity: SeveritySchema, message: z.string().max(400) });
export type Finding = z.infer<typeof FindingSchema>;

const confidence = z.number().min(0).max(1);

export const CompletenessOutputSchema = z.object({
  agent: z.literal('completeness'),
  status: z.enum(['complete', 'incomplete']),
  required: z.array(z.string()),
  missing: z.array(z.string()),
  expired: z.array(z.string()),
  stale: z.array(z.string()),
  /** Documents whose dates make them unusable: issued after the business date, or proof of address with no issue date. */
  invalid: z.array(z.string()),
  findings: z.array(FindingSchema),
  confidence,
});
export type CompletenessOutput = z.infer<typeof CompletenessOutputSchema>;

export const IdentityCheckSchema = z.object({
  field: z.string(),
  status: z.enum(['match', 'variance', 'mismatch', 'not_checked']),
  declared: z.string(),
  observed: z.string(),
  similarity: z.number().min(0).max(1),
});
export const IdentityOutputSchema = z.object({
  agent: z.literal('identity'),
  overall: z.enum(['consistent', 'minor_variance', 'inconsistent']),
  checks: z.array(IdentityCheckSchema),
  findings: z.array(FindingSchema),
  confidence,
});
export type IdentityOutput = z.infer<typeof IdentityOutputSchema>;

export const RiskOutputSchema = z.object({
  agent: z.literal('risk'),
  score: z.number().min(0).max(100),
  level: z.enum(['low', 'medium', 'high', 'critical']),
  hardStop: z.boolean(),
  factors: z.array(z.object({ code: z.string(), description: z.string(), points: z.number() })),
  findings: z.array(FindingSchema),
  confidence,
});
export type RiskOutput = z.infer<typeof RiskOutputSchema>;

export const DecisionSchema = z.enum(['approve', 'reject', 'refer']);
export type Decision = z.infer<typeof DecisionSchema>;

/** Advisory only. A recommendation never executes anything. */
export const RecommendationOutputSchema = z.object({
  agent: z.literal('recommendation'),
  decision: DecisionSchema,
  confidence,
  reasons: z.array(z.object({ agent: AgentIdSchema, code: z.string(), message: z.string() })),
  conditions: z.array(z.string()),
  basedOn: z.array(AgentIdSchema),
  degraded: z.boolean(),
  explanation: z.string().max(1500),
});
export type RecommendationOutput = z.infer<typeof RecommendationOutputSchema>;

export type AgentOutput = CompletenessOutput | IdentityOutput | RiskOutput | RecommendationOutput;

export interface AgentDescriptor {
  id: AgentId;
  name: string;
  goal: string;
  input: string;
  output: string;
  dependsOn: AgentId[];
}

/* ------------------------------------------------------------------ */
/* Workflow state                                                      */
/* ------------------------------------------------------------------ */
export const AutonomyModeSchema = z.enum(['human_approval_required', 'exception_only']);
export type AutonomyMode = z.infer<typeof AutonomyModeSchema>;

export const FaultSchema = z.object({
  agent: AgentIdSchema,
  type: z.enum(['flaky', 'throw', 'invalid_output', 'timeout']),
});
export type Fault = z.infer<typeof FaultSchema>;

export const StartRunSchema = z.object({ caseId: z.string().min(3).max(40), mode: AutonomyModeSchema, fault: FaultSchema.optional() });
export type StartRun = z.infer<typeof StartRunSchema>;

export const HumanDecisionSchema = z.object({
  choice: z.enum(['accept', 'override']),
  overrideTo: DecisionSchema.optional(),
  reviewer: z.string().trim().min(2).max(60),
  note: z.string().trim().max(500).default(''),
});
export type HumanDecisionInput = z.infer<typeof HumanDecisionSchema>;

export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';
export interface StepRecord {
  agent: AgentId;
  status: StepStatus;
  attempts: number;
  startedAt?: string;
  finishedAt?: string;
  error?: { kind: 'error' | 'timeout' | 'invalid_output'; message: string };
  output?: AgentOutput;
}

export type RunStatus = 'RUNNING' | 'AWAITING_APPROVAL' | 'ESCALATED' | 'COMPLETED' | 'FAILED';
export type ActionType = 'OPEN_ACCOUNT' | 'DECLINE_APPLICATION' | 'REQUEST_MORE_INFORMATION';

export interface ActionRecord {
  type: ActionType;
  status: 'executed';
  authorization: { kind: 'auto_policy' | 'human'; ref: string };
  executedAt: string;
  note: string;
}

export interface Disposition {
  route: 'auto' | 'human';
  rationale: string[];
}

export interface HumanDecisionRecord {
  choice: 'accept' | 'override';
  finalDecision: Decision;
  recommended: Decision;
  reviewer: string;
  note: string;
  at: string;
}

export interface RunState {
  id: string;
  caseId: string;
  mode: AutonomyMode;
  status: RunStatus;
  steps: StepRecord[];
  recommendation?: RecommendationOutput;
  disposition?: Disposition;
  humanDecision?: HumanDecisionRecord;
  action?: ActionRecord;
  fault?: Fault;
  createdAt: string;
  updatedAt: string;
}

export type AuditEventType =
  | 'RUN_STARTED'
  | 'PLAN_CREATED'
  | 'AGENT_STARTED'
  | 'AGENT_ATTEMPT_FAILED'
  | 'AGENT_COMPLETED'
  | 'AGENT_FAILED'
  | 'RECOMMENDATION_PRODUCED'
  | 'DEGRADED_FALLBACK'
  | 'POLICY_EVALUATED'
  | 'AWAITING_HUMAN'
  | 'HUMAN_DECISION'
  | 'ACTION_EXECUTED'
  | 'RUN_COMPLETED';

export interface AuditEvent {
  seq: number;
  at: string;
  type: AuditEventType;
  actor: string;
  data: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface RunView {
  run: RunState;
  events: AuditEvent[];
  chainValid: boolean;
}

export type ErrorCode = 'INVALID_REQUEST' | 'NOT_FOUND' | 'CONFLICT' | 'RATE_LIMITED' | 'INTERNAL';
export interface ApiError {
  code: ErrorCode;
  message: string;
  issues?: { path: string; message: string }[];
}
export type ApiResponse<T> = { ok: true; data: T; requestId: string } | { ok: false; error: ApiError; requestId: string };

export interface CaseSummary {
  id: string;
  title: string;
  applicantType: 'individual' | 'company';
  source: 'sample' | 'uploaded';
}
