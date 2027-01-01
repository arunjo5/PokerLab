-- Run once. The first importer saved hands as starred replays named
-- "PokerNow #12", without a hand ID or a session. Give them a session, so
-- that every page lists them and the Library can delete them as one group.
UPDATE "Search" SET replay = replay || jsonb_build_object('session', jsonb_build_object(
  'id', 'early-' || to_char("createdAt", 'YYYY-MM-DD'),
  'label', 'Early import (delete it after importing the log again)'))
WHERE "isReplay" AND "handId" IS NULL AND name LIKE 'PokerNow #%'
  AND jsonb_typeof(replay) = 'object' AND NOT replay ? 'session';
