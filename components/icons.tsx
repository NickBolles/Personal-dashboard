/** Inline icons (no icon font / bundle). All decorative: aria-hidden. */
type P = { className?: string };
export const ContextIcon = ({ className }: P) =>
  base(
    <>
      <rect x="4" y="4" width="11" height="13" rx="2" />
      <path d="M9 7h11v13H9M7 8h5M7 12h5" />
    </>,
    className,
  );
export const PaperclipIcon = ({ className }: P) => base(<path d="m8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2M5 15 15 5" />, className);
export const ImageIcon = ({ className }: P) =>
  base(
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8" cy="8" r="1" />
      <path d="m3 17 6-6 4 4 3-3 5 5" />
    </>,
    className,
  );
export const ChipIcon = ({ className }: P) =>
  base(
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9" y="9" width="6" height="6" />
      <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
    </>,
    className,
  );
const base = (d: React.ReactNode, className = "h-6 w-6") => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={className}
  >
    {d}
  </svg>
);
export const CloseIcon = ({ className }: P) => base(<path d="m6 6 12 12M18 6 6 18" />, className);
export const HomeIcon = ({ className }: P) =>
  base(
    <>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
    </>,
    className,
  );
export const ChatIcon = ({ className }: P) =>
  base(
    <>
      <path d="M4 5h16v11H8l-4 4z" />
    </>,
    className,
  );
export const BellIcon = ({ className }: P) =>
  base(
    <>
      <path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </>,
    className,
  );
export const MoreIcon = ({ className }: P) =>
  base(
    <>
      <rect x="4" y="4" width="6" height="6" rx="1.5" />
      <rect x="14" y="4" width="6" height="6" rx="1.5" />
      <rect x="4" y="14" width="6" height="6" rx="1.5" />
      <rect x="14" y="14" width="6" height="6" rx="1.5" />
    </>,
    className,
  );
export const TodoIcon = ({ className }: P) =>
  base(
    <>
      <path d="m4 7 2 2 4-4" />
      <path d="M13 7h7M13 17h7" />
      <rect x="4" y="14" width="6" height="6" rx="1.5" />
    </>,
    className,
  );
export const CalendarIcon = ({ className }: P) =>
  base(
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>,
    className,
  );
export const CompassIcon = ({ className }: P) =>
  base(
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" />
    </>,
    className,
  );
export const HouseIcon = ({ className }: P) =>
  base(
    <>
      <path d="M4 11 12 4l8 7v9H4z" />
      <path d="M10 20v-5h4v5" />
    </>,
    className,
  );
export const BrainIcon = ({ className }: P) =>
  base(
    <>
      <path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3V4z" />
      <path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3V4z" />
    </>,
    className,
  );
export const FlagIcon = ({ className }: P) =>
  base(
    <>
      <path d="M5 21V4h11l-2 4 2 4H5" />
    </>,
    className,
  );
export const GearIcon = ({ className }: P) =>
  base(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>,
    className,
  );
export const SendIcon = ({ className }: P) =>
  base(
    <>
      <path d="M4 12 20 4l-6 16-2-7z" />
    </>,
    className,
  );
export const StopIcon = ({ className }: P) =>
  base(
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </>,
    className,
  );
export const PlusIcon = ({ className }: P) =>
  base(
    <>
      <path d="M12 5v14M5 12h14" />
    </>,
    className,
  );
export const ForkIcon = ({ className }: P) =>
  base(
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="18" cy="5" r="2" />
      <circle cx="12" cy="19" r="2" />
      <path d="M6 7v2a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V7M12 13v4" />
    </>,
    className,
  );
export const ToolIcon = ({ className }: P) =>
  base(
    <>
      <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z" />
    </>,
    className,
  );
export const ChevronIcon = ({ className }: P) =>
  base(
    <>
      <path d="m9 6 6 6-6 6" />
    </>,
    className,
  );
export const PanelIcon = ({ className }: P) =>
  base(
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>,
    className,
  );
export const AlertIcon = ({ className }: P) =>
  base(
    <>
      <path d="M12 3 2 20h20z" />
      <path d="M12 10v4M12 17h.01" />
    </>,
    className,
  );
export const CheckIcon = ({ className }: P) =>
  base(
    <>
      <path d="m5 12 5 5 9-10" />
    </>,
    className,
  );
export const WalletIcon = ({ className }: P) =>
  base(
    <>
      <path d="M4 7h15a1 1 0 0 1 1 1v11H5a1 1 0 0 1-1-1z" />
      <path d="M4 7V6a2 2 0 0 1 2-2h11v3" />
      <path d="M16 13.5h.01" />
    </>,
    className,
  );
export const SearchIcon = ({ className }: P) =>
  base(
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>,
    className,
  );
export const PeopleIcon = ({ className }: P) =>
  base(
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" />
      <path d="M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.8c1.6.6 2.7 2.2 3 4.7" />
    </>,
    className,
  );
export const LightIcon = ({ className }: P) =>
  base(
    <>
      <path d="M9 18h6M10 21h4" />
      <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" />
    </>,
    className,
  );
export const CameraIcon = ({ className }: P) =>
  base(
    <>
      <path d="M4 7h3l2-2.5h6L17 7h3v12H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>,
    className,
  );
export const WorkIcon = ({ className }: P) =>
  base(
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
      <path d="M3 13h18" />
    </>,
    className,
  );

/** Workouts (distinct from Initiatives' flag). */
export const DumbbellIcon = ({ className }: P) =>
  base(
    <>
      <path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11" />
    </>,
    className,
  );

/** Areas: one tree for work and conversations. */
export const AreasIcon = ({ className }: P) =>
  base(
    <>
      <rect x="3" y="3.5" width="7" height="5" rx="1.5" />
      <rect x="13" y="10" width="8" height="4.5" rx="1.5" />
      <rect x="13" y="16.5" width="8" height="4.5" rx="1.5" />
      <path d="M6.5 8.5v10.25H13M6.5 12.25H13" />
    </>,
    className,
  );
export const SunIcon = ({ className }: P) =>
  base(
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
    </>,
    className,
  );
export const InboxIcon = ({ className }: P) =>
  base(
    <>
      <path d="M3 13.5 5.5 5h13l2.5 8.5V19H3z" />
      <path d="M3 13.5h5l1.5 2.5h5l1.5-2.5h5" />
    </>,
    className,
  );

/** Command / action (palette rows). */
export const BoltIcon = ({ className }: P) =>
  base(
    <>
      <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />
    </>,
    className,
  );
export const ThumbUpIcon = ({ className }: P) =>
  base(
    <>
      <path d="M7 10v11" />
      <path d="M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 7A2 2 0 0 1 17.5 21H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h2.8a2 2 0 0 0 1.8-1.1L12 2a3.1 3.1 0 0 1 3 3.9Z" />
    </>,
    className,
  );
export const ThumbDownIcon = ({ className }: P) =>
  base(
    <>
      <path d="M17 14V3" />
      <path d="M9 18.1 10 14H4.2a2 2 0 0 1-1.9-2.6l2.3-7A2 2 0 0 1 6.5 3H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-2.8a2 2 0 0 0-1.8 1.1L12 22a3.1 3.1 0 0 1-3-3.9Z" />
    </>,
    className,
  );
export const ClockIcon = ({ className }: P) =>
  base(
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>,
    className,
  );
/** A wand: hand a change to an agent. */
export const WandIcon = ({ className }: P) =>
  base(
    <>
      <path d="m4 20 10.5-10.5" />
      <path d="m13 8 3 3" />
      <path d="M17.5 3v3M16 4.5h3M20 9.5v2M19 10.5h2M9.5 3.5v2M8.5 4.5h2" />
    </>,
    className,
  );
/** A sparkle: have an agent look into this one. */
export const SparkleIcon = ({ className }: P) =>
  base(
    <>
      <path d="M11 4c.5 4 2.5 6 6.5 6.5-4 .5-6 2.5-6.5 6.5-.5-4-2.5-6-6.5-6.5 4-.5 6-2.5 6.5-6.5Z" />
      <path d="M18.5 15.5v4M16.5 17.5h4" />
    </>,
    className,
  );
export const RetryIcon = ({ className }: P) =>
  base(
    <>
      <path d="M4 12a8 8 0 1 0 2.6-5.9" />
      <path d="M4 4.5V9h4.5" />
    </>,
    className,
  );
/** Give direction to something in flight. */
export const SteerIcon = ({ className }: P) =>
  base(
    <>
      <path d="M5 5v6a4 4 0 0 0 4 4h10" />
      <path d="m15 11 4 4-4 4" />
    </>,
    className,
  );
/** A run's report and timeline. */
export const LogIcon = ({ className }: P) =>
  base(
    <>
      <path d="m4 17 6-5-6-5" />
      <path d="M12 19h8" />
    </>,
    className,
  );
export const ExternalIcon = ({ className }: P) =>
  base(
    <>
      <path d="M10 5H5v14h14v-5" />
      <path d="M14 4h6v6M20 4l-9 9" />
    </>,
    className,
  );

/** Expand to full size: two corners pulling apart. */
export const ExpandIcon = ({ className }: P) =>
  base(
    <>
      <path d="M14 4h6v6" />
      <path d="M20 4l-7 7" />
      <path d="M10 20H4v-6" />
      <path d="M4 20l7-7" />
    </>,
    className,
  );
export const MenuIcon = ({ className }: P) => base(<path d="M4 7h16M4 12h16M4 17h16" />, className);
export const SessionsIcon = ({ className }: P) =>
  base(
    <>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 13 9 5 9-5" />
    </>,
    className,
  );
