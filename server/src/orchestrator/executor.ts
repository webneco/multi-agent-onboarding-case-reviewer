import type { ActionRecord, ActionType, Decision } from '@reviewer/shared';

export class ExecutionBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutionBlockedError';
  }
}

export interface ActionRequest {
  type: ActionType;
  caseId: string;
  authorization?: { kind: 'auto_policy' | 'human'; ref: string };
  /** True when the risk agent raised a hard stop (confirmed sanctions match). Callers must state it explicitly. */
  hardStop: boolean;
  note: string;
}

export const ACTION_FOR: Record<Decision, ActionType> = { approve: 'OPEN_ACCOUNT', reject: 'DECLINE_APPLICATION', refer: 'REQUEST_MORE_INFORMATION' };

/**
 * The only component that can change business state. Agents never import it: they return
 * recommendations, and an action needs an explicit authorization from the policy gate or a human.
 * Hard guards live here as the last line of defence, independent of the policy gate:
 *  - no authorization, no execution
 *  - an automatic policy may only open accounts, never decline or refuse
 *  - no account is ever opened on a hard stop (confirmed sanctions match), whoever authorises it
 * This build records the action in the audit trail; a real system would call core banking here.
 */
export class ActionExecutor {
  execute(req: ActionRequest, now: Date): ActionRecord {
    if (!req.authorization) throw new ExecutionBlockedError('Action has no authorization.');
    if (req.authorization.kind === 'auto_policy' && req.type !== 'OPEN_ACCOUNT') throw new ExecutionBlockedError('Automatic policy may only approve. Declines and referrals need a human.');
    if (req.authorization.kind === 'human' && req.authorization.ref.trim().length < 2) throw new ExecutionBlockedError('Human authorization needs a reviewer reference.');
    if (req.type === 'OPEN_ACCOUNT' && req.hardStop) throw new ExecutionBlockedError('A hard stop (confirmed sanctions match) was raised. No account can be opened, even with human authorization.');
    return { type: req.type, status: 'executed', authorization: req.authorization, executedAt: now.toISOString(), note: req.note };
  }
}
