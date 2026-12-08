/**
 * Servicio de Autenticación y Gestión de Usuarios (Supabase Auth)
 * Encapsula Login, Signup, SignOut, Obtención de Usuario y Listener de Sesión.
 */
import { getSupabase } from '../config/supabase.js';

export class AuthService {
    /**
     * Iniciar sesión con email y contraseña
     * @param {string} email 
     * @param {string} password 
     */
    static async login(email, password) {
        const supabase = await getSupabase();
        const { data, error } = await supabase.auth.signInWithPassword({
            email: email.trim(),
            password
        });

        if (error) {
            throw this.formatAuthError(error);
        }

        return data;
    }

    /**
     * Registrar un nuevo usuario con email, contraseña y nombre
     * @param {string} email 
     * @param {string} password 
     * @param {string} displayName 
     * @param {string} preferredUnit 
     */
    static async signUp(email, password, displayName = '', preferredUnit = 'kg') {
        const supabase = await getSupabase();
        const { data, error } = await supabase.auth.signUp({
            email: email.trim(),
            password,
            options: {
                data: {
                    display_name: displayName.trim() || email.split('@')[0],
                    preferred_unit: preferredUnit
                }
            }
        });

        if (error) {
            throw this.formatAuthError(error);
        }

        return data;
    }

    /**
     * Definir la contraseña del usuario con sesión activa (invitación o recuperación)
     * @param {string} password
     */
    static async setPassword(password) {
        const supabase = await getSupabase();
        const { error } = await supabase.auth.updateUser({ password });
        if (error) throw this.formatAuthError(error);
    }

    /**
     * Cambiar el correo de la cuenta. Si Supabase pide confirmación, el cambio no se aplica
     * hasta abrir el enlace del correo: devuelve `pending: true` en ese caso.
     * @param {string} email
     */
    static async changeEmail(email) {
        const supabase = await getSupabase();
        const next = email.trim().toLowerCase();
        const { data, error } = await supabase.auth.updateUser({ email: next }, { emailRedirectTo: `${window.location.origin}/` });
        if (error) throw this.formatAuthError(error);
        const user = data?.user || null;
        return { user, pending: (user?.email || '').toLowerCase() !== next };
    }

    /**
     * Elimina la cuenta propia y todos sus datos (supabase/borrar_cuenta.sql).
     * Pide la contraseña otra vez: un teléfono desbloqueado no basta para borrar una cuenta.
     */
    static async deleteAccount(email, password) {
        const supabase = await getSupabase();
        const { error: authError } = await supabase.auth.signInWithPassword({ email, password });
        if (authError) {
            const msg = (authError.message || '').toLowerCase();
            throw new Error(msg.includes('invalid') ? 'La contraseña no es correcta.' : this.formatAuthError(authError).message);
        }
        const { error } = await supabase.rpc('delete_my_account');
        if (error) {
            const missing = error.code === 'PGRST202' || (error.message || '').includes('delete_my_account');
            throw new Error(missing
                ? 'Esta función aún no está activa. Pide ayuda al administrador de Ferro.'
                : 'No se pudo eliminar la cuenta. Revisa tu conexión e inténtalo de nuevo.');
        }
        // La cuenta ya no existe en el servidor: solo queda limpiar la sesión de este dispositivo
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    }

    /** Envía el enlace para crear una contraseña nueva (vuelve a la app con type=recovery). */
    static async requestPasswordReset(email) {
        const supabase = await getSupabase();
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/` });
        if (error) throw this.formatAuthError(error);
    }

    /**
     * Cerrar sesión y purgar tokens de autenticación
     */
    static async logout() {
        const supabase = await getSupabase();
        const { error } = await supabase.auth.signOut();
        if (error) {
            // Sin conexión supabase-js conserva la sesión: no se puede dar por cerrada
            throw this.formatAuthError(error);
        }
    }

    /**
     * Obtener el usuario autenticado actual
     * @returns {Promise<any|null>}
     */
    static async getCurrentUser() {
        const supabase = await getSupabase();
        const { data: { user } } = await supabase.auth.getUser();
        return user || null;
    }

    /**
     * Obtener la sesión activa
     * @returns {Promise<any|null>}
     */
    static async getCurrentSession() {
        const supabase = await getSupabase();
        const { data: { session } } = await supabase.auth.getSession();
        return session || null;
    }

    /**
     * Obtener el perfil del usuario desde public.profiles
     * @param {string} userId 
     */
    static async getUserProfile(userId) {
        const supabase = await getSupabase();
        const { data, error } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', userId)
            .maybeSingle();

        if (error) {
            console.warn("No se pudo obtener el perfil de usuario:", error.message);
            return null;
        }
        return data;
    }

    /**
     * Actualizar información de perfil del usuario
     * @param {string} userId 
     * @param {object} updates 
     */
    static async updateUserProfile(userId, updates) {
        const supabase = await getSupabase();
        const { data, error } = await supabase
            .from('profiles')
            .update({
                ...updates,
                updated_at: new Date().toISOString()
            })
            .eq('id', userId)
            .select()
            .single();

        if (error) {
            throw new Error(`Error actualizando perfil: ${error.message}`);
        }
        return data;
    }

    /**
     * Escuchar cambios en el estado de autenticación (login, logout, refresh de token)
     * @param {(event: string, session: any) => void} callback 
     */
    static async onAuthStateChange(callback) {
        const supabase = await getSupabase();
        return supabase.auth.onAuthStateChange(callback);
    }

    /**
     * Transforma errores técnicos de Supabase Auth a mensajes claros en español.
     * @param {any} error 
     * @returns {Error}
     */
    static formatAuthError(error) {
        const msg = (error.message || '').toLowerCase();

        if (msg.includes('invalid login credentials') || msg.includes('invalid_grant')) {
            return new Error('Credenciales incorrectas. Verifica tu correo y contraseña.');
        }
        if (msg.includes('user already registered') || msg.includes('email already') || msg.includes('already been registered') || msg.includes('email_exists')) {
            return new Error('Este correo electrónico ya está registrado.');
        }
        if (msg.includes('password should be at least') || msg.includes('weak_password')) {
            return new Error('La contraseña debe tener al menos 6 caracteres.');
        }
        if (msg.includes('email not confirmed')) {
            return new Error('Correo no confirmado. Por favor revisa tu bandeja de entrada o desactiva la confirmación obligatoria en Supabase.');
        }
        if (msg.includes('not authorized') || msg.includes('error sending')) {
            return new Error('Por ahora no podemos enviar correos. Pide ayuda al administrador de Ferro.');
        }
        if (msg.includes('same as the old') || msg.includes('should be different')) {
            return new Error('Elige una contraseña distinta a la actual.');
        }
        if (msg.includes('unable to validate email') || msg.includes('invalid format') || msg.includes('email_address_invalid')) {
            return new Error('Ese correo no es válido.');
        }
        if (msg.includes('rate limit')) {
            return new Error('Demasiados intentos. Espera unos momentos antes de reintentar.');
        }

        return new Error(error.message || 'Error en el servicio de autenticación.');
    }
}

