/**
 * Reads image files the agent wants to attach, from allowed roots only.
 *
 * - Roots: the client's MCP roots when it offers them, else the server's cwd;
 *   plus the system temp folders. "/" and the home directory are never roots.
 * - The path is checked lexically before the filesystem is touched (no
 *   existence oracle outside the roots), then again after resolving symlinks.
 * - The file is opened without following a final symlink and checked on the
 *   open handle (regular file, owned by us, size), then read through that
 *   handle with a hard cap, so a swap after the checks can't redirect the
 *   read. (A parent directory swapped for a symlink mid-call is still
 *   possible for someone who can write inside a root; the ownership check
 *   limits that to files we own.)
 * - Missing and not-allowed get the same message.
 */
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { ATTACHMENT_LIMITS } from '../core/attachments.js';
import { DomainError } from '../core/errors.js';

export interface ReadFile {
  name: string;
  bytes: Uint8Array;
}

export type FileReader = (path: string) => Promise<ReadFile>;

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** Never treat the filesystem root or the home directory as a project. */
const tooBroad = (dir: string) => {
  const d = resolve(dir);
  return d === resolve('/') || d === resolve(homedir());
};

export const tempRoots = (): string[] => [
  tmpdir(),
  ...(process.platform === 'win32' ? [] : ['/tmp']),
];

/**
 * @param projectRoots resolves the project folders (MCP roots, else cwd);
 *   called per read, since a client may change its roots.
 */
export function createFileReader(
  projectRoots: () => Promise<string[]>,
  { base = process.cwd(), temp = tempRoots() }: { base?: string; temp?: string[] } = {},
): FileReader {
  return async (path) => {
    const denied = () =>
      new DomainError(
        'invalid',
        `Attachment ${path} was not found in the project folder or the temp folder.`,
      );
    const roots = [...(await projectRoots()).filter((r) => !tooBroad(r)), ...temp].map((r) =>
      resolve(r),
    );
    const realRoots = await Promise.all(roots.map((r) => realpath(r).catch(() => r)));
    const allowed = (p: string) => [...roots, ...realRoots].some((root) => inside(root, p));

    const lexical = resolve(base, path);
    if (!allowed(lexical)) throw denied();
    const real = await realpath(lexical).catch(() => null);
    if (!real || !realRoots.some((root) => inside(root, real))) throw denied();

    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const handle = await open(real, flags).catch(() => null);
    if (!handle) throw denied();
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new DomainError('invalid', `Attachment ${path} is not a file.`);
      if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw denied();
      if (info.size > ATTACHMENT_LIMITS.fileBytes) {
        throw new DomainError('invalid', `Attachment ${path} is larger than 5 MB.`);
      }
      const cap = ATTACHMENT_LIMITS.fileBytes + 1;
      const buffer = new Uint8Array(cap);
      let length = 0;
      while (length < cap) {
        const { bytesRead } = await handle.read(buffer, length, cap - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > ATTACHMENT_LIMITS.fileBytes) {
        throw new DomainError('invalid', `Attachment ${path} is larger than 5 MB.`);
      }
      return { name: basename(real), bytes: buffer.slice(0, length) };
    } finally {
      await handle.close();
    }
  };
}
