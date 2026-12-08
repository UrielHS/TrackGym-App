-- Permite que cada usuario borre su propia cuenta desde Ajustes.
-- Ejecutar una vez en el SQL Editor (rol postgres). Se puede volver a ejecutar sin problema.
-- Solo borra la cuenta de quien la llama (auth.uid()); nadie puede borrar la de otro.

CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Necesitas iniciar sesión' USING ERRCODE = '42501';
    END IF;
    -- Borrado explícito: no depende de que cada tabla tenga ON DELETE CASCADE
    DELETE FROM public.gym_sessions WHERE user_id = v_uid;
    DELETE FROM public.gym_routines WHERE user_id = v_uid;
    DELETE FROM public.workout_logs WHERE user_id = v_uid;
    DELETE FROM public.feedback     WHERE user_id = v_uid;
    DELETE FROM public.app_usage    WHERE user_id = v_uid;
    DELETE FROM public.app_admins   WHERE user_id = v_uid;
    DELETE FROM public.profiles     WHERE id = v_uid;
    DELETE FROM auth.users          WHERE id = v_uid;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;

NOTIFY pgrst, 'reload schema';
