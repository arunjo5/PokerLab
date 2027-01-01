import { Prisma } from '@prisma/client'

// Share the same import boundary and fallback key between the session index
// and individual pages. Old uploads have a hand ID but no session metadata.
export const imported = Prisma.sql`"isReplay" = true AND jsonb_typeof(replay) = 'object'
  AND ("handId" IS NOT NULL OR jsonb_typeof(replay->'session') = 'object')`
// Check the length separately. Postgres is many times slower with {1,100}.
export const sessionKey = Prisma.sql`CASE WHEN replay #>> '{session,id}' ~ '^[a-zA-Z0-9_-]+$'
    AND length(replay #>> '{session,id}') <= 100
  THEN replay #>> '{session,id}' ELSE 'day:' || to_char("createdAt", 'YYYY-MM-DD') END`
