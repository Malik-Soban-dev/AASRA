-- Add alt_text column to media_files for WordPress-style image accessibility metadata
ALTER TABLE media_files ADD COLUMN alt_text TEXT NOT NULL DEFAULT '';
