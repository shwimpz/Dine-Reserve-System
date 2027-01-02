-- psql "$TEST_MIGRATOR_URL" -X -v ON_ERROR_STOP=1 -f docs/examples/schema-contract-test.sql
-- Isolated disposable test DB ONLY. A preexisting schema name causes failure, never DROP existing data.
BEGIN;
CREATE SCHEMA dine_schema_review;
SET LOCAL search_path TO dine_schema_review, public;
-- Test-only fixture for the Better Auth boundary, NOT an identity migration.
CREATE TABLE "user" (id text PRIMARY KEY);
\ir schema-contract.sql

DO $review$
DECLARE
  r1 uuid;
  r2 uuid;
  r3 uuid;
  t1 uuid;
  t2 uuid;
  old_assignment uuid;
  n1 uuid;
  staff1 uuid;
  range1 tstzrange := tstzrange('2027-01-05 18:00+08','2027-01-05 19:30+08','[)');
  range2 tstzrange := tstzrange('2027-01-05 18:30+08','2027-01-05 20:00+08','[)');
  range3 tstzrange := tstzrange('2027-01-05 19:30+08','2027-01-05 21:00+08','[)');
BEGIN
  INSERT INTO "user" VALUES ('fixture-staff');
  INSERT INTO staff_users (approved_email,role) VALUES ('owner@example.test','owner') RETURNING id INTO staff1;
  UPDATE staff_users SET user_id='fixture-staff' WHERE id=staff1;
  BEGIN
    INSERT INTO staff_users (approved_email,role,user_id) VALUES ('other@example.test','staff','fixture-staff');
    RAISE EXCEPTION 'FAIL duplicate identity';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO staff_users (approved_email,role,user_id) VALUES ('other@example.test','staff','absent');
    RAISE EXCEPTION 'FAIL invalid auth FK';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  INSERT INTO restaurant_config (timezone,max_party_size,booking_window_days,turn_duration_minutes,slot_interval_minutes)
    VALUES ('Asia/Manila',8,30,90,30);
  BEGIN
    INSERT INTO restaurant_config (timezone,max_party_size,booking_window_days,turn_duration_minutes,slot_interval_minutes)
      VALUES ('Asia/Manila',8,30,90,30);
    RAISE EXCEPTION 'FAIL singleton';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO tables (name,capacity,table_group_id) VALUES ('T01',4,'A') RETURNING id INTO t1;
  INSERT INTO tables (name,capacity,table_group_id) VALUES ('T02',4,'A') RETURNING id INTO t2;
  BEGIN
    INSERT INTO tables (name,capacity,table_group_id) VALUES ('BadGroup',2,' ');
    RAISE EXCEPTION 'FAIL blank table group';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reservations (party_size,local_date,starts_at,ends_at,created_at,expires_at,idempotency_key)
      VALUES (2,'2027-01-05',lower(range1),upper(range1),lower(range1) - interval '3 hours',lower(range1),'late-hold');
    RAISE EXCEPTION 'FAIL expiry at seating';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO reservations (party_size,local_date,starts_at,ends_at,status,idempotency_key)
    VALUES (4,'2027-01-05',lower(range1),upper(range1),'confirmed','r1') RETURNING id INTO r1;
  INSERT INTO reservations (party_size,local_date,starts_at,ends_at,status,idempotency_key)
    VALUES (8,'2027-01-05',lower(range2),upper(range2),'confirmed','r2') RETURNING id INTO r2;
  INSERT INTO reservations (party_size,local_date,starts_at,ends_at,status,idempotency_key)
    VALUES (4,'2027-01-05',lower(range3),upper(range3),'confirmed','r3') RETURNING id INTO r3;
  INSERT INTO reservation_tables (reservation_id,table_id,occupied_during)
    VALUES (r1,t1,range1) RETURNING id INTO old_assignment;
  BEGIN
    INSERT INTO reservation_tables (reservation_id,table_id,occupied_during)
      VALUES (r2,t2,range2),(r2,t1,range2);
    RAISE EXCEPTION 'FAIL overlap';
  EXCEPTION WHEN exclusion_violation THEN
    IF EXISTS (SELECT 1 FROM reservation_tables WHERE reservation_id=r2) THEN
      RAISE EXCEPTION 'FAIL partial claim';
    END IF;
  END;
  BEGIN
    INSERT INTO reservation_tables (reservation_id,table_id,occupied_during) VALUES (r1,t1,range3);
    RAISE EXCEPTION 'FAIL duplicate active pair';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reservation_tables (reservation_id,table_id,occupied_during)
      VALUES (r2,gen_random_uuid(),range2);
    RAISE EXCEPTION 'FAIL invalid physical table FK';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reservation_tables (reservation_id,table_id,occupied_during) VALUES (r2,t2,'empty'::tstzrange);
    RAISE EXCEPTION 'FAIL empty interval';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO reservation_tables (reservation_id,table_id,occupied_during) VALUES (r3,t1,range3);
  INSERT INTO reservation_tables (reservation_id,table_id,occupied_during) VALUES (r2,t2,range2);
  UPDATE reservations SET status='completed' WHERE id=r1;
  UPDATE reservation_tables SET released_at=clock_timestamp() WHERE id=old_assignment;
  -- After releasing r1, use a new reservation with the same interval; r3 is adjacent.
  UPDATE reservation_tables SET released_at=clock_timestamp() WHERE reservation_id=r2 AND released_at IS NULL;
  UPDATE reservations SET starts_at=lower(range1), ends_at=upper(range1) WHERE id=r2;
  INSERT INTO reservation_tables (reservation_id,table_id,occupied_during) VALUES (r2,t1,range1),(r2,t2,range1);
  IF (SELECT count(*) FROM reservation_tables WHERE reservation_id=r2 AND table_id=t2) <> 2 THEN
    RAISE EXCEPTION 'FAIL history/reassignment';
  END IF;
  INSERT INTO notification_outbox (reservation_id,event_type,dedupe_key)
    VALUES (r2,'test','r2-test') RETURNING id INTO n1;
  INSERT INTO notification_attempts (outbox_id,attempt_no,delivery_status) VALUES (n1,1,'failed');
  BEGIN
    INSERT INTO notification_attempts (outbox_id,attempt_no,delivery_status) VALUES (n1,1,'failed');
    RAISE EXCEPTION 'FAIL duplicate delivery attempt';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO audit_log (actor_staff_id,action,entity_type,entity_id)
    VALUES (staff1,'test','reservation',r2::text);
  RAISE NOTICE 'PASS: schema, FKs, active pair, overlap, history, rollback and notification constraints';
END;
$review$;
ROLLBACK;

