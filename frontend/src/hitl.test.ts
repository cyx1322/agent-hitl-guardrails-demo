import { describe, expect, it } from "vitest";
import { formatToolValue, parseSseChunk, riskLabel } from "./hitl";

describe("parseSseChunk", () => {
  it("parses server-sent policy events", () => {
    const events = parseSseChunk(
      'event: approval_required\ndata: {"thread_id":"t1","risk":"write"}\n\n'
    );

    expect(events).toEqual([
      { event: "approval_required", thread_id: "t1", risk: "write" },
    ]);
  });
});

describe("riskLabel", () => {
  it("maps write risk to an approval label", () => {
    expect(riskLabel("write")).toBe("Approval required");
  });
});

describe("formatToolValue", () => {
  it("formats schema-driven field values", () => {
    expect(formatToolValue(12, "percent")).toBe("12%");
    expect(formatToolValue("acme_customer", "customer")).toBe("Acme Customer");
  });
});
