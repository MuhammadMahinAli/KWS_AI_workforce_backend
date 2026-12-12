-- psql only, in a disposable local cluster. Nothing here is production DDL.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'kws_rls_rehearsal' OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Use the kws_rls_rehearsal database via a local Unix socket';
  END IF;
END;
$$;

CREATE ROLE kws_fixture_a NOLOGIN NOBYPASSRLS;
CREATE ROLE kws_fixture_b NOLOGIN NOBYPASSRLS;
CREATE SCHEMA kws_fixture;
CREATE TABLE kws_fixture.memberships (
  principal name NOT NULL,
  tenant_id uuid NOT NULL,
  PRIMARY KEY (principal, tenant_id)
);
CREATE TABLE kws_fixture.inbox (
  tenant_id uuid NOT NULL,
  legacy_id text NOT NULL,
  status text NOT NULL,
  PRIMARY KEY (tenant_id, legacy_id)
);
INSERT INTO kws_fixture.memberships VALUES
  ('kws_fixture_a', '00000000-0000-4000-8000-000000000001'),
  ('kws_fixture_b', '00000000-0000-4000-8000-000000000002');
INSERT INTO kws_fixture.inbox
  SELECT tenant_id, '0123456789abcdef01234567', 'unread' FROM kws_fixture.memberships;

GRANT USAGE ON SCHEMA kws_fixture TO kws_fixture_a, kws_fixture_b;
GRANT SELECT ON kws_fixture.memberships TO kws_fixture_a, kws_fixture_b;
GRANT SELECT, INSERT, UPDATE, DELETE ON kws_fixture.inbox TO kws_fixture_a, kws_fixture_b;
ALTER TABLE kws_fixture.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE kws_fixture.inbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY self ON kws_fixture.memberships FOR SELECT USING (principal = current_user);
CREATE POLICY member_scope ON kws_fixture.inbox
  USING (tenant_id IN (SELECT tenant_id FROM kws_fixture.memberships WHERE principal = current_user))
  WITH CHECK (tenant_id IN (SELECT tenant_id FROM kws_fixture.memberships WHERE principal = current_user));

SET LOCAL ROLE kws_fixture_a;
DO $$
DECLARE
  other_tenant uuid := '00000000-0000-4000-8000-000000000002';
BEGIN
  IF (SELECT count(*) FROM kws_fixture.memberships) <> 1
     OR (SELECT count(*) FROM kws_fixture.inbox) <> 1
     OR EXISTS (SELECT FROM kws_fixture.inbox WHERE tenant_id = other_tenant) THEN
    RAISE EXCEPTION 'Tenant A read isolation failed';
  END IF;
  UPDATE kws_fixture.inbox SET status = 'contacted' WHERE tenant_id = other_tenant;
  IF FOUND THEN RAISE EXCEPTION 'Tenant A updated B'; END IF;
  DELETE FROM kws_fixture.inbox WHERE tenant_id = other_tenant;
  IF FOUND THEN RAISE EXCEPTION 'Tenant A deleted B'; END IF;
  BEGIN
    INSERT INTO kws_fixture.inbox VALUES (other_tenant, 'aaaaaaaaaaaaaaaaaaaaaaaa', 'unread');
    RAISE EXCEPTION 'Tenant A inserted for B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE kws_fixture.inbox SET tenant_id = other_tenant, legacy_id = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    RAISE EXCEPTION 'Tenant A reassigned its row to B';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE kws_fixture.inbox SET status = 'contacted';
  IF NOT FOUND THEN RAISE EXCEPTION 'Tenant A could not update its own row'; END IF;
END;
$$;

RESET ROLE;
SET LOCAL ROLE kws_fixture_b;
DO $$
BEGIN
  IF (SELECT count(*) FROM kws_fixture.inbox) <> 1 OR NOT EXISTS (
    SELECT FROM kws_fixture.inbox
    WHERE tenant_id = '00000000-0000-4000-8000-000000000002' AND status = 'unread'
  ) THEN
    RAISE EXCEPTION 'Tenant B read isolation or integrity failed';
  END IF;
END;
$$;
RESET ROLE;
ROLLBACK;
