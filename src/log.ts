/**
 * stderr logger. stdout belongs to the MCP stdio protocol — never write there.
 */
const write = (level: string, args: unknown[]) => console.error(`[asyncPrompts] ${level}`, ...args);

export const log = {
  info: (...args: unknown[]) => write('info', args),
  warn: (...args: unknown[]) => write('warn', args),
  error: (...args: unknown[]) => write('error', args),
};
