/**
 * Images Claude attaches to a card or reply, and pictures the human pastes,
 * under an unguessable id; messages carry only the reference. A pasted one is
 * held as unsent until an answer takes it. With a `dir` the bytes live on disk (`dir/<id>`,
 * 0600) and none are kept in memory; without one they stay in memory. Served to the page by /api/attachments/:id.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DomainError } from './errors.js';
import type { AttachmentRef } from './types.js';

export const ATTACHMENT_LIMITS = {
  fileBytes: 5 * 1024 * 1024,
  sessionBytes: 200 * 1024 * 1024,
  perMessage: 6,
  /** Per tool call, across all its items: bounds what one call reads into memory. */
  perCall: 12,
} as const;

/** How long a picture that was pasted but never sent is kept. */
export const UNSENT_MS = 7 * 24 * 3600_000;

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** The image type from its first bytes; never trust the extension. */
export function sniffImageType(bytes: Uint8Array): ImageType | undefined {
  const at = (i: number, ...sig: number[]) => sig.every((b, k) => bytes[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return undefined;
}

const BLOB_ID = /^[0-9a-f]{32}$/;

/** An image as it is saved: `unsentAt` is when the human pasted it, until it is sent. */
export interface HeldImage extends AttachmentRef {
  unsentAt?: number | undefined;
}

interface Stored {
  ref: AttachmentRef;
  unsentAt?: number | undefined;
  /** Only without a dir; with one the bytes are in `dir/<ref.id>`. */
  bytes?: Uint8Array;
}

export interface AttachmentStoreOptions {
  dir?: string;
  /** Makes `dir` before the first file is written (default: mkdir 0700). */
  ensureDir?: () => void;
}

export class AttachmentStore {
  readonly #files = new Map<string, Stored>();
  readonly #dir: string | undefined;
  readonly #ensureDir: () => void;
  #total = 0;

  constructor(opts: AttachmentStoreOptions = {}) {
    this.#dir = opts.dir;
    const dir = opts.dir;
    this.#ensureDir =
      opts.ensureDir ?? (() => dir && mkdirSync(dir, { recursive: true, mode: 0o700 }));
  }

  /** Reopen a dir: keeps refs whose blob file exists, and counts their sizes. */
  static restore(dir: string, refs: readonly HeldImage[], ensureDir?: () => void): AttachmentStore {
    const store = new AttachmentStore({ dir, ...(ensureDir && { ensureDir }) });
    for (const { unsentAt, ...ref } of refs) {
      if (!BLOB_ID.test(ref.id) || !existsSync(join(dir, ref.id))) continue;
      store.#files.set(ref.id, { ref, unsentAt });
      store.#total += ref.size;
    }
    return store;
  }

  /** Throws unless `bytes` is an image we accept; stores nothing. */
  static check(name: string, bytes: Uint8Array): void {
    if (!sniffImageType(bytes)) {
      throw new DomainError('invalid', `"${name}" is not a PNG, JPEG, GIF or WebP image.`);
    }
    if (bytes.byteLength > ATTACHMENT_LIMITS.fileBytes) {
      throw new DomainError('invalid', `"${name}" is larger than 5 MB.`);
    }
  }

  /** Throws if adding `bytes` more (after freeing `freeing`) would exceed the budget. */
  assertRoom(bytes: number, freeing = 0): void {
    if (this.#total - freeing + bytes > ATTACHMENT_LIMITS.sessionBytes) {
      throw new DomainError(
        'invalid',
        'This project already holds 200 MB of pictures. Clear its resolved cards to make room.',
      );
    }
  }

  /** `unsentAt`: the human pasted it then, and has not sent it yet. */
  add(name: string, bytes: Uint8Array, unsentAt?: number): AttachmentRef {
    AttachmentStore.check(name, bytes);
    this.assertRoom(bytes.byteLength);
    const mime = sniffImageType(bytes) as ImageType;
    const ref: AttachmentRef = {
      id: randomBytes(16).toString('hex'),
      name,
      mime,
      size: bytes.byteLength,
    };
    if (this.#dir) {
      this.#ensureDir();
      writeFileSync(join(this.#dir, ref.id), bytes, { mode: 0o600 });
    }
    this.#files.set(ref.id, { ref, unsentAt, ...(!this.#dir && { bytes }) });
    this.#total += bytes.byteLength;
    return { ...ref };
  }

  get(id: string): { ref: AttachmentRef; read(): Promise<Uint8Array> } | undefined {
    const stored = this.#files.get(id);
    if (!stored) return undefined;
    const { bytes } = stored;
    return {
      ref: { ...stored.ref },
      read: () => (bytes ? Promise.resolve(bytes) : readFile(join(this.#dir as string, id))),
    };
  }

  has(id: string): boolean {
    return this.#files.has(id);
  }

  /** Every held image, to persist alongside the cards. */
  refs(): HeldImage[] {
    return [...this.#files.values()].map(({ ref, unsentAt }) => ({
      ...ref,
      ...(unsentAt !== undefined && { unsentAt }),
    }));
  }

  /** The human pasted it and has not sent it yet. */
  isUnsent(id: string): boolean {
    return this.#files.get(id)?.unsentAt !== undefined;
  }

  markSent(ids: readonly string[]): void {
    for (const id of ids) {
      const stored = this.#files.get(id);
      if (stored) stored.unsentAt = undefined;
    }
  }

  /** Drop the pictures that were pasted before `time` and never sent. */
  dropUnsentBefore(time: number): void {
    const old = [...this.#files.values()].filter((s) => (s.unsentAt ?? time) < time);
    this.remove(old.map((s) => s.ref.id));
  }

  /** Undo adds whose message was never posted, so they don't use up the budget. */
  remove(ids: readonly string[]): void {
    for (const id of ids) {
      const stored = this.#files.get(id);
      if (!stored) continue;
      this.#files.delete(id);
      this.#total -= stored.ref.size;
      if (this.#dir) rmSync(join(this.#dir, id), { force: true });
    }
  }
}
