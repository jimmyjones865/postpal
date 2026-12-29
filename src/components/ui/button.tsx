import * as React from "react";

import { cn } from "@/lib/utils";

const BASE = "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0";
const VARIANTS = {
  default: "bg-primary text-primary-foreground hover:bg-primary/90",
  destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
  outline: "border border-input bg-background hover:bg-accent hover:text-accent-foreground",
  secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
  ghost: "hover:bg-accent hover:text-accent-foreground",
};
const SIZES = { default: "h-10 px-4 py-2", sm: "h-9 px-3", icon: "h-10 w-10" };

interface Look {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
}
const look = ({ variant = "default", size = "default" }: Look, className?: string) => cn(BASE, VARIANTS[variant], SIZES[size], className);

export function Button({ className, variant, size, ...props }: React.ComponentProps<"button"> & Look) {
  return <button className={look({ variant, size }, className)} {...props} />;
}

/** Link that looks like a button, opens a new tab. */
export function ButtonLink({ className, variant, size, ...props }: React.ComponentProps<"a"> & Look) {
  return <a target="_blank" rel="noopener noreferrer" className={look({ variant, size }, className)} {...props} />;
}
