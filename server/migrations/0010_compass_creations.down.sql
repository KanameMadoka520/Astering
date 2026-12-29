-- A rolling-back client cannot distinguish a lost confirmation from a
-- failed write. Quiesce web writes and let the last retry window elapse.
LOCK TABLE public.astering_compass_creations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (
        SELECT FROM public.astering_compass_creations WHERE expires_at > clock_timestamp()
    ) THEN
        RAISE EXCEPTION 'Stop entry creation and wait for pending creation confirmations to expire before rollback';
    END IF;
END $$;
DROP TABLE public.astering_compass_creations;
