/**
 * The run provider from configuration (D11: keys come from the environment inside the adapters).
 * DESKHAND_PROVIDER=fake with no script gets a one-turn demo reply, so the web app can be
 * developed without any model key.
 */
import { createProvider, type Provider, type ProviderConfig } from "@deskhand/agent";

export function providerFactory(config: ProviderConfig): () => Provider {
  if (config.provider === "fake" && !config.script) {
    return () =>
      createProvider({
        ...config,
        script: [
          {
            text:
              "This is the fake provider (DESKHAND_PROVIDER=fake), so no model was called. " +
              "Set DESKHAND_PROVIDER and an API key to talk to a real model.",
          },
        ],
      });
  }
  return () => createProvider(config);
}
