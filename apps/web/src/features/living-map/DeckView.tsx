import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";

import { productApi, type PlanWire, type RunEventWire } from "../workspace/productApi";
import { AgentAvatar } from "./AgentAvatar";
import { agentKindOf, type LivingMap, type NeedItem } from "./livingMapModel";

const FLY_MS = 480;

type QuestionEvent = Extract<RunEventWire, { kind: "question" }>;
type PermissionEvent = Extract<RunEventWire, { kind: "permission-request" }>;

function messageOf(cause: unknown): string {
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = (cause as { readonly message: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "That didn’t go through.";
}

function reviewSearch(need: NeedItem) {
  return {
    workspaceProjectId: need.projectId,
    planId: need.planId,
    ...(need.stepId ? { stepId: need.stepId } : {}),
  };
}

function usePendingRequest(need: NeedItem) {
  const [event, setEvent] = useState<QuestionEvent | PermissionEvent | null>(null);
  const [fetched, setFetched] = useState(false);
  const wanted =
    need.kind === "question"
      ? "question"
      : need.kind === "permission"
        ? "permission-request"
        : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the run's pending question or permission request so the card can show its real options
  useEffect(() => {
    if (!wanted || !need.stepId) return;
    let cancelled = false;
    productApi.getRun(need.planId, need.stepId).then(
      (summary) => {
        if (cancelled) return;
        const matches = summary.events.filter(
          (candidate): candidate is QuestionEvent | PermissionEvent =>
            candidate.kind === wanted &&
            (need.requestId === null || candidate.requestId === need.requestId),
        );
        setEvent(matches.at(-1) ?? null);
        setFetched(true);
      },
      () => {
        if (!cancelled) setFetched(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [need.planId, need.stepId, need.requestId, wanted]);
  return { event, loaded: fetched || !wanted || !need.stepId };
}

function CardHead({ need }: { readonly need: NeedItem }) {
  const who =
    need.kind === "plan-approval"
      ? "The orchestrator made a plan"
      : `${need.agentName} · ${need.headline.toLowerCase()}`;
  return (
    <div data-lm="card-head">
      <AgentAvatar kind={need.agent} mood="ask" size={40} />
      <div data-lm="stack min0">
        <span data-lm="strong">{who}</span>
        <span data-lm="ell dim small">
          in “{need.chat}” · {need.projectName}
        </span>
      </div>
    </div>
  );
}

function ActiveCard({
  need,
  plan,
  onDone,
  onLater,
}: {
  readonly need: NeedItem;
  readonly plan: PlanWire | undefined;
  readonly onDone: () => void;
  readonly onLater: () => void;
}) {
  const { event, loaded } = usePendingRequest(need);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (send: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await send();
      onDone();
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };

  const single =
    event?.kind === "question" && event.questions.length === 1 ? event.questions[0] : null;
  const stepId = need.stepId;

  return (
    <>
      <CardHead need={need} />
      <div data-lm="card-part">
        <span data-lm="dim small">The part</span>
        <span>{need.part}</span>
      </div>

      {need.kind === "question" ? (
        <div data-lm="card-body">
          {!loaded ? <p data-lm="dim">Loading the question…</p> : null}
          {loaded && event?.kind === "question" ? (
            <p data-lm="card-q">{single?.prompt ?? event.prompt}</p>
          ) : null}
          {loaded && !event ? (
            <p data-lm="dim">The question is no longer waiting. It may have been answered.</p>
          ) : null}
          {single && single.options && single.options.length > 0 && stepId && event ? (
            <div data-lm="options">
              {single.options.map((option, index) => (
                <button
                  key={option.value}
                  type="button"
                  data-lm={index === 0 ? "opt opt-hot" : "opt"}
                  disabled={busy}
                  onClick={() =>
                    void act(() =>
                      productApi.answerQuestion(need.planId, stepId, {
                        requestId: event.requestId,
                        answers: [{ questionId: single.id, answer: option.value }],
                      }),
                    )
                  }
                >
                  <span data-lm="kbd">{index + 1}</span>
                  {option.label ?? option.value}
                </button>
              ))}
            </div>
          ) : null}
          {loaded && event && !(single?.options && single.options.length > 0) ? (
            <p data-lm="dim small">This one needs a written answer. Open it to reply.</p>
          ) : null}
        </div>
      ) : null}

      {need.kind === "permission" ? (
        <div data-lm="card-body">
          {!loaded ? <p data-lm="dim">Loading the request…</p> : null}
          {loaded && event?.kind === "permission-request" ? (
            <>
              <p data-lm="card-q">It wants to: {event.permission}</p>
              {event.justification ? <p data-lm="dim">{event.justification}</p> : null}
              <div data-lm="options">
                {event.options.map((option, index) => (
                  <button
                    key={option.decision}
                    type="button"
                    data-lm={index === 0 ? "opt opt-hot" : "opt"}
                    disabled={busy || !stepId}
                    onClick={() =>
                      stepId
                        ? void act(() =>
                            productApi.answerPermission(need.planId, stepId, {
                              requestId: event.requestId,
                              decision: option.decision,
                            }),
                          )
                        : undefined
                    }
                  >
                    <span data-lm="kbd">{index + 1}</span>
                    {option.label ?? option.decision}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {loaded && !event ? <p data-lm="dim">The request is no longer waiting.</p> : null}
        </div>
      ) : null}

      {need.kind === "plan-approval" ? (
        <div data-lm="card-body">
          <p data-lm="card-q">{plan ? plan.objective.split(/\r?\n/)[0] : "Loading the plan…"}</p>
          {plan ? (
            <ol data-lm="plan">
              {plan.steps.map((step) => (
                <li key={step.id}>
                  <AgentAvatar
                    kind={agentKindOf(step.target.providerInstanceId)}
                    mood="calm"
                    size={26}
                  />
                  <span data-lm="stack min0">
                    <span data-lm="ell">{step.objective.split(/\r?\n/)[0]}</span>
                    <span data-lm="dim small">{step.target.displayModelName}</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}

      {need.kind !== "question" && need.kind !== "permission" && need.kind !== "plan-approval" ? (
        <div data-lm="card-body">
          <p data-lm="card-q">{need.headline}</p>
          {need.detail ? <p data-lm="dim">{need.detail}</p> : null}
        </div>
      ) : null}

      {error ? (
        <p data-lm="card-error" role="alert">
          {error}
        </p>
      ) : null}

      <div data-lm="card-foot">
        <Link to="/workspace" search={reviewSearch(need)} data-lm="btn">
          {need.kind === "plan-approval"
            ? "Review and approve the plan"
            : need.kind === "question" || need.kind === "permission"
              ? "Open the full conversation"
              : "Open in Classic review"}
        </Link>
        <button type="button" data-lm="link" onClick={onLater}>
          Later
        </button>
      </div>
    </>
  );
}

export function DeckView({
  map,
  plans,
  refresh,
}: {
  readonly map: LivingMap;
  readonly plans: ReadonlyMap<string, PlanWire>;
  readonly refresh: () => Promise<void>;
}) {
  const [handled, setHandled] = useState<ReadonlySet<string>>(() => new Set());
  const [later, setLater] = useState<ReadonlyArray<string>>([]);
  const [flying, setFlying] = useState<string | null>(null);

  const open = map.needs.filter((need) => !handled.has(need.key));
  const queue = [
    ...open.filter((need) => !later.includes(need.key)),
    ...later.flatMap((key) => open.filter((need) => need.key === key)),
  ];
  const top = queue[0] ?? null;
  const live = map.lanes.filter((lane) => lane.tone === "live");

  const done = (key: string) => {
    setFlying(key);
    setTimeout(() => {
      setHandled((current) => new Set(current).add(key));
      setFlying(null);
      void refresh();
    }, FLY_MS);
  };

  return (
    <div data-lm="deck">
      <aside data-lm="deck-side">
        <h1 data-lm="deck-h">
          {queue.length === 0
            ? "Nothing needs you."
            : queue.length === 1
              ? "1 thing needs you."
              : `${queue.length} things need you.`}
        </h1>
        <p data-lm="dim">
          {queue.length === 0
            ? "Your agents are getting on with it. New questions will show up here."
            : "Go through them one at a time. Anything you skip stays in the pile."}
        </p>
        <ol data-lm="queue">
          {queue.map((need, index) => (
            <li key={need.key} data-lm={index === 0 ? "queue-on" : undefined}>
              <AgentAvatar kind={need.agent} mood="ask" size={24} decorative />
              <span data-lm="stack min0">
                <span data-lm="ell">{need.part}</span>
                <span data-lm="ell dim small">{need.chat}</span>
              </span>
            </li>
          ))}
        </ol>
        <Link to="/living-map" search={{ view: "terminal" }} data-lm="link">
          Back to the terminal
        </Link>
      </aside>

      <section data-lm="deck-main" aria-label="What needs you">
        <div data-lm="stack-area">
          {queue.length === 0 ? (
            <div data-lm="card card-empty">
              <AgentAvatar kind="orchestrator" mood="done" size={72} />
              <p data-lm="card-q">All clear.</p>
            </div>
          ) : null}
          {queue
            .slice(0, 3)
            .reverse()
            .map((need) => {
              const depth = queue.indexOf(need);
              return (
                <article
                  key={need.key}
                  data-lm={["card", `depth-${depth}`, flying === need.key ? "card-fly" : ""].join(
                    " ",
                  )}
                  aria-hidden={depth > 0 ? true : undefined}
                  inert={depth > 0 ? true : undefined}
                >
                  {depth === 0 && top ? (
                    <ActiveCard
                      need={top}
                      plan={plans.get(top.planId)}
                      onDone={() => done(top.key)}
                      onLater={() =>
                        setLater((current) => [
                          ...current.filter((key) => key !== top.key),
                          top.key,
                        ])
                      }
                    />
                  ) : (
                    <CardHead need={need} />
                  )}
                </article>
              );
            })}
        </div>

        <div data-lm="working">
          <div data-lm="ph">
            <span>Working now</span>
            <span>{live.length}</span>
          </div>
          <div data-lm="tiles">
            {live.length === 0 ? <p data-lm="dim small">No agent is working.</p> : null}
            {live.map((lane) => (
              <div data-lm="tile" key={lane.key}>
                <AgentAvatar kind={lane.agent} mood="work" size={30} />
                <span data-lm="stack min0">
                  <span data-lm="ell strong">{lane.part}</span>
                  <span data-lm="ell dim small">
                    {lane.agentName} is on it · {lane.chat}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
