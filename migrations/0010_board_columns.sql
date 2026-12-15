-- The board grows from three states to the delivery pipeline the owner watches:
-- backlog · a fazer · em desenvolvimento · em testes · deploy · finalizados,
-- plus blocked and split. SQLite cannot alter a CHECK, so the table is rebuilt
-- without the status CHECK (the Worker validates status against TASK_STATUSES);
-- every column, row and the status index are preserved.
CREATE TABLE tasks_new (
  id             TEXT PRIMARY KEY,
  request_id     TEXT REFERENCES requests(id) ON DELETE SET NULL,
  project        TEXT NOT NULL,
  title          TEXT NOT NULL,
  brief          TEXT NOT NULL DEFAULT '',
  complexity     INTEGER CHECK (complexity BETWEEN 1 AND 5),
  areas          TEXT NOT NULL DEFAULT '[]',
  criteria       TEXT NOT NULL DEFAULT '[]',
  parent         TEXT,
  source         TEXT,
  priority       INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  status         TEXT NOT NULL DEFAULT 'backlog',
  branch         TEXT,
  pr             TEXT,
  cost_usd       REAL NOT NULL DEFAULT 0,
  blocked_reason TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  design           TEXT NOT NULL DEFAULT '[]',
  design_viewports TEXT NOT NULL DEFAULT '[]'
);

INSERT INTO tasks_new (id, request_id, project, title, brief, complexity, areas, criteria, parent, source, priority,
                       status, branch, pr, cost_usd, blocked_reason, created_at, updated_at, design, design_viewports)
  SELECT id, request_id, project, title, brief, complexity, areas, criteria, parent, source, priority,
         -- the one legacy running state folds into the development column
         CASE status WHEN 'in_progress' THEN 'developing' ELSE status END,
         branch, pr, cost_usd, blocked_reason, created_at, updated_at, design, design_viewports
    FROM tasks;

DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;
CREATE INDEX tasks_status ON tasks (status, priority);
