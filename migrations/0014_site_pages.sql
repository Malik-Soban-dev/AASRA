-- Unified Dynamic Pages CMS (built-in page overrides + custom pages at any URL slug)
CREATE TABLE IF NOT EXISTS site_pages (
  slug TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  page_type TEXT NOT NULL DEFAULT 'custom',
  status TEXT NOT NULL DEFAULT 'published',
  kicker TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  hero_img TEXT NOT NULL DEFAULT '',
  content_html TEXT NOT NULL DEFAULT '',
  blocks_json TEXT NOT NULL DEFAULT '[]',
  seo_title TEXT NOT NULL DEFAULT '',
  seo_description TEXT NOT NULL DEFAULT '',
  seo_keywords TEXT NOT NULL DEFAULT '',
  og_image TEXT NOT NULL DEFAULT '',
  noindex INTEGER NOT NULL DEFAULT 0,
  show_in_sitemap INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_site_pages_path ON site_pages(path);
CREATE INDEX IF NOT EXISTS idx_site_pages_status ON site_pages(status);
