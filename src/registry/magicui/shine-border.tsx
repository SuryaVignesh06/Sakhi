import * as React from "react";
import "./shine-border.css";

export interface ShineBorderProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "color"> {
  borderRadius?: number;
  borderWidth?: number;
  duration?: number;
  color?: string | string[];
  shineColor?: string | string[];
  /**
   * The blurred copy behind the border.
   *
   * On by default, because that halo is most of what the effect is for on a
   * card. Off where the surface wants a line and nothing else — the chat
   * composer, which had its glow deliberately removed.
   */
  glow?: boolean;
  /**
   * Sweep a lit arc around the border instead of drifting a radial gradient
   * across it.
   *
   * Upstream animates `background-position` over a radial gradient at 300%
   * size. On a small square that reads as a shine; on anything wide it does
   * not. A radial gradient stretched over a 760px card puts nearly the same
   * colour along the entire perimeter, so the position genuinely changes and
   * the border still looks static — measurably animating, visibly not.
   *
   * The sweep is a conic gradient rotated about the element's centre, which
   * is the shape a travelling border actually wants: a lit arc with a dark
   * gap behind it, going round.
   */
  sweep?: boolean;
  className?: string;
  children?: React.ReactNode;
}

/**
 * The lit arc, as conic-gradient stops.
 *
 * The palette is packed into ARC_START..ARC_END and the rest of the turn is
 * transparent. That gap is what makes the rotation legible — a ring lit the
 * whole way round just changes hue, where a ring with a dark side has a
 * visible leading edge travelling along it.
 */
const ARC_START = 40;
const ARC_END = 260;

function conicStops(colors: string[]): string {
  return colors
    .map((c, i) => {
      const t = colors.length === 1 ? 0.5 : i / (colors.length - 1);
      return `${c} ${Math.round(ARC_START + t * (ARC_END - ARC_START))}deg`;
    })
    .join(", ");
}

/**
 * @name Shine Border
 * @description An animated luminous border effect from MagicUI.
 */
export function ShineBorder({
  borderRadius = 8,
  borderWidth = 1.5,
  duration = 14,
  color,
  shineColor = ["#A07CFE", "#FE8FB5", "#FFBE7B"],
  glow = true,
  sweep = true,
  className = "",
  style,
  children,
  ...props
}: ShineBorderProps) {
  const activeColors = color ?? shineColor;
  const colorList = Array.isArray(activeColors) ? activeColors : [activeColors];
  const colorString = colorList.join(",");

  return (
    <div
      style={
        {
          "--border-radius": `${borderRadius}px`,
          "--border-width": `${borderWidth}px`,
          "--duration": `${duration}s`,
          "--background-radial-gradient": `radial-gradient(transparent,transparent,${colorString},transparent,transparent)`,
          /* Only the STOPS, never the whole gradient.

             A custom property's value is substituted where it is DECLARED.
             Declaring `conic-gradient(from var(--shine-angle), …)` here — on
             the container — resolves `--shine-angle` against the container,
             which has no animation on it; the angle is animated on the child
             that paints the border. The result computed to a gradient with
             the `from` clause dropped entirely and never moved.

             So the stops ride across as data and the gradient itself is
             written in the stylesheet, on the element whose angle animates. */
          "--shine-stops": `transparent 0deg, ${conicStops(colorList)}, transparent 300deg`,
          ...style,
        } as React.CSSProperties
      }
      className={`shine-border-container ${sweep ? "shine-border-container--sweep" : ""} ${className}`}
      {...props}
    >
      {glow && <div className="shine-border-glow" aria-hidden="true" />}
      <div className="shine-border-element" aria-hidden="true" />
      {children}
    </div>
  );
}

export default ShineBorder;
