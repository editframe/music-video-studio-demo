import assert from "node:assert/strict";
import test from "node:test";
import { createPreviewSeeks } from "../src/preview-seeks.mjs";

test("scrubbing keeps a decode alive, drops intermediate targets, and settles at release", async () => {
  const lifecycle = new AbortController();
  const started = Promise.withResolvers();
  const painting = Promise.withResolvers();
  const calls = [];
  const reported = [];
  const seeks = createPreviewSeeks({
    async present(time, settle) {
      calls.push(time);
      if (settle) return;
      started.resolve();
      await painting.promise;
      assert.equal(lifecycle.signal.aborted, false);
    },
    ready: Promise.resolve(),
    signal: lifecycle.signal,
    onPresent: () => reported.push(calls.at(-1)),
  });

  const first = seeks.request(0.1, false);
  await started.promise;
  const intermediate = seeks.request(1, false);
  const release = seeks.request(2, true);
  assert.deepEqual(calls, [0.1]);
  painting.resolve();
  await Promise.all([first, intermediate, release]);
  assert.deepEqual(calls, [0.1, 2]);
  assert.deepEqual(reported, [2]);
});
