import { normalizeTicketTag, type Ticket } from "@t3tools/contracts/forkBoards";
import { PlusIcon, TagIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useBoardsDispatch } from "../../state/boards";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSearchInput,
  MenuTrigger,
} from "../ui/menu";
import type { BoardTagCount } from "./boards.logic";
import { TicketTagChip } from "./TicketTagChip";

/**
 * A ticket's tags with a remove button each, and a menu that toggles the
 * board's tags or creates a new one from what is typed.
 */
export function TicketTagsEditor({
  ticket,
  boardTags,
  readOnly,
}: {
  readonly ticket: Ticket;
  /** Tags in use on the ticket's board, most used first. */
  readonly boardTags: ReadonlyArray<BoardTagCount>;
  readonly readOnly: boolean;
}) {
  const dispatch = useBoardsDispatch();
  const [filter, setFilter] = useState("");
  const typed = normalizeTicketTag(filter);
  const setTags = (tags: ReadonlyArray<string>) =>
    void dispatch({ type: "ticket.update", ticketId: ticket.id, tags: [...tags] });
  const toggle = (tag: string) =>
    setTags(
      ticket.tags.includes(tag)
        ? ticket.tags.filter((entry) => entry !== tag)
        : [...ticket.tags, tag],
    );
  const known = [
    ...ticket.tags.filter((tag) => !boardTags.some((entry) => entry.tag === tag)),
    ...boardTags.map((entry) => entry.tag),
  ];
  const visible = typed === null ? known : known.filter((tag) => tag.includes(typed));
  const canCreate = typed !== null && !known.includes(typed);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {ticket.tags.map((tag) => (
        <TicketTagChip key={tag} tag={tag} size="default">
          {!readOnly ? (
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              className="-me-0.5 rounded-sm opacity-70 hover:opacity-100"
              onClick={() => toggle(tag)}
            >
              <XIcon className="size-3" />
            </button>
          ) : null}
        </TicketTagChip>
      ))}
      {readOnly ? (
        ticket.tags.length === 0 ? (
          <span className="text-xs text-muted-foreground">No tags</span>
        ) : null
      ) : (
        <Menu onOpenChange={(open) => !open && setFilter("")}>
          <MenuTrigger
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                aria-label={ticket.tags.length === 0 ? "Add tags" : "Edit tags"}
              />
            }
          >
            {ticket.tags.length === 0 ? <TagIcon /> : <PlusIcon />}
            {ticket.tags.length === 0 ? "Add tags" : null}
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuSearchInput
              autoFocus
              value={filter}
              placeholder="Find or create a tag"
              aria-label="Find or create a tag"
              onChange={(event) => setFilter(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || typed === null) return;
                event.preventDefault();
                toggle(canCreate ? typed : (visible[0] ?? typed));
                setFilter("");
              }}
            />
            {canCreate ? (
              <MenuItem
                closeOnClick={false}
                onClick={() => {
                  toggle(typed);
                  setFilter("");
                }}
              >
                <PlusIcon />
                Create tag “{typed}”
              </MenuItem>
            ) : null}
            {visible.length > 0 ? (
              <MenuGroup>
                <MenuGroupLabel>Tags on this board</MenuGroupLabel>
                {visible.map((tag) => (
                  <MenuCheckboxItem
                    key={tag}
                    checked={ticket.tags.includes(tag)}
                    closeOnClick={false}
                    onCheckedChange={() => toggle(tag)}
                  >
                    {tag}
                  </MenuCheckboxItem>
                ))}
              </MenuGroup>
            ) : !canCreate ? (
              <MenuItem disabled>Type a tag name, like bug</MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
