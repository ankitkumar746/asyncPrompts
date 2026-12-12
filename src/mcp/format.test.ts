import { describe, expect, it } from 'vitest';
import { SessionStore } from '../core/store.js';
import { formatHumanEvent } from './format.js';

describe('a message from the prompt bar, as Claude reads it', () => {
  it('says it is a new request and how to answer it', () => {
    const store = new SessionStore({ session: { id: 's', name: 'shop', delivery: 'poll' } });
    const { item, message } = store.postPrompt('abcdef12-xyz', { text: 'Add CSV export' });
    const text = formatHumanEvent(item, message, 'ack-1');
    expect(text).toContain(`[${item.id}] Message from the human  (prompt)`);
    expect(text).toContain('Treat it as a new request');
    expect(text).toContain('> Add CSV export');
    expect(text).toContain(`reply(item_id="${item.id}", channel_ack="ack-1", …)`);
    // Without an ack (a tool result), none is shown.
    expect(formatHumanEvent(item, message)).not.toContain('channel_ack');
  });
});
