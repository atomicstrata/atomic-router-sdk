import assert from "node:assert/strict";
import test from "node:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import {
  createAtomicRouter,
  createAtomicRouterEffect,
} from "@atomicstrata/ai-sdk";
import {
  routerSettings,
  listModels,
  listModelsEffect,
  RouterError,
} from "@atomicstrata/router";
import { generateText, streamText, embedMany } from "ai";

const settings = {
  baseURL: "https://example.org/v1",
  apiKey: "ar_test",
  app: "assistant",
};

test("Effect inventory is lazy, reusable and exposes HTTP failures by tag", async () => {
  let calls = 0;
  const inventory = listModelsEffect({
    ...settings,
    fetch: async () => {
      calls++;
      return calls === 1
        ? new Response("private", {
            status: 429,
            headers: { "retry-after": "5" },
          })
        : Response.json({ data: [{ id: "new/model", extra: true }] });
    },
  });
  assert.equal(calls, 0);
  assert.equal(
    await Effect.runPromise(
      inventory.pipe(
        Effect.catchTag("RouterError", (e) => Effect.succeed(e.retryAfter)),
      ),
    ),
    "5",
  );
  assert.equal(calls, 1);
  assert.deepEqual(await Effect.runPromise(inventory), [
    { id: "new/model", extra: true },
  ]);
  assert.equal(calls, 2);
  const bad = createAtomicRouterEffect({ ...settings, apiKey: "bad" });
  assert.ok(Effect.runSync(Effect.flip(bad)) instanceof TypeError);
});

test(
  "interrupting inventory aborts fetch even with a caller signal",
  { timeout: 2000 },
  async () => {
    const started = Promise.withResolvers();
    const caller = new AbortController();
    const fiber = Effect.runFork(
      listModelsEffect({
        ...settings,
        signal: caller.signal,
        fetch: async (_, { signal }) => {
          started.resolve(signal);
          return new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            }),
          );
        },
      }),
    );
    const signal = await started.promise;
    await Effect.runPromise(Fiber.interrupt(fiber));
    assert.equal(signal.aborted, true);
    assert.equal(caller.signal.aborted, false);
  },
);

test("a caller signal keeps the inventory deadline active", async (t) => {
  const deadline = new AbortController();
  const caller = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms) => {
    assert.equal(ms, 10000);
    return deadline.signal;
  });
  await assert.rejects(
    listModels({
      ...settings,
      signal: caller.signal,
      fetch: async (_, { signal }) => {
        deadline.abort(new DOMException("deadline", "TimeoutError"));
        signal.throwIfAborted();
        throw new Error("deadline ignored");
      },
    }),
    { name: "TimeoutError" },
  );
  assert.equal(caller.signal.aborted, false);
});

test("pre-cancelled inventory never dispatches and invalid JSON stays private", async () => {
  let sent = false;
  await assert.rejects(
    listModels({
      ...settings,
      signal: AbortSignal.abort(),
      fetch: async () => {
        sent = true;
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(sent, false);
  await assert.rejects(
    listModels({ ...settings, fetch: async () => new Response("private") }),
    (e) => e instanceof TypeError && !e.message.includes("private"),
  );
});

test("invalid settings fail without echoing secrets", () => {
  for (const invalid of [
    { baseURL: "https://user:secret@example.org/v1" },
    { baseURL: "https://example.org/v1?token=secret" },
    { baseURL: "http://example.org/v1" },
    { baseURL: "https://example.org" },
    { apiKey: "secret" },
    { app: " " },
    { stage: "a\r\nsecret" },
    { fetch: true },
  ]) {
    assert.throws(
      () => createAtomicRouter({ ...settings, ...invalid }),
      (e) => e instanceof TypeError && !e.message.includes("secret"),
    );
  }
});

test("refuse redirects and cross-origin destinations", async () => {
  let calls = 0;
  const client = routerSettings({
    ...settings,
    fetch: async (_, init) => {
      calls++;
      assert.equal(init.redirect, "manual");
      return Response.redirect("https://elsewhere.example", 307);
    },
  });
  await assert.rejects(
    client.fetch("https://elsewhere.example/v1"),
    /Unexpected Router URL/,
  );
  await assert.rejects(client.fetch(`${settings.baseURL}/models`), /redirect/);
  assert.equal(calls, 1);
});

test(
  "inventory and redirect errors do not wait for an unread clone",
  { timeout: 2000 },
  async () => {
    for (const status of [429, 307]) {
      const response = new Response(new ReadableStream(), { status });
      try {
        await assert.rejects(
          listModels({ ...settings, fetch: async () => response.clone() }),
          status === 429 ? RouterError : /Unexpected redirect/,
        );
      } finally {
        await response.body.cancel();
      }
    }
  },
);

test("a reset error body still yields the HTTP status and retry advice", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.error(new Error("reset"));
    },
  });
  await assert.rejects(
    listModels({
      ...settings,
      fetch: async () =>
        new Response(body, { status: 429, headers: { "retry-after": "9" } }),
    }),
    (e) => e instanceof RouterError && e.status === 429 && e.retryAfter === "9",
  );
});

test("inventory preserves retry advice without leaking response bodies", async () => {
  await assert.rejects(
    listModels({
      ...settings,
      fetch: async () =>
        new Response("secret", {
          status: 429,
          headers: { "retry-after": "5" },
        }),
    }),
    (e) =>
      e instanceof RouterError &&
      e.status === 429 &&
      e.retryAfter === "5" &&
      !e.message.includes("secret"),
  );
});

test("AI SDK sends app, stage, request ID and arbitrary model ID", async () => {
  const router = createAtomicRouter({
    ...settings,
    stage: "answer",
    fetch: async (input, init) => {
      const req = new Request(input, init);
      assert.equal(req.url, "https://example.org/v1/chat/completions");
      assert.equal(req.headers.get("authorization"), "Bearer ar_test");
      assert.equal(req.headers.get("x-ar-app"), "assistant");
      assert.equal(req.headers.get("x-ar-stage"), "answer");
      assert.equal(req.headers.get("x-request-id"), "test-1");
      assert.equal((await req.json()).model, "vendor/future");
      return Response.json({
        id: "test",
        model: "vendor/future",
        object: "chat.completion",
        created: 1,
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { role: "assistant", content: "ok" },
          },
        ],
      });
    },
  });
  const result = await generateText({
    model: router("vendor/future"),
    headers: { "x-request-id": "test-1" },
    prompt: "Hi",
    maxRetries: 0,
  });
  assert.equal(result.text, "ok");
});

test(
  "Rust fixture: inventory, chat, streaming and embeddings",
  { skip: process.env.AR_SDK_FIXTURE !== "1" },
  async () => {
    const options = { app: "sdk-ts" };
    const router = await Effect.runPromise(createAtomicRouterEffect(options));
    const model = "gpt-4o-mini-fixture";
    assert.ok((await listModels(options)).some((row) => row.id === model));
    const opts = { model: router(model), prompt: "Hi", maxRetries: 0 };
    assert.equal((await generateText(opts)).text, "fixture response");
    const response = streamText(opts);
    assert.equal(await response.text, "fixture response");
    assert.equal((await response.usage).totalTokens, 60);
    const batch = await embedMany({
      model: router.embeddingModel("text-embedding-3-small-fixture"),
      values: ["one", "two"],
    });
    assert.equal(batch.embeddings.length, 2);
  },
);
