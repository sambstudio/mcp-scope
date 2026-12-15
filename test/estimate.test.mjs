import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTokens } from "../dist/upstream.js";

test("token estimate counts what the model sees, not output schemas or annotations", () => {
  const base = { name: "search", description: "Search the docs.", inputSchema: { type: "object", properties: { q: { type: "string" } } } };
  const big = { ...base, outputSchema: { type: "object", properties: { pad: { type: "string", description: "x".repeat(4000) } } }, annotations: { readOnlyHint: true } };
  assert.equal(estimateTokens([big]), estimateTokens([base]));
  assert.ok(estimateTokens([base]) > 0);
});
