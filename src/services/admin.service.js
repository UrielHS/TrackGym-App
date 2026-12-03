/**
 * Superadmin, métricas de uso y buzón. Toda la autorización vive en Supabase
 * (ver supabase/admin_y_buzon.sql); ocultar la pestaña es solo presentación.
 */
import { getSupabase } from '../config/supabase.js';
import { sanitizeText } from '../utils/sanitize.js';

async function rpc(name, args) {
    const supabase = await getSupabase();
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw new Error(error.message);
    return data;
}

export class AdminService {
    /** false también cuando la migración aún no se ha ejecutado o no hay conexión. */
    static async isAdmin() {
        try { return (await rpc('is_admin')) === true; } catch { return false; }
    }

    /** Registro de uso: nunca debe interrumpir al usuario. */
    static track(event) {
        rpc('track_event', { p_event: event }).catch(() => {});
    }

    static async fetchUsers() { return (await rpc('admin_users')) || []; }
    static async fetchUsage() { return (await rpc('admin_usage')) || []; }
}

export class FeedbackService {
    /** @param {string|null} userId null = todas (solo el superadmin las recibe) */
    static async fetch(userId = null) {
        const supabase = await getSupabase();
        let query = supabase.from('feedback').select('*');
        if (userId) query = query.eq('user_id', userId);
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw new Error(error.message);
        return data || [];
    }

    static async create(story) {
        const supabase = await getSupabase();
        const { error } = await supabase.from('feedback').insert({
            kind: story.kind,
            area: sanitizeText(story.area, 40),
            as_a: sanitizeText(story.as_a, 120),
            i_want: sanitizeText(story.i_want, 600),
            so_that: sanitizeText(story.so_that, 600),
            criteria: sanitizeText(story.criteria, 1000) || null
        });
        if (error) throw new Error(error.message);
    }

    static async update(id, status, reply) {
        const supabase = await getSupabase();
        const { error } = await supabase.from('feedback').update({
            status,
            admin_reply: sanitizeText(reply, 1000) || null,
            updated_at: new Date().toISOString()
        }).eq('id', id);
        if (error) throw new Error(error.message);
    }
}
