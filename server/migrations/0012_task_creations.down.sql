LOCK TABLE public.astering_task_creations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (
        SELECT FROM public.astering_task_creations WHERE expires_at > clock_timestamp()
    ) THEN
        RAISE EXCEPTION 'Stop task creation and wait for pending creation confirmations to expire before rollback';
    END IF;
END $$;
DROP TABLE public.astering_task_creations;
