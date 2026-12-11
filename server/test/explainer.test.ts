import { describe, expect, it } from 'vitest';
import { LlmExplainer, TemplateExplainer, type ExplainInput } from '../src/llm/explainer.js';

const input: ExplainInput = { decision: 'refer', confidence: 0.88, reasons: [{ agent: 'completeness', code: 'DOC_MISSING', message: 'Proof of address missing.' }], conditions: ['Request the missing documents.'], degraded: false, risk: { score: 0, level: 'low' } };
const reply = (content: string, status = 200) => (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status })) as unknown as typeof fetch;
const opts = { apiKey: 'k', baseUrl: 'http://x/v1', model: 'm', timeoutMs: 500 };

describe('explainers', () => {
  it('template explanation states the decision and the basis', async () => {
    const t = await new TemplateExplainer().explain(input);
    expect(t).toMatch(/referring the case/);
    expect(t).toMatch(/Proof of address missing/);
  });
  it('uses the LLM text when valid and falls back to the template on bad output, errors or no key', async () => {
    expect(await new LlmExplainer({ ...opts, fetchImpl: reply(JSON.stringify({ explanation: 'Referred because proof of address is missing.' })) }).explain(input)).toBe('Referred because proof of address is missing.');
    for (const impl of [reply('not json'), reply('{"explanation":"x"}'), reply('{}', 500)]) {
      expect(await new LlmExplainer({ ...opts, fetchImpl: impl }).explain(input)).toMatch(/referring the case/);
    }
    expect(await new LlmExplainer({ ...opts, apiKey: '' }).explain(input)).toMatch(/referring the case/);
  });
});
