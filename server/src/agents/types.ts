import type { ZodType } from 'zod';
import type { AgentDescriptor, AgentId } from '@reviewer/shared';

export interface AgentContext {
  /** Business date used for expiry and staleness checks, injected so runs are reproducible. */
  asOf: string;
  signal?: AbortSignal;
}

/**
 * Every agent has an explicit goal, a typed input (a slice of the case, not the whole case) and a
 * typed output. The supervisor validates both. Agents return advice; they cannot execute actions.
 */
export interface Agent<I, O> {
  readonly id: AgentId;
  readonly name: string;
  readonly goal: string;
  readonly dependsOn: AgentId[];
  readonly inputSchema: ZodType<I>;
  readonly outputSchema: ZodType<O>;
  run(input: I, ctx: AgentContext): Promise<O>;
  describe(): AgentDescriptor;
}

/** Type-erased view the supervisor uses to run any agent through the same validated pipeline. */
export interface AnyAgent {
  readonly inputSchema: ZodType<unknown>;
  readonly outputSchema: ZodType<unknown>;
  run(input: unknown, ctx: AgentContext): Promise<unknown>;
}
