"use client";

import {
  Client,
  type ClientAuth,
  type ClientSessionState,
  ClientSessionStrandedError,
  SessionNotActiveError,
  type SessionStreamEvent,
} from "eve/client";
import { activeTurn, interaction } from "eve/events";
import { useEveAgent } from "eve/react";
import { AlertCircleIcon, LogOutIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  PromptInput,
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@/components/ai-elements/prompt-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type AgentAnswer, AgentMessage } from "./agent-message";

const AGENT_NAME = "steve";
const BETA_TERMS_HREF = "https://vercel.com/docs/release-phases/public-beta-agreement";
const MONITORING_HREF = process.env.NEXT_PUBLIC_MONITORING_URL;
// v2 holds Eve 1.x (stream format v27) events. Chats saved by earlier releases
// used v26 events that this client cannot load, and their server-side sessions
// cannot resume after the Eve upgrade, so the legacy key is dropped on load.
const CHAT_STORAGE_KEY = "steve:eve-chat:v2";
const LEGACY_CHAT_STORAGE_KEYS = ["steve:eve-chat:v1"] as const;

// Example prompts shown on the landing screen. They exercise the movie-database
// skills (lookup, rank, aggregate, derive, chart) so a first-time visitor can
// validate the answers by eye.
const SUGGESTIONS = [
  "Top 5 movies by box office — and chart it",
  "Which director has the highest average rating?",
  "Most profitable film relative to its budget",
] as const;

type AgentStatus = ReturnType<typeof useEveAgent>["status"];
export type AgentAuthMode = "basic" | "local" | "misconfigured";

type BasicCredentials = {
  readonly password: string;
  readonly username: string;
};

type SavedEveChat = {
  readonly events?: readonly SessionStreamEvent[];
  readonly session?: ClientSessionState;
};

function Pill({
  children,
  href,
  title,
}: {
  readonly children: ReactNode;
  readonly href?: string;
  readonly title?: string;
}) {
  const className =
    "rounded-full border border-border bg-muted/40 px-2 py-0.5 font-medium text-muted-foreground text-xs";
  if (href) {
    return (
      <a
        className={cn(className, "transition-colors hover:bg-muted hover:text-foreground")}
        href={href}
        rel="noreferrer"
        target="_blank"
        title={title}
      >
        {children}
      </a>
    );
  }
  return (
    <span className={className} title={title}>
      {children}
    </span>
  );
}

export function AgentChat({ authMode }: { readonly authMode: AgentAuthMode }) {
  const [credentials, setCredentials] = useState<BasicCredentials>();

  if (authMode === "misconfigured") {
    return <AuthConfigurationError />;
  }

  if (authMode === "basic" && !credentials) {
    return <BasicAuthForm onAuthenticated={setCredentials} />;
  }

  const auth: ClientAuth | undefined = credentials
    ? { basic: { username: credentials.username, password: credentials.password } }
    : undefined;

  return (
    <AgentSession
      auth={auth}
      onSignOut={credentials ? () => setCredentials(undefined) : undefined}
    />
  );
}

function AgentSession({
  auth,
  onSignOut,
}: {
  readonly auth?: ClientAuth;
  readonly onSignOut?: () => void;
}) {
  const [saved, setSaved] = useState<SavedEveChat>();

  useEffect(() => {
    setSaved(loadSavedChat());
  }, [auth]);

  if (!saved) {
    return <AgentLoading />;
  }

  return <ConnectedAgentSession auth={auth} onSignOut={onSignOut} saved={saved} />;
}

function ConnectedAgentSession({
  auth,
  onSignOut,
  saved,
}: {
  readonly auth?: ClientAuth;
  readonly onSignOut?: () => void;
  readonly saved: SavedEveChat;
}) {
  const [cancellationError, setCancellationError] = useState<string>();
  const eventsRef = useRef<SessionStreamEvent[]>([...(saved.events ?? [])]);
  const sessionRef = useRef<ClientSessionState | undefined>(saved.session);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const persist = (immediately = false) => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    const write = () =>
      saveChat({ events: eventsRef.current, session: sessionRef.current });
    if (immediately) {
      write();
    } else {
      persistTimerRef.current = setTimeout(write, 100);
    }
  };

  useEffect(
    () => () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    },
    [],
  );

  const agent = useEveAgent({
    auth,
    initialEvents: saved.events ?? [],
    initialSession: saved.session,
    resume: saved.session !== undefined,
    onEvent(event) {
      eventsRef.current.push(event);
      persist();
    },
    onFinish(snapshot) {
      eventsRef.current = [...snapshot.events];
      sessionRef.current = snapshot.session;
      persist(true);
    },
    onSessionChange(session) {
      sessionRef.current = session;
      persist(true);
    },
  });
  // "busy" covers pending commands and running or queued work; "resuming" is
  // catch-up on a restored session, when sending and answering are disabled.
  const isResuming = agent.status === "resuming";
  const isBusy = agent.status === "busy";
  // A turn waiting on a person is still open while the store reports "idle".
  const turnOpen = activeTurn(agent.view) !== undefined;
  const isEmpty = agent.messages.length === 0;
  const requestError = cancellationError ?? agent.error?.message;
  // The saved session can no longer take messages: another Eve version built it
  // (every Eve upgrade strands self-hosted sessions) or it has ended.
  const sessionUnusable =
    ClientSessionStrandedError.is(agent.error) ||
    (SessionNotActiveError.is(agent.error) && agent.error.code === "session_not_active");
  // Answers are accepted while work runs; Eve's settlement closes each request.
  const canRespond = (interactionId: string) =>
    !isResuming && !sessionUnusable && interaction(agent.view, interactionId)?.status === "open";

  const send = async (text: string) => {
    setCancellationError(undefined);
    await agent.send(text);
  };

  const respond = async (answers: readonly AgentAnswer[]) => {
    setCancellationError(undefined);
    try {
      await agent.respond(answers);
    } catch (error) {
      setCancellationError(
        error instanceof Error ? error.message : "Unable to submit the answer.",
      );
    }
  };

  const handleSubmit = async (message: PromptInputMessage) => {
    const text = message.text.trim();
    if (!text || isBusy || isResuming || sessionUnusable) return;

    await send(text);
  };

  const handleStop = async () => {
    try {
      await agent.cancel();
    } catch (error) {
      setCancellationError(error instanceof Error ? error.message : "Cancellation failed.");
    }
  };

  const startNewChat = () => {
    setCancellationError(undefined);
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    eventsRef.current = [];
    sessionRef.current = undefined;
    agent.newSession();
    clearSavedChat();
  };

  const handleSignOut = async () => {
    if (isBusy || turnOpen) await handleStop();
    startNewChat();
    onSignOut?.();
  };

  const composerDisabled = isResuming || sessionUnusable;
  const composer = (
    <PromptInput onSubmit={handleSubmit}>
      <PromptInputTextarea disabled={composerDisabled} placeholder="Send a message…" />
      <PromptInputSubmit
        disabled={composerDisabled}
        onStop={() => void handleStop()}
        // A running turn offers Stop; a command still being accepted shows progress.
        status={isBusy ? (turnOpen ? "streaming" : "submitted") : "ready"}
      />
    </PromptInput>
  );

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {isEmpty ? null : (
        <header className="flex h-14 shrink-0 items-center justify-center gap-2 pl-4 pr-2">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-muted-foreground text-sm">{AGENT_NAME}</span>
            <StatusDot hasError={agent.error !== undefined} status={agent.status} />
          </span>
          <span className="hidden sm:inline-flex">
            <Pill title="The Eve runtime, durable state, sandbox, and telemetry run on the self-hosted machine; model calls go directly to the selected provider.">
              Self-hosted runtime · Docker sandbox
            </Pill>
          </span>
          <a
            className="rounded-full border border-amber-500/30 px-2 py-0.5 font-medium text-amber-700 text-xs transition-colors hover:bg-amber-500/10 dark:text-amber-300"
            href={BETA_TERMS_HREF}
            rel="noreferrer"
            target="_blank"
          >
            Public preview
          </a>
          {onSignOut ? (
            <Button
              onClick={() => void handleSignOut()}
              size="icon-xs"
              title="Sign out"
              variant="ghost"
            >
              <LogOutIcon />
              <span className="sr-only">Sign out</span>
            </Button>
          ) : null}
        </header>
      )}

      {requestError ? (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-2 sm:px-6">
          <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm">
            <AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div>
              <p className="font-medium">Request failed</p>
              <p className="mt-0.5 text-muted-foreground">{requestError}</p>
              {sessionUnusable ? (
                <Button className="mt-2" onClick={startNewChat} size="sm" variant="outline">
                  Start a new chat
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {isEmpty ? null : (
        <Conversation className="min-h-0 flex-1">
          <ConversationContent className="mx-auto w-full max-w-3xl gap-6 px-4 py-6 sm:px-6">
            {agent.messages.map((message) => (
              <AgentMessage
                canRespond={canRespond}
                key={message.id}
                message={message}
                onAnswers={respond}
              />
            ))}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
      )}

      <div
        className={cn(
          "mx-auto w-full px-4 sm:px-6",
          isEmpty
            ? "flex max-w-xl flex-1 flex-col items-center justify-center gap-8 pb-[10vh]"
            : "max-w-3xl shrink-0 pb-6",
        )}
      >
        {isEmpty ? (
          <div className="flex flex-col items-center gap-4 text-center">
            <h1 className="font-medium text-5xl tracking-tighter">
              <span className="text-muted-foreground/50">st</span>
              <span className="text-foreground">eve</span>
            </h1>
            <p className="max-w-sm text-balance text-muted-foreground text-sm">
              A self-hosted movie-database analyst. Ask about ~40 films — it runs
              Python in a sandbox and charts the answer.
            </p>
            {MONITORING_HREF ? (
              <Pill href={MONITORING_HREF} title="Host and Docker metrics.">
                Live metrics ↗
              </Pill>
            ) : null}
            {onSignOut ? (
              <Button onClick={() => void handleSignOut()} size="sm" variant="ghost">
                <LogOutIcon />
                Sign out
              </Button>
            ) : null}
          </div>
        ) : null}
        <div className="w-full">{composer}</div>
        {isEmpty ? (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {SUGGESTIONS.map((prompt) => (
              <button
                className="rounded-full border border-border px-3 py-1.5 text-muted-foreground text-xs transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                disabled={isBusy || isResuming || sessionUnusable}
                key={prompt}
                onClick={() => void send(prompt).catch(() => {})}
                type="button"
              >
                {prompt}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </main>
  );
}

function BasicAuthForm({
  onAuthenticated,
}: {
  readonly onAuthenticated: (credentials: BasicCredentials) => void;
}) {
  const [error, setError] = useState<string>();
  const [isSafeOrigin, setIsSafeOrigin] = useState<boolean>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setIsSafeOrigin(window.location.protocol === "https:");
  }, []);

  if (isSafeOrigin === undefined) {
    return <AgentLoading />;
  }

  if (!isSafeOrigin) {
    return <SecureConnectionRequired />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = {
      username: String(form.get("username") ?? "").trim(),
      password: String(form.get("password") ?? ""),
    };
    if (!credentials.username || !credentials.password) return;

    setError(undefined);
    setIsSubmitting(true);
    try {
      const client = new Client({
        baseUrl: window.location.origin,
        auth: { basic: credentials },
        redirect: "error",
      });
      await client.info();
      onAuthenticated(credentials);
    } catch {
      setError("The username or password is incorrect.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex h-dvh items-center justify-center bg-background px-4 text-foreground">
      <section className="w-full max-w-sm rounded-xl border bg-card p-6 shadow-sm">
        <p className="text-muted-foreground text-xs uppercase tracking-[0.2em]">steve</p>
        <h1 className="mt-2 font-medium text-2xl tracking-tight">Sign in to the agent</h1>
        <p className="mt-2 text-muted-foreground text-sm">
          Use the Basic auth credentials configured by the self-hosted operator.
        </p>
        <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
          <label className="block space-y-1.5 text-sm">
            <span>Username</span>
            <Input autoComplete="username" name="username" required />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span>Password</span>
            <Input autoComplete="current-password" name="password" required type="password" />
          </label>
          {error ? <p className="text-destructive text-sm">{error}</p> : null}
          <Button className="w-full" disabled={isSubmitting} type="submit">
            {isSubmitting ? "Checking…" : "Continue"}
          </Button>
        </form>
        <p className="mt-4 text-muted-foreground text-xs">
          Credentials stay in this browser tab and must be sent over HTTPS.
        </p>
      </section>
    </main>
  );
}

function AgentLoading() {
  return (
    <main className="flex h-dvh items-center justify-center bg-background text-muted-foreground">
      <p className="text-sm">Loading agent…</p>
    </main>
  );
}

function SecureConnectionRequired() {
  return (
    <main className="flex h-dvh items-center justify-center bg-background px-4 text-foreground">
      <section className="w-full max-w-lg rounded-xl border border-destructive/30 bg-destructive/5 p-6">
        <div className="flex items-start gap-3">
          <AlertCircleIcon className="mt-0.5 size-5 shrink-0 text-destructive" />
          <div>
            <h1 className="font-medium text-lg">HTTPS is required</h1>
            <p className="mt-2 text-muted-foreground text-sm">
              Configure the deployment domain and TLS before entering Basic auth credentials.
              Plain-HTTP IP mode is limited to health checks.
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}

function AuthConfigurationError() {
  return (
    <main className="flex h-dvh items-center justify-center bg-background px-4 text-foreground">
      <section className="w-full max-w-lg rounded-xl border border-destructive/30 bg-destructive/5 p-6">
        <div className="flex items-start gap-3">
          <AlertCircleIcon className="mt-0.5 size-5 shrink-0 text-destructive" />
          <div>
            <h1 className="font-medium text-lg">Production authentication is not configured</h1>
            <p className="mt-2 text-muted-foreground text-sm">
              Set ROUTE_AUTH_BASIC_USER and ROUTE_AUTH_BASIC_PASSWORD, then rebuild and restart
              the Eve and Next.js services. Agent routes remain closed until both values exist.
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}

function loadSavedChat(): SavedEveChat {
  try {
    for (const key of LEGACY_CHAT_STORAGE_KEYS) localStorage.removeItem(key);
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SavedEveChat) : {};
  } catch {
    return {};
  }
}

function saveChat(chat: SavedEveChat) {
  try {
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(chat));
  } catch {
    // Chat remains usable when storage is unavailable or full.
  }
}

function clearSavedChat() {
  try {
    localStorage.removeItem(CHAT_STORAGE_KEY);
  } catch {
    // Signing out still clears in-memory credentials and session state.
  }
}

function StatusDot({
  hasError,
  status,
}: {
  readonly hasError: boolean;
  readonly status: AgentStatus;
}) {
  const isLive = status === "busy";
  const tone = hasError
    ? "bg-destructive"
    : isLive
      ? "bg-emerald-500"
      : status === "idle"
        ? "bg-muted-foreground"
        : "bg-muted-foreground/50";

  return (
    <span className="relative flex size-1">
      {isLive ? (
        <span
          className={cn(
            "absolute inline-flex size-full animate-ping rounded-full opacity-75",
            tone,
          )}
        />
      ) : null}
      <span className={cn("relative inline-flex size-1 rounded-full transition-colors", tone)} />
    </span>
  );
}
