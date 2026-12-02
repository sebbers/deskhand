import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "../src/agent/Composer";

const box = () => screen.getByRole("textbox", { name: "Message" });

describe("Composer", () => {
  it("sends on Enter and clears after a successful send", async () => {
    const onSend = vi.fn(async () => true);
    render(<Composer running={false} onSend={onSend} />);
    await userEvent.type(box(), "Refund order 1042{Enter}");
    expect(onSend).toHaveBeenCalledWith("Refund order 1042");
    expect(box()).toHaveValue("");
  });

  it("adds a newline on Shift+Enter without sending", async () => {
    const onSend = vi.fn(async () => true);
    render(<Composer running={false} onSend={onSend} />);
    await userEvent.type(box(), "line one{Shift>}{Enter}{/Shift}line two");
    expect(onSend).not.toHaveBeenCalled();
    expect(box()).toHaveValue("line one\nline two");
  });

  it("keeps the draft when sending fails", async () => {
    const onSend = vi.fn(async () => false);
    render(<Composer running={false} onSend={onSend} />);
    await userEvent.type(box(), "hello{Enter}");
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(box()).toHaveValue("hello");
  });

  it("doesn't send empty or whitespace-only messages", async () => {
    const onSend = vi.fn(async () => true);
    render(<Composer running={false} onSend={onSend} />);
    await userEvent.type(box(), "   {Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("won't send while a run is active and offers Stop instead", async () => {
    const onSend = vi.fn(async () => true);
    const onStop = vi.fn();
    render(<Composer running onSend={onSend} onStop={onStop} />);
    await userEvent.type(box(), "another question{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(box()).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("sends with the Send button too", async () => {
    const onSend = vi.fn(async () => true);
    render(<Composer running={false} onSend={onSend} />);
    await userEvent.type(box(), "Who is Felix Brandt?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledWith("Who is Felix Brandt?");
  });
});
