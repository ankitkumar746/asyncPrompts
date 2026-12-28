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
  /** Pasted, and with the hub already. */
  pictures?: { id: string; name: string }[];
}

export interface AppState {
  isOpen: boolean;
  isVisible: boolean;
  /** How much of it you see: next to nothing, so a check doesn't cover your screen. */
  opacity: number;
  /** Whether macOS draws it, as it does for a window you see. */
  isDrawn: boolean;
  /** Light or dark cards: what was chosen, and what they are now. */
  shade: 'mac' | 'light' | 'dark';
  isDark: boolean;
  /** Whether screenshots, recordings and shared screens show the tab. */
  isTabCaptured: boolean;
  arrangement: 'stack' | 'all';
  /** The cards of the stack that can be seen, as "id front", "id line" or "id edge". */
  stack: string[];
  /** How many cards wait behind the front one. */
  behind: number;
  /** Pictures play instead of the real cards. */
  isMoving: boolean;
  /** The layers of pictures that are there. */
  moving: number;
  /** Where the front card lies in the window: left, top, width, height. */
  front: number[];
  /** The top edges of the cards in the list. */
  tops: Record<string, number>;
  /** Where the card began that flies to its icon now. */
  flightTop?: number;
  flightHeight?: number;
  /** Its number, also while it is kept out of sight. */
  window?: number;
  project?: string;
  /** The project a message goes to. */
  partner?: string;
  /** The title, then what stands under it or in place of the cards. */
  headline: string[];
  /** The cards in the list, by the title of their section. */
  sections: Record<string, string[]>;
  /** The card that Command+Return would send, while it is marked. */
  marked?: string;
  /** A text field has the cursor. */
  hasCursor: boolean;
  /** Each field in the window, by its hint: where what is selected begins and ends,
   * how far it is scrolled, left, top, width and height, and how much of the cursor's
   * line is out of sight. */
  fields: Record<string, number[]>;
  /** Cards whose details are open. */
  details: string[];
  /** How often the hub has sent cards since the app started. */
  cardsHeard: number;
  /** How far down the list is, in points. */
  scrolled: number;
  /** The address in the box beside the pointer. */
  namedLink?: string;
  /** Where a picture lies on its card, and where once it is enlarged. */
  picture?: number[];
  enlarged?: number[];
  /** Where every picture lies, by its id. */
  picturePlaces: Record<string, number[]>;
  /** Pasted ones on their way to the hub, and those beside the message. */
  adding: number;
  messagePictures: string[];
  /** The card that is big, where it lies, and how far down its text is. */
  big?: string;
  bigCard?: number[];
  bigScrolled?: number;
  /** Where its text lies, and where it is answered. */
  bigText?: number[];
  answerPlace: 'below' | 'right';
  /** How many pixels wide the enlarged one is. */
  enlargedPixels?: number;
  /** The message bar is open, and your messages over it. */
  isWriting: boolean;
  showsMessages: boolean;
  /** What is written there and not sent yet. */
  message: string;
  messageError?: string;
  /** Your messages and Claude's answers, as "You: …" and "Claude: …". */
  said: string[];
  /** Whether a message would reach Claude, in the words of the button on the line. */
  listens: string;
  hasNewReply: boolean;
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
  projects: string[];
  /** What the info box says that is shown. */
  tip?: string;
  isCopied: boolean;
  /** The list of projects is open. */
  isChoosing: boolean;
  /** How often one ran along the line above the Dock. */
  waves: number;
  /** The cards of the list that are open, and where each card lies in the window. */
  open: string[];
  cards: Record<string, number[]>;
  /** The numbers on the hourglass and on the tick. */
  counts: number[];
  /** Cards that landed on the hourglass, and on the tick. */
  landed: number[];
  flying: number;
  /** How far the list reaches into the dark above the line; 1 once it runs under the bar. */
  reach: number;
  under: number;
  /** Left, top, width and height in the window, by the words of the info box. */
  spots: Record<string, number[]>;
  /** From the bottom of the keys to the Dock; to the edge without one. */
  aboveDock: number;
  /** The tab's edge, and how far it is from the left, right, top and bottom of the free screen. */
  tabEdge: 'left' | 'right' | 'top' | 'bottom';
  tab: number[];
  /** It can be seen and pressed. */
  showsTab: boolean;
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
  /** Or at a point of the window, from its upper left corner. */
  inWindow?: boolean;
  x: number;
  y: number;
  /** 0 only points there; 2 is the second click of a double-click, 3 the third of a triple. */
  click: 0 | 1 | 2 | 3;
  /** How far the button is held down and dragged to the right. */
  drag?: number;
}

/** Fingers on a trackpad, or a mouse wheel, at a point of the window. */
export interface SwipeOrder {
  x: number;
  y: number;
  /** Points for each step; more than 0 when the fingers move up, as without "natural" scrolling. */
  by: number;
  /** The same to the side; less than 0 when they move left. */
  across: number;
  steps: number;
  /** Steps of the glide after the fingers are lifted. */
  glide: number;
  wheel: boolean;
  /** As from a real trackpad: the fingers rest first, and the events come one by one. */
  rests?: boolean;
}

/** The window's screen between "count frames" and "frames". */
export interface Frames {
  frames: number;
  /** In how many of them pictures of cards moved. */
  moving: number;
  /** How many the app was late for, by more than half a frame. */
  late: number;
  /** The longest time between two, in milliseconds. */
  worst: number;
  /** In seconds; more when the Mac runs slower to save power. */
  processor: number;
  /** In millions of instructions, which are the same at any speed. */
  work: number;
}

/** The real cards between "watch moves" and "moves", without the pictures. */
export interface Moves {
  /** Frames in which something moved. */
  moved: number;
  /** For how many seconds something faded. */
  faded: number;
}

interface More {
  card?: string;
  text?: string;
  picture?: PictureOrder;
  mouse?: MouseOrder;
  swipe?: SwipeOrder;
  moments?: number[];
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
