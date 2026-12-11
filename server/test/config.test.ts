import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT, businessDate, loadConfig } from '../src/config.js';

describe('configuration', () => {
  it('uses documented defaults when nothing is set', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ port: 4200, maxAttempts: 3, attemptTimeoutMs: 3000, runBudgetMs: 20000, allowFaults: true, explainer: 'template', asOfOverride: undefined });
    expect(c.dbPath).toBe(path.join(REPO_ROOT, 'server/data/reviewer.db'));
  });
  it('resolves a relative DB_PATH against the repository root, not the working directory', () => {
    expect(loadConfig({ DB_PATH: './server/data/reviewer.db' }).dbPath).toBe(path.join(REPO_ROOT, 'server/data/reviewer.db'));
  });
  it('treats a blank AS_OF_DATE as unset, so expiry checks use today instead of an empty date', () => {
    const c = loadConfig({ AS_OF_DATE: '' });
    expect(c.asOfOverride).toBeUndefined();
    expect(businessDate(c, new Date('2027-03-04T23:59:00Z'))).toBe('2027-03-04');
    expect(businessDate(loadConfig({ AS_OF_DATE: '2026-12-11' }))).toBe('2026-12-11');
  });
  it.each([
    ['AS_OF_DATE', '2026-13-01'],
    ['AS_OF_DATE', 'tomorrow'],
    ['AGENT_MAX_ATTEMPTS', 'abc'],
    ['AGENT_MAX_ATTEMPTS', '0'],
    ['RUN_BUDGET_MS', '-5'],
    ['ALLOW_FAULT_INJECTION', 'yes'],
    ['EXPLAINER', 'gpt'],
  ])('refuses to start with %s=%s', (key, value) => {
    expect(() => loadConfig({ [key]: value })).toThrow(new RegExp(`Invalid configuration: ${key}`));
  });
});
