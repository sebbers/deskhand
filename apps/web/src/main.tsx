import "@fontsource-variable/inter";
import "@fontsource-variable/source-serif-4";
import "./styles.css";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { isUnauthenticated } from "./lib/api";
import { SESSION_KEY } from "./lib/session";

// Any 401 (the demo store expired or was purged) sends the visitor back to the landing screen.
const onError = (err: unknown) => {
  if (isUnauthenticated(err)) {
    queryClient.setQueryData(SESSION_KEY, null);
    try {
      sessionStorage.removeItem("deskhand.conversationId");
    } catch {
      // ignore
    }
  }
};

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !isUnauthenticated(err) && count < 1,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
