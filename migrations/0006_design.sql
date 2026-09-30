-- The design the front-end implements pixel perfect: what the owner attached
-- to a request, and the part of it each task carries. JSON arrays of
-- references — a link (Figma), a local path on the team's PC, or a file the
-- owner uploaded (`hub:uploads/<id>/<name>`, or `hub:uploads/<id>/` for a
-- folder) — plus the widths an HTML design is rendered at (`1440x900`).

ALTER TABLE requests ADD COLUMN design TEXT NOT NULL DEFAULT '[]';
ALTER TABLE requests ADD COLUMN design_viewports TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN design TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN design_viewports TEXT NOT NULL DEFAULT '[]';
