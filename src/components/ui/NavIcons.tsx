import React from 'react';

/**
 * The rail's own icon set.
 *
 * The destinations were drawn from stock Lucide glyphs while New chat had a
 * hand-drawn one, so one button in the column looked like it came from a
 * different app than the other five. These are built in the same language as
 * `NewChatIcon` — one 24px box, currentColor strokes, round caps and joins —
 * and each one is shaped differently enough to be told apart at 18px without
 * reading its label.
 */

export interface NavIconProps extends React.SVGProps<SVGSVGElement> {
  size?: number;
  strokeWidth?: number;
}

const Frame: React.FC<NavIconProps & { children: React.ReactNode }> = ({
  size = 18,
  strokeWidth = 1.6,
  className = '',
  children,
  ...props
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    {children}
  </svg>
);

/** Dashboard — an asymmetric bento, not the usual four equal squares. */
export const DashboardIcon: React.FC<NavIconProps> = (props) => (
  <Frame {...props}>
    <rect x="3.2" y="3.2" width="7.2" height="17.6" rx="2.6" />
    <rect x="13.6" y="3.2" width="7.2" height="7.2" rx="2.6" />
    <rect x="13.6" y="13.6" width="7.2" height="7.2" rx="2.6" />
  </Frame>
);

/** Projects — stacked plates, reading as work filed in layers. */
export const ProjectsIcon: React.FC<NavIconProps> = (props) => (
  <Frame {...props}>
    <path d="M12 2.9 20.6 7.5 12 12.1 3.4 7.5z" />
    <path d="M3.4 12.2 12 16.8l8.6-4.6" />
    <path d="M3.4 16.4 12 21l8.6-4.6" />
  </Frame>
);

/** Calendar — a soft frame with one day lit rather than a grid of dots. */
export const CalendarIcon: React.FC<NavIconProps> = (props) => (
  <Frame {...props}>
    <rect x="3.2" y="4.8" width="17.6" height="16" rx="4.2" />
    <path d="M3.2 9.9h17.6" />
    <path d="M8.2 2.8v4.1M15.8 2.8v4.1" />
    <circle cx="12" cy="15.3" r="1.7" fill="currentColor" stroke="none" />
  </Frame>
);

/** Books — an open spread, which no other entry in the rail resembles. */
export const BooksIcon: React.FC<NavIconProps> = (props) => (
  <Frame {...props}>
    <path d="M12 7.1C10.2 5.4 7.7 4.6 4.8 4.8a1.2 1.2 0 0 0-1.1 1.2v10.8a1.2 1.2 0 0 0 1.2 1.2c2.8-.2 5.2.6 7.1 2.2" />
    <path d="M12 7.1c1.8-1.7 4.3-2.5 7.2-2.3a1.2 1.2 0 0 1 1.1 1.2v10.8a1.2 1.2 0 0 1-1.2 1.2c-2.8-.2-5.2.6-7.1 2.2" />
    <path d="M12 7.1v13.1" />
  </Frame>
);

export default { DashboardIcon, ProjectsIcon, CalendarIcon, BooksIcon };
