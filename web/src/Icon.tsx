// Small inline stroke icons (24×24 viewBox). Decorative: always paired with a text label or aria-label.
export type IconName = 'tick' | 'question' | 'check' | 'frown' | 'battery' | 'hourglass' | 'eyeOff' | 'external' | 'play' | 'download';

const PATHS: Record<IconName, React.ReactNode> = {
  tick: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  question: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.3-2.4 3.6M12 17h.01" />
    </>
  ),
  check: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  frown: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M16 16.5s-1.5-2-4-2-4 2-4 2" />
      <path d="M9 9.5h.01M15 9.5h.01" />
    </>
  ),
  battery: (
    <>
      <rect x="2" y="7" width="17" height="10" rx="2" />
      <path d="M22 11v2M6 11v2" />
    </>
  ),
  hourglass: <path d="M6 3h12M6 21h12M7 3v3.5l5 5.5-5 5.5V21M17 3v3.5L12 12l5 5.5V21" />,
  eyeOff: (
    <>
      <path d="m3 3 18 18" />
      <path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.3 3M6.6 6.6C4 8.3 3 12 3 12s4 6 9 6a9 9 0 0 0 5.4-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  external: <path d="M7 17 17 7M8 7h9v9" />,
  play: <path d="M7 4.5v15l12-7.5z" />,
  download: <path d="M12 4v11m-5-5 5 5 5-5M5 20h14" />,
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
