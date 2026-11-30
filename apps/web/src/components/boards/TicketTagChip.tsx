import type { CSSProperties, ReactNode } from "react";

import { Badge } from "../ui/badge";
import { tagColor } from "./boardsPresentation";

const tagStyle = (tag: string) => ({ "--label": tagColor(tag) }) as CSSProperties;

/** A ticket tag, tinted with its own color. */
export function TicketTagChip({
  tag,
  size = "sm",
  children,
}: {
  readonly tag: string;
  readonly size?: "sm" | "default";
  readonly children?: ReactNode;
}) {
  return (
    <Badge size={size} variant="label" className="min-w-0 max-w-40 shrink" style={tagStyle(tag)}>
      <span className="truncate">{tag}</span>
      {children}
    </Badge>
  );
}

/** A tag that filters the board: tinted when on, outlined when off. */
export function TagFilterChip({
  tag,
  count,
  active,
  onToggle,
}: {
  readonly tag: string;
  readonly count: number;
  readonly active: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <Badge
      size="lg"
      variant={active ? "label" : "outline"}
      className="max-w-48"
      style={tagStyle(tag)}
      render={<button type="button" aria-pressed={active} onClick={onToggle} />}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-(--label)" />
      <span className="truncate">{tag}</span>
      <span className="text-muted-foreground tabular-nums">{count}</span>
    </Badge>
  );
}
