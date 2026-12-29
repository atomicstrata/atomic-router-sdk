// Compile the public entry point with the SDK's types, without invoking a model.
import { embedMany, generateText, streamText } from "ai";
import * as Effect from "effect/Effect";
import { listModelsEffect } from "@atomicstrata/router";
import {
  createAtomicRouter,
  createAtomicRouterEffect,
  type AtomicRouterOptions,
} from "@atomicstrata/ai-sdk";

export const checkEffect = (options: AtomicRouterOptions) =>
  Effect.gen(function* () {
    const router = yield* createAtomicRouterEffect(options);
    const models = yield* listModelsEffect(options).pipe(
      Effect.catchTag("RouterError", (error) =>
        error.status === 404 ? Effect.succeed([]) : Effect.fail(error),
      ),
    );
    return models.map(({ id }) => router(id));
  });

export function checkConsumer(options: AtomicRouterOptions) {
  const router = createAtomicRouter(options);
  const model = router("chat");
  return [
    generateText({ model, prompt: "Hello" }),
    streamText({ model, prompt: "Hello" }).textStream,
    embedMany({ model: router.embeddingModel("embed"), values: ["Hello"] }),
  ];
}
