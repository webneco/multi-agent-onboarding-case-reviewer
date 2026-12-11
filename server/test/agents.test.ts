import { describe, expect, it } from 'vitest';
import { completenessAgent } from '../src/agents/completeness.js';
import { identityAgent } from '../src/agents/identity.js';
import { riskAgent } from '../src/agents/risk.js';
import { ageOn, comparePerson, compareAddress, compareOrg } from '../src/agents/text.js';
import { AS_OF, caseById } from './helpers.js';

const ctx = { asOf: AS_OF };
const slices = (id: string) => {
  const c = caseById(id);
  return {
    c,
    completeness: { applicantType: c.applicantType, employmentStatus: c.employment.status, identityExpiry: c.identity.expiryDate, proofOfAddressIssued: c.address.proof?.issuedDate, documents: c.documents },
    identity: {
      customer: { fullName: c.customer.fullName, dateOfBirth: c.customer.dateOfBirth },
      identity: { nameOnDocument: c.identity.nameOnDocument, dateOfBirthOnDocument: c.identity.dateOfBirthOnDocument },
      declaredAddress: `${c.address.declared.line1}, ${c.address.declared.city} ${c.address.declared.postcode}, ${c.address.declared.country}`,
      addressOnProof: c.address.proof?.addressOnDocument,
      company: c.company && { legalName: c.company.legalName, registryName: c.company.registryName, directors: c.company.directors, registryDirectors: c.company.registryDirectors },
    },
    risk: {
      pepDeclared: c.customer.pepDeclared,
      employmentStatus: c.employment.status,
      annualIncome: c.employment.annualIncome,
      sourceOfFunds: c.employment.sourceOfFunds,
      indicators: { ...c.riskIndicators },
    },
  };
};

describe('text matching', () => {
  it('treats reordered names as a match and initials as a variance', () => {
    expect(comparePerson('Meera Joshi', 'Joshi, Meera').status).toBe('match');
    expect(comparePerson('Rahul Kumar Verma', 'Rahul K. Verma').status).toBe('variance');
    expect(comparePerson('Rahul Verma', 'Anita Desai').status).toBe('mismatch');
  });
  it('treats a changed house number as a mismatch even when the text is very similar', () => {
    expect(compareAddress('41 Park Street, Mumbai 400001', '14 Park Street, Mumbai 400001').status).toBe('mismatch');
    expect(compareAddress('3 Industrial Estate, Phase 2, Pune', '3 Industrial Estate Phase 2, Pune').status).toBe('match');
  });
  it('treats swapped flat and house numbers as a mismatch, not a match', () => {
    expect(compareAddress('Flat 2, 12 Lake View Road, Pune 411001', 'Flat 12, 2 Lake View Road, Pune 411001').status).toBe('mismatch');
    expect(compareAddress('12 Lake View Rd, Pune 411001', '12 Lake View Road Pune 411001').status).toBe('match');
  });
  it('computes age on the business date, turning 18 exactly on the birthday', () => {
    expect(ageOn('2008-12-11', '2026-12-11')).toBe(18);
    expect(ageOn('2008-12-12', '2026-12-11')).toBe(17);
    expect(ageOn('2031-01-01', '2026-12-11')).toBeLessThan(0);
  });
  it('normalises company suffixes', () => {
    expect(compareOrg('Orchid Exports Pvt. Ltd.', 'ORCHID EXPORTS PRIVATE LIMITED').status).toBe('match');
    expect(compareOrg('Orchid Exports Private Limited', 'Orchid Export Private Limited').status).toBe('variance');
  });
});

describe('Document Completeness Agent', () => {
  it('passes a complete pack', async () => {
    const out = await completenessAgent.run(slices('CASE-001').completeness, ctx);
    expect(out.status).toBe('complete');
  });
  it('flags missing proof of address and an expired identity document', async () => {
    const out = await completenessAgent.run(slices('CASE-003').completeness, ctx);
    expect(out.status).toBe('incomplete');
    expect(out.missing).toEqual(['proof_of_address']);
    expect(out.expired).toContain('identity');
  });
  it('flags a stale proof of address (older than 90 days)', async () => {
    const s = slices('CASE-001').completeness;
    s.documents = s.documents.map((d) => (d.type === 'proof_of_address' ? { ...d, issuedDate: '2026-06-01' } : d));
    expect((await completenessAgent.run(s, ctx)).stale).toEqual(['proof_of_address']);
  });
  it('flags a proof of address issued after the business date as invalid, not fresh', async () => {
    const s = slices('CASE-001').completeness;
    s.documents = s.documents.map((d) => (d.type === 'proof_of_address' ? { ...d, issuedDate: '2030-01-01' } : d));
    const out = await completenessAgent.run(s, ctx);
    expect(out).toMatchObject({ status: 'incomplete', invalid: ['proof_of_address'] });
    expect(out.findings.map((f) => f.code)).toContain('DOC_FUTURE_DATED');
  });
  it('flags a proof of address with no issue date anywhere instead of skipping the age check', async () => {
    const s = slices('CASE-001').completeness;
    s.proofOfAddressIssued = undefined;
    s.documents = s.documents.map((d) => (d.type === 'proof_of_address' ? { type: d.type, provided: true } : d));
    const out = await completenessAgent.run(s, ctx);
    expect(out).toMatchObject({ status: 'incomplete', invalid: ['proof_of_address'] });
    expect(out.findings.map((f) => f.code)).toContain('DOC_UNDATED');
  });
  it('requires company documents for companies', async () => {
    const out = await completenessAgent.run(slices('CASE-006').completeness, ctx);
    expect(out.required).toEqual(expect.arrayContaining(['company_registration', 'director_ids', 'ubo_declaration']));
  });
  it('output always satisfies its own contract', async () => {
    const out = await completenessAgent.run(slices('CASE-003').completeness, ctx);
    expect(completenessAgent.outputSchema.safeParse(out).success).toBe(true);
  });
});

describe('Identity Consistency Agent', () => {
  it('is consistent for a clean case', async () => {
    expect((await identityAgent.run(slices('CASE-001').identity, ctx)).overall).toBe('consistent');
  });
  it('is inconsistent when DOB and house number differ', async () => {
    const out = await identityAgent.run(slices('CASE-002').identity, ctx);
    expect(out.overall).toBe('inconsistent');
    expect(out.checks.filter((c) => c.status === 'mismatch').map((c) => c.field).sort()).toEqual(['Address', 'Date of birth']);
  });
  it('reports a minor variance for the company registry name and matches reordered directors', async () => {
    const out = await identityAgent.run(slices('CASE-006').identity, ctx);
    expect(out.overall).toBe('minor_variance');
    expect(out.checks.find((c) => c.field === 'Director Meera Joshi')!.status).toBe('match');
  });
  it.each([
    ['born after the business date', '2031-01-01'],
    ['a minor', '2020-01-01'],
  ])('fails the age check for an applicant %s', async (_label, dob) => {
    const s = slices('CASE-001').identity;
    s.customer.dateOfBirth = dob;
    s.identity.dateOfBirthOnDocument = dob;
    const out = await identityAgent.run(s, ctx);
    expect(out.overall).toBe('inconsistent');
    expect(out.checks.find((c) => c.field === 'Age')?.status).toBe('mismatch');
    expect(out.findings.map((f) => f.code)).toContain('AGE_NOT_ELIGIBLE');
  });
  it('does not guess when no proof of address data exists', async () => {
    const out = await identityAgent.run(slices('CASE-003').identity, ctx);
    expect(out.checks.find((c) => c.field === 'Address')!.status).toBe('not_checked');
  });
});

describe('Risk Indicator Agent', () => {
  it('scores a clean case low with no factors', async () => {
    const out = await riskAgent.run(slices('CASE-001').risk, ctx);
    expect(out).toMatchObject({ score: 0, level: 'low', hardStop: false, factors: [] });
  });
  it('every point of the score is explained by a factor', async () => {
    const out = await riskAgent.run(slices('CASE-004').risk, ctx);
    expect(out.score).toBe(Math.min(100, out.factors.reduce((s, f) => s + f.points, 0)));
    expect(out.level).toBe('critical');
    expect(out.factors.map((f) => f.code)).toEqual(expect.arrayContaining(['SANCTIONS_POTENTIAL', 'PEP', 'ADVERSE_MEDIA', 'HIGH_VOLUME']));
  });
  it('a declared income of zero does not skip the volume-vs-income check', async () => {
    const s = slices('CASE-001').risk;
    s.annualIncome = 0;
    s.indicators.expectedMonthlyVolume = 900_000;
    expect((await riskAgent.run(s, ctx)).factors.map((f) => f.code)).toContain('VOLUME_VS_INCOME');
  });
  it('flags an income-earning customer who declares no income', async () => {
    const s = slices('CASE-001').risk;
    s.annualIncome = undefined;
    const out = await riskAgent.run(s, ctx);
    expect(out.factors.map((f) => f.code)).toEqual(['INCOME_NOT_DECLARED']);
    expect(out.score).toBe(10);
  });
  it('a confirmed sanctions match is a hard stop', async () => {
    const out = await riskAgent.run(slices('CASE-005').risk, ctx);
    expect(out.hardStop).toBe(true);
    expect(out.level).toBe('critical');
  });
});
