import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { Effect, Fiber, Layer, Schema, Stream } from "effect";
import { EmbeddingModel, LanguageModel, Tool, Toolkit } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { OpenAiLanguageModel } from "@effect/ai-openai-compat";
import {
  clientLayer,
  embeddingModelLayer,
  languageModelLayer,
} from "@atomicstrata/effect-ai";

const options = {
  baseURL: "https://router.example/v1",
  app: "effect-test",
  apiKey: "ar_test",
  stage: "answer",
  model: "vendor/future",
};
const prompt = "Hello";
const run = (layer) =>
  LanguageModel.generateText({ prompt }).pipe(Effect.provide(layer));
const completion = (model, message, finish_reason = "stop") => ({
  id: "reply",
  created: 1,
  model,
  object: "chat.completion",
  choices: [
    { index: 0, finish_reason, message: { role: "assistant", ...message } },
  ],
  usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
});

test("Effect clients isolate keys, attribution and fetch across concurrent calls", async () => {
  const seen = [];
  const fetch = async (url, init) => {
    const req = new Request(url, init);
    const body = await req.json();
    seen.push([
      req.url,
      body.model,
      body.max_tokens,
      req.headers.get("authorization"),
      req.headers.get("x-ar-app"),
      req.headers.get("x-ar-stage"),
      req.headers.get("x-unrelated"),
    ]);
    return Response.json(completion(body.model, { content: "ok" }));
  };
  const replies = await Effect.runPromise(
    Effect.all(
      ["a", "b"].map((app) =>
        run(
          languageModelLayer({
            ...options,
            app,
            apiKey: `ar_key_${app}`,
            fetch,
            config: { max_output_tokens: 18 },
          }),
        ),
      ),
      { concurrency: "unbounded" },
    ).pipe(
      Effect.provideService(FetchHttpClient.Fetch, () =>
        assert.fail("ambient fetch"),
      ),
      Effect.provideService(FetchHttpClient.RequestInit, {
        headers: { "x-unrelated": "private" },
      }),
    ),
  );
  assert.deepEqual(
    replies.map((r) => r.text),
    ["ok", "ok"],
  );
  assert.deepEqual(
    seen.sort(),
    ["a", "b"].map((app) => [
      "https://router.example/v1/chat/completions",
      options.model,
      18,
      `Bearer ar_key_${app}`,
      app,
      "answer",
      null,
    ]),
  );
  assert.doesNotMatch(JSON.stringify(replies), /ar_key_/);
});

test("shared client preserves native Effect AI rate limit errors and blocks redirects", async () => {
  for (const status of [429, 307]) {
    let calls = 0;
    const layer = OpenAiLanguageModel.layer({ model: options.model }).pipe(
      Layer.provide(
        clientLayer({
          ...options,
          fetch: async (_, init) => {
            calls++;
            assert.equal(init.redirect, "manual");
            return status === 307
              ? Response.redirect("https://other.example", 307)
              : Response.json(
                  {
                    error: {
                      type: "rate_limit_error",
                      message: "slow down",
                      code: "rate_limit_exceeded",
                    },
                  },
                  { status, headers: { "retry-after": "5" } },
                );
          },
        }),
      ),
    );
    const error = await Effect.runPromise(Effect.flip(run(layer)));
    assert.equal(
      error.reason._tag,
      status === 429 ? "RateLimitError" : "NetworkError",
    );
    assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify(error), /ar_test/);
  }
});

test("invalid settings fail before any inference request", async () => {
  const failure = await Effect.runPromise(
    Effect.flip(
      run(
        languageModelLayer({
          ...options,
          apiKey: "bad",
          fetch: () => assert.fail(),
        }),
      ),
    ),
  );
  assert.ok(failure instanceof TypeError);
});

test(
  "interrupting Effect inference cancels the underlying request",
  { timeout: 3000 },
  async () => {
    const started = Promise.withResolvers();
    const layer = languageModelLayer({
      ...options,
      fetch: async (_, init) => {
        started.resolve(init.signal);
        return new Promise((_, reject) =>
          init.signal.addEventListener(
            "abort",
            () => reject(init.signal.reason),
            { once: true },
          ),
        );
      },
    });
    const fiber = Effect.runFork(run(layer));
    const signal = await started.promise;
    await Effect.runPromise(Fiber.interrupt(fiber));
    assert.ok(signal.aborted);
  },
);

const fixture = { skip: process.env.AR_SDK_FIXTURE !== "1" };
test(
  "Effect AI through Rust Router: text, streaming usage and batch embeddings",
  fixture,
  async () => {
    const layer = Layer.merge(
      languageModelLayer({ app: "sdk-effect", model: "gpt-4o-mini-fixture" }),
      embeddingModelLayer({
        app: "sdk-effect",
        model: "text-embedding-3-small-fixture",
      }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const reply = yield* LanguageModel.generateText({ prompt });
        assert.equal(reply.text, "fixture response");
        const parts = yield* Stream.runCollect(
          LanguageModel.streamText({ prompt }),
        );
        assert.equal(
          parts
            .filter((p) => p.type === "text-delta")
            .map((p) => p.delta)
            .join(""),
          reply.text,
        );
        for (const usage of [reply.usage, parts.at(-1).usage]) {
          assert.equal(usage.inputTokens.total, 42);
          assert.equal(usage.outputTokens.total, 18);
        }
        const model = yield* EmbeddingModel.EmbeddingModel;
        const batch = yield* model.embedMany(["first", "second"]);
        assert.equal(batch.embeddings.length, 2);
        assert.equal(batch.usage.inputTokens, 12);
      }).pipe(Effect.provide(layer)),
    );
  },
);

test(
  "Effect AI through Rust Router: structured output and toolkit execution",
  fixture,
  async (t) => {
    const requests = [];
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      requests.push([req.url, req.headers.authorization, body]);
      const call = {
        id: "square-1",
        type: "function",
        function: { name: "square", arguments: '{"n":3}' },
      };
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = {
          id: "reply",
          created: 1,
          model: body.model,
          object: "chat.completion.chunk",
        };
        const deltas = [
          {
            tool_calls: [
              {
                ...call,
                index: 0,
                function: { name: "square", arguments: '{"n":' },
              },
            ],
          },
          { tool_calls: [{ index: 0, function: { arguments: "3}" } }] },
          {},
        ];
        for (const [i, delta] of deltas.entries()) {
          const choices = [
            { index: 0, delta, finish_reason: i === 2 ? "tool_calls" : null },
          ];
          res.write(`data: ${JSON.stringify({ ...chunk, choices })}\n\n`);
        }
        res.end("data: [DONE]\n\n");
        return;
      }
      const message = body.tools
        ? { content: null, tool_calls: [call] }
        : { content: '{"answer":9}' };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          completion(body.model, message, body.tools ? "tool_calls" : "stop"),
        ),
      );
    });
    server.listen(Number(process.env.AR_EFFECT_PORT), "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const toolkit = Toolkit.make(
      Tool.make("square", {
        parameters: Schema.Struct({ n: Schema.Finite }),
        success: Schema.Finite,
      }),
    );
    const layer = languageModelLayer({
      app: "sdk-effect",
      model: "sdk/effect",
    });
    const reply = await Effect.runPromise(
      LanguageModel.generateText({ prompt, toolkit }).pipe(
        Effect.provide(
          toolkit.toLayer({ square: ({ n }) => Effect.succeed(n * n) }),
        ),
        Effect.provide(layer),
      ),
    );
    assert.equal(reply.toolResults[0].result, 9);
    const parts = await Effect.runPromise(
      Stream.runCollect(LanguageModel.streamText({ prompt, toolkit })).pipe(
        Effect.provide(
          toolkit.toLayer({ square: ({ n }) => Effect.succeed(n * n) }),
        ),
        Effect.provide(layer),
      ),
    );
    assert.deepEqual(
      parts.filter((p) => p.type === "tool-result").map((p) => p.result),
      [9],
    );
    const object = await Effect.runPromise(
      LanguageModel.generateObject({
        prompt,
        objectName: "answer",
        schema: Schema.Struct({ answer: Schema.Finite }),
      }).pipe(Effect.provide(layer)),
    );
    assert.deepEqual(object.value, { answer: 9 });
    assert.equal(requests.length, 3);
    for (const [path, auth, body] of requests) {
      assert.equal(path, "/v1/chat/completions");
      assert.equal(auth, "Bearer fixture");
      assert.equal(body.model, "effect-upstream");
    }
    assert.equal(requests[0][2].tools[0].function.name, "square");
    assert.equal(requests[1][2].stream_options.include_usage, true);
    assert.equal(requests[2][2].response_format.type, "json_schema");
  },
);
