import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface ClearFiltersButtonProps {
  onClick: () => void;
  label?: string;
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
}

/**
 * Prominent red-tinted X button shown in filter toolbars whenever any filter
 * is active so filtered views are immediately recognizable and easy to reset.
 */
export function ClearFiltersButton({
  onClick,
  label = "Clear filters",
  side = "bottom",
  className,
}: ClearFiltersButtonProps) {
  return (
    <Tooltip content={label} side={side}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={label}
        onClick={onClick}
        className={cn(
          "h-8 w-8 p-0 border-rose-500/40 bg-rose-500/15 text-rose-300 hover:border-rose-500/60 hover:bg-rose-500/25 hover:text-rose-200",
          className,
        )}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </Tooltip>
  );
}
