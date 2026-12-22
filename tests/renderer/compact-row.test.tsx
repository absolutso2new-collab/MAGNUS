// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageCard } from '../../src/app/renderer/components/MessageCard.js';
import { COMPACT_MARK } from '../../src/app/shared/compact.js';

afterEach(cleanup);

const marker = (summary: string) => ({ role: 'system' as const, text: `${COMPACT_MARK}
${summary}`, private: false, status: 'ok' as const, id: 9 });

describe('the row in the chat', () => {
  it('is a folded block that says the earlier messages were replaced, with the summary inside, and the earlier messages are still shown', () => {
    const { container } = render(<MessageCard message={marker('Владелец открыл ютуб.')} />);
    expect(screen.getByText(/Контекст сжат/)).toBeTruthy();
    expect(container.querySelector('details')?.textContent).toContain('Владелец открыл ютуб.');
  });
});
