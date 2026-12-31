const CORS_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
  "access-control-allow-headers": "Content-Type,X-Admin-Key"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS_HEADERS });
}
function clean(value) { return String(value ?? "").trim(); }
function authorized(request, env) {
  const supplied = request.headers.get("X-Admin-Key") || "";
  return Boolean(env.ADMIN_KEY) && supplied === env.ADMIN_KEY;
}
function parseRows(rows) {
  return (rows || []).map((item) => ({ ...item, options: JSON.parse(item.options || "[]") }));
}
function normalize(item, row) {
  const unit = Number(item.unit);
  const options = Array.isArray(item.options) ? item.options.map(clean) : [];
  const correctIndex = Number(item.correct_index);
  const questionHi = clean(item.question_hi);
  if (!Number.isInteger(unit) || unit < 1 || unit > 10 || !questionHi ||
      options.length !== 4 || options.some((x) => !x) ||
      !Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
    return { error: "invalid_question", row, detail: "Each row needs unit 1-10, question_hi, four non-empty options and correct_index 0-3" };
  }
  return {
    unit: String(unit), topic: clean(item.topic) || "सामान्य",
    questionHi, questionEn: clean(item.question_en), options: JSON.stringify(options),
    correctIndex, explanationHi: clean(item.explanation_hi), explanationEn: clean(item.explanation_en)
  };
}
const BANKS = {
  main: { table: "questions", publicPath: "/api/questions", adminPath: "/api/admin/questions" },
  more: { table: "more_questions", publicPath: "/api/more-questions", adminPath: "/api/admin/more-questions" }
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });

    try {
      if (path === "/health" && request.method === "GET") {
        return json({ ok: true, service: "mppsc-iq-question-api", banks: ["unit-wise", "more-unit-wise"], version: 2 });
      }

      let bankName = null, action = null, idText = "";
      for (const [name, bank] of Object.entries(BANKS)) {
        if (path === bank.publicPath && request.method === "GET") { bankName = name; action = "public-list"; break; }
        if (path === bank.adminPath) { bankName = name; action = "admin-list-or-create"; break; }
        if (path === bank.adminPath + "/bulk" && request.method === "POST") { bankName = name; action = "bulk"; break; }
        if (path.startsWith(bank.adminPath + "/")) {
          idText = path.slice((bank.adminPath + "/").length);
          if (/^[0-9]+$/.test(idText)) { bankName = name; action = "item"; break; }
        }
      }
      if (!bankName) return json({ ok: false, error: "not_found" }, 404);

      const bank = BANKS[bankName];
      if (action === "public-list") {
        const unit = Number(url.searchParams.get("unit") || 0);
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 200)));
        const after = Number(url.searchParams.get("after") || 0);
        let sql = `SELECT id, unit, topic, question_hi, question_en, options, correct_index, explanation_hi, explanation_en, updated_at FROM ${bank.table} WHERE is_active = 1`;
        const values = [];
        if (unit >= 1 && unit <= 10) { sql += " AND unit = ?"; values.push(String(unit)); }
        if (after > 0) { sql += " AND id > ?"; values.push(after); }
        sql += " ORDER BY id LIMIT ?"; values.push(limit);
        const result = await env.DB.prepare(sql).bind(...values).all();
        return json({ ok: true, questions: parseRows(result.results) });
      }

      if (!authorized(request, env)) return json({ ok: false, error: "unauthorized" }, 401);

      if (action === "admin-list-or-create" && request.method === "GET") {
        const unit = Number(url.searchParams.get("unit") || 0);
        let sql = `SELECT * FROM ${bank.table}`;
        const values = [];
        if (unit >= 1 && unit <= 10) { sql += " WHERE unit = ?"; values.push(String(unit)); }
        sql += " ORDER BY id DESC LIMIT 500";
        const result = await env.DB.prepare(sql).bind(...values).all();
        return json({ ok: true, questions: parseRows(result.results) });
      }

      if (action === "admin-list-or-create" && request.method === "POST") {
        const body = await request.json();
        const item = normalize(body, 1);
        if (item.error) return json(item, 400);
        const result = await env.DB.prepare(
          `INSERT INTO ${bank.table} (unit,topic,question_hi,question_en,options,correct_index,explanation_hi,explanation_en,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,1,datetime('now'),datetime('now'))`
        ).bind(item.unit,item.topic,item.questionHi,item.questionEn,item.options,item.correctIndex,item.explanationHi,item.explanationEn).run();
        return json({ ok: true, id: result.meta.last_row_id }, 201);
      }

      if (action === "bulk" && request.method === "POST") {
        const body = await request.json();
        const incoming = body && Array.isArray(body.questions) ? body.questions : null;
        if (!incoming || incoming.length < 1 || incoming.length > 500) {
          return json({ ok: false, error: "questions must contain 1 to 500 items" }, 400);
        }
        const normalized = incoming.map((item, index) => normalize(item || {}, index + 1));
        const invalid = normalized.find((item) => item.error);
        if (invalid) return json({ ok: false, ...invalid }, 400);
        const statements = normalized.map((item) => env.DB.prepare(
          `INSERT INTO ${bank.table} (unit,topic,question_hi,question_en,options,correct_index,explanation_hi,explanation_en,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,1,datetime('now'),datetime('now'))`
        ).bind(item.unit,item.topic,item.questionHi,item.questionEn,item.options,item.correctIndex,item.explanationHi,item.explanationEn));
        const results = await env.DB.batch(statements);
        const inserted = results.filter((result) => result && result.success !== false).length;
        return json({ ok: true, bank: bankName, inserted, requested: normalized.length }, 201);
      }

      if (action === "item") {
        const id = Number(idText);
        if (request.method === "PUT") {
          const body = await request.json();
          const item = normalize(body, 1);
          if (item.error) return json(item, 400);
          const result = await env.DB.prepare(
            `UPDATE ${bank.table} SET unit=?,topic=?,question_hi=?,question_en=?,options=?,correct_index=?,explanation_hi=?,explanation_en=?,updated_at=datetime('now') WHERE id=?`
          ).bind(item.unit,item.topic,item.questionHi,item.questionEn,item.options,item.correctIndex,item.explanationHi,item.explanationEn,id).run();
          return json({ ok: true, changes: result.meta.changes });
        }
        if (request.method === "DELETE") {
          const result = await env.DB.prepare(
            `UPDATE ${bank.table} SET is_active=0,updated_at=datetime('now') WHERE id=?`
          ).bind(id).run();
          return json({ ok: true, changes: result.meta.changes, deleted: "soft" });
        }
      }
      return json({ ok: false, error: "method_not_allowed" }, 405);
    } catch (error) {
      return json({ ok: false, error: "server_error" }, 500);
    }
  }
};
