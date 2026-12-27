import type { ReactNode } from 'react';
import type { ItemKind } from '../api/types';

interface IconProps {
  size?: number;
}

function Svg({ size = 14, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const CheckIcon = ({ size = 13 }: IconProps) => (
  <Svg size={size}>
    <path d="m3.2 8.4 3 3 6.6-7" />
  </Svg>
);

export const MoreIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <circle cx="3.5" cy="8" r="0.6" fill="currentColor" />
    <circle cx="8" cy="8" r="0.6" fill="currentColor" />
    <circle cx="12.5" cy="8" r="0.6" fill="currentColor" />
  </Svg>
);

export const CopyIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
    <path d="M3.5 10.5h-.4A1.1 1.1 0 0 1 2 9.4V3.1A1.1 1.1 0 0 1 3.1 2h6.3a1.1 1.1 0 0 1 1.1 1.1v.4" />
  </Svg>
);

export const CrossIcon = ({ size = 13 }: IconProps) => (
  <Svg size={size}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Svg>
);

export const PinIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <path d="M10.1 2.2 13.8 5.9M11.2 3.3 8 6.4l-3 .2-1.2 1.2 4.4 4.4 1.2-1.2.2-3 3.1-3.2M6 10 2.4 13.6" />
  </Svg>
);

/** A drag handle: two columns of dots. */
export const GripIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <path d="M6 3.5h.01M10 3.5h.01M6 8h.01M10 8h.01M6 12.5h.01M10 12.5h.01" strokeWidth={2.2} />
  </Svg>
);

export const PencilIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <path d="M10.9 2.6a1.5 1.5 0 0 1 2.5 2.5l-7.6 7.6-3.2.7.7-3.2 7.6-7.6Z" />
  </Svg>
);

export const FolderIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <path d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3l1.5 1.75h5c.83 0 1.5.67 1.5 1.5v5.75c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5v-7.5Z" />
  </Svg>
);

export const BellIcon = ({ size = 15, off = false }: IconProps & { off?: boolean }) => (
  <Svg size={size}>
    <path d="M4 11.25V7a4 4 0 0 1 8 0v4.25l1.25 1.25H2.75L4 11.25Z" />
    <path d="M6.5 14.25h3" />
    {off && <path d="M2.5 2.5l11 11" />}
  </Svg>
);

/** A terminal prompt: Claude's words set as in Claude Code. */
export const TerminalIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.5" />
    <path d="M4.5 6.25 6.75 8 4.5 9.75M8.25 10h3" />
  </Svg>
);

/** Full screen: two corners pointing out. */
export const ExpandIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />
  </Svg>
);

/** Back from full screen: two corners pointing in. */
export const ShrinkIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <path d="M13.5 6.5h-4v-4M9.5 6.5l4-4M2.5 9.5h4v4M6.5 9.5l-4 4" />
  </Svg>
);

/** Summarize: many lines folding into one. */
export const SummarizeIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <path d="M3 3.5h10M3 6.5h10M3 9.5h6" />
    <path d="m5.5 12.5 2.5-1.5 2.5 1.5" />
  </Svg>
);

/** To the end of a long text: down to a line. */
export const ToEndIcon = ({ size = 14 }: IconProps) => (
  <Svg size={size}>
    <path d="M8 2.5v7.5M4.5 6.75 8 10.25l3.5-3.5M3.5 13.5h9" />
  </Svg>
);

/** Answer beside the conversation: two panes side by side. */
export const ColumnsIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <path d="M10 2.75v10.5" />
  </Svg>
);

/** Cards as one-line rows: three stacked bars. */
export const RowsIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <rect x="1.75" y="2.25" width="12.5" height="3" rx="1" />
    <rect x="1.75" y="6.5" width="12.5" height="3" rx="1" />
    <rect x="1.75" y="10.75" width="12.5" height="3" rx="1" />
  </Svg>
);

/** Settings: sliders would read as a filter, so a gear. */
export const GearIcon = ({ size = 17 }: IconProps) => (
  <Svg size={size}>
    <circle cx="8" cy="8" r="2" />
    <path d="M6.9 2.35h2.2l.35 1.75 1.2.7 1.7-.58 1.1 1.9L12.1 7.3v1.4l1.35 1.18-1.1 1.9-1.7-.58-1.2.7-.35 1.75H6.9l-.35-1.75-1.2-.7-1.7.58-1.1-1.9L3.9 8.7V7.3L2.55 6.12l1.1-1.9 1.7.58 1.2-.7z" />
  </Svg>
);

export const SystemIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5" />
    <path d="M5.5 13.75h5" />
  </Svg>
);

export const SunIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" />
  </Svg>
);

export const MoonIcon = ({ size = 15 }: IconProps) => (
  <Svg size={size}>
    <path d="M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1Z" />
  </Svg>
);

/** A side panel, with an arrow to close it (`open`) or to bring it back. */
export const PanelIcon = ({ size = 16, open = true }: IconProps & { open?: boolean }) => (
  <Svg size={size}>
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M6 2.5v11" />
    <path d={open ? 'm11 6-2 2 2 2' : 'm9 6 2 2-2 2'} />
  </Svg>
);

export const ChevronIcon = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
  </svg>
);

/** Two ticks; CSS draws the first for "sent" and both for "delivered". */
export const TicksIcon = () => (
  <svg
    width="17"
    height="12"
    viewBox="0 0 17 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M1 6.6 4.2 9.8 10.4 2.2" />
    <path d="M7.4 8.6 8.6 9.8 14.8 2.2" />
  </svg>
);

const KIND_PATHS: Record<ItemKind, ReactNode> = {
  question: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M6.3 6.3a1.8 1.8 0 1 1 2.6 1.6c-.6.3-.9.7-.9 1.3" />
      <path d="M8 11.4v.1" />
    </>
  ),
  single_choice: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="none" />
    </>
  ),
  multi_choice: (
    <>
      <rect x="2" y="2" width="12" height="12" rx="3" />
      <path d="m5.2 8.2 2 2 3.6-4.2" />
    </>
  ),
  suggestion: <path d="M10.9 2.6a1.5 1.5 0 0 1 2.5 2.5l-7.6 7.6-3.2.7.7-3.2 7.6-7.6Z" />,
  result: <path d="M2.5 13.5v-4M6.2 13.5v-8M9.8 13.5v-5.5M13.5 13.5v-11" />,
  prompt: <path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5Z" />,
};

const KIND_LABEL: Record<ItemKind, string> = {
  question: 'Question',
  single_choice: 'Pick one',
  multi_choice: 'Pick any',
  suggestion: 'Suggestion',
  result: 'Result',
  prompt: 'From you',
};

export function KindBadge({ kind }: { kind: ItemKind }) {
  return (
    <span className="kind">
      <Svg>{KIND_PATHS[kind]}</Svg>
      {KIND_LABEL[kind]}
    </span>
  );
}
