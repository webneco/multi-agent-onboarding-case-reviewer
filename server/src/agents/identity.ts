import { z } from 'zod';
import { IdentityOutputSchema, type Finding, type IdentityOutput } from '@reviewer/shared';
import type { Agent } from './types.js';
import { ageOn, compareAddress, compareOrg, comparePerson, type MatchStatus } from './text.js';

const MIN_AGE = 18;
const MAX_PLAUSIBLE_AGE = 120;

export const IdentityInputSchema = z.object({
  customer: z.object({ fullName: z.string(), dateOfBirth: z.string() }),
  identity: z.object({ nameOnDocument: z.string(), dateOfBirthOnDocument: z.string() }),
  declaredAddress: z.string(),
  addressOnProof: z.string().optional(),
  company: z.object({ legalName: z.string(), registryName: z.string(), directors: z.array(z.string()), registryDirectors: z.array(z.string()) }).optional(),
});
export type IdentityInput = z.infer<typeof IdentityInputSchema>;

/** Goal: decide whether the identity, address and entity details agree across sources. */
export const identityAgent: Agent<IdentityInput, IdentityOutput> = {
  id: 'identity',
  name: 'Identity Consistency Agent',
  goal: 'Compare declared details with identity document, proof of address and company registry, and grade the consistency.',
  dependsOn: [],
  inputSchema: IdentityInputSchema,
  outputSchema: IdentityOutputSchema,
  describe() {
    return { id: this.id, name: this.name, goal: this.goal, dependsOn: this.dependsOn, input: 'declared name, DOB, address; name and DOB on ID; address on proof; company and registry names and directors; business date for the age check', output: 'per-field checks (match, variance, mismatch), age eligibility, overall grade, findings' };
  },
  async run(input, ctx) {
    const checks: IdentityOutput['checks'] = [];
    const findings: Finding[] = [];
    const add = (field: string, declared: string, observed: string, r: { status: MatchStatus; similarity: number }) => {
      checks.push({ field, status: r.status, declared, observed, similarity: Math.round(r.similarity * 100) / 100 });
      if (r.status === 'variance') findings.push({ code: `${field.toUpperCase()}_VARIANCE`, severity: 'low', message: `${field}: "${declared}" and "${observed}" differ slightly but are plausibly the same.` });
      if (r.status === 'mismatch') findings.push({ code: `${field.toUpperCase()}_MISMATCH`, severity: 'high', message: `${field}: "${declared}" does not match "${observed}".` });
    };

    add('Full name', input.customer.fullName, input.identity.nameOnDocument, comparePerson(input.customer.fullName, input.identity.nameOnDocument));
    const dobSame = input.customer.dateOfBirth === input.identity.dateOfBirthOnDocument;
    add('Date of birth', input.customer.dateOfBirth, input.identity.dateOfBirthOnDocument, { status: dobSame ? 'match' : 'mismatch', similarity: dobSame ? 1 : 0 });
    const age = ageOn(input.customer.dateOfBirth, ctx.asOf);
    if (age < MIN_AGE || age > MAX_PLAUSIBLE_AGE) {
      const why = age < 0 ? 'the date of birth is after the business date' : age < MIN_AGE ? `the applicant is ${age}, under ${MIN_AGE}` : `an age of ${age} is not plausible`;
      checks.push({ field: 'Age', status: 'mismatch', declared: input.customer.dateOfBirth, observed: `${age} years on ${ctx.asOf}`, similarity: 0 });
      findings.push({ code: 'AGE_NOT_ELIGIBLE', severity: 'high', message: `Age check failed: ${why}.` });
    }

    if (input.addressOnProof) add('Address', input.declaredAddress, input.addressOnProof, compareAddress(input.declaredAddress, input.addressOnProof));
    else checks.push({ field: 'Address', status: 'not_checked', declared: input.declaredAddress, observed: 'no proof of address data', similarity: 0 });

    if (input.company) {
      add('Company name', input.company.legalName, input.company.registryName, compareOrg(input.company.legalName, input.company.registryName));
      for (const d of input.company.directors) {
        const best = input.company.registryDirectors.map((r) => ({ r, c: comparePerson(d, r) })).sort((a, b) => b.c.similarity - a.c.similarity)[0];
        if (!best) add(`Director ${d}`, d, 'not on registry', { status: 'mismatch', similarity: 0 });
        else add(`Director ${d}`, d, best.r, best.c);
      }
    }

    const mismatches = checks.filter((c) => c.status === 'mismatch').length;
    const variances = checks.filter((c) => c.status === 'variance').length;
    const overall = mismatches > 0 ? 'inconsistent' : variances > 0 ? 'minor_variance' : 'consistent';
    if (overall === 'consistent') findings.push({ code: 'IDENTITY_CONSISTENT', severity: 'info', message: 'All checked identity details agree across sources.' });
    const unchecked = checks.some((c) => c.status === 'not_checked');
    return { agent: 'identity', overall, checks, findings, confidence: unchecked ? 0.7 : 0.92 };
  },
};
