export type ToolField = {
  name: string;
  label: string;
  type: "customer" | "percent" | "days" | "long_text" | "text";
  required?: boolean;
  help?: string;
};

export type ToolSchema = {
  title: string;
  summary: string;
  fields: ToolField[];
  effects: string[];
};

export type AgentEvent = {
  event: string;
  thread_id?: string;
  message?: string;
  tool?: string;
  risk?: string;
  description?: string;
  schema?: ToolSchema;
  args?: Record<string, unknown>;
  reason?: string;
  result?: Record<string, unknown>;
  environment?: string;
  events?: AgentEvent[];
};

export function parseSseChunk(chunk: string): AgentEvent[] {
  return chunk
    .split("\n\n")
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const eventLine = block.split("\n").find((line) => line.startsWith("event: "));
      const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
      if (!eventLine || !dataLine) return null;
      return {
        event: eventLine.replace("event: ", ""),
        ...JSON.parse(dataLine.replace("data: ", "")),
      } as AgentEvent;
    })
    .filter((event): event is AgentEvent => Boolean(event));
}

export function riskLabel(risk?: string): string {
  if (risk === "destructive") return "Blocked";
  if (risk === "write") return "Approval required";
  if (risk === "read") return "Auto-approved";
  return "Policy checked";
}

export function formatToolValue(value: unknown, type?: ToolField["type"]): string {
  if (value === undefined || value === null || value === "") return "Not provided";
  if (type === "percent") return `${value}%`;
  if (type === "days") return `${value} days`;
  if (type === "customer") {
    return String(value)
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }
  return String(value);
}

export function eventTitle(event: AgentEvent): string {
  if (event.event === "agent_message") return "Agent message";
  if (event.event === "approval_executed") return "Approved";
  if (event.event === "approval_rejected") return "Rejected";
  if (event.schema?.title) return event.schema.title;
  return event.event.replaceAll("_", " ");
}
