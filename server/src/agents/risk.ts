import { z } from 'zod';
import { RiskOutputSchema, type Finding, type RiskOutput } from '@reviewer/shared';
import type { Agent } from './types.js';

export const RiskInputSchema = z.object({
  pepDeclared: z.boolean(),
  employmentStatus: z.string(),
  annualIncome: z.number().optional(),
  sourceOfFunds: z.string(),
  indicators: z.object({
    sanctionsScreening: z.enum(['clear', 'potential_match', 'confirmed_match']),
    adverseMedia: z.boolean(),
    highRiskCountryExposure: z.boolean(),
    expectedMonthlyVolume: z.number(),
    channel: z.enum(['branch', 'online', 'agent']),
  }),
});
export type RiskInput = z.infer<typeof RiskInputSchema>;

const INCOME_EARNING = ['employed', 'self_employed', 'business_owner'];

/** Goal: explainable additive risk score. Every point is attributable to a named factor. */
export const riskAgent: Agent<RiskInput, RiskOutput> = {
  id: 'risk',
  name: 'Risk Indicator Agent',
  goal: 'Score onboarding risk from screening results and customer profile, with every factor listed.',
  dependsOn: [],
  inputSchema: RiskInputSchema,
  outputSchema: RiskOutputSchema,
  describe() {
    return { id: this.id, name: this.name, goal: this.goal, dependsOn: this.dependsOn, input: 'PEP flag, sanctions and adverse media screening, country exposure, expected volume, income profile, channel', output: 'score 0-100, level, hard-stop flag, weighted factors, findings' };
  },
  async run(input) {
    const factors: RiskOutput['factors'] = [];
    const findings: Finding[] = [];
    const add = (code: string, description: string, points: number, severity: Finding['severity']) => {
      factors.push({ code, description, points });
      findings.push({ code, severity, message: `${description} (+${points})` });
    };
    const i = input.indicators;
    let hardStop = false;

    if (i.sanctionsScreening === 'confirmed_match') {
      hardStop = true;
      add('SANCTIONS_CONFIRMED', 'Confirmed sanctions list match', 100, 'high');
    } else if (i.sanctionsScreening === 'potential_match') add('SANCTIONS_POTENTIAL', 'Potential sanctions list match needing review', 40, 'high');
    if (input.pepDeclared) add('PEP', 'Politically exposed person declared', 25, 'high');
    if (i.adverseMedia) add('ADVERSE_MEDIA', 'Adverse media hit', 20, 'medium');
    if (i.highRiskCountryExposure) add('HIGH_RISK_COUNTRY', 'Exposure to a high-risk jurisdiction', 25, 'high');
    if (i.expectedMonthlyVolume > 5_000_000) add('HIGH_VOLUME', 'Expected monthly volume above 5,000,000', 15, 'medium');
    else if (i.expectedMonthlyVolume > 1_000_000) add('ELEVATED_VOLUME', 'Expected monthly volume above 1,000,000', 8, 'low');
    // Compare against undefined, not truthiness: a declared income of 0 must not skip the check.
    if (input.annualIncome !== undefined && i.expectedMonthlyVolume * 12 > input.annualIncome * 3) add('VOLUME_VS_INCOME', 'Expected annual volume is more than 3x declared income', 15, 'medium');
    if (input.annualIncome === undefined && INCOME_EARNING.includes(input.employmentStatus)) add('INCOME_NOT_DECLARED', 'No annual income declared for an income-earning customer', 10, 'medium');
    if (['student', 'unemployed'].includes(input.employmentStatus) && i.expectedMonthlyVolume > 500_000) add('PROFILE_MISMATCH', 'High expected volume for a student or unemployed customer', 10, 'medium');
    if (input.sourceOfFunds.trim().length < 3) add('SOURCE_OF_FUNDS_UNCLEAR', 'Source of funds not stated', 10, 'medium');
    if (i.channel === 'agent') add('INTERMEDIARY_CHANNEL', 'Onboarded through an agent', 5, 'low');

    const score = Math.min(100, factors.reduce((s, f) => s + f.points, 0));
    const level = hardStop || score >= 75 ? 'critical' : score >= 45 ? 'high' : score >= 20 ? 'medium' : 'low';
    if (factors.length === 0) findings.push({ code: 'NO_RISK_FACTORS', severity: 'info', message: 'No risk indicators triggered.' });
    return { agent: 'risk', score, level, hardStop, factors, findings, confidence: 0.9 };
  },
};
