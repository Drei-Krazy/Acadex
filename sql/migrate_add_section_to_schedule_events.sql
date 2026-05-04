-- Add section/block support for schedule conflict checking.
USE acadex_db;

ALTER TABLE schedule_events
  ADD COLUMN section VARCHAR(120) NOT NULL DEFAULT '' AFTER room;
