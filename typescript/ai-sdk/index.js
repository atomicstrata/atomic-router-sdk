import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { routerSettingsEffect } from "@atomicstrata/router";
import * as Effect from "effect/Effect";

export function createAtomicRouterEffect(options) {
  return Effect.map(routerSettingsEffect(options), (settings) =>
    createOpenAICompatible({
      ...settings,
      name: "atomic-router",
      includeUsage: true,
      supportsStructuredOutputs: true,
    }),
  );
}

export function createAtomicRouter(options) {
  return Effect.runSync(createAtomicRouterEffect(options));
}
