import type { AtomicRouterOptions } from "@atomicstrata/router";
import type {
  OpenAiClient,
  OpenAiEmbeddingModel,
  OpenAiLanguageModel,
} from "@effect/ai-openai-compat";
import type { Layer } from "effect/Layer";
import type { EmbeddingModel, LanguageModel } from "effect/ai";

export type { AtomicRouterOptions };

export function clientLayer(
  options: AtomicRouterOptions,
): Layer<OpenAiClient.OpenAiClient, TypeError>;

export function languageModelLayer(
  options: AtomicRouterOptions &
    Parameters<typeof OpenAiLanguageModel.layer>[0],
): Layer<LanguageModel.LanguageModel, TypeError>;

export function embeddingModelLayer(
  options: AtomicRouterOptions &
    Parameters<typeof OpenAiEmbeddingModel.layer>[0],
): Layer<EmbeddingModel.EmbeddingModel, TypeError>;
