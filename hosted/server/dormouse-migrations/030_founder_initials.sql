-- Up Migration
-- The founders row shows a picture or initials, never a name: at most 3 code
-- points, as `isFounderInitials` accepts. A longer row was consented to as a
-- name, so it is dropped rather than shortened; its founder can opt in again.
-- `useInitials`: the founder chose initials over their picture.
DELETE FROM dormouse_founders WHERE char_length(name) > 3;
ALTER TABLE dormouse_founders
  ADD CONSTRAINT dormouse_founders_initials CHECK (char_length(name) <= 3),
  ADD COLUMN "useInitials" boolean NOT NULL DEFAULT false;

-- Down Migration
ALTER TABLE dormouse_founders DROP COLUMN "useInitials", DROP CONSTRAINT dormouse_founders_initials;
