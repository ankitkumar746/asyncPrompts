/**
 * Tells the built Mac app what to do, for desktop-check.test.ts: the app does
 * it through the same functions as its buttons and keys (see CheckRun.swift),
 * which it allows only for a hub in a temporary folder.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/** What a card holds that is not sent yet. */
export interface Draft {
  picks: string[];
  other: string;
  text: string;
  verdict?: string;
}

export interface AppState {
  isOpen: boolean;
  isVisible: boolean;
  /** Its number, also while it is kept out of sight. */
  window?: number;
  project?: string;
  /** The title, then what stands under it or in place of the cards. */
  headline: string[];
  /** The cards in the list, by the title of their section. */
  sections: Record<string, string[]>;
  /** The card that Command+Return would send, while it is marked. */
  marked?: string;
  /** A text field has the cursor. */
  hasCursor: boolean;
  /** How often the hub has sent cards since the app started. */
  cardsHeard: number;
  /** How far down the list is, in points. */
  scrolled: number;
  /** The address in the box beside the pointer. */
  namedLink?: string;
  /** How many pictures of the cards the app holds. */
  pictures: number;
  needs: string[];
  working: string[];
  resolved: string[];
  onScreen: string[];
  /** Cards that came with all their texts. */
  whole: string[];
  drafts: Record<string, Draft>;
  errors: Record<string, string>;
  webTrouble: Record<string, string>;
  /** In MB, as Activity Monitor counts it. */
  memory: number;
  /** In seconds, since the app started. */
  processor: number;
}

export interface PictureOrder {
  width: number;
  height: number;
  bright: boolean;
  /** How much the Dock takes. */
  floor: number;
  scale: number;
  /** The list as it is on screen, without the rest. */
  live: boolean;
}

/** A click on the list, at a pixel of its `live` picture. */
export interface MouseOrder {
  x: number;
  y: number;
  /** 0 only points there; 2 is the second click of a double-click. */
  click: 0 | 1 | 2;
}

interface More {
  card?: string;
  text?: string;
  picture?: PictureOrder;
  mouse?: MouseOrder;
}

export const binaryOf = (bundle: string) => join(bundle, 'Contents', 'MacOS', 'asyncPrompts');

export class DrivenApp {
  readonly process: ChildProcess;
  /** What the app said besides its answers, such as the address for the browser. */
  readonly said: string[] = [];
  #answers: ((line: string) => void)[] = [];

  constructor(bundle: string) {
    this.process = spawn(binaryOf(bundle), ['--check', '--print-state'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    if (!this.process.stdout) throw new Error('the app has no output');
    createInterface({ input: this.process.stdout }).on('line', (line) => {
      if (line.startsWith('done ')) this.#answers.shift()?.(line.slice(5));
      else this.said.push(line);
    });
    this.process.once('exit', () => {
      for (const answer of this.#answers) answer('the app has quit');
    });
  }

  /** Gives one order and waits until it is done. */
  tell(order: string, more: More = {}) {
    const done = new Promise<string>((answer) => this.#answers.push(answer));
    this.process.stdin?.write(`${JSON.stringify({ do: order, ...more })}\n`);
    return done;
  }

  async state(): Promise<AppState> {
    return JSON.parse(await this.tell('state'));
  }

  /** The app quits by itself when its input ends, as with Quit in its menu. */
  async quit(): Promise<void> {
    if (this.process.exitCode !== null || this.process.signalCode !== null) return;
    const gone = new Promise((done) => this.process.once('exit', done));
    this.process.stdin?.end();
    await gone;
  }
}
