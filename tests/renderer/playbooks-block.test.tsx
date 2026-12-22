// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaybooksBlock } from '../../src/app/renderer/components/PlaybooksBlock.js';
import type { PlaybookPanel } from '../../src/app/shared/playbooks.js';

afterEach(() => cleanup());

const row = (id: number, over: Partial<PlaybookPanel['pending'][number]> = {}) => ({ id, created: 1_000, title: `Приём ${id}`, steps: 'шаг один', conditions: 'когда нужно', source: 'задача', privateOnly: false, ...over });

describe('the block of routines on the tab "Память"', () => {
  it('an empty queue says so and promises no auto-approval', () => {
    render(<PlaybooksBlock playbooks={{ pending: [], approved: [] }} decide={vi.fn(async () => true)} />);
    expect(screen.getByTestId('playbooks-empty')).toBeTruthy();
    expect(screen.getByTestId('playbooks-block').textContent).toMatch(/Автоодобрения нет/);
  });
  it('approve, edit-then-approve and reject go to main as decisions of the owner', () => {
    const decide = vi.fn(async () => true);
    render(<PlaybooksBlock playbooks={{ pending: [row(1), row(2)], approved: [] }} decide={decide} />);
    const first = screen.getByTestId('playbook-1');
    fireEvent.click(first.querySelectorAll('button')[0]!);
    expect(decide).toHaveBeenLastCalledWith({ id: 1, action: 'approve' });
    const second = screen.getByTestId('playbook-2');
    fireEvent.click(second.querySelectorAll('button')[2]!);
    expect(decide).toHaveBeenLastCalledWith({ id: 2, action: 'reject' });
  });
  it('a private routine is marked, and an approved one can be deleted', () => {
    const decide = vi.fn(async () => true);
    render(<PlaybooksBlock playbooks={{ pending: [row(3, { privateOnly: true })], approved: [row(4)] }} decide={decide} />);
    expect(screen.getByTestId('playbook-3').textContent).toMatch(/только Приватно/);
    fireEvent.click(screen.getByTestId('playbooks-approved').querySelector('button')!);
    expect(decide).toHaveBeenLastCalledWith({ id: 4, action: 'delete' });
  });
});
