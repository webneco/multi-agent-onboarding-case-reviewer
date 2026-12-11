import type { OnboardingCase } from '@reviewer/shared';

const Row = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div className="kv">
    <span className="muted">{k}</span>
    <span>{v}</span>
  </div>
);

export function CasePanel({ c }: { c: OnboardingCase }) {
  const a = c.address.declared;
  return (
    <section className="card">
      <h3>{c.title}</h3>
      <div className="grid">
        <div>
          <h4>Customer</h4>
          <Row k="Name" v={c.customer.fullName} />
          <Row k="Date of birth" v={c.customer.dateOfBirth} />
          <Row k="Nationality" v={c.customer.nationality} />
          <Row k="PEP declared" v={c.customer.pepDeclared ? 'Yes' : 'No'} />
        </div>
        <div>
          <h4>Identity document</h4>
          <Row k="Type" v={c.identity.documentType.replace('_', ' ')} />
          <Row k="Name on document" v={c.identity.nameOnDocument} />
          <Row k="DOB on document" v={c.identity.dateOfBirthOnDocument} />
          <Row k="Expires" v={c.identity.expiryDate} />
        </div>
        <div>
          <h4>Address</h4>
          <Row k="Declared" v={`${a.line1}, ${a.city} ${a.postcode}`} />
          <Row k="On proof" v={c.address.proof ? c.address.proof.addressOnDocument : <span className="muted">no proof data</span>} />
        </div>
        <div>
          <h4>Employment</h4>
          <Row k="Status" v={c.employment.status.replace('_', ' ')} />
          <Row k="Source of funds" v={c.employment.sourceOfFunds} />
          {c.employment.annualIncome !== undefined && <Row k="Annual income" v={c.employment.annualIncome.toLocaleString('en-IN')} />}
        </div>
        {c.company && (
          <div>
            <h4>Company</h4>
            <Row k="Legal name" v={c.company.legalName} />
            <Row k="Registry name" v={c.company.registryName} />
            <Row k="Directors" v={c.company.directors.join(', ')} />
            <Row k="Registry directors" v={c.company.registryDirectors.join(', ')} />
          </div>
        )}
        <div>
          <h4>Documents</h4>
          {c.documents.map((d) => (
            <Row key={d.type} k={d.type.replace(/_/g, ' ')} v={d.provided ? <span className="ok">provided</span> : <span className="bad">missing</span>} />
          ))}
        </div>
        <div>
          <h4>Risk indicators</h4>
          <Row k="Sanctions screening" v={c.riskIndicators.sanctionsScreening.replace('_', ' ')} />
          <Row k="Adverse media" v={c.riskIndicators.adverseMedia ? 'Yes' : 'No'} />
          <Row k="High-risk country" v={c.riskIndicators.highRiskCountryExposure ? 'Yes' : 'No'} />
          <Row k="Expected monthly volume" v={c.riskIndicators.expectedMonthlyVolume.toLocaleString('en-IN')} />
          <Row k="Channel" v={c.riskIndicators.channel} />
        </div>
      </div>
    </section>
  );
}
