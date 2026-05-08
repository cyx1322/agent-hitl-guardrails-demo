import { useMemo, useState } from "react";
import {
  AgentEvent,
  ToolField,
  eventTitle,
  formatToolValue,
  parseSseChunk,
  riskLabel,
} from "./hitl";
import "./styles.css";

const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

type IconName =
  | "check"
  | "x"
  | "chevron-down"
  | "chevron-up"
  | "arrow-right"
  | "warning"
  | "billing"
  | "shield-check"
  | "info";

function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "check":
      return (
        <svg {...common}>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    case "x":
      return (
        <svg {...common}>
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      );
    case "chevron-down":
      return (
        <svg {...common}>
          <polyline points="6 9 12 15 18 9" />
        </svg>
      );
    case "chevron-up":
      return (
        <svg {...common}>
          <polyline points="18 15 12 9 6 15" />
        </svg>
      );
    case "arrow-right":
      return (
        <svg {...common}>
          <line x1="5" y1="12" x2="19" y2="12" />
          <polyline points="12 5 19 12 12 19" />
        </svg>
      );
    case "warning":
      return (
        <svg {...common}>
          <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      );
    case "billing":
      return (
        <svg {...common}>
          <line x1="12" y1="1" x2="12" y2="23" />
          <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
        </svg>
      );
    case "shield-check":
      return (
        <svg {...common}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <path d="M9 12l2 2 4-4" />
        </svg>
      );
    case "info":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="16" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
      );
  }
}

function summarizeEffect(text: string): { label: string; icon: IconName } {
  const lower = text.toLowerCase();
  if (lower.includes("approval"))
    return { label: "Human approval", icon: "shield-check" };
  if (
    lower.includes("billing") ||
    lower.includes("renewal") ||
    lower.includes("reporting")
  )
    return { label: "Billing impact", icon: "billing" };
  if (
    lower.includes("production") &&
    (lower.includes("write") || lower.includes("crm") || lower.includes("record"))
  )
    return { label: "Production write", icon: "warning" };
  if (lower.includes("delete") || lower.includes("destruct"))
    return { label: "Destructive", icon: "warning" };
  if (text.length > 36) return { label: text.slice(0, 34) + "…", icon: "info" };
  return { label: text.replace(/\.$/, ""), icon: "info" };
}

function RiskBadge({ risk }: { risk?: string }) {
  return <span className={`risk ${risk || "neutral"}`}>{riskLabel(risk)}</span>;
}

function FieldValue({ field, value }: { field: ToolField; value: unknown }) {
  const formatted = formatToolValue(value, field.type);
  const isEmpty = value === undefined || value === null || value === "";
  const classes = [
    "schema-field",
    field.type === "long_text" ? "wide" : "",
    isEmpty ? "empty" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes}>
      <div className="field-topline">
        <span>{field.label}</span>
        {field.required && <em>Required</em>}
      </div>
      <strong>{formatted}</strong>
      {field.help && <p>{field.help}</p>}
    </div>
  );
}

function SchemaPanel({ event }: { event: AgentEvent }) {
  if (!event.schema) return null;
  return (
    <div className="schema-panel">
      <p className="schema-summary">{event.schema.summary}</p>
      <div className="schema-grid">
        {event.schema.fields.map((field) => (
          <FieldValue
            key={field.name}
            field={field}
            value={event.args?.[field.name]}
          />
        ))}
      </div>
    </div>
  );
}

function EffectChips({
  effects,
  tone = "warn",
}: {
  effects: string[];
  tone?: "warn" | "danger";
}) {
  if (!effects.length) return null;
  return (
    <ul className={`effect-chips ${tone}`}>
      {effects.map((effect) => {
        const { label, icon } = summarizeEffect(effect);
        return (
          <li key={effect} className="effect-chip" title={effect}>
            <Icon name={icon} size={14} />
            <span>{label}</span>
          </li>
        );
      })}
    </ul>
  );
}

function DiffPill({ before, after }: { before: string; after: string }) {
  return (
    <div className="diff-pill" role="group" aria-label="Change applied">
      <div className="diff-side diff-before">
        <span>Before</span>
        <strong>{before}</strong>
      </div>
      <span className="diff-arrow">
        <Icon name="arrow-right" size={18} />
      </span>
      <div className="diff-side diff-after">
        <span>After</span>
        <strong>{after}</strong>
      </div>
    </div>
  );
}

function formatResultValue(value: unknown): string {
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries
      .map(([key, entryValue]) => `${key.replaceAll("_", " ")}: ${String(entryValue)}`)
      .join(", ");
  }
  return String(value);
}

function ResultDelta({ result }: { result?: Record<string, unknown> }) {
  if (!result) return null;
  const before = result.before as Record<string, unknown> | undefined;
  const after = result.after as Record<string, unknown> | undefined;
  if (before || after) {
    return (
      <DiffPill
        before={formatToolValue(before?.discount, "percent")}
        after={formatToolValue(after?.discount, "percent")}
      />
    );
  }
  return (
    <dl className="result-list">
      {Object.entries(result).map(([key, value]) => (
        <div key={key}>
          <dt>{key.replaceAll("_", " ")}</dt>
          <dd>{formatResultValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

type ToolStep = {
  kind: "tool";
  id: string;
  threadId?: string;
  tool?: string;
  proposed?: AgentEvent;
  approval?: AgentEvent;
  blocked?: AgentEvent;
  decision?: AgentEvent;
  completed?: AgentEvent;
};

type SimpleStep = {
  kind: "message" | "started" | "error";
  id: string;
  event: AgentEvent;
};

type Step = ToolStep | SimpleStep;

const TOOL_EVENT_TYPES = new Set([
  "tool_proposed",
  "approval_required",
  "approval_executed",
  "approval_rejected",
  "tool_completed",
  "blocked",
]);

function groupEvents(events: AgentEvent[]): Step[] {
  const steps: Step[] = [];
  const toolIndex = new Map<string, ToolStep>();

  const findStepForDecision = (threadId?: string): ToolStep | undefined => {
    if (!threadId) return undefined;
    for (const step of toolIndex.values()) {
      if (step.threadId === threadId && step.approval && !step.decision)
        return step;
    }
    return undefined;
  };

  events.forEach((ev, idx) => {
    if (TOOL_EVENT_TYPES.has(ev.event)) {
      let step: ToolStep | undefined;

      if (ev.event === "approval_executed" || ev.event === "approval_rejected") {
        step = findStepForDecision(ev.thread_id);
      } else if (ev.event === "tool_completed" && !ev.tool) {
        step = findStepForDecision(ev.thread_id);
      }

      if (!step) {
        const key = `${ev.thread_id ?? ""}|${ev.tool ?? ""}`;
        step = toolIndex.get(key);
        if (!step) {
          step = {
            kind: "tool",
            id: `tool-${idx}-${key}`,
            threadId: ev.thread_id,
            tool: ev.tool,
          };
          toolIndex.set(key, step);
          steps.push(step);
        }
      }

      if (ev.event === "tool_proposed") step.proposed = ev;
      else if (ev.event === "approval_required") step.approval = ev;
      else if (ev.event === "blocked") step.blocked = ev;
      else if (
        ev.event === "approval_executed" ||
        ev.event === "approval_rejected"
      )
        step.decision = ev;
      else if (ev.event === "tool_completed") step.completed = ev;
      return;
    }

    const kind: SimpleStep["kind"] =
      ev.event === "agent_message"
        ? "message"
        : ev.event === "agent_started"
        ? "started"
        : "error";
    steps.push({ kind, id: `${ev.event}-${idx}`, event: ev });
  });

  return steps;
}

function StepRail({ state }: { state: string }) {
  return (
    <div className="step-rail">
      <span className={`step-dot ${state}`} />
    </div>
  );
}

function RoutineStep({ step }: { step: ToolStep }) {
  const [open, setOpen] = useState(false);
  const event = step.proposed || step.completed;
  if (!event) return null;
  const isComplete = Boolean(step.completed);
  return (
    <li className="step">
      <StepRail state={isComplete ? "approved" : "pending"} />
      <div className="step-content">
        <button
          type="button"
          className="routine-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="routine-icon">
            <Icon name="check" />
          </span>
          <strong>{eventTitle(event)}</strong>
          <span className="routine-status">
            {isComplete ? "Auto-approved" : "Running"}
          </span>
          <span className="routine-chevron">
            <Icon name={open ? "chevron-up" : "chevron-down"} size={14} />
          </span>
        </button>
        {open && (
          <div className="routine-details">
            <SchemaPanel event={event} />
            {step.completed?.result && (
              <ResultDelta result={step.completed.result} />
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function inlineDiffSummary(result?: Record<string, unknown>): string | null {
  if (!result) return null;
  const before = result.before as Record<string, unknown> | undefined;
  const after = result.after as Record<string, unknown> | undefined;
  if (before?.discount === undefined && after?.discount === undefined) return null;
  return `${formatToolValue(before?.discount, "percent")} → ${formatToolValue(
    after?.discount,
    "percent"
  )}`;
}

function ApprovalStep({
  step,
  approvalNote,
  setApprovalNote,
  decide,
}: {
  step: ToolStep;
  approvalNote: string;
  setApprovalNote: (note: string) => void;
  decide: (approved: boolean) => void;
}) {
  const event = step.approval!;
  const decision = step.decision;
  const completed = step.completed;
  const isExecuted = decision?.event === "approval_executed";
  const isRejected = decision?.event === "approval_rejected";
  const dotState = isExecuted ? "approved" : isRejected ? "rejected" : "pending";
  const isResolved = isExecuted || isRejected;
  const [expanded, setExpanded] = useState(false);

  if (!isResolved) {
    return (
      <li className="step">
        <StepRail state="pending" />
        <article className="card-approval pending">
          <header className="card-head">
            <div>
              <span className="event-type">Production write</span>
              <strong>{eventTitle(event)}</strong>
            </div>
            <RiskBadge risk={event.risk} />
          </header>
          {event.reason && <p className="card-reason">{event.reason}</p>}
          <SchemaPanel event={event} />
          {event.schema?.effects && (
            <EffectChips effects={event.schema.effects} />
          )}
          <input
            value={approvalNote}
            onChange={(inputEvent) => setApprovalNote(inputEvent.target.value)}
            placeholder="Optional reviewer note"
            aria-label="Reviewer note"
          />
          <div className="actions">
            <button className="secondary" onClick={() => decide(false)}>
              Reject
            </button>
            <button onClick={() => decide(true)}>Approve & execute</button>
          </div>
        </article>
      </li>
    );
  }

  const inlineSummary = isExecuted ? inlineDiffSummary(completed?.result) : null;

  return (
    <li className="step">
      <StepRail state={dotState} />
      <div className="step-content">
        <button
          type="button"
          className={`routine-toggle resolved ${dotState}`}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={`routine-icon ${dotState}`}>
            <Icon name={isExecuted ? "check" : "x"} />
          </span>
          <strong>{eventTitle(event)}</strong>
          {inlineSummary && (
            <span className="routine-summary">{inlineSummary}</span>
          )}
          <span className={`routine-status ${dotState}`}>
            {isExecuted ? "Approved & executed" : "Rejected"}
          </span>
          <span className="routine-chevron">
            <Icon name={expanded ? "chevron-up" : "chevron-down"} size={14} />
          </span>
        </button>
        {expanded && (
          <article className={`card-approval resolved ${dotState}`}>
            <header className="card-head">
              <div>
                <span className="event-type">Production write</span>
                <strong>{eventTitle(event)}</strong>
              </div>
              <span className={`status-banner ${dotState}`}>
                <Icon name={isExecuted ? "check" : "x"} size={14} />
                <span>{isExecuted ? "Approved & executed" : "Rejected"}</span>
              </span>
            </header>
            {event.reason && <p className="card-reason">{event.reason}</p>}
            <SchemaPanel event={event} />
            {isExecuted && completed?.result && (
              <ResultDelta result={completed.result} />
            )}
            {event.schema?.effects && (
              <EffectChips effects={event.schema.effects} />
            )}
          </article>
        )}
      </div>
    </li>
  );
}

function BlockedStep({ step }: { step: ToolStep }) {
  const event = step.blocked!;
  return (
    <li className="step">
      <StepRail state="blocked" />
      <article className="card-blocked">
        <div className="status-banner rejected">
          <Icon name="x" size={14} />
          <span>Blocked by policy</span>
        </div>
        <header className="card-head">
          <div>
            <span className="event-type">Destructive tool call</span>
            <strong>{eventTitle(event)}</strong>
          </div>
          <RiskBadge risk={event.risk} />
        </header>
        {event.reason && <p className="card-reason">{event.reason}</p>}
        {event.schema?.effects && (
          <EffectChips effects={event.schema.effects} tone="danger" />
        )}
      </article>
    </li>
  );
}

function MessageStep({ event }: { event: AgentEvent }) {
  return (
    <li className="step">
      <StepRail state="info" />
      <div className="step-inline">
        <span className="inline-label">Agent</span>
        <span className="inline-text">{event.message}</span>
      </div>
    </li>
  );
}

function StartedStep() {
  return (
    <li className="step">
      <StepRail state="info" />
      <div className="step-inline muted">
        <span className="inline-text">Agent run started</span>
      </div>
    </li>
  );
}

function ErrorStep({ event }: { event: AgentEvent }) {
  return (
    <li className="step">
      <StepRail state="rejected" />
      <div className="step-inline">
        <span className="inline-icon error">
          <Icon name="x" size={12} />
        </span>
        <span className="inline-text">{event.message || "Error"}</span>
      </div>
    </li>
  );
}

export default function App() {
  const [prompt, setPrompt] = useState(
    "Please help me look for EthanC Limited and double their discount to retain the account"
  );
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [approvalNote, setApprovalNote] = useState("");

  const steps = useMemo(() => groupEvents(events), [events]);
  const pendingApproval = useMemo(() => {
    for (const step of steps) {
      if (step.kind === "tool" && step.approval && !step.decision) return step;
    }
    return undefined;
  }, [steps]);

  async function runAgent() {
    setEvents([]);
    setIsRunning(true);
    try {
      const response = await fetch(`${API_BASE}/api/agent/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          environment: "production",
          user_role: "manager",
        }),
      });
      if (!response.ok || !response.body) throw new Error("Agent run failed");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffered = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        const boundary = buffered.lastIndexOf("\n\n");
        if (boundary >= 0) {
          const ready = buffered.slice(0, boundary + 2);
          buffered = buffered.slice(boundary + 2);
          setEvents((prev) => [...prev, ...parseSseChunk(ready)]);
        }
      }
      if (buffered.trim()) {
        setEvents((prev) => [...prev, ...parseSseChunk(buffered)]);
      }
    } catch (error) {
      setEvents((prev) => [
        ...prev,
        {
          event: "error",
          message: error instanceof Error ? error.message : "Unknown error",
        },
      ]);
    } finally {
      setIsRunning(false);
    }
  }

  async function decide(approved: boolean) {
    if (!pendingApproval?.threadId) return;
    const response = await fetch(`${API_BASE}/api/agent/approval`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        thread_id: pendingApproval.threadId,
        approved,
        comment: approvalNote || undefined,
      }),
    });
    const data = await response.json();
    setEvents((prev) => [...prev, ...(data.events || []), data]);
    setApprovalNote("");
  }

  return (
    <main>
      <section className="shell">
        <header className="page-header">
          <div>
            <p className="eyebrow">Production agent control plane</p>
            <h1>Code-enforced human review for risky tools</h1>
          </div>
          <span className="badge">Production</span>
        </header>

        <div className="composer">
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            aria-label="Agent request"
          />
          <button onClick={runAgent} disabled={isRunning || !prompt.trim()}>
            {isRunning ? "Running..." : "Run Agent"}
          </button>
        </div>

        {steps.length === 0 ? (
          <div className="empty-state">
            Run the agent to see policy events stream in.
          </div>
        ) : (
          <ol className="timeline">
            {steps.map((step) => {
              if (step.kind === "tool") {
                if (step.blocked) return <BlockedStep step={step} key={step.id} />;
                if (step.approval)
                  return (
                    <ApprovalStep
                      step={step}
                      approvalNote={approvalNote}
                      setApprovalNote={setApprovalNote}
                      decide={decide}
                      key={step.id}
                    />
                  );
                return <RoutineStep step={step} key={step.id} />;
              }
              if (step.kind === "message")
                return <MessageStep event={step.event} key={step.id} />;
              if (step.kind === "started") return <StartedStep key={step.id} />;
              return <ErrorStep event={step.event} key={step.id} />;
            })}
          </ol>
        )}
      </section>
    </main>
  );
}
