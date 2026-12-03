-- ==============================================================================
-- FERRO: cierre de acceso anónimo + superadmin + métricas de uso + buzón
-- Ejecutar completo en Supabase > SQL Editor. Se puede volver a ejecutar sin riesgo.
-- No borra ni modifica entrenamientos ni rutinas.
-- ==============================================================================
BEGIN;

-- 1. CERRAR ACCESO ANÓNIMO
-- migration.sql solo reemplaza políticas por nombre: cualquier política antigua y
-- permisiva sobrevivió. Aquí se eliminan TODAS y se recrea solo "cada quien lo suyo".
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    t TEXT;
    p RECORD;
    owner_col TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['profiles', 'gym_sessions', 'gym_routines', 'workout_logs'] LOOP
        IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
        FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
            EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
        END LOOP;
        owner_col := CASE WHEN t = 'profiles' THEN 'id' ELSE 'user_id' END;
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT auth.uid()) = %I)', t || '_select_own', t, owner_col);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = %I)', t || '_insert_own', t, owner_col);
        EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT auth.uid()) = %I) WITH CHECK ((SELECT auth.uid()) = %I)', t || '_update_own', t, owner_col, owner_col);
        IF t <> 'profiles' THEN
            EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((SELECT auth.uid()) = %I)', t || '_delete_own', t, owner_col);
        END IF;
    END LOOP;
END $$;

-- 2. SUPERADMIN
-- Va en tabla aparte y sin permisos de escritura desde la app: si fuera una columna
-- de profiles, cualquier usuario podría ascenderse editando su propio perfil.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_admins (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.app_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_admins FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM public.app_admins a WHERE a.user_id = auth.uid()) $$;

-- 3. USO DE LA APP (contador por usuario, día y evento; no guarda contenido)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_usage (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    event TEXT NOT NULL,
    total INT NOT NULL DEFAULT 1,
    last_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, day, event)
);
CREATE INDEX IF NOT EXISTS idx_app_usage_day ON public.app_usage (day);
ALTER TABLE public.app_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_usage FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.track_event(p_event TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL OR p_event NOT IN (
        'open', 'view_dashboard', 'view_history', 'view_routine', 'view_add', 'view_settings',
        'view_feedback', 'workout_start', 'workout_finish', 'export', 'import'
    ) THEN
        RETURN;
    END IF;
    INSERT INTO public.app_usage AS u (user_id, day, event)
    VALUES (auth.uid(), (NOW() AT TIME ZONE 'America/Mexico_City')::date, p_event)
    ON CONFLICT (user_id, day, event)
    DO UPDATE SET total = u.total + 1, last_at = NOW();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_users()
RETURNS TABLE (
    id UUID, email TEXT, display_name TEXT, is_admin BOOLEAN,
    created_at TIMESTAMPTZ, last_sign_in_at TIMESTAMPTZ, last_activity_at TIMESTAMPTZ,
    active_days_30 INT, sessions_total INT, sessions_30 INT, last_session TEXT,
    routine_exercises INT, feedback_count INT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    since DATE := (NOW() AT TIME ZONE 'America/Mexico_City')::date - 29;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acceso restringido' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT au.id,
           au.email::text,
           COALESCE(pr.display_name, au.raw_user_meta_data->>'display_name', split_part(au.email::text, '@', 1)),
           EXISTS (SELECT 1 FROM public.app_admins a WHERE a.user_id = au.id),
           au.created_at,
           au.last_sign_in_at,
           -- GREATEST ignora nulos; updated_at cubre la actividad previa a esta medición
           GREATEST(au.last_sign_in_at, us.last_at, gs.last_saved),
           COALESCE(us.days, 0)::int,
           COALESCE(gs.n, 0)::int,
           COALESCE(gs.n30, 0)::int,
           gs.last_date,
           COALESCE(rt.n, 0)::int,
           COALESCE(fb.n, 0)::int
    FROM auth.users au
    LEFT JOIN public.profiles pr ON pr.id = au.id
    LEFT JOIN LATERAL (
        SELECT COUNT(DISTINCT u.day) FILTER (WHERE u.day >= since) AS days, MAX(u.last_at) AS last_at
        FROM public.app_usage u WHERE u.user_id = au.id
    ) us ON TRUE
    LEFT JOIN LATERAL (
        SELECT COUNT(*) AS n,
               COUNT(*) FILTER (WHERE s.date::text >= to_char(since, 'YYYY-MM-DD')) AS n30,
               MAX(s.date::text) AS last_date,
               MAX(s.updated_at)::timestamptz AS last_saved
        FROM public.gym_sessions s WHERE s.user_id = au.id
    ) gs ON TRUE
    LEFT JOIN LATERAL (
        SELECT SUM(CASE WHEN jsonb_typeof(r.data->'active') = 'array' THEN jsonb_array_length(r.data->'active') ELSE 0 END) AS n
        FROM public.gym_routines r WHERE r.user_id = au.id
    ) rt ON TRUE
    LEFT JOIN LATERAL (
        SELECT COUNT(*) AS n FROM public.feedback f WHERE f.user_id = au.id
    ) fb ON TRUE
    ORDER BY 7 DESC NULLS LAST;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_usage()
RETURNS TABLE (event TEXT, users INT, total INT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Acceso restringido' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT u.event, COUNT(DISTINCT u.user_id)::int, SUM(u.total)::int
    FROM public.app_usage u
    WHERE u.day >= (NOW() AT TIME ZONE 'America/Mexico_City')::date - 29
    GROUP BY u.event
    ORDER BY 3 DESC;
END;
$$;

-- 4. BUZÓN (historias de usuario)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('sugerencia', 'observacion', 'error')),
    area TEXT NOT NULL CHECK (char_length(area) BETWEEN 1 AND 40),
    as_a TEXT NOT NULL CHECK (char_length(as_a) BETWEEN 1 AND 120),
    i_want TEXT NOT NULL CHECK (char_length(i_want) BETWEEN 5 AND 600),
    so_that TEXT NOT NULL CHECK (char_length(so_that) BETWEEN 5 AND 600),
    criteria TEXT CHECK (char_length(criteria) <= 1000),
    status TEXT NOT NULL DEFAULT 'nueva' CHECK (status IN ('nueva', 'en_revision', 'planeada', 'hecha', 'descartada')),
    admin_reply TEXT CHECK (char_length(admin_reply) <= 1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_feedback_user ON public.feedback (user_id, created_at DESC);
ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;

-- Permisos por columna: el usuario no puede fijar estado, respuesta ni otro autor
REVOKE ALL ON public.feedback FROM anon, authenticated;
GRANT SELECT ON public.feedback TO authenticated;
GRANT INSERT (kind, area, as_a, i_want, so_that, criteria) ON public.feedback TO authenticated;
GRANT UPDATE (status, admin_reply, updated_at) ON public.feedback TO authenticated;

DROP POLICY IF EXISTS feedback_select ON public.feedback;
CREATE POLICY feedback_select ON public.feedback FOR SELECT TO authenticated
    USING ((SELECT auth.uid()) = user_id OR (SELECT public.is_admin()));
DROP POLICY IF EXISTS feedback_insert_own ON public.feedback;
CREATE POLICY feedback_insert_own ON public.feedback FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS feedback_update_admin ON public.feedback;
CREATE POLICY feedback_update_admin ON public.feedback FOR UPDATE TO authenticated
    USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));

-- Supabase concede EXECUTE a anon por defecto: se retira de forma explícita
REVOKE EXECUTE ON FUNCTION public.is_admin(), public.track_event(TEXT), public.admin_users(), public.admin_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin(), public.track_event(TEXT), public.admin_users(), public.admin_usage() TO authenticated;

COMMIT;

-- Recarga el esquema de la API para que la app vea las funciones nuevas
NOTIFY pgrst, 'reload schema';

-- 5. VERIFICACIÓN: debe listar solo políticas "_own" y las de feedback, todas {authenticated}
SELECT tablename, policyname, roles, cmd FROM pg_policies WHERE schemaname = 'public' ORDER BY 1, 2;
