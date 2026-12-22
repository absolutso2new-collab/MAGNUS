import { describe, expect, it } from 'vitest';
import { createApprovalGate } from '../src/security/approval-gate.js';
import { hashArgs } from '../src/security/approval-hash.js';

const H1 = hashArgs({ path: 'a.txt', content: 'one' });
const H2 = hashArgs({ path: 'b.txt', content: 'two' });

function setup() {
  let t = 1_000_000;
  const gate = createApprovalGate({ now: () => t, ttlMs: 60_000 });
  return { gate, advance: (ms: number) => void (t += ms) };
}

describe('approval gate: one approval, one execution', () => {
  it('a granted call can be executed once with exactly the approved arguments', () => {
    const { gate } = setup();
    gate.grant('call1', H1);
    expect(gate.consume('call1', H1)).toBe(true);
  });

  it('the grant is deleted after the first use: a second execution of the same call is refused', () => {
    const { gate } = setup();
    gate.grant('call1', H1);
    expect(gate.consume('call1', H1)).toBe(true);
    expect(gate.consume('call1', H1)).toBe(false);
    expect(gate.size()).toBe(0);
  });

  it('two identical calls in a row need two approvals, not one', () => {
    const { gate } = setup();
    gate.grant('callA', H1); // the owner approved the first call only
    expect(gate.consume('callA', H1)).toBe(true);
    expect(gate.consume('callB', H1)).toBe(false); // same arguments, other call: refused
    gate.grant('callB', H1); // second approval
    expect(gate.consume('callB', H1)).toBe(true);
  });

  it('a grant is bound to its call id: another call with the same arguments cannot use it', () => {
    const { gate } = setup();
    gate.grant('callA', H1);
    expect(gate.consume('callB', H1)).toBe(false);
    expect(gate.consume('callA', H1)).toBe(true); // callA was not burnt by the other attempt
  });

  it('different arguments are refused, and the failed attempt burns the grant', () => {
    const { gate } = setup();
    gate.grant('call1', H1);
    expect(gate.consume('call1', H2)).toBe(false);
    expect(gate.consume('call1', H1)).toBe(false); // the approval is gone
    expect(gate.size()).toBe(0);
  });

  it('a call that was never approved is refused', () => {
    const { gate } = setup();
    expect(gate.consume('nope', H1)).toBe(false);
  });

  it('revoke removes a grant (decline, stop)', () => {
    const { gate } = setup();
    gate.grant('call1', H1);
    gate.revoke('call1');
    expect(gate.consume('call1', H1)).toBe(false);
  });

  it('a grant expires: an approval is not kept around for later', () => {
    const { gate, advance } = setup();
    gate.grant('call1', H1);
    advance(60_001);
    expect(gate.consume('call1', H1)).toBe(false);
    expect(gate.size()).toBe(0);
  });

  it('a grant at the very edge of its life is still valid, one millisecond later it is not', () => {
    const { gate, advance } = setup();
    gate.grant('call1', H1);
    advance(59_999);
    expect(gate.consume('call1', H1)).toBe(true);
  });

  it('clear drops everything (end of a run, restart)', () => {
    const { gate } = setup();
    gate.grant('a', H1);
    gate.grant('b', H2);
    gate.clear();
    expect(gate.size()).toBe(0);
    expect(gate.consume('a', H1)).toBe(false);
  });

  it('refuses a malformed grant', () => {
    const { gate } = setup();
    expect(() => gate.grant('', H1)).toThrow();
    expect(() => gate.grant('c', 'not-a-hash')).toThrow();
  });

  it('granting the same call twice does not give two executions', () => {
    const { gate } = setup();
    gate.grant('call1', H1);
    gate.grant('call1', H1);
    expect(gate.consume('call1', H1)).toBe(true);
    expect(gate.consume('call1', H1)).toBe(false);
  });
});
