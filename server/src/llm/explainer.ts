import { z } from 'zod';
import type { RecommendationOutput } from '@reviewer/shared';

export interface ExplainInput {
  decision: RecommendationOutput['decision'];
  confidence: number;
  reasons: RecommendationOutput['reasons'];
  conditions: string[];
  degraded: boolean;
  risk: { score: number; level: string } | null;
}

export interface Explainer {
  readonly name: string;
  explain(input: ExplainInput): Promise<string>;
}

const verb = { approve: 'approving the application', reject: 'declining the application', refer: 'referring the case for manual review' } as const;

/** Deterministic explanation from the structured result. Default, needs no API key. */
export class TemplateExplainer implements Explainer {
  readonly name = 'template';
  async explain(i: ExplainInput): Promise<string> {
    const parts = [`Recommend ${verb[i.decision]} (confidence ${Math.round(i.confidence * 100)}%).`];
    if (i.degraded) parts.push('The automated analysis was incomplete, so the case is referred rather than decided.');
    if (i.risk) parts.push(`Risk score ${i.risk.score}/100 (${i.risk.level}).`);
    parts.push(`Basis: ${i.reasons.map((r) => r.message).join(' ')}`);
    if (i.conditions.length) parts.push(`Conditions: ${i.conditions.join(' ')}`);
    return parts.join(' ').slice(0, 1400);
  }
}

const LlmReplySchema = z.object({ explanation: z.string().min(10).max(1200) });

/**
 * Optional LLM narrative. It receives only structured results (no raw customer documents) and can only
 * produce text. It cannot alter the decision. Any failure falls back to the template.
 */
export class LlmExplainer implements Explainer {
  readonly name: string;
  private readonly fallback = new TemplateExplainer();
  constructor(private readonly opts: { apiKey: string; baseUrl: string; model: string; timeoutMs: number; fetchImpl?: typeof fetch }) {
    this.name = `llm:${opts.model}`;
  }

  async explain(i: ExplainInput): Promise<string> {
    if (!this.opts.apiKey) return this.fallback.explain(i);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(`${this.opts.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.apiKey}` },
        body: JSON.stringify({
          model: this.opts.model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'You write a short plain-English explanation of an onboarding recommendation for a compliance reviewer. Use ONLY the structured result provided. Do not change the decision or add facts. Reply as JSON {"explanation": string}.' },
            { role: 'user', content: JSON.stringify(i) },
          ],
        }),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const parsed = LlmReplySchema.parse(JSON.parse(body.choices?.[0]?.message?.content ?? ''));
      return parsed.explanation;
    } catch {
      return this.fallback.explain(i);
    } finally {
      clearTimeout(timer);
    }
  }
}
