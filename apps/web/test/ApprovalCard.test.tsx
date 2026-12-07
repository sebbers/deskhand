import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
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

// D14, D15: the reply card shows the full text, the recipient and the message, and the text is editable.
describe("ApprovalCard for reply_to_customer", () => {
  const draft = "Hi Ada,\n\nWe have your request about order 1042.\n\nFieldmark Type";
  const reply = {
    actionId: "act-7",
    tool: "reply_to_customer",
    summary: "Send a reply to Ada Park <ada.park@example.com>",
    details: {
      customer: "Ada Park",
      customerEmail: "ada.park@example.com",
      messageId: "11111111-2222-4333-8444-555555555555",
      messageSubject: "Refund for order 1042",
      replySubject: "Re: Refund for order 1042",
      replyBody: draft,
    },
    decision: "pending" as const,
  };
  const renderCard = (extra: Partial<React.ComponentProps<typeof ApprovalCard>> = {}) =>
    render(
      <MemoryRouter>
        <ApprovalCard {...reply} {...extra} />
      </MemoryRouter>,
    );
  const bodyOf = (fetchMock: ReturnType<typeof mockFetch>) =>
    JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as Record<string, unknown>;

  it("shows the full reply text in an editable box, who it goes to and which message it answers", () => {
    mockFetch(200, {});
    renderCard();
    const box = screen.getByRole("textbox", { name: /Reply text/ });
    expect(box).toHaveValue(draft);
    expect(box).not.toHaveAttribute("readonly");
    expect(screen.getByText("ada.park@example.com")).toBeInTheDocument();
    expect(screen.getByText("Refund for order 1042")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View the message" })).toHaveAttribute(
      "href",
      "/support/11111111-2222-4333-8444-555555555555",
    );
    expect(screen.getByRole("button", { name: "Send reply" })).toBeEnabled();
  });

  it("sends the draft untouched when nothing was edited (no editedText)", async () => {
    const fetchMock = mockFetch(200, { actionId: "act-7", status: "executed", result: { edited: false } });
    renderCard();
    await userEvent.click(screen.getByRole("button", { name: "Send reply" }));
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/actions/act-7/approve");
    expect(bodyOf(fetchMock)).toEqual({});
    expect(screen.getByText("Sent as drafted.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Reply text/ })).toHaveAttribute("readonly");
  });

  it("sends the approver's text as editedText after an edit, and can reset to the draft", async () => {
    const fetchMock = mockFetch(200, { actionId: "act-7", status: "executed", result: { edited: true } });
    renderCard();
    const box = screen.getByRole("textbox", { name: /Reply text/ });
    await userEvent.type(box, " We will confirm by Friday.");
    expect(screen.getByText("Edited")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reset to the draft" }));
    expect(box).toHaveValue(draft);
    expect(screen.getByRole("button", { name: "Send reply" })).toBeInTheDocument();

    await userEvent.clear(box);
    expect(screen.getByRole("button", { name: "Send edited reply" })).toBeDisabled(); // an empty reply can't be sent
    await userEvent.type(box, "Hi Ada, on it. Fieldmark Type");
    await userEvent.click(screen.getByRole("button", { name: "Send edited reply" }));
    expect(bodyOf(fetchMock)).toEqual({ editedText: "Hi Ada, on it. Fieldmark Type" });
    expect(screen.getByText("Sent with your edits.")).toBeInTheDocument();
  });

  it("keeps the card open with the server's message when the edit is rejected (400)", async () => {
    mockFetch(400, { error: { code: "invalid", message: "the edited text isn't valid" } });
    renderCard();
    await userEvent.type(screen.getByRole("textbox", { name: /Reply text/ }), " More.");
    await userEvent.click(screen.getByRole("button", { name: "Send edited reply" }));
    expect(screen.getByRole("alert")).toHaveTextContent("the edited text isn't valid");
    expect(screen.getByRole("button", { name: "Send edited reply" })).toBeEnabled();
  });

  it("declining sends nothing and locks the text", async () => {
    const fetchMock = mockFetch(200, { actionId: "act-7", status: "declined" });
    renderCard();
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/actions/act-7/decline");
    expect(screen.getByText("Declined. Nothing was done.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Reply text/ })).toHaveAttribute("readonly");
  });

  it("renders a customer-written subject as text, never HTML (D6)", () => {
    mockFetch(200, {});
    const { container } = renderCard({
      details: { ...reply.details, messageSubject: '<img src=x onerror="alert(1)">' },
    });
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText('<img src=x onerror="alert(1)">')).toBeInTheDocument();
  });
  it("once sent, the card shows the text that was sent and whether it was edited, from the result", () => {
    // After a reload there is no in-memory edit: only the stored result says what went out.
    const sent = "Hi Ada,\n\nWe've refunded order 1042 in full.\n\nFieldmark Type";
    const { unmount } = renderCard({ decision: "approved", ok: true, result: { sentBody: sent, edited: true } });
    const box = screen.getByRole("textbox", { name: "Reply text" });
    expect(box).toHaveValue(sent);
    expect(box).toHaveAttribute("readonly");
    expect(screen.getByText("Edited")).toBeInTheDocument();
    expect(screen.queryByText("As drafted by the assistant.")).toBeNull();
    expect(screen.getByText("Sent with your edits.")).toBeInTheDocument();
    unmount();

    renderCard({ decision: "approved", ok: true, result: { sentBody: draft, edited: false } });
    expect(screen.getByRole("textbox", { name: "Reply text" })).toHaveValue(draft);
    expect(screen.getByText("As drafted by the assistant.")).toBeInTheDocument();
    expect(screen.getByText("Sent as drafted.")).toBeInTheDocument();
  });

  it("one text for two cards: the same action shown twice shares the edit, and either card sends it", async () => {
    const fetchMock = mockFetch(200, { actionId: "act-7", status: "executed", result: { edited: true } });
    render(
      <MemoryRouter>
        <div data-testid="panel">
          <ApprovalCard {...reply} />
        </div>
        <div data-testid="page">
          <ApprovalCard {...reply} />
        </div>
        <ApprovalCard {...reply} actionId="act-8" />
      </MemoryRouter>,
    );
    const [panel, page, other] = screen.getAllByRole("textbox", { name: /Reply text/ });
    await userEvent.type(panel!, " See you Friday.");
    // The other card for the same action shows the same text and the same state...
    expect(page).toHaveValue(`${draft} See you Friday.`);
    expect(screen.getAllByRole("button", { name: "Send edited reply" })).toHaveLength(2);
    // ...and a card for a different action is untouched.
    expect(other).toHaveValue(draft);

    // Reset on one card resets both.
    await userEvent.click(within(screen.getByTestId("page")).getByRole("button", { name: "Reset to the draft" }));
    expect(panel).toHaveValue(draft);
    expect(screen.queryByRole("button", { name: "Send edited reply" })).toBeNull();
    await userEvent.type(panel!, " See you Friday.");

    // Typing in the second continues the same text; sending from it sends what both show.
    await userEvent.type(page!, " Thanks!");
    expect(panel).toHaveValue(`${draft} See you Friday. Thanks!`);
    await userEvent.click(within(screen.getByTestId("page")).getByRole("button", { name: "Send edited reply" }));
    expect(bodyOf(fetchMock)).toEqual({ editedText: `${draft} See you Friday. Thanks!` });
    expect(panel).toHaveValue(`${draft} See you Friday. Thanks!`);
  });
});
