const test = require("node:test");
const assert = require("node:assert/strict");
const { createTranslationService } = require("../src/translation");

test("translates all question fields and stores translations in the persistent cache", async () => {
  const cache = new Map();
  const calls = [];
  const db = {
    async query(sql, values) {
      if (sql.startsWith("SELECT translated_text")) return { rows: cache.has(values[0]) ? [{ translated_text: cache.get(values[0]) }] : [] };
      if (sql.startsWith("INSERT INTO translation_cache")) { cache.set(values[0], values[2]); return { rows: [] }; }
      throw new Error("Unexpected SQL in test");
    }
  };
  const originalFetch = global.fetch;
  global.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url.searchParams.get("q"));
    const q = url.searchParams.get("q");
    return new Response(JSON.stringify([[[ "English " + q, q ]]]), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const service = createTranslationService(db);
    const source = { question: "प्रश्न", options: ["विकल्प 1", "विकल्प 2", "विकल्प 3", "विकल्प 4"], explanation: "व्याख्या" };
    const result = await service.translateQuestion(source);
    assert.deepEqual(result, { question: "English प्रश्न", options: ["English विकल्प 1", "English विकल्प 2", "English विकल्प 3", "English विकल्प 4"], explanation: "English व्याख्या" });
    assert.equal(cache.size, 6);
    const callsAfterFirstTranslation = calls.length;
    const repeated = await service.translateQuestion(source);
    assert.deepEqual(repeated, result);
    assert.equal(calls.length, callsAfterFirstTranslation, "cached translations should not call the provider again");
  } finally { global.fetch = originalFetch; }
});
