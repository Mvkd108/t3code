import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  FolderGit2,
  GitBranch,
  LayoutDashboard,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { requiredNextAction } from "../adaptive-workspace-v2/facts";
import { generateRecipe } from "../adaptive-workspace-v2/generateRecipe";
import { layoutStory } from "../adaptive-workspace-v2/layoutStory";
import type { AdaptiveWorkspaceState } from "./adaptiveWorkspaceState";
import {
  attentionLabel,
  custodyChain,
  projectName,
  type CustodyMark,
  type WorkspaceTab,
} from "./workspacePresentation";
import "./workspace.css";

/** Sections with an `icon` live in the side navigation; the rest are reached by custody links. */
const SECTIONS = [
  {
    id: "workspace",
    label: "Overview",
    icon: LayoutDashboard,
    description: "Keep the work and the evidence in view.",
  },
  {
    id: "command",
    label: "New task",
    icon: MessageSquare,
    description: "Describe the change. Review the plan before anything runs.",
  },
  {
    id: "plan",
    label: "Plan & approval",
    description: "Review the exact agents, worktrees and permissions.",
  },
  {
    id: "run",
    label: "Run activity",
    description: "Inspect progress, answer questions and control a running step.",
  },
  {
    id: "verify",
    label: "Review changes",
    description: "Inspect the diff, check the evidence and make your decision.",
  },
  {
    id: "frameworks",
    label: "Templates",
    icon: SlidersHorizontal,
    description: "Choose how a task is planned, implemented and reviewed.",
  },
  {
    id: "projects",
    label: "Worktrees",
    icon: FolderGit2,
    description: "See repository state without losing your work.",
  },
  {
    id: "consumption",
    label: "Usage & budget",
    icon: Wallet,
    description: "Provider-reported usage. Unknown stays unknown.",
  },
] as const;

const MARK_WORDS: Record<CustodyMark, string> = {
  open: "not reached",
  live: "in progress",
  waiting: "waiting",
  claimed: "claimed, not proven",
  fault: "failed",
  proven: "proven",
};

/** The house mark: one proven square beside one claimed square. */
function CustodyGlyph() {
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" aria-hidden="true" data-rw="glyph">
      <rect x="0" y="0" width="16" height="16" rx="3.5" fill="currentColor" />
      <rect
        x="18.8"
        y="5.8"
        width="4.4"
        height="4.4"
        rx="1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  );
}

export function WorkspaceShell({
  adaptive,
  tab,
  onSelectTab,
  onOpenRun,
  onOpenPlan,
  modelPicker,
  children,
}: {
  readonly adaptive: AdaptiveWorkspaceState;
  readonly tab: WorkspaceTab;
  readonly onSelectTab: (tab: WorkspaceTab) => void;
  readonly onOpenRun: (planId: string, stepId: string) => void;
  readonly onOpenPlan: (planId: string, fingerprint: string | undefined) => void;
  readonly modelPicker: ReactNode;
  readonly children: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggleSidebar = () => {
    setCollapsed(!collapsed);
    try {
      localStorage.setItem(SIDEBAR_KEY, collapsed ? "0" : "1");
    } catch {
      // Storage blocked: the choice lasts for this window only.
    }
  };
  const selected = SECTIONS.find((section) => section.id === tab)!;
  const project = adaptive.projects.find((entry) => entry.projectId === adaptive.selectedProjectId);
  const attention = adaptive.overview?.attention ?? [];
  const worktrees = adaptive.overview?.worktrees.filter((worktree) => !worktree.archived) ?? [];
  const running = adaptive.runs.filter(
    (run) => run.state === "running" || run.state === "dispatching",
  ).length;
  const chain = custodyChain(adaptive.facts);
  // The link the current layout is about: the whole screen leans on it.
  const focus = adaptive.facts
    ? layoutStory(generateRecipe(adaptive.facts).trace, adaptive.overrides).focus
    : null;
  const firstCurrent = chain.find((link) => link.tab === tab)?.id;
  const visibleProjects = adaptive.projects.filter((entry) =>
    `${entry.title ?? ""} ${entry.workspaceRoot} ${entry.projectId}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );

  // On the overview the heading answers the operator's first question: what needs me?
  const next = adaptive.facts ? requiredNextAction(adaptive.facts) : null;
  const headline =
    tab !== "workspace"
      ? selected.label
      : adaptive.error
        ? "Workspace data did not refresh"
        : adaptive.projects.length === 0
          ? "Bring in your first project"
          : attention.length > 1
            ? `${attention.length} things need you`
            : attention.length === 1
              ? attentionLabel(attention[0]!.kind)
              : next && next.kind !== "none" && next.kind !== "start-work"
                ? next.label
                : "Nothing needs you";
  const summary =
    tab !== "workspace"
      ? selected.description
      : [
          project ? projectName(project.workspaceRoot, project.title) : null,
          adaptive.overview
            ? `${worktrees.length} worktree${worktrees.length === 1 ? "" : "s"}`
            : null,
          running ? `${running} running step${running === 1 ? "" : "s"}` : "no active run",
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <div data-review-workspace="">
      <a
        data-rw="skip"
        href="#review-workspace-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("review-workspace-content")?.focus();
        }}
      >
        Skip to workspace
      </a>
      <header data-rw="topbar" className="drag-region">
        <button
          type="button"
          data-rw="sidebar-toggle"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-pressed={collapsed}
          onClick={toggleSidebar}
        >
          {collapsed ? (
            <PanelLeftOpen size={16} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={16} aria-hidden="true" />
          )}
        </button>
        <Link to="/workspace" data-rw="brand">
          <CustodyGlyph />
          <span>Review Workspace</span>
        </Link>
        <div data-rw="breadcrumb">
          <span>
            {project ? projectName(project.workspaceRoot, project.title) : "Your workspace"}
          </span>
          <span aria-hidden="true">/</span>
          <span>{selected.label}</span>
        </div>
        <Link to="/" data-rw="link">
          <ArrowLeft size={14} aria-hidden="true" />
          Chats
        </Link>
      </header>

      <div data-rw="layout" data-collapsed={collapsed || undefined}>
        <aside data-rw="sidebar" aria-label="Workspace navigation">
          <nav aria-label="Review sections">
            {SECTIONS.map((section) =>
              "icon" in section ? (
                <Tooltip key={section.id} disabled={!collapsed}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-rw="nav-item"
                        aria-current={tab === section.id ? "page" : undefined}
                        onClick={() => onSelectTab(section.id)}
                      />
                    }
                  >
                    <section.icon size={17} aria-hidden="true" />
                    <span>{section.label}</span>
                    {section.id === "workspace" && attention.length > 0 ? (
                      <span data-rw="count">{attention.length}</span>
                    ) : null}
                  </TooltipTrigger>
                  <TooltipPopup side="right">{section.label}</TooltipPopup>
                </Tooltip>
              ) : null,
            )}
          </nav>

          <div data-rw="project-heading">
            <h2>Projects</h2>
            <Link to="/" data-rw="link" aria-label="Open chats to add a project">
              Add <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
          </div>
          {adaptive.projects.length > 4 || query ? (
            <div data-rw="project-search">
              <InputGroup>
                <InputGroupAddon>
                  <Search aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label="Find a project"
                  placeholder="Find a project…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </InputGroup>
            </div>
          ) : null}
          <div data-rw="project-list">
            {visibleProjects.map((entry) => {
              const active = entry.projectId === adaptive.selectedProjectId;
              const name = projectName(entry.workspaceRoot, entry.title);
              return (
                <div key={entry.projectId} data-rw="project-group" data-active={active}>
                  <button
                    type="button"
                    data-rw="project"
                    aria-pressed={active}
                    aria-label={`Select ${name} at ${entry.workspaceRoot}`}
                    onClick={() => adaptive.selectProject(entry.projectId)}
                  >
                    <span data-rw="project-initial" aria-hidden="true">
                      {name.slice(0, 1).toUpperCase()}
                    </span>
                    <span>{name}</span>
                  </button>
                  {active
                    ? worktrees.map((worktree) => (
                        <button
                          type="button"
                          data-rw="worktree"
                          key={worktree.worktreePath}
                          aria-label={`Inspect worktree ${worktree.worktreePath}`}
                          onClick={() => onSelectTab("projects")}
                        >
                          <GitBranch size={13} aria-hidden="true" />
                          <span>{worktree.branch || projectName(worktree.worktreePath)}</span>
                          {worktree.dirty ? (
                            <span data-rw="dirty" role="img" aria-label="Uncommitted changes" />
                          ) : null}
                        </button>
                      ))
                    : null}
                </div>
              );
            })}
            {adaptive.projects.length === 0 ? (
              <p data-rw="muted-note">
                Add a project in Chats, give it a name and link its folder. It will appear here too.
              </p>
            ) : query && visibleProjects.length === 0 ? (
              <p data-rw="muted-note">No matching projects.</p>
            ) : null}
          </div>

          <div data-rw="sidebar-bottom">
            <Link to="/settings/providers" data-rw="link">
              <Settings2 size={16} aria-hidden="true" />
              <span>Settings & accounts</span>
            </Link>
            <span>Local files. Your subscriptions.</span>
          </div>
        </aside>

        <div data-rw="sheet">
          <nav data-rw="custody" aria-label="Chain of custody">
            <ol>
              {chain.map((link) => (
                <li key={link.id}>
                  <button
                    type="button"
                    data-rw="custody-link"
                    data-mark={link.mark}
                    data-active={link.tab === tab}
                    data-lead={link.id === focus || undefined}
                    aria-current={link.id === firstCurrent ? "step" : undefined}
                    onClick={() => onSelectTab(link.tab)}
                  >
                    <span data-rw="custody-bar" aria-hidden="true" />
                    <span data-rw="custody-name">{link.label}</span>
                    <span data-rw="custody-detail">
                      {link.detail}
                      <span className="sr-only">, {MARK_WORDS[link.mark]}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            <p data-rw="custody-key">
              <span data-rw="key-mark" data-mark="proven" aria-hidden="true" />
              Proven by Git or by you
              <span data-rw="key-mark" data-mark="claimed" aria-hidden="true" />
              Only claimed
            </p>
          </nav>

          <div data-rw="sheet-body">
            <div data-rw="center">
              <div data-rw="page-heading" data-overview={tab === "workspace"}>
                <div>
                  <h1>{headline}</h1>
                  <p data-rw="page-description">{summary}</p>
                </div>
                {tab !== "command" && tab !== "workspace" ? (
                  <Button size="lg" onClick={() => onSelectTab("command")}>
                    New task <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
              {project && tab !== "workspace" ? (
                <Tooltip>
                  <TooltipTrigger render={<p data-rw="path" />}>
                    <FolderGit2 size={13} aria-hidden="true" />
                    <span>{project.workspaceRoot}</span>
                  </TooltipTrigger>
                  <TooltipPopup>{project.workspaceRoot}</TooltipPopup>
                </Tooltip>
              ) : null}
              <main id="review-workspace-content" data-rw="content" tabIndex={-1}>
                {adaptive.projects.length === 0 && !adaptive.error ? (
                  <section data-rw="welcome" aria-label="Getting started">
                    <p>
                      Link a project folder in Chats, connect an account, then choose a template or
                      describe a task. Your local chats stay with the project when you switch
                      accounts.
                    </p>
                    <div>
                      <Link to="/" data-rw="link">
                        Add a project in Chats <ArrowUpRight size={14} aria-hidden="true" />
                      </Link>
                      <Link to="/settings/providers" data-rw="link">
                        Connect an account <ArrowUpRight size={14} aria-hidden="true" />
                      </Link>
                    </div>
                  </section>
                ) : null}
                {children}
              </main>
            </div>

            <aside data-rw="inspector" aria-label="Attention and evidence">
              <section data-rw="inbox" aria-labelledby="rw-inbox-title">
                <div data-rw="inspector-heading">
                  <h2 id="rw-inbox-title">Needs you</h2>
                  {adaptive.overview && !adaptive.error && attention.length > 0 ? (
                    <span data-rw="count">{attention.length}</span>
                  ) : null}
                </div>
                {adaptive.error ? (
                  <p data-rw="muted-note">
                    Could not refresh workspace data. Check the error in the workspace before making
                    a decision.
                  </p>
                ) : !adaptive.overview ? (
                  <p data-rw="muted-note">
                    {project
                      ? "Loading project attention…"
                      : "Select a registered project to see what needs your attention."}
                  </p>
                ) : attention.length === 0 ? (
                  <p data-rw="muted-note">Nothing waiting on you.</p>
                ) : (
                  attention.map((item, index) => (
                    <button
                      type="button"
                      data-rw="attention-card"
                      key={`${item.kind}/${item.planId}/${item.stepId ?? index}`}
                      onClick={() => {
                        if (item.kind === "awaiting-approval") {
                          onOpenPlan(item.planId, item.planFingerprint);
                        } else if (item.stepId) {
                          adaptive.selectRun(item.planId, item.stepId);
                          onOpenRun(item.planId, item.stepId);
                        } else {
                          onSelectTab("projects");
                        }
                      }}
                    >
                      <span data-rw="attention-reason">{attentionLabel(item.kind)}</span>
                      <strong>{item.detail || item.planId}</strong>
                      <span data-rw="attention-meta">
                        {item.worktreePath
                          ? projectName(item.worktreePath)
                          : item.stepId || item.planId}
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </span>
                    </button>
                  ))
                )}
              </section>

              {adaptive.facts?.evidence.captured ? (
                <section data-rw="evidence" aria-labelledby="rw-evidence-title">
                  <h2 id="rw-evidence-title" data-rw="inspector-heading">
                    Evidence on file
                  </h2>
                  <p data-rw="muted-note">
                    Captured {adaptive.facts.evidence.capturedAt}
                    {adaptive.facts.evidence.stale ? ". The worktree has changed since." : "."}
                  </p>
                  <code data-rw="fingerprint">
                    {adaptive.facts.evidence.fingerprint.slice(0, 12)}
                  </code>
                </section>
              ) : null}

              {tab === "command" || tab === "plan" ? (
                <section data-rw="inspector-context">
                  <h2 data-rw="inspector-heading">Task setup</h2>
                  {modelPicker}
                  <p data-rw="muted-note">
                    Used for coordinator planning. Template roles keep their own model choices.
                  </p>
                </section>
              ) : null}
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}

const SIDEBAR_KEY = "rw.sidebar.collapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === "1";
  } catch {
    return false;
  }
}
