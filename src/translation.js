const crypto = require("node:crypto");

const GOOGLE_ENDPOINT = "https://translate.googleapis.com/translate_a/single";
const MYMEMORY_ENDPOINT = "https://api.mymemory.translated.net/get";
const MAX_TEXT_LENGTH = 1200;
const CACHE_TTL_DAYS = 3650;

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_LENGTH);
}

function decodeGoogle(payload) {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) return "";
  return payload[0].map(part => Array.isArray(part) ? String(part[0] || "") : "").join("").trim();
}

function createTranslationService(db) {
  const inFlight = new Map();
  let nextGoogleRequestAt = 0;
  let googleQueue = Promise.resolve();
  let myMemoryBlockedUntil = 0;

  async function cached(text) {
    try {
      const key = crypto.createHash("sha256").update("hi|en|" + text).digest("hex");
      const result = await db.query(
        "SELECT translated_text FROM translation_cache WHERE cache_key=$1 AND updated_at > NOW() - ($2 * INTERVAL '1 day')",
        [key, CACHE_TTL_DAYS]
      );
      return result.rows[0]?.translated_text || "";
    } catch (error) {
      console.warn("Translation cache read skipped:", error.message);
      return "";
    }
  }

  async function saveCache(text, translated, provider) {
    try {
      const key = crypto.createHash("sha256").update("hi|en|" + text).digest("hex");
      await db.query(
        "INSERT INTO translation_cache(cache_key,source_text,translated_text,provider,updated_at) VALUES($1,$2,$3,$4,NOW()) ON CONFLICT(cache_key) DO UPDATE SET translated_text=EXCLUDED.translated_text,provider=EXCLUDED.provider,updated_at=NOW()",
        [key, text, translated, provider]
      );
    } catch (error) {
      console.warn("Translation cache write skipped:", error.message);
    }
  }

  async function googleTranslate(text) {
    const run = async () => {
      const wait = Math.max(0, nextGoogleRequestAt - Date.now());
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      nextGoogleRequestAt = Date.now() + 250;
      const url = new URL(GOOGLE_ENDPOINT);
      url.search = new URLSearchParams({ client: "gtx", sl: "hi", tl: "en", dt: "t", q: text }).toString();
      const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 MPPSC-IQ/1.0" }, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("Google Translate HTTP " + response.status);
      const translated = decodeGoogle(await response.json());
      if (!translated || /[\\u0900-\\u097f]/.test(translated)) throw new Error("Google Translate returned incomplete English text");
      return translated;
    };
    const task = googleQueue.then(run, run);
    googleQueue = task.catch(() => {});
    return task;
  }
  async function myMemoryTranslate(text) {
    if (Date.now() < myMemoryBlockedUntil) throw new Error("MyMemory cooldown active");
    const url = new URL(MYMEMORY_ENDPOINT);
    url.search = new URLSearchParams({ q: text, langpair: "hi|en" }).toString();
    const response = await fetch(url, { headers: { "User-Agent": "MPPSC-IQ/1.0" }, signal: AbortSignal.timeout(10000) });
    if (response.status === 429) {
      myMemoryBlockedUntil = Date.now() + 60000;
      throw new Error("MyMemory rate limit (429)");
    }
    if (!response.ok) throw new Error("MyMemory HTTP " + response.status);
    const payload = await response.json();
    const translated = clean(payload?.responseData?.translatedText);
    if (!translated || /[\u0900-\u097f]/.test(translated)) throw new Error("MyMemory returned incomplete English text");
    return translated;
  }

  async function translateText(value) {
    const text = clean(value);
    if (!text) return "";
    const existing = await cached(text);
    if (existing) return existing;
    if (inFlight.has(text)) return inFlight.get(text);
    const task = (async () => {
      let translated = "";
      try {
        translated = await googleTranslate(text);
        await saveCache(text, translated, "google");
        return translated;
      } catch (googleError) {
        console.warn("Primary translation provider failed:", googleError.message);
      }
      try {
        translated = await myMemoryTranslate(text);
        await saveCache(text, translated, "mymemory");
        return translated;
      } catch (fallbackError) {
        console.warn("Fallback translation provider failed:", fallbackError.message);
        return "";
      }
    })();
    inFlight.set(text, task);
    try { return await task; }
    finally { if (inFlight.get(text) === task) inFlight.delete(text); }
  }

  async function translateQuestion(item) {
    const question = clean(item?.question ?? item?.question_hi ?? item?.q);
    const options = Array.isArray(item?.options) ? item.options.slice(0, 4).map(clean) : [];
    const explanation = clean(item?.explanation);
    if (!question || options.length !== 4 || options.some(value => !value)) return null;
    const translated = await Promise.all([
      translateText(question),
      ...options.map(translateText),
      explanation ? translateText(explanation) : Promise.resolve("")
    ]);
    if (!translated[0] || translated.slice(1, 5).some(value => !value) || (explanation && !translated[5])) return null;
    return { question: translated[0], options: translated.slice(1, 5), explanation: translated[5] || "" };
  }

  async function translateMany(items) {
    const input = Array.isArray(items) ? items : [];
    const output = new Array(input.length).fill(null);
    let cursor = 0;
    async function worker() {
      while (cursor < input.length) {
        const index = cursor++;
        try { output[index] = await translateQuestion(input[index]); }
        catch (error) { console.warn("Bulk translation failed at item", index, error.message); }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, input.length) }, worker));
    return output;
  }

  return { translateText, translateQuestion, translateMany };
}

module.exports = { createTranslationService };
