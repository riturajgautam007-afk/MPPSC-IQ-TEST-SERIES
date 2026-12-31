-- Existing Unit Wise bank. Keep existing table and data.
CREATE TABLE IF NOT EXISTS questions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 unit TEXT NOT NULL,
 topic TEXT NOT NULL DEFAULT 'सामान्य',
 question_hi TEXT NOT NULL,
 question_en TEXT NOT NULL DEFAULT '',
 options TEXT NOT NULL,
 correct_index INTEGER NOT NULL CHECK(correct_index BETWEEN 0 AND 3),
 explanation_hi TEXT NOT NULL DEFAULT '',
 explanation_en TEXT NOT NULL DEFAULT '',
 is_active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_questions_unit_active_id ON questions(unit,is_active,id);
CREATE INDEX IF NOT EXISTS idx_questions_topic ON questions(unit,topic);

-- Separate More Unit Wise bank. Never shares rows with questions.
CREATE TABLE IF NOT EXISTS more_questions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 unit TEXT NOT NULL,
 topic TEXT NOT NULL DEFAULT 'सामान्य',
 question_hi TEXT NOT NULL,
 question_en TEXT NOT NULL DEFAULT '',
 options TEXT NOT NULL,
 correct_index INTEGER NOT NULL CHECK(correct_index BETWEEN 0 AND 3),
 explanation_hi TEXT NOT NULL DEFAULT '',
 explanation_en TEXT NOT NULL DEFAULT '',
 is_active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_more_questions_unit_active_id ON more_questions(unit,is_active,id);
CREATE INDEX IF NOT EXISTS idx_more_questions_topic ON more_questions(unit,topic);
