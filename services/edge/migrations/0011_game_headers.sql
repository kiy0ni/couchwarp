-- The store's own address of a game's wide picture: newer games keep theirs under a
-- hashed folder, which the app id alone cannot build. The cache is emptied, so every
-- game is asked again and gets it.
ALTER TABLE game_lookups ADD COLUMN header TEXT;
DELETE FROM game_lookups;
