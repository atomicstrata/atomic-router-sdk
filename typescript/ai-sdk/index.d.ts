import type { OpenAICompatibleProvider } from "@ai-sdk/openai-compatible";
import type { AtomicRouterOptions } from "@atomicstrata/router";
import type { Effect } from "effect/Effect";
export type { AtomicRouterOptions };

export function createAtomicRouterEffect(
  options: AtomicRouterOptions,
): Effect<OpenAICompatibleProvider, TypeError>;

export function createAtomicRouter(
  options: AtomicRouterOptions,
): OpenAICompatibleProvider;
