import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { SubTicketProgress } from "./boards.logic";

/** `4 / 17`, a bar, and the percent of direct sub-tickets in the last column. */
export function SubTicketProgressMeter({ progress }: { readonly progress: SubTicketProgress }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground" />
        }
      >
        <span>
          {progress.done} / {progress.total}
        </span>
        <span
          aria-hidden
          className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted-foreground/15"
        >
          <span className="block h-full bg-success" style={{ width: `${progress.percent}%` }} />
        </span>
        <span>{progress.percent}%</span>
      </TooltipTrigger>
      <TooltipPopup side="top">
        {progress.done} of {progress.total} sub-tickets in {progress.columnName}
      </TooltipPopup>
    </Tooltip>
  );
}
