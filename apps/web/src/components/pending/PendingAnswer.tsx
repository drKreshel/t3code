import { PENDING_OTHER_CHOICE } from "@t3tools/client-runtime/pending-items";
import { PENDING_TEXT_MAX_LENGTH, type PendingItemDetail } from "@t3tools/contracts/forkPending";
import {
  CheckIcon,
  CircleSlashIcon,
  MessageCircleQuestionIcon,
  SendIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactElement } from "react";

import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { formatShortcutLabel } from "../../keybindings";
import type { PendingAnswerControls } from "./usePendingAnswer";

function OptionRow({
  value,
  index,
  label,
  description,
  recommended,
  showKeys,
}: {
  readonly value: string;
  readonly index: number | null;
  readonly label: string;
  readonly description: string | null;
  readonly recommended: boolean;
  readonly showKeys: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border px-3 py-2.5 has-data-checked:border-primary/48 has-data-checked:bg-accent/40 hover:bg-accent/30">
      <Radio value={value} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {label}
          {recommended ? (
            <Badge variant="success" size="sm">
              Recommended
            </Badge>
          ) : null}
        </span>
        {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
      </span>
      {showKeys && index !== null ? <Kbd>{index}</Kbd> : null}
    </label>
  );
}

const SEND_SHORTCUT = formatShortcutLabel({
  key: "enter",
  modKey: true,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
});

/** The button with its shortcut in a tooltip, where the page's keys work. */
function WithShortcut({
  button,
  label,
  shortcut,
}: {
  readonly button: ReactElement;
  readonly label: string;
  readonly shortcut: string | null;
}) {
  if (shortcut === null) return button;
  return <SharedTooltipTrigger render={button} label={`${label} (${shortcut})`} />;
}

/**
 * The answer form for one open item: options with the recommended one marked,
 * "Something else", a note, and Send / Ask. A todo has Done instead of options.
 */
export function PendingAnswer({
  item,
  answer,
  showKeys = false,
}: {
  readonly item: PendingItemDetail;
  readonly answer: PendingAnswerControls;
  /** Shows the 1-9 and ⌘↵ hints where the page's keys work. */
  readonly showKeys?: boolean;
}) {
  const { draft } = answer;
  const choice = draft?.choice ?? null;
  const text = draft?.text ?? "";
  const hasOptions = item.kind === "decision" && item.options.length > 0;
  const noteLabel =
    item.kind === "todo"
      ? "Note (optional)"
      : !hasOptions
        ? "Write your answer, or a question for the agent"
        : choice === PENDING_OTHER_CHOICE
          ? "What you want instead"
          : "Note (optional)";

  return (
    <div className="flex flex-col gap-3">
      {answer.stale ? (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>
            This item changed after you started answering. Read it again before you send.
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={answer.keepDraft}>
              Keep my answer
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {hasOptions ? (
        <RadioGroup
          aria-label="Options"
          value={choice ?? ""}
          onValueChange={(value) => answer.choose(typeof value === "string" ? value : null)}
        >
          {item.options.map((option, index) => (
            <OptionRow
              key={option.id}
              value={option.id}
              index={index + 1}
              label={option.label}
              description={option.description}
              recommended={option.recommended}
              showKeys={showKeys}
            />
          ))}
          <OptionRow
            value={PENDING_OTHER_CHOICE}
            index={null}
            label="Something else"
            description="Write what you want instead."
            recommended={false}
            showKeys={false}
          />
        </RadioGroup>
      ) : null}
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">{noteLabel}</span>
        <Textarea
          data-pending-note
          size="sm"
          maxLength={PENDING_TEXT_MAX_LENGTH}
          value={text}
          placeholder={
            item.kind === "todo"
              ? "Anything the chat should know"
              : "Write here; Ask about this sends it as a question instead"
          }
          onChange={(event) => answer.setText(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {item.kind === "todo" ? (
          <WithShortcut
            label="Mark done"
            shortcut={showKeys ? "E" : null}
            button={
              <Button
                size="sm"
                disabled={answer.stale || answer.busy}
                onClick={() => void answer.markDone()}
              >
                <CheckIcon />
                Done
              </Button>
            }
          />
        ) : (
          <WithShortcut
            label="Send answer"
            shortcut={showKeys ? SEND_SHORTCUT : null}
            button={
              <Button
                size="sm"
                disabled={!answer.ready || answer.stale || answer.busy}
                onClick={() => void answer.send()}
              >
                <SendIcon />
                Send answer
              </Button>
            }
          />
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={text.trim().length === 0 || answer.busy}
          onClick={() => void answer.ask()}
        >
          <MessageCircleQuestionIcon />
          Ask about this
        </Button>
        <SharedTooltipTrigger
          label="Close it without an answer and tell the chat"
          render={
            <Button
              size="sm"
              variant="ghost-muted"
              className="ms-auto"
              disabled={answer.busy}
              onClick={() => void answer.dismiss()}
            />
          }
        >
          <CircleSlashIcon />
          No longer needed
        </SharedTooltipTrigger>
      </div>
    </div>
  );
}
