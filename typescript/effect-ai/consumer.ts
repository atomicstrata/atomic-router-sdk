import { Effect, Layer, Stream } from "effect";
import { EmbeddingModel, LanguageModel } from "effect/ai";
import { OpenAiLanguageModel } from "@effect/ai-openai-compat";
import {
  clientLayer,
  embeddingModelLayer,
  languageModelLayer,
  type AtomicRouterOptions,
} from "@atomicstrata/effect-ai";

export function checkInference(options: AtomicRouterOptions) {
  const models = Layer.merge(
    languageModelLayer({
      ...options,
      model: "chat",
      config: { max_output_tokens: 128 },
    }),
    embeddingModelLayer({ ...options, model: "embed" }),
  );
  const program = Effect.gen(function* () {
    const reply = yield* LanguageModel.generateText({ prompt: "Hi" });
    const parts = yield* Stream.runCollect(
      LanguageModel.streamText({ prompt: "Hi" }),
    );
    const embeddings = yield* EmbeddingModel.EmbeddingModel;
    return [reply.text, parts, yield* embeddings.embedMany(["one", "two"])];
  });
  return Effect.runPromise(program.pipe(Effect.provide(models)));
}

export function checkSharedClient(options: AtomicRouterOptions) {
  return Effect.runPromise(
    LanguageModel.generateText({ prompt: "Hi" }).pipe(
      Effect.provide(OpenAiLanguageModel.layer({ model: "chat" })),
      Effect.provide(clientLayer(options)),
    ),
  );
}
