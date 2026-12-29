-- Dine Reserve System: self-checking btree_gist demonstration.
-- Run ONLY on an isolated test database with extension-install privileges:
-- psql "$TEST_MIGRATOR_URL" -v ON_ERROR_STOP=1 -f docs/examples/btree-gist-demo.sql
-- Uses fictional IDs, no existing project tables and no PII.
-- All changes, including extension creation if not already installed, roll back.
-- This is a sequential demonstration, not the production migration or a
-- substitute for independent-session concurrency tests.

BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TEMP TABLE dine_demo_assignment (
    reservation_id uuid NOT NULL,
    table_id uuid NOT NULL,
    occupied_during tstzrange NOT NULL,
    released_at timestamptz,
    CONSTRAINT demo_valid_range CHECK (
        NOT isempty(occupied_during)
        AND NOT lower_inf(occupied_during)
        AND NOT upper_inf(occupied_during)
        AND isfinite(lower(occupied_during))
        AND isfinite(upper(occupied_during))
        AND lower_inc(occupied_during)
        AND NOT upper_inc(occupied_during)
    ),
    CONSTRAINT demo_no_overlap EXCLUDE USING gist (
        table_id WITH =,
        occupied_during WITH &&
    ) WHERE (released_at IS NULL)
);
CREATE UNIQUE INDEX demo_active_pair
    ON dine_demo_assignment (reservation_id, table_id)
    WHERE released_at IS NULL;

DO $demo$
DECLARE
    t01 uuid := '00000000-0000-0000-0000-000000000001';
    t02 uuid := '00000000-0000-0000-0000-000000000002';
    t03 uuid := '00000000-0000-0000-0000-000000000003';
    a uuid := '00000000-0000-0000-0000-000000000011';
    b uuid := '00000000-0000-0000-0000-000000000012';
    c uuid := '00000000-0000-0000-0000-000000000013';
    d uuid := '00000000-0000-0000-0000-000000000014';
    e uuid := '00000000-0000-0000-0000-000000000015';
    r_a tstzrange := tstzrange('2027-01-05 18:00+08', '2027-01-05 19:30+08', '[)');
    r_b tstzrange := tstzrange('2027-01-05 18:30+08', '2027-01-05 20:00+08', '[)');
    r_d tstzrange := tstzrange('2027-01-05 19:30+08', '2027-01-05 21:00+08', '[)');
    r_e tstzrange := tstzrange('2027-01-05 18:45+08', '2027-01-05 20:15+08', '[)');
BEGIN
    INSERT INTO dine_demo_assignment VALUES (a, t01, r_a, NULL);
    RAISE NOTICE 'PASS: initial reservation accepted';

    BEGIN
        INSERT INTO dine_demo_assignment VALUES (b, t01, r_b, NULL);
        RAISE EXCEPTION 'FAIL: overlapping booking was accepted';
    EXCEPTION WHEN exclusion_violation THEN
        RAISE NOTICE 'PASS: partial overlap rejected with SQLSTATE 23P01';
    END;

    BEGIN
        INSERT INTO dine_demo_assignment VALUES (b, t01, r_a, NULL);
        RAISE EXCEPTION 'FAIL: identical range accepted';
    EXCEPTION WHEN exclusion_violation THEN
        RAISE NOTICE 'PASS: identical range rejected';
    END;

    INSERT INTO dine_demo_assignment VALUES (c, t02, r_b, NULL);
    RAISE NOTICE 'PASS: overlapping interval on a different table accepted';

    INSERT INTO dine_demo_assignment VALUES (d, t01, r_d, NULL);
    RAISE NOTICE 'PASS: adjacent half-open range accepted';

    BEGIN
        -- A PL/pgSQL exception block is a subtransaction. The first write
        -- must disappear when the second write conflicts.
        INSERT INTO dine_demo_assignment VALUES (e, t03, r_e, NULL);
        INSERT INTO dine_demo_assignment VALUES (e, t01, r_e, NULL);
        RAISE EXCEPTION 'FAIL: conflicting multi-table booking accepted';
    EXCEPTION WHEN exclusion_violation THEN
        IF EXISTS (SELECT 1 FROM dine_demo_assignment WHERE reservation_id = e) THEN
            RAISE EXCEPTION 'FAIL: partial multi-table claim remained';
        END IF;
        RAISE NOTICE 'PASS: multi-table claim rolled back completely';
    END;

    BEGIN
        INSERT INTO dine_demo_assignment VALUES (e, t03, 'empty'::tstzrange, NULL);
        RAISE EXCEPTION 'FAIL: empty range accepted';
    EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'PASS: empty range rejected';
    END;

    -- Simulates the assignment portion of cancellation/expiry/completion;
    -- production updates status and every assignment in the same transaction.
    UPDATE dine_demo_assignment SET released_at = clock_timestamp()
    WHERE reservation_id = a AND released_at IS NULL;
    INSERT INTO dine_demo_assignment VALUES (b, t01, r_a, NULL);

    IF NOT EXISTS (
        SELECT 1 FROM dine_demo_assignment
        WHERE reservation_id = a AND released_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'FAIL: released history missing';
    END IF;
    RAISE NOTICE 'PASS: released historical range can be reclaimed';

    RAISE NOTICE 'All sequential demonstration checks passed.';
END;
$demo$;

ROLLBACK;
