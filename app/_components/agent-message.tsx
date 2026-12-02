"use client";

import {
  type EveInteractionPart,
  type EveMessage,
  type EveMessagePart,
  type EveToolPart,
  type Interaction,
  signInEnding,
} from "eve/react";
import { ExternalLinkIcon, FileIcon } from "lucide-react";
import { type ComponentProps, type FormEvent, useState } from "react";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from "@/components/ai-elements/tool";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type AgentAnswer = {
  readonly interactionId: string;
  readonly optionId?: string;
  readonly text?: string;
};

/** How a message answers what the agent asks. */
type Asks = {
  readonly canRespond: (interactionId: string) => boolean;
  readonly onAnswers: (answers: readonly AgentAnswer[]) => void | Promise<void>;
};

type ToolBadgeState = ComponentProps<typeof ToolHeader>["state"];

export function AgentMessage({
  canRespond,
  message,
  onAnswers,
}: Asks & { readonly message: EveMessage }) {
  return (
    <Message
      data-optimistic={message.metadata?.optimistic ? "true" : undefined}
      from={message.role}
    >
      <MessageContent>
        {message.parts.map((part, index) => (
          <AgentMessagePart
            canRespond={canRespond}
            key={partKey(part, index)}
            onAnswers={onAnswers}
            part={part}
          />
        ))}
      </MessageContent>
    </Message>
  );
}

function AgentMessagePart({
  canRespond,
  onAnswers,
  part,
}: Asks & { readonly part: EveMessagePart }) {
  switch (part.type) {
    case "text":
      return (
        <MessageResponse caret="block" isAnimating={part.state === "streaming"}>
          {part.text}
        </MessageResponse>
      );
    case "reasoning":
      return (
        <Reasoning defaultOpen isStreaming={part.state === "streaming"}>
          <ReasoningTrigger />
          <ReasoningContent>{part.text}</ReasoningContent>
        </Reasoning>
      );
    case "file": {
      const label = part.filename ?? "Attachment";
      return (
        <div className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
          <FileIcon className="size-4 text-muted-foreground" />
          {part.url ? (
            <a
              className="inline-flex items-center gap-1 underline underline-offset-4"
              href={part.url}
              rel="noreferrer"
              target="_blank"
            >
              {label}
              <ExternalLinkIcon className="size-3" />
            </a>
          ) : (
            <span>{label}</span>
          )}
          <span className="text-muted-foreground">{part.mediaType}</span>
        </div>
      );
    }
    case "interaction":
      // An interaction no call carries: a sign-in, the budget prompt, or a free question.
      return part.request.signIn ? (
        <SignInPrompt part={part} />
      ) : (
        <InteractionActions canRespond={canRespond} interaction={part} onAnswers={onAnswers} />
      );
    case "tool":
      return <ToolCall canRespond={canRespond} onAnswers={onAnswers} part={part} />;
    default: {
      const exhaustive: never = part;
      void exhaustive;
      return null;
    }
  }
}

function ToolCall({ canRespond, onAnswers, part }: Asks & { readonly part: EveToolPart }) {
  // Eve's own task controls are bookkeeping, not activity worth showing.
  if (part.kind === "control" || part.hidden) return null;

  const badgeState = toolBadgeState(part);
  // A stopped call has no error of its own; say why the badge is not "Completed".
  const errorText =
    part.error?.message ?? (part.state === "cancelled" ? "Stopped before it finished." : undefined);

  return (
    <Tool defaultOpen={badgeState === "approval-requested" || badgeState === "approval-responded"}>
      <ToolHeader state={badgeState} title={part.label} toolName={part.name} type="dynamic-tool" />
      <ToolContent>
        {part.input === undefined ? null : <ToolInput input={part.input} />}
        {part.interaction ? (
          <InteractionActions
            canRespond={canRespond}
            interaction={part.interaction}
            onAnswers={onAnswers}
          />
        ) : null}
        <ToolOutput errorText={errorText} output={part.output} />
      </ToolContent>
    </Tool>
  );
}

/** Maps Eve's call state onto the badge states the shared tool header renders. */
function toolBadgeState(part: EveToolPart): ToolBadgeState {
  switch (part.state) {
    case "streaming":
    case "requested":
      return "input-streaming";
    case "approval":
      // The request stays open after an answer is submitted, until Eve decides it.
      return part.interaction?.answer ? "approval-responded" : "approval-requested";
    case "running":
    case "blocked":
      return "input-available";
    case "completed":
      return "output-available";
    case "rejected":
      return "output-denied";
    case "failed":
    case "cancelled":
      return "output-error";
    default: {
      const exhaustive: never = part;
      void exhaustive;
      return "input-available";
    }
  }
}

function SignInPrompt({ part }: { readonly part: EveInteractionPart }) {
  const signIn = part.request.signIn;
  const name = signIn?.displayName ?? signIn?.name ?? "the service";

  return (
    <div className="space-y-2 rounded-md border border-blue-500/30 bg-blue-500/5 p-3 text-sm">
      <p className="font-medium">{name}</p>
      <p className="text-muted-foreground">{part.request.prompt}</p>
      {part.status === "open" ? (
        <>
          {signIn?.instructions ? <p>{signIn.instructions}</p> : null}
          {signIn?.userCode ? (
            <code className="block w-fit rounded bg-muted px-2 py-1">{signIn.userCode}</code>
          ) : null}
          {signIn?.url ? (
            <Button asChild size="sm">
              <a href={signIn.url} rel="noreferrer" target="_blank">
                Sign in
                <ExternalLinkIcon />
              </a>
            </Button>
          ) : null}
        </>
      ) : (
        <p>
          {part.outcome === "accepted"
            ? "Authorization complete."
            : `Authorization ${signInEnding(part.outcome ?? "withdrawn")}.`}
        </p>
      )}
    </div>
  );
}

/** An approval, question, or budget prompt: its choices, or how it was answered. */
function InteractionActions({
  canRespond,
  interaction,
  onAnswers,
}: Asks & { readonly interaction: Interaction }) {
  const [text, setText] = useState("");
  const { answer, interactionId, request } = interaction;
  const selectedOption = request.options?.find((option) => option.id === answer?.optionId);
  const acceptsText = request.allowFreeform || !request.options?.length;
  const isOpen = interaction.status === "open";
  const enabled = isOpen && canRespond(interactionId);

  const handleTextResponse = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const response = text.trim();
    if (!response || !enabled) return;
    void onAnswers([{ interactionId, text: response }]);
  };

  return (
    <div className="space-y-3 rounded-md border border-yellow-500/30 bg-yellow-500/5 p-3">
      <p className="text-muted-foreground text-sm">{request.prompt}</p>
      {request.link ? (
        <a
          className="inline-flex items-center gap-1 text-sm underline underline-offset-4"
          href={request.link.url}
          rel="noreferrer"
          target="_blank"
        >
          {request.link.label ?? request.link.url}
          <ExternalLinkIcon className="size-3" />
        </a>
      ) : null}
      {answer ? (
        <p className="font-medium text-sm">
          {isOpen ? "Response submitted" : "Responded"}:{" "}
          {selectedOption?.label ?? answer.text ?? answer.optionId}
        </p>
      ) : isOpen ? (
        <div className="flex flex-wrap gap-2">
          {request.options?.map((option) => (
            <Button
              disabled={!enabled}
              key={option.id}
              onClick={() => {
                void onAnswers([{ interactionId, optionId: option.id }]);
              }}
              size="sm"
              title={option.description}
              type="button"
              variant={option.style === "danger" ? "destructive" : "default"}
            >
              {option.label}
            </Button>
          ))}
          {acceptsText ? (
            <form className="flex min-w-64 flex-1 gap-2" onSubmit={handleTextResponse}>
              <Input
                aria-label="Response"
                disabled={!enabled}
                onChange={(event) => setText(event.target.value)}
                placeholder="Type a response"
                value={text}
              />
              <Button disabled={!enabled || !text.trim()} size="sm" type="submit">
                Send
              </Button>
            </form>
          ) : null}
        </div>
      ) : (
        // Settled with no answer: the turn was cancelled, the request expired, and so on.
        <p className="font-medium text-sm">Request {interaction.outcome ?? "closed"}.</p>
      )}
    </div>
  );
}

function partKey(part: EveMessagePart, index: number): string {
  switch (part.type) {
    case "interaction":
      return `interaction:${part.interactionId}`;
    case "tool":
      return part.callId;
    case "reasoning":
    case "text":
      return `${part.type}:${part.id ?? index}`;
    default:
      return `${part.type}:${index}`;
  }
}
