import { z } from 'zod';
import { CompletenessOutputSchema, DocumentTypeSchema, type CompletenessOutput, type DocumentType, type Finding } from '@reviewer/shared';
import type { Agent } from './types.js';
import { daysBetween } from './text.js';

export const CompletenessInputSchema = z.object({
  applicantType: z.enum(['individual', 'company']),
  employmentStatus: z.string(),
  identityExpiry: z.string(),
  proofOfAddressIssued: z.string().optional(),
  documents: z.array(z.object({ type: DocumentTypeSchema, provided: z.boolean(), issuedDate: z.string().optional(), expiryDate: z.string().optional() })),
});
export type CompletenessInput = z.infer<typeof CompletenessInputSchema>;

const PROOF_OF_ADDRESS_MAX_AGE_DAYS = 90;

export function requiredDocuments(applicantType: 'individual' | 'company', employmentStatus: string): DocumentType[] {
  const base: DocumentType[] = ['identity', 'proof_of_address'];
  if (applicantType === 'company') return [...base, 'company_registration', 'director_ids', 'ubo_declaration'];
  return ['employed', 'self_employed', 'business_owner'].includes(employmentStatus) ? [...base, 'income_proof'] : base;
}

/** Goal: decide whether the document pack is complete, current and fit to review. */
export const completenessAgent: Agent<CompletenessInput, CompletenessOutput> = {
  id: 'completeness',
  name: 'Document Completeness Agent',
  goal: 'Check that every required document is present, unexpired, properly dated and recent enough.',
  dependsOn: [],
  inputSchema: CompletenessInputSchema,
  outputSchema: CompletenessOutputSchema,
  describe() {
    return { id: this.id, name: this.name, goal: this.goal, dependsOn: this.dependsOn, input: 'applicant type, employment status, document list with dates, identity expiry', output: 'status, required / missing / expired / stale / invalid (future-dated or undated) documents, findings' };
  },
  async run(input, ctx) {
    const required = requiredDocuments(input.applicantType, input.employmentStatus);
    const findings: Finding[] = [];
    const missing: string[] = [];
    const expired: string[] = [];
    const stale: string[] = [];
    const invalid: string[] = [];

    for (const type of required) {
      const doc = input.documents.find((d) => d.type === type);
      if (!doc || !doc.provided) {
        missing.push(type);
        findings.push({ code: 'DOC_MISSING', severity: 'high', message: `Required document not provided: ${type.replace(/_/g, ' ')}.` });
        continue;
      }
      if (doc.expiryDate && doc.expiryDate < ctx.asOf) {
        expired.push(type);
        findings.push({ code: 'DOC_EXPIRED', severity: 'high', message: `${type.replace(/_/g, ' ')} expired on ${doc.expiryDate}.` });
      }
      const issued = type === 'proof_of_address' ? doc.issuedDate ?? input.proofOfAddressIssued : doc.issuedDate;
      if (issued && issued > ctx.asOf) {
        invalid.push(type);
        findings.push({ code: 'DOC_FUTURE_DATED', severity: 'high', message: `${type.replace(/_/g, ' ')} is dated ${issued}, after the business date ${ctx.asOf}.` });
        continue;
      }
      if (type === 'proof_of_address') {
        if (!issued) {
          invalid.push(type);
          findings.push({ code: 'DOC_UNDATED', severity: 'medium', message: 'Proof of address has no issue date, so its age cannot be checked.' });
        } else if (daysBetween(issued, ctx.asOf) > PROOF_OF_ADDRESS_MAX_AGE_DAYS) {
          stale.push(type);
          findings.push({ code: 'DOC_STALE', severity: 'medium', message: `Proof of address is older than ${PROOF_OF_ADDRESS_MAX_AGE_DAYS} days (issued ${issued}).` });
        }
      }
    }
    if (input.identityExpiry < ctx.asOf && !expired.includes('identity')) {
      expired.push('identity');
      findings.push({ code: 'ID_EXPIRED', severity: 'high', message: `Identity document expired on ${input.identityExpiry}.` });
    }

    const incomplete = missing.length + expired.length + stale.length + invalid.length > 0;
    if (!incomplete) findings.push({ code: 'PACK_COMPLETE', severity: 'info', message: 'All required documents are present, valid and recent.' });
    return { agent: 'completeness', status: incomplete ? 'incomplete' : 'complete', required, missing, expired, stale, invalid, findings, confidence: 0.95 };
  },
};
