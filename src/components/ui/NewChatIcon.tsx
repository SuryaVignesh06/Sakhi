import React from 'react';

interface NewChatIconProps extends React.SVGProps<SVGSVGElement> {
  size?: number;
  strokeWidth?: number;
  className?: string;
}

/**
 * Custom New Chat / Compose Icon matching the user's reference image:
 * A rounded pen outline inside a looped curved border.
 */
export function NewChatIcon({
  size = 18,
  strokeWidth = 2,
  className = '',
  ...props
}: NewChatIconProps) {
  return (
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
      {/* Outer curved loop */}
      <path d="M12 3a9 9 0 1 0 8.7 6.7" />
      {/* Angled pencil */}
      <path d="M18.4 5.6l-5.7 5.7a1.5 1.5 0 0 0-.4.8l-.5 2.5 2.5-.5a1.5 1.5 0 0 0 .8-.4l5.7-5.7a1.5 1.5 0 0 0 0-2.1l-.3-.3a1.5 1.5 0 0 0-2.1 0z" />
    </svg>
  );
}

export default NewChatIcon;
