import * as React from "react";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "outline" | "ghost";
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className = "", variant = "default", ...props }, ref) => {
    return (
      <button
        ref={ref}
        className={`inline-flex items-center justify-center rounded-lg text-sm font-medium transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 h-10 px-4 py-2 ${
          variant === "default"
            ? "bg-white text-black hover:bg-neutral-200"
            : "border border-neutral-800 hover:bg-neutral-900"
        } ${className}`}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
