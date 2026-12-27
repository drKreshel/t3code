import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { UserInputAttachmentAnswerPayload } from "@t3tools/contracts/providerPolicy";
import { getQuestionAnswerText, questionAnswerEntries } from "@t3tools/shared/questionAnswers";
import { mSource, msg, type M } from "gt-i18n";

export function userInputRequestQuestions(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "user_input_request" ? item.questions : undefined;
}

export function noneSelectedLabel(resolve: M = mSource) {
  return resolve(msg("None selected"));
}

export function getQuestionAnswerHistory(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mSource,
) {
  const entries = questionAnswerEntries(answer, questions).map(({ noneSelected, ...entry }) => ({
    ...entry,
    text: noneSelected ? noneSelectedLabel(resolve) : entry.text,
  }));
  const preview =
    entries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" · ") ||
    entries.flatMap((entry) => entry.attachments.map((file) => file.name)).join(", ");
  return { entries, preview: preview.replace(/\s+/g, " ").trim() };
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

/**
 * Reply text for a question answered in place. Message-mode answers arrive as their own
 * `async-answer:` user message; live answers go straight to the provider and leave none,
 * so clients show this as the user's reply.
 */
export function liveQuestionReplyText(item: {
  readonly responseMode?: "message" | undefined;
  readonly questions: ReadonlyArray<{ readonly id: string; readonly question: string }>;
  readonly questionAnswer?: UserInputAttachmentAnswerPayload | undefined;
}): string | undefined {
  if (item.responseMode === "message" || item.questionAnswer === undefined) return undefined;
  const { answers } = item.questionAnswer;
  const replies = item.questions.flatMap((question) => {
    const answer = getQuestionAnswerText(answers[question.id]).trim();
    return answer ? [`${question.question}\n${answer}`] : [];
  });
  return replies.length > 0 ? replies.join("\n\n") : undefined;
}
