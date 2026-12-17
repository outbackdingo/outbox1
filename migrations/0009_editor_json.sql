-- Visual email editor: the editor document (JSON, {version: 1, styles, content}) behind a broadcast's or
-- template's html. The worker only stores and returns it; sending always uses html.
ALTER TABLE broadcasts ADD COLUMN editor_json TEXT;
ALTER TABLE templates ADD COLUMN editor_json TEXT;
ALTER TABLE template_versions ADD COLUMN editor_json TEXT;
