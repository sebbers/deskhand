import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApprovalCard } from "../src/agent/ApprovalCard";

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const props = {
  actionId: "act-42",
  tool: "refund_payment",
  summary: "Refund $90.00 to Marguerite Okafor on order 1150 (visa)",
  details: {
    customer: "Marguerite Okafor",
    orderNumber: 1150,
    amountCents: 9000,
    alreadyRefundedCents: 0,
    daysSinceOrder: 45,
    withinRefundWindow: false,
    duplicateCharge: false,
    policyNotes: [
      "Order has active desktop license(s) FMT-MOKA-1150-T2WD: policy is to revoke unless staff said to keep.",
    ],
  },
  decision: "pending" as const,
};

describe("ApprovalCard", () => {
  it("shows the summary, amounts from cents and emphasized policy notes", () => {
    mockFetch(200, {});
    render(<ApprovalCard {...props} />);
    expect(screen.getByRole("heading", { name: props.summary })).toBeInTheDocument();
    expect(screen.getByText("$90.00")).toBeInTheDocument();
    const notes = screen.getByRole("list", { name: "Policy notes" });
    expect(notes).toHaveTextContent("outside the 30-day refund window (45 days ago)");
    expect(notes).toHaveTextContent("policy is to revoke");
    expect(notes.querySelectorAll("strong")).toHaveLength(2);
  });

  it("Approve posts to the approve endpoint, then both buttons are disabled", async () => {
    const fetchMock = mockFetch(200, { actionId: "act-42", status: "executed", result: { refundId: "r1" } });
    const onDecided = vi.fn();
    render(<ApprovalCard {...props} onDecided={onDecided} />);
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/actions/act-42/approve");
    expect(fetchMock.mock.calls[0]![1]?.method).toBe("POST");
    expect(onDecided).toHaveBeenCalledWith("approved", expect.objectContaining({ status: "executed" }));
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
    expect(screen.getByText("Approved and carried out.")).toBeInTheDocument();
  });

  it("Decline posts to the decline endpoint", async () => {
    const fetchMock = mockFetch(200, { actionId: "act-42", status: "declined" });
    render(<ApprovalCard {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/actions/act-42/decline");
    expect(screen.getByText("Declined. Nothing was done.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  });

  it("locks the card when the action was already decided elsewhere (409)", async () => {
    mockFetch(409, { error: { code: "conflict", message: "already decided" } });
    render(<ApprovalCard {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByRole("alert")).toHaveTextContent("already decided or has expired");
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  });

  it("keeps the buttons usable after a network error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    render(<ApprovalCard {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't reach the Deskhand server");
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("is disabled from the start when the server already resolved it, and shows the outcome", () => {
    const fetchMock = mockFetch(200, {});
    render(
      <ApprovalCard {...props} decision="approved" ok={false} error={{ code: "invalid", message: "over-refund" }} />,
    );
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByText("Approved, but it failed: over-refund")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("moves focus to the card when it appears with autoFocus", () => {
    mockFetch(200, {});
    render(<ApprovalCard {...props} autoFocus />);
    expect(screen.getByRole("heading", { name: props.summary })).toHaveFocus();
  });

  it("renders customer-provided names as text, never HTML", () => {
    mockFetch(200, {});
    const { container } = render(
      <ApprovalCard {...props} details={{ ...props.details, customer: '<img src=x onerror="alert(1)">' }} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText('<img src=x onerror="alert(1)">')).toBeInTheDocument();
  });
});
