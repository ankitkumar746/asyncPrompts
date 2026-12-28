import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { Client } from '../api/client';
import type { AttachmentRef, ItemView, LiveSession, Message } from '../api/types';
import { useAction } from '../hooks/useAction';
import { messageOf } from '../hooks/useDraft';
import { usePictures } from '../hooks/usePictures';
import { setBarHeight } from '../lib/barHeight';
import { clock, cx } from '../lib/format';
import { useSession } from '../session';
import { AutoTextarea } from './AutoTextarea';
import { FullScreenButton, FullScreenPanel, useCardInHash } from './FullScreen';
import { ChevronIcon } from './Icons';
import { Pictures } from './Pictures';
import { Prose } from './Prose';
import { Ticks } from './Thread';

const OPEN_KEY = 'asyncPrompts.promptPanel';
const HEIGHT_KEY = 'asyncPrompts.promptHeight';
const draftKey = (project: string) => `asyncPrompts.promptDraft.${project}`;
const picturesKey = (project: string) => `asyncPrompts.promptPictures.${project}`;
const seenKey = (project: string) => `asyncPrompts.promptSeen.${project}`;
/** The latest messages shown before "Earlier (n)". */
const RECENT = 6;
const MIN_HEIGHT = 160;

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: it still works for this page.
  }
};

const readPictures = (project: string): readonly AttachmentRef[] => {
  try {
    return JSON.parse(read(picturesKey(project)) ?? '[]') as AttachmentRef[];
  } catch {
    return [];
  }
};

const maxHeight = () => Math.max(MIN_HEIGHT, window.innerHeight - 180);
const clampHeight = (h: number) => Math.round(Math.min(maxHeight(), Math.max(MIN_HEIGHT, h)));

/** What a session is doing, as the picker says it. */
function sessionLine(s: LiveSession, latest: boolean): string {
  return [
    latest ? 'latest active' : null,
    `started ${clock(s.startedAt)}`,
    s.activity === 'busy'
      ? 'busy now, will queue'
      : s.activity === 'idle'
        ? `idle since ${clock(s.lastActiveAt)}`
        : null,
    s.delivery === 'poll' ? 'no live delivery' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Why the bar can't send now, or null. */
function blockedReason(target: LiveSession | undefined): string | null {
  if (!target) return 'No Claude session is open in this folder. Start Claude here to message it.';
  if (target.delivery === 'poll') {
    return 'Live delivery is off in this Claude session, so it would not see a message until it next checks. Turn on live delivery (see the README).';
  }
  return null;
}

/**
 * The prompt bar: a message box fixed at the bottom of the card column, for
 * new requests that belong to no card. Messages go to one Claude session of
 * this project (the most recently active, unless another is picked) and live
 * on that session's "prompt" card; the panel above the bar shows them with
 * Claude's answers. Hidden while a card is open full screen.
 */
export function PromptBar({
  prompts,
  cards,
  sessions,
  projectName,
  client,
}: {
  /** This project's "prompt" cards (one per session). */
  prompts: readonly ItemView[];
  /** Every other card, to link the ones Claude posted after a message. */
  cards: readonly ItemView[];
  /** Connected sessions, latest active first. */
  sessions: readonly LiveSession[];
  projectName: string;
  client: Client;
}) {
  const { sessionId: project } = useSession();
  const action = useAction();
  const [text, setText] = useState(() => read(draftKey(project)) ?? '');
  const [open, setOpenState] = useState(() => read(OPEN_KEY) === 'open');
  const [full, setFull] = useState(false);
  const [height, setHeight] = useState(() =>
    clampHeight(Number(read(HEIGHT_KEY)) || window.innerHeight * 0.5),
  );
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);
  const [seen, setSeen] = useState(() => Number(read(seenKey(project))) || 0);
  const cardFull = useCardInHash();
  const ids = useId();
  const fullRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  // Open cards fit between the header and this bar: report its height (0 while hidden).
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(() => setBarHeight(el.offsetHeight));
    observer.observe(el);
    return () => {
      observer.disconnect();
      setBarHeight(0);
    };
  }, []);
  // The picker closes on Esc or a press outside it.
  useEffect(() => {
    if (!picking) return;
    const onDown = (e: PointerEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPicking(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPicking(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [picking]);

  const setOpen = (value: boolean) => {
    write(OPEN_KEY, value ? 'open' : null);
    setOpenState(value);
  };
  const changeText = (value: string) => {
    setText(value);
    write(draftKey(project), value || null);
  };

  const [files, setFiles] = useState(() => readPictures(project));
  const latestFiles = useRef(files);
  const changeFiles = useCallback(
    (edit: (now: readonly AttachmentRef[]) => readonly AttachmentRef[]) => {
      const next = edit(latestFiles.current);
      latestFiles.current = next;
      setFiles(next);
      write(picturesKey(project), next.length ? JSON.stringify(next) : null);
    },
    [project],
  );
  const pictures = usePictures(client, files, changeFiles);
  const message = messageOf({ text, pictures: files });

  // A picked session that ended falls back to the latest.
  const picked = sessions.find((s) => s.id === chosen);
  const target = picked ?? sessions[0];
  const blocked = blockedReason(target);

  const messages = prompts
    .flatMap((p) => p.thread.map((m) => ({ m, gone: p.ownerGone === true })))
    .sort((a, b) => a.m.seq - b.m.seq);
  const lastAgent = messages.findLast((x) => x.m.author === 'agent')?.m.seq ?? 0;
  const unread = lastAgent > seen;
  const showing = open || full;
  useEffect(() => {
    if (!showing || lastAgent <= seen) return;
    setSeen(lastAgent);
    write(seenKey(project), String(lastAgent));
  }, [showing, lastAgent, seen, project]);

  const send = async () => {
    if (!message || pictures.adding || blocked || action.busy) return;
    const ok = await action.run((clientId) => client.prompt(message, picked?.id, clientId), {
      key: `${picked?.id ?? ''}:${JSON.stringify(message)}`,
      serverText: true,
      onSuccess: () => {
        changeText('');
        changeFiles(() => []);
        pictures.dismiss();
      },
    });
    if (ok && !full) setOpen(true);
  };

  // Drag the panel's top edge to change its height; remembered.
  const drag = useRef<{ y: number; h: number } | null>(null);
  const onGripDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    drag.current = { y: e.clientY, h: height };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onGripMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setHeight(clampHeight(drag.current.h + drag.current.y - e.clientY));
  };
  const onGripUp = () => {
    if (!drag.current) return;
    drag.current = null;
    write(HEIGHT_KEY, String(height));
  };
  const onGripKey = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowUp' ? 40 : e.key === 'ArrowDown' ? -40 : 0;
    if (!step) return;
    e.preventDefault();
    const next = clampHeight(height + step);
    setHeight(next);
    write(HEIGHT_KEY, String(next));
  };

  if (cardFull && !full) return null;

  const conversation = (
    <Conversation
      messages={messages}
      cards={cards}
      showEarlier={showEarlier || full}
      onShowEarlier={() => setShowEarlier(true)}
    />
  );
  const problem = action.error?.text ?? pictures.error;
  const heading = `Your messages · ${projectName}`;
  const bar = (
    <form
      className="pbar__bar"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onPaste={pictures.onPaste}
      data-pastes
    >
      <Pictures files={files} draft={pictures} />
      {!open && !full && (
        <button
          type="button"
          className="pbar__expand"
          aria-expanded="false"
          aria-label={unread ? 'Show your messages (new reply)' : 'Show your messages'}
          data-tip="Show your messages and Claude’s replies"
          onClick={() => setOpen(true)}
        >
          <ChevronIcon />
          {unread && <span className="pbar__dot" />}
        </button>
      )}
      <AutoTextarea
        className="pbar__input"
        rows={1}
        aria-label={`Message Claude in ${projectName}`}
        placeholder={
          messages.length ? 'Reply, or send something new…' : `Message Claude in ${projectName}…`
        }
        value={text}
        onChange={(e) => changeText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {sessions.length > 0 && target && (
        <div className="pbar__target" ref={pickerRef}>
          <button
            type="button"
            className="pbar__chip"
            aria-expanded={picking}
            data-tip="Which Claude session gets the message"
            onClick={() => setPicking((v) => !v)}
          >
            → {sessionName(target, sessions)}
            {target === sessions[0] ? ' · latest' : ''}
            {target.activity === 'busy' ? ' · will queue' : ''}
            <ChevronIcon />
          </button>
          {picking && (
            <div className="pbar__picker">
              <p className="pbar__pickhead" id={`${ids}-pick`}>
                Send to which Claude session?
              </p>
              <ul aria-labelledby={`${ids}-pick`}>
                {sessions.map((s, i) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      aria-pressed={s === target}
                      onClick={() => {
                        setChosen(i === 0 ? undefined : s.id);
                        setPicking(false);
                      }}
                    >
                      <strong>{sessionName(s, sessions)}</strong>
                      <span>{sessionLine(s, i === 0)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <span className="pbar__kbd" aria-hidden="true">
        ⌘↵
      </span>
      <button
        type="submit"
        className="btn btn--primary pbar__send"
        disabled={Boolean(blocked) || !message || pictures.adding > 0 || action.busy}
      >
        Send
      </button>
      {(blocked || problem) && (
        <p className="pbar__note" role={problem ? 'alert' : 'status'}>
          {problem ?? blocked}
        </p>
      )}
    </form>
  );

  return (
    <div className="pbar" ref={measure} data-open={open ? '' : undefined}>
      {open && !full && (
        <section className="pbar__panel" style={{ height }} aria-labelledby={`${ids}-h`}>
          {/* biome-ignore lint/a11y/useSemanticElements: a draggable splitter, not a rule */}
          <div
            className="pbar__grip"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Panel height (drag, or ↑ / ↓)"
            aria-valuenow={height}
            aria-valuemin={MIN_HEIGHT}
            aria-valuemax={maxHeight()}
            tabIndex={0}
            onPointerDown={onGripDown}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            onPointerCancel={onGripUp}
            onKeyDown={onGripKey}
          />
          <header className="pbar__head">
            <h2 id={`${ids}-h`}>{heading}</h2>
            <FullScreenButton full={false} onClick={() => setFull(true)} />
            <button
              type="button"
              className="pbar__collapse"
              aria-expanded="true"
              onClick={() => setOpen(false)}
            >
              <ChevronIcon />
              Collapse
            </button>
          </header>
          {conversation}
        </section>
      )}
      {full && (
        <FullScreenPanel
          className="pbar__full"
          labelledBy={`${ids}-fh`}
          itemId="prompt-bar"
          panelRef={fullRef}
          onClose={() => setFull(false)}
        >
          <header className="pbar__head">
            <h2 id={`${ids}-fh`}>{heading}</h2>
            <FullScreenButton full onClick={() => setFull(false)} />
          </header>
          {conversation}
          {bar}
        </FullScreenPanel>
      )}
      {!full && bar}
    </div>
  );
}

/** "Session 2" etc. in start order: sessions have no names of their own. */
function sessionName(s: LiveSession, sessions: readonly LiveSession[]): string {
  if (sessions.length === 1) return 'Claude';
  const byStart = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
  return `Session ${byStart.indexOf(s) + 1}`;
}

function Conversation({
  messages,
  cards,
  showEarlier,
  onShowEarlier,
}: {
  messages: readonly { m: Message; gone: boolean }[];
  cards: readonly ItemView[];
  showEarlier: boolean;
  onShowEarlier: () => void;
}) {
  if (messages.length === 0) {
    return (
      <p className="pbar__empty">
        Send Claude something new here: a task, a question, a change of plan. Its answers show up in
        this panel; anything it needs from you comes as a card.
      </p>
    );
  }
  const hidden = showEarlier ? 0 : Math.max(0, messages.length - RECENT);
  // Cards Claude posted after each of your messages, until your next one.
  const humanAts = messages.filter((x) => x.m.author === 'human').map((x) => x.m.at);
  const newCardsAfter = (at: number) => {
    const next = humanAts.find((t) => t > at) ?? Number.POSITIVE_INFINITY;
    return cards.filter((c) => c.createdAt >= at && c.createdAt < next);
  };
  // The link goes after the last message of each span.
  const lastOfSpan = (i: number) => messages[i + 1]?.m.author !== 'agent';
  let spanStart = 0;
  return (
    <div className="pbar__scroll">
      {hidden > 0 && (
        <button type="button" className="link-btn pbar__earlier" onClick={onShowEarlier}>
          Earlier ({hidden})
        </button>
      )}
      <ol className="pbar__list">
        {messages.map(({ m, gone }, i) => {
          if (m.author === 'human') spanStart = m.at;
          if (i < hidden) return null;
          const linked = lastOfSpan(i) ? newCardsAfter(spanStart) : [];
          return (
            <li key={m.id} className={cx('pmsg', `pmsg--${m.author}`)}>
              <div className="pmsg__meta">
                <span>
                  {m.author === 'human' ? 'You' : 'Claude'} · {clock(m.at)}
                </span>
                {m.author === 'human' && m.delivery && <Ticks state={m.delivery} gone={gone} />}
              </div>
              {m.author === 'human' ? (
                <div className="pmsg__bubble">
                  <Pictures files={m.attachments} />
                  {m.text && <p>{m.text}</p>}
                </div>
              ) : (
                <Prose className="pmsg__text" source={m.text ?? agentEventText(m)} />
              )}
              {linked.length > 0 && <CardsLink cards={linked} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const agentEventText = (m: Message) =>
  m.event === 'resolve_propose' ? 'Claude proposes closing this conversation.' : '';

function CardsLink({ cards }: { cards: readonly ItemView[] }) {
  const needs = cards.filter((c) => c.status === 'awaiting_human').length;
  const label =
    cards.length === 1
      ? `→ 1 new card${needs ? ' in Needs you' : ''}`
      : `→ ${cards.length} new cards${needs === cards.length ? ' in Needs you' : ''}`;
  return (
    <button
      type="button"
      className="link-btn pmsg__cards"
      onClick={() => {
        const first = cards[0];
        const el = first && document.querySelector(`[data-item="${CSS.escape(first.id)}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }}
    >
      {label}
    </button>
  );
}
