-- Private application storage for WhatsApp and flow attachments.
-- Chunks keep individual requests within serverless request size limits.
CREATE TABLE app_private.media_objects (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  bucket text NOT NULL CHECK (bucket IN ('avatars', 'chat-media', 'flow-media')),
  path text NOT NULL,
  content_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 16777216),
  part_count integer NOT NULL CHECK (part_count BETWEEN 1 AND 8),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, bucket, path)
);
CREATE TABLE app_private.media_parts (
  object_id uuid NOT NULL REFERENCES app_private.media_objects(id) ON DELETE CASCADE,
  part integer NOT NULL CHECK (part BETWEEN 0 AND 7),
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 2097152),
  PRIMARY KEY (object_id, part)
);
REVOKE ALL ON app_private.media_objects, app_private.media_parts FROM PUBLIC, anon, authenticated, app_runtime;
