import { describe, expect, it } from 'vitest';
import type { ItemView, Message } from '../api/types';
import { settledAnswer } from './settled';

const message = (seq: number, over: Partial<Message>): Message => ({
  id: `m${seq}`,
  seq,
  author: 'agent',
  event: 'reply',
  at: seq,
  ...over,
});
const post = message(1, { event: 'post' });
const picked = message(2, { author: 'human', choices: [{ id: 'a', label: 'Stripe' }] });
const card = (kind: ItemView['kind'], ...thread: Message[]) => ({
  kind,
  thread: [post, ...thread],
});

describe('settledAnswer', () => {
  it('names what you picked, also once Claude has written again', () => {
    expect(settledAnswer(card('single_choice'))).toBeNull();
    expect(settledAnswer(card('single_choice', picked))).toBe('You picked: Stripe');
    const reply = message(3, { text: 'Built. Does it work?', changes: ['title', 'priority'] });
    expect(settledAnswer(card('single_choice', picked, reply))).toBe('You picked: Stripe');
  });

  it('names every option and what you typed under Other', () => {
    const many = message(2, {
      author: 'human',
      choices: [
        { id: 'a', label: 'Stripe' },
        { id: 'b', label: 'Adyen' },
      ],
      other: 'PayPal',
    });
    expect(settledAnswer(card('multi_choice', many))).toBe('You picked: Stripe, Adyen, PayPal');
  });

  it.each(['options', 'allowOther'])('is over when Claude changes the %s', (change) => {
    const asks = message(3, { changes: [change] });
    expect(settledAnswer(card('single_choice', picked, asks))).toBeNull();
    const again = message(4, { author: 'human', choices: [{ id: 'b', label: 'Adyen' }] });
    expect(settledAnswer(card('single_choice', picked, asks, again))).toBe('You picked: Adyen');
  });

  it('stays when you only write a message after it', () => {
    const note = message(3, { author: 'human', text: 'Be quick' });
    expect(settledAnswer(card('single_choice', picked, note))).toBe('You picked: Stripe');
  });

  it('says what you decided on a suggestion, until Claude rewrites it', () => {
    const yes = message(2, { author: 'human', verdict: 'approve' });
    const no = message(2, { author: 'human', verdict: 'reject' });
    expect(settledAnswer(card('suggestion', yes))).toBe('You approved this');
    expect(settledAnswer(card('suggestion', no))).toBe('You rejected this');
    expect(settledAnswer(card('suggestion', yes, message(3, { changes: ['priority'] })))).toBe(
      'You approved this',
    );
    expect(settledAnswer(card('suggestion', yes, message(3, { changes: ['body'] })))).toBeNull();
  });

  it('is nothing for cards without options', () => {
    const ok = message(2, { author: 'human', verdict: 'acknowledge' });
    expect(settledAnswer(card('result', ok))).toBeNull();
    expect(settledAnswer(card('question', message(2, { author: 'human', text: 'x' })))).toBeNull();
  });
});
