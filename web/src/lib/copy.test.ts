import { describe, expect, it } from 'vitest';
import type { ItemView, Message } from '../api/types';
import { conversationText, messageText } from './copy';

const m = (seq: number, fields: Partial<Message> & Pick<Message, 'author' | 'event'>): Message => ({
  id: `m${seq}`,
  seq,
  at: seq,
  ...fields,
});

describe('messageText', () => {
  it("Claude's reply: its Markdown as written", () => {
    expect(
      messageText(m(2, { author: 'agent', event: 'reply', text: 'Use **Redis**.\n\n- a' })),
    ).toBe('Use **Redis**.\n\n- a');
  });

  it('your answer: what you picked, then what you wrote', () => {
    const answer = m(3, {
      author: 'human',
      event: 'reply',
      choices: [{ id: 'redis', label: 'Redis' }],
      other: 'or Valkey',
      text: 'Sessions only.',
    });
    expect(messageText(answer)).toBe('Redis\nor Valkey\nSessions only.');
  });

  it('pictures you pasted are counted: they are not text', () => {
    const picture = { id: 'a', name: 'image.png', mime: 'image/png', size: 1 };
    const answer = m(3, { author: 'human', event: 'reply', attachments: [picture] });
    expect(messageText(answer)).toBe('[1 picture]');
    const two = { ...answer, text: 'Like this.', attachments: [picture, picture] };
    expect(messageText(two)).toBe('[2 pictures]\nLike this.');
  });

  it('a verdict with no words says the verdict', () => {
    expect(messageText(m(3, { author: 'human', event: 'reply', verdict: 'approve' }))).toBe(
      'Approved',
    );
  });
});

describe('conversationText', () => {
  it('includes what Claude suggests and what happens after you answer', () => {
    const item = {
      title: 'Cart?',
      recommendation: 'Merge them.',
      impact: 'I delete the other path.',
      thread: [],
    } as unknown as ItemView;
    expect(conversationText(item)).toBe(
      '# Cart?\n\nClaude suggests: Merge them.\nAfter you answer: I delete the other path.\n\n---\n',
    );
  });

  it('the question, its options, then who said what, as Markdown', () => {
    const item = {
      title: 'Which **cache**?',
      background: 'Sessions are slow.',
      options: [
        { id: 'redis', label: 'Redis', description: 'Fast, one more service' },
        { id: 'pg', label: 'Postgres' },
      ],
      thread: [
        m(1, { author: 'agent', event: 'post' }),
        m(2, { author: 'human', event: 'reply', choices: [{ id: 'redis', label: 'Redis' }] }),
        m(3, { author: 'agent', event: 'reply', text: 'On it.' }),
        m(4, { author: 'agent', event: 'resolve_propose', text: 'Redis is in.' }),
      ],
    } as unknown as ItemView;
    expect(conversationText(item)).toBe(
      [
        '# Which cache?',
        '',
        'Sessions are slow.',
        '',
        'Options:',
        '- Redis: Fast, one more service',
        '- Postgres',
        '',
        '---',
        '',
        '**You:**',
        'Redis',
        '',
        '**Claude:**',
        'On it.',
        '',
        '_Claude proposed resolving this_: Redis is in.',
        '',
      ].join('\n'),
    );
  });
});
