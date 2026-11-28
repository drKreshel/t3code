import { AppWindowIcon } from "lucide-react";

import { canOpenBoardWindows, openBoardWindow } from "../../boardWindow";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Opens a boards page in its own desktop window; hidden where there is none. */
export function OpenInNewWindowButton({
  path,
  label,
}: {
  readonly path: string;
  readonly label: string;
}) {
  if (!canOpenBoardWindows) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            size="icon-xs"
            variant="ghost"
            onClick={() => openBoardWindow(path)}
          />
        }
      >
        <AppWindowIcon />
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}
