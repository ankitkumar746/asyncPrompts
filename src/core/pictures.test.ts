/** Pictures the human pastes: held from the paste on, sent with an answer. */
import { describe, expect, it } from 'vitest';
import { PNG } from '../test/fixtures.js';
import { UNSENT_MS } from './attachments.js';
import { SessionStore, type StoreEvent } from './store.js';

function setup() {
  let now = 1_000_000;
  const store = new SessionStore({
    session: { id: 's', name: 'n', delivery: 'poll' },
    now: () => now,
  });
  store.postItems(
    [
      { id: 'q', kind: 'question', title: 'Which one?' },
      { id: 'r', kind: 'suggestion', title: 'Do it?' },
    ],
    's',
  );
  const events: StoreEvent['type'][] = [];
  store.subscribe((e) => events.push(e.type));
  return { store, events, pass: (ms: number) => (now += ms) };
}

describe('pasted pictures', () => {
  it('a picture alone is an answer; the message names it as the store knows it', () => {
    const { store } = setup();
    const picture = store.addPicture('image.png', PNG);
    const { item, message } = store.humanReply('q', { attachments: [picture.id], clientId: 'c' });
    expect(message).toMatchObject({ author: 'human', delivery: 'pending' });
    expect(message.attachments).toEqual([
      { id: picture.id, name: 'image.png', mime: 'image/png', size: PNG.byteLength },
    ]);
    expect(item.thread.at(-1)?.attachments).toHaveLength(1);
  });

  it('adding and removing one is told to listeners, so it gets saved', () => {
    const { store, events } = setup();
    const { id } = store.addPicture('image.png', PNG);
    store.removePicture(id);
    expect(events).toEqual(['pictures', 'pictures']);
    expect(store.attachments.has(id)).toBe(false);
    store.removePicture(id); // already gone
    expect(events).toHaveLength(2);
  });

  it('a sent picture stays: it can be neither removed nor sent again', () => {
    const { store } = setup();
    const { id } = store.addPicture('image.png', PNG);
    store.humanReply('q', { attachments: [id], clientId: 'c1' });
    store.removePicture(id);
    expect(store.attachments.has(id)).toBe(true);
    expect(() => store.humanReply('q', { attachments: [id], clientId: 'c2' })).toThrow(
      /Paste it again/,
    );
    // The same answer once more (a retry) is still only a repeat.
    expect(store.humanReply('q', { attachments: [id], clientId: 'c1' }).duplicate).toBe(true);
  });

  it("Claude's own images can't be sent as the human's, and an unknown one changes nothing", () => {
    const { store } = setup();
    const claudes = store.attachments.add('chart.png', PNG);
    const before = store.get('q');
    for (const id of [claudes.id, 'f'.repeat(32)]) {
      expect(() => store.humanReply('q', { text: 'x', attachments: [id] })).toThrow(
        /Paste it again/,
      );
    }
    expect(store.get('q')).toEqual(before);
  });

  it('a refused answer leaves its pictures unsent, so they can go with the next try', () => {
    const { store } = setup();
    const { id } = store.addPicture('image.png', PNG);
    expect(() =>
      store.humanReply('q', { attachments: [id], revision: 'older', clientId: 'c1' }),
    ).toThrow(/rewrote/);
    expect(store.humanReply('q', { attachments: [id], clientId: 'c2' }).duplicate).toBe(false);
  });

  it('the same verdict again with a picture is a new answer, not a repeat', () => {
    const { store } = setup();
    store.humanReply('r', { verdict: 'approve', clientId: 'c1' });
    const { id } = store.addPicture('image.png', PNG);
    const again = store.humanReply('r', { verdict: 'approve', attachments: [id], clientId: 'c2' });
    expect(again.duplicate).toBe(false);
  });

  it('a message to Claude can be a picture alone', () => {
    const { store } = setup();
    const { id } = store.addPicture('image.png', PNG);
    const { item } = store.postPrompt('s', { attachments: [id], clientId: 'c' });
    expect(item.kind).toBe('prompt');
    expect(item.thread[0]?.attachments?.[0]?.id).toBe(id);
  });

  it('a message that is refused makes no card', () => {
    const { store } = setup();
    expect(() => store.postPrompt('s', { attachments: ['f'.repeat(32)] })).toThrow(/Paste it/);
    expect(store.list().some((i) => i.kind === 'prompt')).toBe(false);
  });

  it('one never sent makes room again after a week, when the next one comes', () => {
    const { store, pass } = setup();
    const old = store.addPicture('old.png', PNG).id;
    pass(UNSENT_MS - 1);
    const fresh = store.addPicture('fresh.png', PNG).id;
    expect(store.attachments.has(old)).toBe(true);
    pass(2);
    store.addPicture('new.png', PNG);
    expect(store.attachments.has(old)).toBe(false);
    expect(store.attachments.has(fresh)).toBe(true);
  });
});
