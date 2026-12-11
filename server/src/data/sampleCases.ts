import type { OnboardingCase } from '@reviewer/shared';

/** All data below is synthetic. Names, numbers and addresses are fictional. Business date for the demo: 2026-12-11. */
const individual = (over: Partial<OnboardingCase> & Pick<OnboardingCase, 'id' | 'title'>): OnboardingCase => ({
  applicantType: 'individual',
  customer: { fullName: 'Priya Nair', dateOfBirth: '1992-04-18', nationality: 'Indian', residenceCountry: 'India', pepDeclared: false },
  identity: { documentType: 'passport', documentNumber: 'ZX1049922', nameOnDocument: 'Priya Nair', dateOfBirthOnDocument: '1992-04-18', expiryDate: '2031-03-02', issuingCountry: 'India' },
  address: {
    declared: { line1: '21 Lake View Road', city: 'Pune', postcode: '411001', country: 'India' },
    proof: { type: 'utility_bill', addressOnDocument: '21 Lake View Road, Pune 411001, India', issuedDate: '2026-11-02' },
  },
  employment: { status: 'employed', employer: 'Fictional Systems Pvt Ltd', annualIncome: 2_400_000, sourceOfFunds: 'Salary' },
  documents: [
    { type: 'identity', provided: true, expiryDate: '2031-03-02' },
    { type: 'proof_of_address', provided: true, issuedDate: '2026-11-02' },
    { type: 'income_proof', provided: true, issuedDate: '2026-11-30' },
  ],
  riskIndicators: { sanctionsScreening: 'clear', adverseMedia: false, highRiskCountryExposure: false, expectedMonthlyVolume: 150_000, productRequested: 'Savings Account', channel: 'online' },
  ...over,
});

export const SAMPLE_CASES: OnboardingCase[] = [
  individual({ id: 'CASE-001', title: 'Clean salaried individual (expected: approve)' }),

  individual({
    id: 'CASE-002',
    title: 'Date of birth and house number mismatch (expected: refer)',
    customer: { fullName: 'Rahul Kumar Verma', dateOfBirth: '1990-07-12', nationality: 'Indian', residenceCountry: 'India', pepDeclared: false },
    identity: { documentType: 'national_id', documentNumber: 'NID-77310045', nameOnDocument: 'Rahul K. Verma', dateOfBirthOnDocument: '1990-07-21', expiryDate: '2030-01-15', issuingCountry: 'India' },
    address: {
      declared: { line1: '41 Park Street', city: 'Mumbai', postcode: '400001', country: 'India' },
      proof: { type: 'bank_statement', addressOnDocument: '14 Park Street, Mumbai 400001, India', issuedDate: '2026-10-20' },
    },
    employment: { status: 'self_employed', annualIncome: 1_800_000, sourceOfFunds: 'Consulting income' },
    documents: [
      { type: 'identity', provided: true, expiryDate: '2030-01-15' },
      { type: 'proof_of_address', provided: true, issuedDate: '2026-10-20' },
      { type: 'income_proof', provided: true, issuedDate: '2026-11-15' },
    ],
    riskIndicators: { sanctionsScreening: 'clear', adverseMedia: false, highRiskCountryExposure: false, expectedMonthlyVolume: 220_000, productRequested: 'Current Account', channel: 'branch' },
  }),

  individual({
    id: 'CASE-003',
    title: 'Expired ID and missing proof of address (expected: refer)',
    customer: { fullName: 'Sana Khan', dateOfBirth: '1988-11-03', nationality: 'Indian', residenceCountry: 'India', pepDeclared: false },
    identity: { documentType: 'driving_licence', documentNumber: 'DL-0420110099871', nameOnDocument: 'Sana Khan', dateOfBirthOnDocument: '1988-11-03', expiryDate: '2026-05-30', issuingCountry: 'India' },
    address: { declared: { line1: '8 Orchid Residency, Baner', city: 'Pune', postcode: '411045', country: 'India' } },
    documents: [
      { type: 'identity', provided: true, expiryDate: '2026-05-30' },
      { type: 'proof_of_address', provided: false },
      { type: 'income_proof', provided: true, issuedDate: '2026-11-10' },
    ],
    riskIndicators: { sanctionsScreening: 'clear', adverseMedia: false, highRiskCountryExposure: false, expectedMonthlyVolume: 90_000, productRequested: 'Savings Account', channel: 'branch' },
  }),

  individual({
    id: 'CASE-004',
    title: 'PEP with potential sanctions match and adverse media (expected: refer, high risk)',
    customer: { fullName: 'Vikram Rao', dateOfBirth: '1971-02-09', nationality: 'Indian', residenceCountry: 'India', pepDeclared: true },
    identity: { documentType: 'passport', documentNumber: 'PP5528810', nameOnDocument: 'Vikram Rao', dateOfBirthOnDocument: '1971-02-09', expiryDate: '2029-09-09', issuingCountry: 'India' },
    address: {
      declared: { line1: '5 Hillcrest Avenue', city: 'Bengaluru', postcode: '560001', country: 'India' },
      proof: { type: 'utility_bill', addressOnDocument: '5 Hillcrest Avenue, Bengaluru 560001, India', issuedDate: '2026-11-18' },
    },
    employment: { status: 'business_owner', annualIncome: 9_000_000, sourceOfFunds: 'Business profits' },
    documents: [
      { type: 'identity', provided: true, expiryDate: '2029-09-09' },
      { type: 'proof_of_address', provided: true, issuedDate: '2026-11-18' },
      { type: 'income_proof', provided: true, issuedDate: '2026-11-25' },
    ],
    riskIndicators: { sanctionsScreening: 'potential_match', adverseMedia: true, highRiskCountryExposure: false, expectedMonthlyVolume: 8_000_000, productRequested: 'Current Account', channel: 'branch' },
  }),

  individual({
    id: 'CASE-005',
    title: 'Confirmed sanctions match (expected: reject, never automatic)',
    customer: { fullName: 'Dmitri Volkanov', dateOfBirth: '1980-06-30', nationality: 'Fictionia', residenceCountry: 'India', pepDeclared: false },
    identity: { documentType: 'passport', documentNumber: 'FX9900123', nameOnDocument: 'Dmitri Volkanov', dateOfBirthOnDocument: '1980-06-30', expiryDate: '2030-12-01', issuingCountry: 'Fictionia' },
    address: {
      declared: { line1: '12 Marine Drive', city: 'Mumbai', postcode: '400020', country: 'India' },
      proof: { type: 'lease', addressOnDocument: '12 Marine Drive, Mumbai 400020, India', issuedDate: '2026-09-25' },
    },
    employment: { status: 'self_employed', annualIncome: 3_000_000, sourceOfFunds: 'Trading' },
    documents: [
      { type: 'identity', provided: true, expiryDate: '2030-12-01' },
      { type: 'proof_of_address', provided: true, issuedDate: '2026-09-25' },
      { type: 'income_proof', provided: true, issuedDate: '2026-11-01' },
    ],
    riskIndicators: { sanctionsScreening: 'confirmed_match', adverseMedia: true, highRiskCountryExposure: true, expectedMonthlyVolume: 600_000, productRequested: 'Current Account', channel: 'agent' },
  }),

  {
    id: 'CASE-006',
    title: 'Company with small registry name variance (expected: approve with conditions)',
    applicantType: 'company',
    customer: { fullName: 'Meera Joshi', dateOfBirth: '1985-09-14', nationality: 'Indian', residenceCountry: 'India', pepDeclared: false },
    identity: { documentType: 'national_id', documentNumber: 'NID-33120987', nameOnDocument: 'Meera Joshi', dateOfBirthOnDocument: '1985-09-14', expiryDate: '2032-04-10', issuingCountry: 'India' },
    address: {
      declared: { line1: '3 Industrial Estate, Phase 2', city: 'Pune', postcode: '411019', country: 'India' },
      proof: { type: 'bank_statement', addressOnDocument: '3 Industrial Estate Phase 2, Pune 411019, India', issuedDate: '2026-11-05' },
    },
    employment: { status: 'business_owner', annualIncome: 30_000_000, sourceOfFunds: 'Export sales' },
    company: {
      legalName: 'Orchid Exports Private Limited',
      registryName: 'Orchid Export Private Limited',
      registrationNumber: 'U74999MH2016PTC000123',
      incorporationDate: '2016-05-20',
      directors: ['Meera Joshi', 'Arjun Rao'],
      registryDirectors: ['Joshi, Meera', 'Arjun Rao'],
    },
    documents: [
      { type: 'identity', provided: true, expiryDate: '2032-04-10' },
      { type: 'proof_of_address', provided: true, issuedDate: '2026-11-05' },
      { type: 'company_registration', provided: true, issuedDate: '2016-05-20' },
      { type: 'director_ids', provided: true },
      { type: 'ubo_declaration', provided: true, issuedDate: '2026-11-20' },
    ],
    riskIndicators: { sanctionsScreening: 'clear', adverseMedia: false, highRiskCountryExposure: false, expectedMonthlyVolume: 1_200_000, productRequested: 'Business Current Account', channel: 'branch' },
  },
];
