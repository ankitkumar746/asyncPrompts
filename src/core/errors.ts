export type DomainErrorCode = 'not_found' | 'conflict' | 'invalid' | 'invalid_state';

/** An expected, user-facing failure of a domain command. */
export class DomainError extends Error {
  override readonly name = 'DomainError';

  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (itemId: string) =>
  new DomainError('not_found', `No item with id "${itemId}".`);
