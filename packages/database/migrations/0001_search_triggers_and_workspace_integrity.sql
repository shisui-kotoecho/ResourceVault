CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION rv_resources_search_vector_update() RETURNS trigger AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('simple', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.description, '') || ' ' || coalesce(NEW.content, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.domain, '') || ' ' || coalesce(NEW.url, '')), 'C');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER trg_resources_search_vector
BEFORE INSERT OR UPDATE OF title, description, content, domain, url
ON resources
FOR EACH ROW
EXECUTE FUNCTION rv_resources_search_vector_update();
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_resources_search_vector_gin
  ON resources USING gin (search_vector);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_resources_title_trgm_gin
  ON resources USING gin (title gin_trgm_ops);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION rv_check_resource_collection_workspace() RETURNS trigger AS $$
DECLARE
  res_ws text;
  col_ws text;
BEGIN
  SELECT workspace_id INTO res_ws FROM resources WHERE id = NEW.resource_id;
  SELECT workspace_id INTO col_ws FROM collections WHERE id = NEW.collection_id;
  IF res_ws IS NULL OR col_ws IS NULL OR res_ws <> col_ws THEN
    RAISE EXCEPTION 'Cross-workspace resource-collection link denied (resource ws=%, collection ws=%)', res_ws, col_ws
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER trg_resource_collections_same_workspace
BEFORE INSERT OR UPDATE ON resource_collections
FOR EACH ROW
EXECUTE FUNCTION rv_check_resource_collection_workspace();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION rv_check_resource_tag_workspace() RETURNS trigger AS $$
DECLARE
  res_ws text;
  tag_ws text;
BEGIN
  SELECT workspace_id INTO res_ws FROM resources WHERE id = NEW.resource_id;
  SELECT workspace_id INTO tag_ws FROM tags WHERE id = NEW.tag_id;
  IF res_ws IS NULL OR tag_ws IS NULL OR res_ws <> tag_ws THEN
    RAISE EXCEPTION 'Cross-workspace resource-tag link denied (resource ws=%, tag ws=%)', res_ws, tag_ws
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER trg_resource_tags_same_workspace
BEFORE INSERT OR UPDATE ON resource_tags
FOR EACH ROW
EXECUTE FUNCTION rv_check_resource_tag_workspace();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION rv_check_attachment_workspace() RETURNS trigger AS $$
DECLARE
  res_ws text;
BEGIN
  SELECT workspace_id INTO res_ws FROM resources WHERE id = NEW.resource_id;
  IF res_ws IS NULL OR res_ws <> NEW.workspace_id THEN
    RAISE EXCEPTION 'Attachment workspace mismatch (attachment ws=%, resource ws=%)', NEW.workspace_id, res_ws
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER trg_attachments_same_workspace
BEFORE INSERT OR UPDATE ON attachments
FOR EACH ROW
EXECUTE FUNCTION rv_check_attachment_workspace();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION rv_check_resource_type_workspace() RETURNS trigger AS $$
DECLARE
  rt_ws text;
  rt_sys boolean;
BEGIN
  SELECT workspace_id, is_system INTO rt_ws, rt_sys FROM resource_types WHERE id = NEW.resource_type_id;
  IF rt_sys = false AND (rt_ws IS NULL OR rt_ws <> NEW.workspace_id) THEN
    RAISE EXCEPTION 'Custom resource type belongs to another workspace (type ws=%, resource ws=%)', rt_ws, NEW.workspace_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER trg_resources_type_workspace
BEFORE INSERT OR UPDATE OF workspace_id, resource_type_id ON resources
FOR EACH ROW
EXECUTE FUNCTION rv_check_resource_type_workspace();
