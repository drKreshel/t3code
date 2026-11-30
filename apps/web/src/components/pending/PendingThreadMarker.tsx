import { InboxIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** A chat's open pending items, beside its title in the sidebar. */
export function PendingThreadMarker({ count }: { readonly count: number }) {
  const label = count === 1 ? "1 pending item" : `${count} pending items`;
  return (
    <SharedTooltipTrigger
      render={<Badge variant="warning" size="sm" aria-label={label} />}
      label={label}
    >
      <InboxIcon className="size-2.5" />
      {count}
    </SharedTooltipTrigger>
  );
}
