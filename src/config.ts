import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeliveryMode } from './core/types.js';

export interface Config {
  /** 0 = pick a free port. */
  port: number;
  delivery: DeliveryMode;
  openBrowser: boolean;
  sessionName: string;
  webRoot: string | undefined;
  /** The data dir the hub lives in (`hubHome`). */
  home: string;
}

const DELIVERY_MODES: readonly DeliveryMode[] = ['auto', 'channel', 'poll'];

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Config {
  const port = Number(env.ASYNC_PROMPTS_PORT || 0);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(
      `ASYNC_PROMPTS_PORT must be an integer 0-65535, got "${env.ASYNC_PROMPTS_PORT}"`,
    );
  }
  const delivery = (env.ASYNC_PROMPTS_DELIVERY || 'auto') as DeliveryMode;
  if (!DELIVERY_MODES.includes(delivery)) {
    throw new Error(`ASYNC_PROMPTS_DELIVERY must be one of ${DELIVERY_MODES.join(', ')}`);
  }
  return {
    port,
    delivery,
    // Off by default: the human gets a link and opens it where they like.
    openBrowser: ['1', 'true', 'yes'].includes((env.ASYNC_PROMPTS_OPEN || '0').toLowerCase()),
    sessionName: env.ASYNC_PROMPTS_SESSION_NAME || basename(cwd) || 'session',
    webRoot: env.ASYNC_PROMPTS_WEB_ROOT || findWebRoot(),
    home: hubHome(env),
  };
}

/** The data dir: `ASYNC_PROMPTS_HOME`, else `~/.asyncPrompts`. */
export function hubHome(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.ASYNC_PROMPTS_HOME || join(homedir(), '.asyncPrompts'));
}

/** dist/server/config.js → dist/web; src/config.ts (dev) → dist/web. */
function findWebRoot(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  // Require a *built* UI (assets/): from src/, '../web' is the Vite source dir,
  // whose index.html references unbuilt modules.
  return [resolve(here, '../web'), resolve(here, '../dist/web')].find(
    (dir) => existsSync(join(dir, 'index.html')) && existsSync(join(dir, 'assets')),
  );
}
