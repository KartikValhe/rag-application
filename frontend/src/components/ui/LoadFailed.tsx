import React from "react";
import { CloudOff } from "lucide-react";
import { Button } from "./Button";
import { cn } from "@/utils/cn";

export interface LoadFailedProps {
  /** A short, neutral sentence. Never text that came from the server. */
  title?: string;
  description?: string;
  /** The retry action. Without it no button is shown (use only where a retry has no meaning). */
  onRetry?: () => void;
  className?: string;
}

// The "failed" state of a data screen (step 6b-15): the request did not work. It is neither the empty state (nothing is there) nor a
// reproach to the user. The text is fixed and never taken from the server; the button asks again.
export const LoadFailed: React.FC<LoadFailedProps> = ({
  title = "We could not load this",
  description = "Something went wrong while loading. Please try again.",
  onRetry,
  className,
}) => (
  <div
    role="alert"
    className={cn("flex flex-col items-center justify-center rounded-lg border border-dashed border-border p-8 text-center sm:p-12", className)}
  >
    <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-text-subtle">
      <CloudOff className="h-6 w-6" aria-hidden="true" />
    </div>
    <h2 className="text-base font-semibold text-text">{title}</h2>
    <p className="mt-1 max-w-sm text-sm text-text-muted">{description}</p>
    {onRetry ? (
      <div className="mt-5">
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onRetry}>
          Try again
        </Button>
      </div>
    ) : null}
  </div>
);
