-- Add application identity while keeping existing Supabase sessions and
-- Data API access working until the remaining CRM routes are converted.
CREATE SCHEMA app_private;
REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon, authenticated;

-- CRM foreign keys need a common identity for both sign-in systems during
-- the transition. Neither system can choose an ID already in this table.
CREATE TABLE app_private.identities (
  id uuid PRIMARY KEY
);

CREATE FUNCTION app_private.track_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO app_private.identities (id) VALUES (NEW.id);
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Identity IDs cannot be changed';
    END IF;
    RETURN NEW;
  ELSE
    DELETE FROM app_private.identities WHERE id = OLD.id;
    RETURN OLD;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION app_private.track_identity() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER a_track_auth_identity_insert AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION app_private.track_identity();
CREATE TRIGGER track_auth_identity_update BEFORE UPDATE OF id ON auth.users
  FOR EACH ROW EXECUTE FUNCTION app_private.track_identity();
CREATE TRIGGER track_auth_identity_delete AFTER DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION app_private.track_identity();
INSERT INTO app_private.identities (id) SELECT id FROM auth.users;

CREATE TABLE app_private.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() REFERENCES app_private.identities(id)
    DEFERRABLE INITIALLY DEFERRED,
  email text NOT NULL,
  full_name text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  email_verified_at timestamptz,
  session_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_length CHECK (length(email) BETWEEN 3 AND 320)
);
CREATE TRIGGER a_track_app_identity_insert AFTER INSERT ON app_private.users
  FOR EACH ROW EXECUTE FUNCTION app_private.track_identity();
CREATE TRIGGER track_app_identity_update BEFORE UPDATE OF id ON app_private.users
  FOR EACH ROW EXECUTE FUNCTION app_private.track_identity();
CREATE TRIGGER track_app_identity_delete AFTER DELETE ON app_private.users
  FOR EACH ROW EXECUTE FUNCTION app_private.track_identity();
CREATE UNIQUE INDEX users_email_lower_unique ON app_private.users (lower(email));

CREATE TABLE app_private.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_private.users(id) ON DELETE CASCADE,
  refresh_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON app_private.sessions (user_id);

CREATE TABLE app_private.email_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_private.users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('confirm', 'reset', 'change_email')),
  token_hash bytea NOT NULL UNIQUE,
  target_email text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_tokens_target_email_check
    CHECK ((purpose = 'change_email') = (target_email IS NOT NULL))
);
CREATE INDEX email_tokens_user_purpose_idx ON app_private.email_tokens (user_id, purpose);

CREATE TABLE app_private.login_attempts (
  subject_hash bytea PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz
);

REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM PUBLIC, anon, authenticated;

-- The application validates its own session before switching to this
-- non-login role. Existing account RLS policies still apply through
-- membership in authenticated. Legacy grants are retained for now.
CREATE ROLE app_runtime NOLOGIN INHERIT;
GRANT authenticated TO app_runtime;
GRANT app_runtime TO postgres;
GRANT USAGE ON SCHEMA public, auth TO app_runtime;

GRANT SELECT ON public.contacts, public.tags, public.contact_tags,
  public.custom_fields, public.contact_custom_values, public.contact_notes,
  public.deals, public.pipeline_stages,
  public.messages, public.conversations, public.deals,
  public.pipeline_stages, public.broadcasts, public.automation_logs,
  public.automations TO app_runtime;
GRANT INSERT, DELETE ON public.contact_tags TO app_runtime;
GRANT INSERT, UPDATE, DELETE ON public.tags TO app_runtime;
GRANT INSERT, UPDATE, DELETE ON public.contacts TO app_runtime;
GRANT INSERT, UPDATE, DELETE ON public.custom_fields TO app_runtime;
GRANT INSERT, UPDATE, DELETE ON public.contact_custom_values TO app_runtime;
GRANT INSERT, UPDATE, DELETE ON public.contact_notes TO app_runtime;
GRANT EXECUTE ON FUNCTION public.dashboard_overview(integer, text) TO app_runtime;

-- Removing the legacy Data API grants must wait for the remaining CRM
-- routes to move to application-owned access.

-- Preserve each foreign key's delete behavior while allowing either
-- identity source to own CRM rows.
DO $$
DECLARE
  item record;
  definition text;
BEGIN
  FOR item IN
    SELECT c.oid, c.conrelid, c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE c.contype = 'f'
      AND c.confrelid = 'auth.users'::regclass
      AND n.nspname = 'public'
  LOOP
    definition := replace(pg_get_constraintdef(item.oid), 'REFERENCES auth.users', 'REFERENCES app_private.identities');
    IF definition NOT LIKE '%REFERENCES app_private.identities%' THEN
      RAISE EXCEPTION 'Cannot rewrite FK % on %', item.conname, item.conrelid::regclass;
    END IF;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.conrelid::regclass, item.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', item.conrelid::regclass, item.conname, definition);
  END LOOP;
END;
$$;

-- Keep the existing auth.users bootstrap trigger for legacy signups.

CREATE FUNCTION app_private.bootstrap_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $$
DECLARE
  account_id uuid;
BEGIN
  INSERT INTO public.accounts (name, owner_user_id)
  VALUES (COALESCE(NULLIF(NEW.full_name, ''), NEW.email), NEW.id)
  RETURNING id INTO account_id;
  INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
  VALUES (NEW.id, NEW.full_name, NEW.email, account_id, 'owner');
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app_private.bootstrap_user() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER on_app_user_created
  AFTER INSERT ON app_private.users
  FOR EACH ROW EXECUTE FUNCTION app_private.bootstrap_user();
