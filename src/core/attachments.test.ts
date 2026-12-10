import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNG } from '../test/fixtures.js';
import { AttachmentStore, sniffImageType } from './attachments.js';
import { SessionStore } from './store.js';

describe('attachments', () => {
  it('trusts bytes, not names', () => {
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeUndefined();
    const files = new AttachmentStore();
    expect(() => files.add('evil.png', new TextEncoder().encode('<html>'))).toThrow(/not a PNG/);
  });

  it('enforces the per-file cap and gives unguessable ids', async () => {
    const files = new AttachmentStore();
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PNG);
    expect(() => files.add('big.png', big)).toThrow(/5 MB/);
    const ref = files.add('a.png', PNG);
    expect(ref.id).toMatch(/^[0-9a-f]{32}$/);
    expect(files.get(ref.id)?.ref).toEqual(ref);
    expect(await files.get(ref.id)?.read()).toEqual(PNG);
  });

  it('messages may only reference images the session holds', () => {
    const store = new SessionStore({ session: { id: 's', name: 'n', delivery: 'poll' } });
    const ref = store.attachments.add('a.png', PNG);
    const [item] = store.postItems([{ id: 'q', kind: 'result', title: 'R', attachments: [ref] }]);
    expect(item?.thread[0]?.attachments).toEqual([ref]);
    expect(() =>
      store.agentReply('q', {
        text: 'x',
        attachments: [{ ...ref, id: 'f'.repeat(32) }],
      }),
    ).toThrow(/Unknown attachment/);
  });

  describe('with a dir', () => {
    const tmp = () => mkdtempSync(join(tmpdir(), 'ap-att-'));

    it('writes blobs 0600 to dir and reads them back', async () => {
      const dir = join(tmp(), 'blobs');
      const files = new AttachmentStore({ dir });
      const ref = files.add('a.png', PNG);
      expect(statSync(join(dir, ref.id)).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(new Uint8Array(await files.get(ref.id)!.read())).toEqual(PNG);
    });

    it('restore counts restored sizes against the 50 MB budget', () => {
      const dir = tmp();
      const first = new AttachmentStore({ dir });
      const ref = first.add('a.png', PNG);
      const ghost = { ...ref, id: 'e'.repeat(32) }; // no file on disk
      const files = AttachmentStore.restore(dir, [{ ...ref, size: 49 * 1024 * 1024 }, ghost]);
      expect(files.has(ref.id)).toBe(true);
      expect(files.has(ghost.id)).toBe(false);
      expect(() => files.assertRoom(2 * 1024 * 1024)).toThrow(/50 MB/);
      expect(files.refs()).toEqual([{ ...ref, size: 49 * 1024 * 1024 }]);
    });

    it('restore ignores refs whose id is not a plain blob name', () => {
      const dir = tmp();
      writeFileSync(join(dir, 'x'), PNG);
      const files = AttachmentStore.restore(dir, [
        { id: '../x', name: 'x', mime: 'image/png', size: 1 },
      ]);
      expect(files.refs()).toEqual([]);
    });

    it('remove deletes the blob file', () => {
      const dir = tmp();
      const files = new AttachmentStore({ dir });
      const ref = files.add('a.png', PNG);
      files.remove([ref.id]);
      expect(existsSync(join(dir, ref.id))).toBe(false);
      expect(files.has(ref.id)).toBe(false);
    });
  });
});
