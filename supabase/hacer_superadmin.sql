-- Ejecutar DESPUÉS de admin_y_buzon.sql. Cambia el correo por el de tu cuenta.
-- (No guardes tu correo real en el repositorio.)
DO $$
DECLARE
    v_email TEXT := 'TU_CORREO_AQUI';
    v_user auth.users%ROWTYPE;
BEGIN
    SELECT * INTO v_user FROM auth.users WHERE email = LOWER(TRIM(v_email));
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No existe una cuenta con el correo %. Regístrate primero en la app.', v_email;
    END IF;
    -- La contraseña del seed es pública en el repositorio: con ella cualquiera sería superadmin
    IF v_user.encrypted_password = extensions.crypt('TrackGym2026!', v_user.encrypted_password)
       OR v_user.encrypted_password = extensions.crypt('admin123', v_user.encrypted_password) THEN
        RAISE EXCEPTION 'Esta cuenta aún usa la contraseña publicada en el repositorio. Cámbiala primero.';
    END IF;
    INSERT INTO public.app_admins (user_id) VALUES (v_user.id) ON CONFLICT DO NOTHING;
END $$;

SELECT u.email, u.created_at, a.created_at AS admin_desde
FROM public.app_admins a JOIN auth.users u ON u.id = a.user_id;
