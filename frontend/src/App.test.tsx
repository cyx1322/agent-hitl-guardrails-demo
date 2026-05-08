import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App", () => {
  it("renders the production agent control panel", () => {
    render(<App />);

    expect(screen.getByText("Code-enforced human review for risky tools")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run Agent" })).toBeTruthy();
  });
});

