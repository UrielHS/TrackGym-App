/**
 * Vistas del superadmin, el buzón y el revisor de ejercicios.
 * Todo texto escrito por usuarios se escapa antes de insertarse.
 */
import { escapeHTML } from '../utils/sanitize.js';
import { MUSCLE_GROUPS } from './analytics.js';

const DAY_MS = 86400000;
const LABEL = { sugerencia: 'Sugerencia', observacion: 'Observación', error: 'Error' };
export const STATUS = { nueva: 'Nueva', en_revision: 'En revisión', planeada: 'Planeada', hecha: 'Hecha', descartada: 'Descartada' };
const EVENTS = {
    open: 'Abrir la app', view_dashboard: 'Ver dashboard', view_history: 'Ver historial', view_routine: 'Ver rutina',
    view_add: 'Ver registrar', view_settings: 'Ver ajustes', view_feedback: 'Ver buzón',
    workout_start: 'Iniciar entrenamiento', workout_finish: 'Guardar entrenamiento', export: 'Exportar Excel', import: 'Importar Excel'
};

const daysSince = (iso) => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS) : null;

function ago(iso) {
    const d = daysSince(iso);
    if (d === null) return 'Nunca';
    if (d <= 0) return 'Últimas 24 h';
    return d === 1 ? 'Hace 1 día' : `Hace ${d} días`;
}

const fmtDate = (v) => v ? new Date(String(v).length === 10 ? v + 'T00:00:00' : v).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: '2-digit' }) : '—';

/** Estado de uso: lo que cuenta es si entra y si entrena. */
export function userStatus(u) {
    const d = daysSince(u.last_activity_at);
    if (d === null) return { id: 'nunca', label: 'Nunca entró', css: 'text-gray-400 border-gray-700' };
    if (d >= 30) return { id: 'inactivo', label: 'Inactivo', css: 'text-danger border-danger/40' };
    if (d >= 7) return { id: 'riesgo', label: 'En riesgo', css: 'text-warning border-warning/40' };
    if (!u.sessions_total) return { id: 'sin_entrenar', label: 'Entra, no registra', css: 'text-primary border-primary/40' };
    return { id: 'activo', label: 'Activo', css: 'text-accent border-accent/40' };
}

export function adminSummary(users) {
    const within = (iso, n) => { const d = daysSince(iso); return d !== null && d < n; };
    return [
        ['Usuarios', users.length],
        ['Nuevos (7 días)', users.filter(u => within(u.created_at, 7)).length],
        ['Activos (7 días)', users.filter(u => within(u.last_activity_at, 7)).length],
        ['Activos (30 días)', users.filter(u => within(u.last_activity_at, 30)).length],
        ['Entrenaron (30 días)', users.filter(u => u.sessions_30 > 0).length],
        ['Sin ningún registro', users.filter(u => !u.sessions_total).length]
    ];
}

const badge = (text, css) => `<span class="inline-block text-[11px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap ${css}">${escapeHTML(text)}</span>`;
const empty = (text) => `<p class="text-sm text-gray-400 py-6 text-center">${escapeHTML(text)}</p>`;
const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };

function storyBody(s) {
    return `
        <p class="text-sm text-gray-200 leading-relaxed break-words">
            <b class="text-primary">Como</b> ${escapeHTML(s.as_a)}, <b class="text-primary">quiero</b> ${escapeHTML(s.i_want)},
            <b class="text-primary">para</b> ${escapeHTML(s.so_that)}.
        </p>
        ${s.criteria ? `<p class="text-xs text-gray-400 mt-2 break-words"><b>Criterios de aceptación:</b> ${escapeHTML(s.criteria)}</p>` : ''}`;
}

const storyHead = (s) => `
    <div class="flex flex-wrap items-center gap-2 mb-2">
        ${badge(LABEL[s.kind] || s.kind, s.kind === 'error' ? 'text-danger border-danger/40' : 'text-gray-300 border-gray-700')}
        ${badge(STATUS[s.status] || s.status, s.status === 'hecha' ? 'text-accent border-accent/40' : 'text-primary border-primary/40')}
        <span class="text-xs text-gray-400">${escapeHTML(s.area)} · ${fmtDate(s.created_at)}</span>
    </div>`;

export const Panels = {
    renderMessage(id, text) { set(id, empty(text)); },

    renderMyFeedback(list) {
        set('feedbackList', list.length ? list.map(s => `
            <div class="bg-darker border border-gray-800 rounded-xl p-4">
                ${storyHead(s)}${storyBody(s)}
                ${s.admin_reply ? `<p class="text-sm text-gray-200 mt-3 pl-3 border-l-2 border-accent break-words"><b>Respuesta:</b> ${escapeHTML(s.admin_reply)}</p>` : ''}
            </div>`).join('') : empty('Aún no has enviado nada. Tu primera idea aparecerá aquí con su estado.'));
    },

    renderAdminSummary(users, usage) {
        set('adminStats', adminSummary(users).map(([label, value]) => `
            <div class="bg-darker border border-gray-800 p-4 rounded-xl">
                <p class="text-xs text-gray-400">${label}</p>
                <p class="text-2xl font-semibold text-white mt-1">${value}</p>
            </div>`).join(''));
        set('adminUsage', usage.length ? usage.map(e => `
            <div class="flex justify-between gap-3 py-2 border-b border-gray-800 last:border-0 text-sm">
                <span class="text-gray-200">${escapeHTML(EVENTS[e.event] || e.event)}</span>
                <span class="text-gray-400 whitespace-nowrap">${Number(e.total)} ${Number(e.total) === 1 ? 'vez' : 'veces'} · ${Number(e.users)} ${Number(e.users) === 1 ? 'usuario' : 'usuarios'}</span>
            </div>`).join('') : empty('La medición empieza con esta versión; todavía no hay eventos.'));
    },

    renderAdminUsers(users, search, status) {
        const q = (search || '').toLowerCase().trim();
        const rows = users.filter(u => (!q || `${u.display_name} ${u.email}`.toLowerCase().includes(q))
            && (!status || userStatus(u).id === status));
        set('adminUsers', rows.length ? rows.map(u => {
            const st = userStatus(u);
            const cell = (label, value) => `<div><dt class="text-[11px] text-gray-400">${label}</dt><dd class="text-sm text-gray-100">${escapeHTML(value)}</dd></div>`;
            return `
            <article class="bg-darker border border-gray-800 rounded-xl p-4">
                <div class="flex justify-between items-start gap-3 mb-3">
                    <div class="min-w-0">
                        <p class="font-semibold text-white truncate">${escapeHTML(u.display_name || 'Sin nombre')}${u.is_admin ? ' <span class="text-xs text-primary">(superadmin)</span>' : ''}</p>
                        <p class="text-xs text-gray-400 truncate">${escapeHTML(u.email)}</p>
                    </div>
                    ${badge(st.label, st.css)}
                </div>
                <dl class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    ${cell('Última actividad', ago(u.last_activity_at))}
                    ${cell('Último inicio de sesión', ago(u.last_sign_in_at))}
                    ${cell('Días que abrió (30)', u.active_days_30)}
                    ${cell('Alta', fmtDate(u.created_at))}
                    ${cell('Entrenos (30 días)', u.sessions_30)}
                    ${cell('Entrenos totales', u.sessions_total)}
                    ${cell('Último entreno', fmtDate(u.last_session))}
                    ${cell('Rutina / Buzón', `${u.routine_exercises} ejercicios / ${u.feedback_count}`)}
                </dl>
            </article>`;
        }).join('') : empty('Ningún usuario coincide con el filtro.'));
    },

    renderAdminFeedback(list, users) {
        const who = new Map(users.map(u => [u.id, u.display_name || u.email]));
        set('adminFeedback', list.length ? list.map(s => `
            <article class="bg-darker border border-gray-800 rounded-xl p-4" data-feedback-id="${escapeHTML(s.id)}">
                ${storyHead(s)}
                <p class="text-xs text-gray-400 mb-2">De ${escapeHTML(who.get(s.user_id) || 'usuario')}</p>
                ${storyBody(s)}
                <div class="flex flex-col sm:flex-row gap-2 mt-3">
                    <select aria-label="Estado" class="fb-status bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white">
                        ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === s.status ? 'selected' : ''}>${v}</option>`).join('')}
                    </select>
                    <input aria-label="Respuesta" maxlength="1000" class="fb-reply flex-1 min-w-0 bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white" placeholder="Respuesta al usuario (opcional)" value="${escapeHTML(s.admin_reply || '')}">
                    <button type="button" data-save-feedback class="bg-primary hover:bg-primary-600 text-darker font-semibold rounded-lg px-4 py-2.5 text-sm">Guardar</button>
                </div>
            </article>`).join('') : empty('El buzón está vacío.'));
    },

    renderExerciseReview(issues, catalog, selected, canUndo) {
        const byKey = new Map(catalog.map(c => [c.key, c]));
        const options = (current) => [...new Set([...MUSCLE_GROUPS, ...(current ? [current] : [])])]
            .map(m => `<option value="${escapeHTML(m)}" ${m === current ? 'selected' : ''}>${escapeHTML(m)}</option>`).join('');
        const line = (c) => `${escapeHTML(c.name)} <span class="text-gray-400">(${escapeHTML(Object.keys(c.muscles).join(', '))} · ${c.count} ${c.count === 1 ? 'registro' : 'registros'}${c.inRoutine ? ' · en rutina' : ''})</span>`;
        const form = (name, muscle, buttons) => `
            <div class="flex flex-col sm:flex-row gap-2 mt-3">
                <input aria-label="Nombre final" maxlength="100" class="rv-name flex-1 min-w-0 bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white" value="${escapeHTML(name)}">
                <select aria-label="Grupo muscular final" class="rv-muscle bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white">${options(muscle)}</select>
                ${buttons}
            </div>`;
        const primary = (text, attr) => `<button type="button" ${attr} class="bg-primary hover:bg-primary-600 text-darker font-semibold rounded-lg px-4 py-2.5 text-sm whitespace-nowrap">${text}</button>`;

        const issuesHtml = issues.length ? issues.map(i => `
            <article class="bg-darker border border-gray-800 rounded-xl p-4" data-review-keys="${escapeHTML(JSON.stringify(i.keys))}" data-review-id="${escapeHTML(i.id)}">
                <p class="text-xs font-semibold ${i.certain ? 'text-warning' : 'text-primary'} mb-2">${escapeHTML(i.reason)}</p>
                <ul class="text-sm text-gray-100 space-y-1 break-words">${i.keys.map(k => `<li>${line(byKey.get(k))}</li>`).join('')}</ul>
                ${form(i.name, i.muscle, primary(i.keys.length > 1 ? 'Unificar' : 'Corregir', 'data-review-apply')
                    + '<button type="button" data-review-dismiss class="text-gray-400 hover:text-white rounded-lg px-3 py-2.5 text-sm whitespace-nowrap">Está bien así</button>')}
            </article>`).join('') : empty('No encontré nombres duplicados ni grupos contradictorios.');

        const picked = catalog.filter(c => selected.has(c.key));
        const main = [...picked].sort((a, b) => b.count - a.count)[0];
        set('exerciseReview', `
            ${canUndo ? '<button type="button" data-review-undo class="w-full mb-4 border border-gray-700 rounded-lg py-2.5 text-sm text-gray-200 hover:bg-gray-800">Deshacer el último cambio</button>' : ''}
            <div class="space-y-3">${issuesHtml}</div>
            <details class="mt-4" ${selected.size ? 'open' : ''}>
                <summary class="cursor-pointer text-sm text-gray-200 py-2">Ver todos mis ejercicios (${catalog.length}) y unificarlos a mano</summary>
                <div class="max-h-80 overflow-y-auto mt-2 border border-gray-800 rounded-xl divide-y divide-gray-800">
                    ${catalog.map(c => `<label class="flex gap-3 items-start p-3 text-sm text-gray-100 cursor-pointer"><input type="checkbox" class="mt-1" data-review-pick="${escapeHTML(c.key)}" ${selected.has(c.key) ? 'checked' : ''}><span class="min-w-0 break-words">${line(c)}</span></label>`).join('')}
                </div>
                ${main ? `<div data-review-keys="${escapeHTML(JSON.stringify(picked.map(c => c.key)))}">${form(main.name, main.muscle, primary(`Aplicar a ${picked.length}`, 'data-review-apply'))}</div>` : ''}
            </details>`);
    }
};
