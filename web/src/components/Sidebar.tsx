import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import type { HubClient } from '../api/client';
import type { AccountUsage, ProjectSummary } from '../api/types';
import { markPressDismissed } from '../lib/dismiss';
import { cx } from '../lib/format';
import { REACH_LABEL, reachOf } from '../lib/reach';
import { projectHashOf, selectProject } from '../lib/route';
import { totalLine } from '../state/projects';
import { CheckIcon, MoreIcon, PanelIcon } from './Icons';
import { ContextLine, UsageBox } from './Usage';

export interface SidebarProps {
  projects: readonly ProjectSummary[];
  selected: string;
  client: HubClient;
}

const connected = (p: ProjectSummary) => !p.session.ended;

/** The row's state, in the header pill's words. */
function stateOf(p: ProjectSummary): { label: string; tone: string } {
  if (p.unreadable) return { label: 'Can’t read saved cards', tone: 'danger' };
  if (!connected(p)) return { label: 'Session ended', tone: 'ended' };
  const reach = reachOf(p.session);
  return { label: REACH_LABEL[reach], tone: reach };
}

const openCount = (p: ProjectSummary) => p.needs + p.working;

/** The needs-you badge, or a tick when nothing is open. */
function Badge({ p }: { p: ProjectSummary }) {
  if (p.needs > 0) {
    return (
      <span className="sidebar__badge" title={`${p.needs} need you`}>
        {p.needs}
        <span className="sr"> need you</span>
      </span>
    );
  }
  if (openCount(p) === 0) {
    return (
      <span className="sidebar__done" title="Nothing open">
        <CheckIcon size={14} />
        <span className="sr">Nothing open</span>
      </span>
    );
  }
  return null;
}

const go = (key: string, selected: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  if (key !== selected) selectProject(key, 'push');
};

/**
 * Every project the hub knows, with what needs you in each: a rail on the
 * left on wide windows (`variant="rail"`), a strip of tabs under the header
 * on narrow ones (`variant="tabs"`). CSS shows one of the two.
 */
export function Sidebar({
  projects,
  selected,
  client,
  variant,
  collapsed = false,
  onCollapse,
  account = null,
}: SidebarProps & {
  variant: 'rail' | 'tabs';
  /** The plan's limits from the status line (rail only). */
  account?: AccountUsage | null;
  /** The rail folded to a thin strip (remembered by Shell). */
  collapsed?: boolean;
  onCollapse?: (collapsed: boolean) => void;
}) {
  // Focus follows the toggle: the button pressed is replaced by the other.
  const toggled = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the rail folds or opens
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggle.current?.focus();
  }, [collapsed]);
  const flip = () => {
    toggled.current = true;
    onCollapse?.(!collapsed);
  };

  if (variant === 'tabs') {
    const current = projects.find((p) => p.key === selected);
    return (
      <nav className="ptabs" aria-label="Projects">
        <ul>
          {projects.map((p) => {
            const { tone } = stateOf(p);
            return (
              <li key={p.key} className={cx('ptab', !connected(p) && 'is-ended')}>
                <a
                  href={projectHashOf(p.key)}
                  aria-current={p.key === selected ? 'page' : undefined}
                  title={`${p.path} · ${stateOf(p).label}`}
                  onClick={go(p.key, selected)}
                >
                  <i className="pdot" data-tone={tone} aria-hidden="true" />
                  {p.name}
                  <Badge p={p} />
                </a>
              </li>
            );
          })}
        </ul>
        {current && (
          <ProjectMenu project={current} projects={projects} selected={selected} client={client} />
        )}
      </nav>
    );
  }

  if (collapsed) {
    const needs = projects.reduce((n, p) => n + p.needs, 0);
    return (
      <aside className="sidebar sidebar--collapsed">
        <button
          ref={toggle}
          type="button"
          className="sidebar__toggle"
          aria-label="Show project list"
          title="Show project list"
          onClick={flip}
        >
          <PanelIcon open={false} />
        </button>
        {needs > 0 && (
          <span className="sidebar__badge" title={`${needs} need you across every project`}>
            {needs}
          </span>
        )}
      </aside>
    );
  }

  return (
    <nav className="sidebar" aria-label="Projects">
      <div className="sidebar__top">
        <h2 className="sidebar__head">Projects</h2>
        {onCollapse && (
          <button
            ref={toggle}
            type="button"
            className="sidebar__toggle"
            aria-label="Collapse project list"
            title="Collapse project list"
            onClick={flip}
          >
            <PanelIcon />
          </button>
        )}
      </div>
      <p className="sidebar__total">{totalLine(projects)}</p>
      <ul className="sidebar__list">
        {projects.map((p) => {
          const { label, tone } = stateOf(p);
          return (
            <li
              key={p.key}
              className={cx(
                'prow',
                p.key === selected && 'is-selected',
                !connected(p) && 'is-ended',
              )}
            >
              <a
                className="prow__link"
                href={projectHashOf(p.key)}
                aria-current={p.key === selected ? 'page' : undefined}
                onClick={go(p.key, selected)}
              >
                <span className="prow__name">{p.name}</span>
                <span className="prow__path">{p.path}</span>
                <span className="prow__state">
                  <i className="pdot" data-tone={tone} aria-hidden="true" />
                  {label}
                  {connected(p) && p.working > 0 && ` · ${p.working} working`}
                </span>
                {p.usage && <ContextLine usage={p.usage} />}
              </a>
              <span className="prow__side">
                <Badge p={p} />
                <ProjectMenu project={p} projects={projects} selected={selected} client={client} />
              </span>
            </li>
          );
        })}
      </ul>
      <UsageBox account={account} projects={projects} selected={selected} />
      <p className="sidebar__foot">
        Each Claude session joins this list when it first posts a card. Ended sessions stay until
        you remove them.
      </p>
    </nav>
  );
}

/** Why a menu item can't be used right now, shown under its label. */
const Why = ({ children }: { children: string }) => (
  <span className="prio-menu__why">{children}</span>
);

/** A project's "⋯" menu: rename it, clear its resolved cards, or remove it. */
function ProjectMenu({
  project,
  projects,
  selected,
  client,
}: {
  project: ProjectSummary;
  projects: readonly ProjectSummary[];
  selected: string;
  client: HubClient;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = (refocus: boolean) => {
    setOpen(false);
    setConfirming(false);
    setRenaming(false);
    setError(null);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const box = menu.current;
    box
      ?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"]), button')
      ?.focus();
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!box?.contains(target) && !button.current?.contains(target)) {
        markPressDismissed();
        setOpen(false);
        setConfirming(false);
        setRenaming(false);
        setError(null);
      }
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  useEffect(() => {
    if (confirming) menu.current?.querySelector<HTMLElement>('.pmenu__cancel')?.focus();
  }, [confirming]);

  useEffect(() => {
    if (!renaming) return;
    const field = menu.current?.querySelector<HTMLInputElement>('.pmenu__rename input');
    field?.focus();
    field?.select();
  }, [renaming]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === 'Tab' && (confirming || renaming)) {
      // Keep focus inside the form until it is saved or cancelled.
      const choices = [
        ...(menu.current?.querySelectorAll<HTMLElement>(
          '.pmenu__rename input, .pmenu__actions button',
        ) ?? []),
      ];
      const at = choices.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      choices[(at + (e.shiftKey ? -1 : 1) + choices.length) % choices.length]?.focus();
      return;
    }
    if (e.key === 'Tab') return close(false);
    if (confirming || renaming || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const step = e.key === 'ArrowDown' ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  };

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      after?.();
      close(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const live = connected(project);
  const n = openCount(project);
  const removeText =
    n > 0
      ? `Remove ${project.name}? This deletes its ${n} open ${n === 1 ? 'card' : 'cards'} for good.`
      : `Remove ${project.name}? This deletes its saved cards for good.`;

  return (
    <span className="pmenu-wrap">
      <button
        ref={button}
        type="button"
        className="icon-btn pmenu__btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`More for ${project.name}`}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <MoreIcon />
      </button>
      {open && (
        // biome-ignore lint/a11y/noStaticElementInteractions: keys of the menu inside
        <div ref={menu} className="prio-menu pmenu" onKeyDown={onKey}>
          {renaming ? (
            <form
              className="pmenu__rename"
              aria-label={`Rename ${project.name}`}
              onSubmit={(e) => {
                e.preventDefault();
                void run(
                  () => client.rename(project.key, name),
                  () => button.current?.focus(),
                );
              }}
            >
              <label>
                Name
                <input
                  type="text"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <p className="pmenu__hint">Leave it blank to use the folder’s name.</p>
              <div className="pmenu__actions">
                <button
                  type="button"
                  className="btn btn--quiet pmenu__cancel"
                  onClick={() => close(true)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn" aria-disabled={busy || undefined}>
                  Save
                </button>
              </div>
            </form>
          ) : confirming ? (
            <div
              className="pmenu__confirm"
              role="alertdialog"
              aria-label={`Remove ${project.name}`}
            >
              <p>{removeText}</p>
              <div className="pmenu__actions">
                <button
                  type="button"
                  className="btn btn--quiet pmenu__cancel"
                  onClick={() => close(true)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn--danger"
                  aria-disabled={busy || undefined}
                  onClick={() =>
                    run(
                      () => client.remove(project.key),
                      () => {
                        // This tab leaves the project it removed.
                        if (project.key !== selected) return;
                        const next = projects.find((p) => p.key !== project.key);
                        if (next) selectProject(next.key, 'replace');
                      },
                    )
                  }
                >
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <div id={menuId} role="menu" aria-label={`${project.name}`}>
              <button
                type="button"
                role="menuitem"
                className="prio-menu__item"
                aria-disabled={project.unreadable || undefined}
                onClick={() => {
                  if (project.unreadable) return;
                  setName(project.name);
                  setRenaming(true);
                }}
              >
                Rename…
                {project.unreadable && <Why>Its saved cards can’t be read</Why>}
              </button>
              <button
                type="button"
                role="menuitem"
                className="prio-menu__item"
                aria-disabled={project.resolved === 0 || busy || undefined}
                onClick={() => {
                  if (project.resolved > 0) void run(() => client.clear(project.key));
                }}
              >
                Clear resolved cards
                {project.resolved === 0 && <Why>No resolved cards yet</Why>}
              </button>
              <button
                type="button"
                role="menuitem"
                className="prio-menu__item"
                aria-disabled={live || undefined}
                onClick={() => {
                  if (!live) setConfirming(true);
                }}
              >
                Remove project…
                {live && <Why>Close its Claude sessions first</Why>}
              </button>
            </div>
          )}
          {error && (
            <p className="prio-menu__note" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </span>
  );
}
