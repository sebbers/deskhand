import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { clearReplyEdits } from "../src/agent/replyEdits";

afterEach(() => {
  cleanup();
  clearReplyEdits();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
