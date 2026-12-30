CREATE TABLE IF NOT EXISTS questions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 unit INTEGER NOT NULL CHECK(unit BETWEEN 1 AND 10),
 topic TEXT NOT NULL DEFAULT 'सामान्य',
 question_hi TEXT NOT NULL,
 question_en TEXT NOT NULL DEFAULT '',
 options_json TEXT NOT NULL,
 correct_index INTEGER NOT NULL CHECK(correct_index BETWEEN 0 AND 3),
 explanation_hi TEXT NOT NULL DEFAULT '',
 explanation_en TEXT NOT NULL DEFAULT '',
 active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_questions_unit_active_id ON questions(unit,active,id);
CREATE INDEX IF NOT EXISTS idx_questions_topic ON questions(unit,topic);