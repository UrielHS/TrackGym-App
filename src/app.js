/**
 * Controlador Principal de la Aplicación (Ferro)
 * Orquestador de Autenticación, Datos Multi-usuario, UI y Eventos.
 */
import { AuthService } from './services/auth.service.js';
import { WorkoutsService } from './services/workouts.service.js';
import { AdminService, FeedbackService } from './services/admin.service.js';
import { UI } from './modules/ui.js';
import { Panels } from './modules/panels.js';
import { buildCatalog, findIssues, knownMuscle, unifyExercises } from './modules/exercises.js';
import { MUSCLE_GROUPS } from './modules/analytics.js';
import { sanitizeText, sanitizeDuration, normalizeExerciseName, escapeHTML, isValidDateString } from './utils/sanitize.js';

// --- ESTADO GLOBAL AISLADO DE LA APLICACIÓN ---
const state = {
    currentUser: null,
    currentProfile: null,
    gymData: [],
    routineData: { active: [], archived: [] },
    activeWorkout: null,
    activeTab: 'dashboard',
    ghostSetsData: null,
    ghostMatchedExerciseName: null,
    ghostMatchedMuscle: null,
    workoutTimerInterval: null,
    restTimerInterval: null,
    restTimeRemaining: 0,
    editingSessionDate: null,
    editingExerciseIndex: null,
    dataLoaded: false,
    loadingUserId: null,
    isAdmin: false,
    adminUsers: [],
    adminUsage: [],
    adminFilter: '',
    adminUserLimit: 10,
    adminTab: 'usuarios',
    adminFeedback: [],
    feedbackFilter: 'pendientes',
    reviewLimit: 3,
    muscleTouched: false, // el usuario eligió el grupo a mano para el ejercicio actual
    reviewSelected: new Set(),
    reviewUndo: null,
    reviewBusy: false
};

/** Fecha local de hoy en formato YYYY-MM-DD (toISOString usa UTC y en México adelanta un día por la noche). */
function todayLocalISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "sábado 28 de noviembre" a partir de YYYY-MM-DD (sin desfase por zona horaria). */
function formatDateLong(iso) {
    const d = new Date(`${iso}T12:00:00`);
    return isNaN(d) ? iso : d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
}

function persistLocal() {
    try {
        localStorage.setItem('hypertrack_gymData', JSON.stringify(state.gymData));
    } catch (e) {
        console.warn("No se pudo guardar la caché local", e);
    }
}

// Sesiones guardadas en el teléfono que no se pudieron subir (p. ej. sin señal en el gimnasio)
const PENDING_KEY = 'hypertrack_pending_sync';
function getPendingDates() {
    try { return JSON.parse(localStorage.getItem(PENDING_KEY)) || []; } catch { return []; }
}
function setPendingDates(list) {
    try {
        if (list.length) localStorage.setItem(PENDING_KEY, JSON.stringify(list));
        else localStorage.removeItem(PENDING_KEY);
    } catch { /* almacenamiento no disponible */ }
}

// Lo que no llegó a la nube se aparta por usuario al cerrar sesión y vuelve cuando esa misma cuenta entra
const OWNER_KEY = 'ferro_local_owner';
const stashKey = (userId) => `ferro_unsynced_${userId}`;

function stashUnsynced() {
    const owner = state.currentUser?.id || localStorage.getItem(OWNER_KEY);
    if (!owner) return;
    const pending = getPendingDates();
    const sessions = state.gymData.filter(s => pending.includes(s.date));
    const workout = localStorage.getItem('hypertrack_active_workout');
    if (!sessions.length && !workout) return;
    localStorage.setItem(stashKey(owner), JSON.stringify({ sessions, workout }));
}

function restoreUnsynced(userId) {
    const raw = localStorage.getItem(stashKey(userId));
    if (!raw) return;
    try {
        const { sessions = [], workout } = JSON.parse(raw);
        const dates = sessions.map(s => s.date);
        state.gymData = [...state.gymData.filter(s => !dates.includes(s.date)), ...sessions];
        localStorage.setItem('hypertrack_gymData', JSON.stringify(state.gymData));
        localStorage.setItem(PENDING_KEY, JSON.stringify([...new Set([...getPendingDates(), ...dates])]));
        if (workout && !localStorage.getItem('hypertrack_active_workout')) {
            localStorage.setItem('hypertrack_active_workout', workout);
            initWorkoutState();
        }
        localStorage.removeItem(stashKey(userId)); // solo cuando ya está todo a salvo
    } catch (err) {
        console.warn('No se pudieron recuperar los datos pendientes', err);
    }
}

/**
 * Sube una sesión a la nube; si falla, la deja marcada para reintentar al volver a abrir la app.
 * @param {object} session
 */
async function saveSessionToCloud(session) {
    if (!state.currentUser) return true;
    const ok = await syncCloud(() => WorkoutsService.saveSingleSession(session, state.currentUser.id));
    const pending = getPendingDates().filter(d => d !== session.date);
    if (!ok) pending.push(session.date);
    setPendingDates(pending);
    return ok;
}

/**
 * Reincorpora las sesiones locales pendientes a los datos descargados y reintenta subirlas.
 * @param {Array} remoteSessions
 * @param {Array} localSessions
 */
async function mergePendingSessions(remoteSessions, localSessions) {
    const pending = getPendingDates();
    if (pending.length === 0) return remoteSessions;
    const merged = [...remoteSessions];
    const stillPending = [];
    for (const date of pending) {
        const local = (localSessions || []).find(s => s.date === date);
        if (!local) continue;
        const idx = merged.findIndex(s => s.date === date);
        if (idx > -1) merged[idx] = local; else merged.push(local);
        try {
            await WorkoutsService.saveSingleSession(local, state.currentUser.id);
        } catch {
            stillPending.push(date);
        }
    }
    setPendingDates(stillPending);
    if (stillPending.length < pending.length) UI.showToast("Sesiones pendientes sincronizadas con tu cuenta", "success");
    return merged;
}

/**
 * Ejecuta una sincronización con la nube sin dejar promesas rechazadas sin manejar.
 * @param {() => Promise<any>} fn
 * @param {string} errorMsg
 * @returns {Promise<boolean>} false solo si la sincronización falló (sin sesión no hay nada que sincronizar)
 */
async function syncCloud(fn, errorMsg = "Guardado localmente. Error al sincronizar en la nube.") {
    if (!state.currentUser) return true;
    try {
        await fn();
        return true;
    } catch (err) {
        console.error(errorMsg, err);
        UI.showToast(errorMsg, "error");
        return false;
    }
}

// Cargar caché local inmediato para reactividad instantánea y offline
try {
    const cachedData = localStorage.getItem('hypertrack_gymData');
    if (cachedData) {
        state.gymData = JSON.parse(cachedData);
    }
} catch (e) {
    console.warn("No se pudo cargar la caché local de gymData", e);
}

// ==============================================================================
// 1. GESTIÓN DE SESIÓN Y AUTENTICACIÓN
// ==============================================================================

// Enlaces de correo de Supabase (#access_token=…&type=invite). Se lee antes de crear
// el cliente porque este consume y limpia el hash.
const emailLink = new URLSearchParams(window.location.hash.slice(1));
let mustSetPassword = emailLink.has('access_token') && ['invite', 'recovery'].includes(emailLink.get('type'));

/** Aviso tras abrir el enlace de cambio de correo (Supabase lo manda al correo nuevo y, a veces, también al anterior). */
function showEmailChangeResult() {
    const message = (emailLink.get('message') || '').toLowerCase();
    if (message.includes('other email')) {
        UI.showToast('Enlace aceptado. Falta abrir el que llegó a tu otro correo.', 'success');
        history.replaceState(null, '', window.location.pathname);
    } else if (emailLink.get('type') === 'email_change') {
        UI.showToast('Listo, tu correo quedó cambiado.', 'success');
    }
}

function openPasswordModal(voluntary) {
    document.getElementById('setPasswordTitle').textContent = voluntary ? 'Cambia tu contraseña' : 'Crea tu contraseña';
    document.getElementById('btnCancelSetPassword').classList.toggle('hidden', !voluntary);
    document.getElementById('setPasswordError').classList.add('hidden');
    document.getElementById('setPasswordModal').classList.remove('hidden');
    document.getElementById('newPassword').focus();
}

function closePasswordModal() {
    document.getElementById('setPasswordForm')?.reset();
    document.getElementById('setPasswordModal')?.classList.add('hidden');
}

function renderAccount() {
    const card = document.getElementById('accountCard');
    if (!card) return;
    const user = state.currentUser;
    card.classList.toggle('hidden', !user);
    document.getElementById('btnOpenDeleteAccount')?.classList.toggle('hidden', !user);
    document.getElementById('accountEmail').textContent = user?.email || '';
    const pending = user?.new_email;
    const box = document.getElementById('changeEmailMessage');
    if (pending && box.classList.contains('hidden')) {
        showAccountMessage(`Cambio pendiente a ${pending}: abre el enlace que te enviamos para confirmarlo.`, 'info');
    } else if (!user) {
        box.classList.add('hidden');
    }
}

function showAccountMessage(text, kind) {
    const box = document.getElementById('changeEmailMessage');
    const styles = {
        error: 'bg-danger/10 border border-danger/40 text-danger',
        success: 'bg-primary/10 border border-primary/40 text-primary',
        info: 'bg-darker border border-gray-700 text-gray-300'
    };
    box.className = `text-sm rounded-lg p-3 ${styles[kind] || styles.info}`;
    box.textContent = text;
}

async function handleChangeEmail(e) {
    e.preventDefault();
    const input = document.getElementById('newEmail');
    const email = input.value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showAccountMessage('Escribe un correo válido.', 'error');
    if (email === (state.currentUser?.email || '').toLowerCase()) return showAccountMessage('Ese ya es tu correo actual.', 'error');
    if (!confirm(`Tu cuenta pasará a usar ${email} para entrar. ¿Continuar?`)) return;
    const btn = document.getElementById('btnChangeEmail');
    btn.disabled = true;
    try {
        const { user, pending } = await AuthService.changeEmail(email);
        if (user) state.currentUser = user;
        input.value = '';
        if (pending) {
            showAccountMessage(`Te enviamos un enlace a ${email}. El cambio se aplica cuando lo abras; mientras tanto sigues entrando con tu correo actual.`, 'info');
        } else {
            showAccountMessage(`Listo. Desde ahora entras con ${email}.`, 'success');
            if (state.currentProfile) state.currentProfile.email = email;
        }
        UI.renderAuthNavbar(state.currentUser, state.currentProfile);
        renderAccount();
    } catch (err) {
        showAccountMessage(err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function openDeleteAccount() {
    document.getElementById('deleteAccountForm')?.reset();
    document.getElementById('deleteAccountError')?.classList.add('hidden');
    document.getElementById('deleteAccountModal')?.classList.remove('hidden');
}

function closeDeleteAccount() {
    document.getElementById('deleteAccountForm')?.reset();
    document.getElementById('deleteAccountModal')?.classList.add('hidden');
}

async function handleDeleteAccount(e) {
    e.preventDefault();
    const box = document.getElementById('deleteAccountError');
    const fail = msg => { box.textContent = msg; box.classList.remove('hidden'); };
    box.classList.add('hidden');
    if (document.getElementById('deleteAccountConfirm').value.trim().toUpperCase() !== 'ELIMINAR') {
        return fail('Escribe ELIMINAR para confirmar.');
    }
    const user = state.currentUser;
    if (!user?.email) return fail('Necesitas iniciar sesión.');
    const btn = document.getElementById('btnDeleteAccount');
    btn.disabled = true;
    state.deletingAccount = true;
    try {
        await AuthService.deleteAccount(user.email, document.getElementById('deleteAccountPassword').value);
        // Nada de esta cuenta debe quedar apartado en el dispositivo
        state.activeWorkout = null;
        ['hypertrack_pending_sync', 'hypertrack_active_workout', stashKey(user.id), `ferro_review_dismissed_${user.id}`]
            .forEach(k => localStorage.removeItem(k));
        closeDeleteAccount();
        handleUserLoggedOut();
        openAuthModal('signup');
        UI.showToast('Tu cuenta y tus datos se eliminaron.', 'success');
    } catch (err) {
        fail(err.message);
    } finally {
        btn.disabled = false;
        state.deletingAccount = false;
    }
}

async function handleSetPassword(e) {
    e.preventDefault();
    const box = document.getElementById('setPasswordError');
    const fail = msg => { box.textContent = msg; box.classList.remove('hidden'); };
    box.classList.add('hidden');
    const password = document.getElementById('newPassword').value;
    if (password.length < 6) return fail('La contraseña debe tener mínimo 6 caracteres.');
    if (password !== document.getElementById('newPasswordConfirm').value) return fail('Las contraseñas no coinciden.');
    const btn = document.getElementById('btnSetPassword');
    btn.disabled = true;
    try {
        await AuthService.setPassword(password);
        mustSetPassword = false;
        closePasswordModal();
        UI.showToast('Contraseña guardada. Ya puedes usarla para entrar.', 'success');
    } catch (err) {
        fail(err.message);
    } finally {
        btn.disabled = false;
    }
}

async function initAuth() {
    UI.toggleGlobalLoading(true);

    try {
        // Escuchar cambios de estado en Supabase Auth.
        // IMPORTANTE: supabase-js v2 mantiene un lock mientras ejecuta este callback;
        // hacer await de otra llamada a Supabase aquí dentro bloquea la app (deadlock).
        // Por eso el trabajo real se difiere fuera del callback con setTimeout.
        await AuthService.onAuthStateChange((event, session) => {
            setTimeout(() => handleAuthChange(event, session), 0);
        });

        // Verificar sesión activa inicial (lectura local: funciona también sin conexión)
        const session = await AuthService.getCurrentSession();
        if (session?.user) {
            await handleSignedIn(session.user);
        } else {
            handleUserLoggedOut();
            openAuthModal();
            if (emailLink.has('error')) {
                showAuthError('El enlace del correo ya se usó o caducó. Pide uno nuevo.');
                history.replaceState(null, '', window.location.pathname);
            }
        }
    } catch (err) {
        console.error("Error inicializando autenticación:", err);
        UI.showToast("Error de conexión al servidor de autenticación", "error");
    } finally {
        UI.toggleGlobalLoading(false);
    }
}

async function handleAuthChange(event, session) {
    if (state.deletingAccount) return; // La reautenticación y el cierre los maneja handleDeleteAccount
    if (event === 'SIGNED_OUT' || !session?.user) {
        if (state.currentUser) handleUserLoggedOut();
        return;
    }
    // Los eventos llegan diferidos: si la sesión ya se cerró (p. ej. cuenta eliminada), ignorar el aviso viejo
    const current = await AuthService.getCurrentSession();
    if (!current?.user) {
        if (state.currentUser) handleUserLoggedOut();
        return;
    }
    // TOKEN_REFRESHED y los SIGNED_IN repetidos (al volver a la pestaña) no deben recargar todo
    if (state.currentUser?.id === session.user.id && state.dataLoaded) {
        state.currentUser = session.user;
        if (event === 'USER_UPDATED') {
            UI.renderAuthNavbar(state.currentUser, state.currentProfile);
            renderAccount();
        }
        return;
    }
    await handleSignedIn(session.user);
}

async function handleSignedIn(user) {
    if (state.loadingUserId === user.id) return; // Ya hay una carga en curso para este usuario
    state.loadingUserId = user.id;
    try {
        // En este dispositivo quedaron datos de otra cuenta: apartarlos antes de mezclar nada
        const owner = localStorage.getItem(OWNER_KEY);
        if (owner && owner !== user.id) handleUserLoggedOut();
        state.currentUser = user;
        localStorage.setItem(OWNER_KEY, user.id);
        restoreUnsynced(user.id);
        state.currentProfile = await AuthService.getUserProfile(user.id);
        UI.renderAuthNavbar(state.currentUser, state.currentProfile);
        renderAccount();
        closeAuthModal();
        if (mustSetPassword) openPasswordModal(false);
        showEmailChangeResult();
        AdminService.isAdmin().then(ok => {
            if (state.currentUser?.id !== user.id) return;
            setAdmin(ok);
            if (state.activeTab === 'admin') refreshActiveView();
        });
        AdminService.track('open');
        await loadUserData();
    } finally {
        state.loadingUserId = null;
    }
}

function handleUserLoggedOut() {
    try {
        stashUnsynced();
    } catch (err) {
        console.warn('No se pudieron apartar los datos pendientes', err);
    }
    localStorage.removeItem(OWNER_KEY);
    state.currentUser = null;
    state.currentProfile = null;
    state.gymData = [];
    state.routineData = { active: [], archived: [] };
    state.activeWorkout = null;
    state.ghostSetsData = null;
    state.ghostMatchedExerciseName = null;
    state.ghostMatchedMuscle = null;
    state.dataLoaded = false;
    state.adminUsers = [];
    state.adminUsage = [];
    state.adminFilter = '';
    state.adminUserLimit = 10;
    state.adminTab = 'usuarios';
    state.adminFeedback = [];
    state.feedbackFilter = 'pendientes';
    state.reviewLimit = 3;
    state.reviewSelected.clear();
    state.reviewUndo = null;
    mustSetPassword = false;
    closePasswordModal();
    closeDeleteAccount();
    renderAccount();
    resetMuscleChoice();
    setAdmin(false);
    ['adminStats', 'adminUsers', 'adminUsage', 'adminFeedback', 'adminFilters', 'adminCount', 'adminTabs', 'adminFeedbackFilters', 'feedbackList', 'exerciseReview'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '';
    });
    if (state.activeTab === 'admin') switchTab('dashboard');

    // Purgar almacenamiento local para garantizar aislamiento total
    localStorage.removeItem('hypertrack_gymData');
    localStorage.removeItem('hypertrack_active_workout');
    localStorage.removeItem('hypertrack_cached_user');
    localStorage.removeItem(PENDING_KEY);
    updateWorkoutPanelUI();
    renderActiveWorkoutList();

    if (state.workoutTimerInterval) clearInterval(state.workoutTimerInterval);
    if (state.restTimerInterval) clearInterval(state.restTimerInterval);

    UI.renderAuthNavbar(null, null);
    populateExerciseDatalist();
    refreshActiveView();
}

async function loadUserData() {
    if (!state.currentUser) return;
    try {
        // Cargar sesiones y rutinas exclusivamente para el user_id autenticado
        const [sessions, routine] = await Promise.all([
            WorkoutsService.fetchSessions(state.currentUser.id),
            WorkoutsService.fetchRoutine(state.currentUser.id)
        ]);

        state.gymData = await mergePendingSessions(sessions, state.gymData);
        state.routineData = routine;
        state.dataLoaded = true;

        // Guardar respaldo local aislado para el usuario
        persistLocal();

        populateExerciseDatalist();
        refreshActiveView();
        UI.showToast("Datos sincronizados con tu cuenta", "success");
    } catch (error) {
        console.error("Error cargando datos de usuario:", error);
        UI.showToast("No se pudieron cargar tus datos de la nube", "error");
    }
}

// ==============================================================================
// 2. MODAL DE AUTENTICACIÓN (LOGIN / SIGNUP)
// ==============================================================================

function openAuthModal(defaultTab = 'login') {
    const modal = document.getElementById('authModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    switchAuthTab(defaultTab);
    clearAuthErrors();
}

function closeAuthModal() {
    const modal = document.getElementById('authModal');
    if (modal) modal.classList.add('hidden');
    clearAuthErrors();
}

function switchAuthTab(tab) {
    const tabLogin = document.getElementById('tabBtnLogin');
    const tabSignup = document.getElementById('tabBtnSignup');
    const formLogin = document.getElementById('authLoginForm');
    const formSignup = document.getElementById('authSignupForm');

    clearAuthErrors();

    if (tab === 'login') {
        tabLogin?.classList.add('border-primary', 'text-white');
        tabLogin?.classList.remove('border-transparent', 'text-gray-400');
        tabSignup?.classList.remove('border-primary', 'text-white');
        tabSignup?.classList.add('border-transparent', 'text-gray-400');

        formLogin?.classList.remove('hidden');
        formSignup?.classList.add('hidden');
    } else {
        tabSignup?.classList.add('border-primary', 'text-white');
        tabSignup?.classList.remove('border-transparent', 'text-gray-400');
        tabLogin?.classList.remove('border-primary', 'text-white');
        tabLogin?.classList.add('border-transparent', 'text-gray-400');

        formSignup?.classList.remove('hidden');
        formLogin?.classList.add('hidden');
    }
}

function showAuthError(msg, isSignup = false) {
    const errorEl = document.getElementById(isSignup ? 'signupErrorBox' : 'loginErrorBox');
    if (errorEl) {
        errorEl.innerText = msg;
        errorEl.classList.remove('hidden');
    }
}

function clearAuthErrors() {
    const el1 = document.getElementById('loginErrorBox');
    const el2 = document.getElementById('signupErrorBox');
    if (el1) { el1.innerText = ''; el1.classList.add('hidden'); }
    if (el2) { el2.innerText = ''; el2.classList.add('hidden'); }
}

async function handleLoginSubmit(e) {
    e.preventDefault();
    clearAuthErrors();

    const email = document.getElementById('loginEmail')?.value;
    const password = document.getElementById('loginPassword')?.value;
    const btn = document.getElementById('btnLoginSubmit');

    if (!email || !password) {
        showAuthError("Por favor completa todos los campos.");
        return;
    }

    try {
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ph ph-spinner animate-spin mr-2"></i> Iniciando sesión...'; }
        await AuthService.login(email, password);
        UI.showToast("Sesión iniciada correctamente", "success");
    } catch (err) {
        showAuthError(err.message || "Error al iniciar sesión.");
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ph ph-sign-in mr-2"></i> Iniciar Sesión'; }
    }
}

async function handleForgotPassword() {
    clearAuthErrors();
    const input = document.getElementById('loginEmail');
    const message = document.getElementById('forgotMessage');
    message.classList.add('hidden');
    if (!input.value.trim() || !input.checkValidity()) {
        showAuthError('Escribe arriba tu correo y vuelve a tocar "¿Olvidaste tu contraseña?".');
        input.focus();
        return;
    }
    const btn = document.getElementById('btnForgotPassword');
    btn.disabled = true;
    try {
        await AuthService.requestPasswordReset(input.value);
        // Mismo mensaje exista o no la cuenta, para no revelar quién está registrado
        message.textContent = 'Si ese correo tiene cuenta, recibirás un enlace para crear una contraseña nueva. Revisa también spam.';
        message.classList.remove('hidden');
    } catch (err) {
        showAuthError(err.message);
    } finally {
        btn.disabled = false;
    }
}

async function handleSignupSubmit(e) {
    e.preventDefault();
    clearAuthErrors();

    const name = document.getElementById('signupName')?.value;
    const email = document.getElementById('signupEmail')?.value;
    const password = document.getElementById('signupPassword')?.value;
    const confirmPassword = document.getElementById('signupConfirmPassword')?.value;
    const unit = document.getElementById('signupUnit')?.value || 'kg';
    const btn = document.getElementById('btnSignupSubmit');

    if (!email || !password) {
        showAuthError("Por favor ingresa tu correo y contraseña.", true);
        return;
    }

    if (password.length < 6) {
        showAuthError("La contraseña debe tener mínimo 6 caracteres.", true);
        return;
    }

    if (password !== confirmPassword) {
        showAuthError("Las contraseñas no coinciden.", true);
        return;
    }

    try {
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ph ph-spinner animate-spin mr-2"></i> Creando cuenta...'; }
        const res = await AuthService.signUp(email, password, name, unit);

        if (res?.user && !res?.session) {
            UI.showModal("Cuenta creada", "Se ha enviado un correo de confirmación. Por favor revisa tu bandeja de entrada o inicia sesión si la confirmación no está habilitada.");
            switchAuthTab('login');
        } else {
            UI.showToast("¡Cuenta creada exitosamente!", "success");
        }
    } catch (err) {
        showAuthError(err.message || "Error al crear la cuenta.", true);
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ph ph-user-plus mr-2"></i> Crear Cuenta'; }
    }
}

async function handleSignOut() {
    // Último intento de subir lo pendiente antes de salir
    for (const date of getPendingDates()) {
        const session = state.gymData.find(s => s.date === date);
        if (session) await saveSessionToCloud(session);
    }
    const unsynced = getPendingDates().length > 0 || Boolean(state.activeWorkout);
    const question = unsynced
        ? "Tienes entrenamientos sin subir. Quedarán guardados en este dispositivo hasta que vuelvas a entrar con esta cuenta. ¿Cerrar sesión?"
        : "¿Deseas cerrar tu sesión?";
    if (!confirm(question)) return;
    try {
        await AuthService.logout();
        UI.showToast("Sesión cerrada", "info");
        openAuthModal('login');
    } catch (err) {
        console.warn("Error al cerrar sesión:", err);
        UI.showToast("No se pudo cerrar la sesión. Revisa tu conexión.", "error");
    }
}

// ==============================================================================
// 3. NAVEGACIÓN Y VISTAS
// ==============================================================================

function switchTab(tabId) {
    const changed = state.activeTab !== tabId;
    state.activeTab = tabId;
    document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
    const target = document.getElementById(tabId);
    if (target) target.classList.add('active');

    document.querySelectorAll('.nav-btn').forEach(btn => {
        if (btn.dataset.target === tabId) {
            btn.classList.add('text-primary', 'bg-gray-800');
            btn.classList.remove('text-gray-400');
        } else {
            btn.classList.remove('text-primary', 'bg-gray-800');
            btn.classList.add('text-gray-400');
        }
    });

    if (changed && state.currentUser && tabId !== 'admin') AdminService.track(`view_${tabId}`);
    refreshActiveView();
}

function setAdmin(isAdmin) {
    state.isAdmin = isAdmin;
    document.querySelectorAll('[data-admin-only]').forEach(el => el.classList.toggle('hidden', !isAdmin));
}

function refreshActiveView() {
    if (state.activeTab === 'dashboard') {
        UI.renderQuickStats(state.gymData);
        UI.renderFatigueMap(state.gymData);
        UI.populateExerciseSelect(state.gymData);
        UI.renderProgressChart(state.gymData);
        UI.renderVolumeChart(state.gymData);
        UI.renderSuggestions(state.gymData);
    } else if (state.activeTab === 'history') {
        const search = document.getElementById('historySearch')?.value || '';
        const muscle = document.getElementById('historyFilterMuscle')?.value || '';
        UI.renderHistoryList(state.gymData, search, muscle);
    } else if (state.activeTab === 'routine') {
        UI.renderRoutine(state.routineData);
    } else if (state.activeTab === 'add') {
        populateExerciseDatalist();
        updateSuggestionsChips();
        const curName = document.getElementById('inputName')?.value;
        if (curName) checkGhostData(curName);
    } else if (state.activeTab === 'settings') {
        renderExerciseReview();
    } else if (state.activeTab === 'feedback') {
        loadMyFeedback();
    } else if (state.activeTab === 'admin') {
        loadAdmin();
    }
}

// ==============================================================================
// 4. ENTRENAMIENTO EN CURSO (TIMERS Y GHOST)
// ==============================================================================

function initWorkoutState() {
    const saved = localStorage.getItem('hypertrack_active_workout');
    if (saved) {
        try {
            state.activeWorkout = JSON.parse(saved);
            renderActiveWorkoutList();
            startWorkoutTimerUI();
        } catch {
            state.activeWorkout = null;
        }
    }
    updateWorkoutPanelUI();
}

/**
 * La fecha del registro sigue al día de hoy mientras el usuario no elija otra.
 * Antes se fijaba al abrir la app: si quedaba abierta hasta el día siguiente,
 * el entrenamiento nuevo se sumaba al registro del día anterior.
 */
function refreshRegisterDate() {
    const input = document.getElementById('inputDate');
    if (!input || state.activeWorkout || input.dataset.userSet) return;
    const today = todayLocalISO();
    if (input.value !== today) {
        input.value = today;
        updateSuggestionsChips();
    }
}

function startWorkout() {
    if (state.activeWorkout) return;
    refreshRegisterDate();
    const dateInput = document.getElementById('inputDate');
    state.activeWorkout = {
        startTime: Date.now(),
        date: (dateInput && dateInput.value) || todayLocalISO(),
        exercises: []
    };
    localStorage.setItem('hypertrack_active_workout', JSON.stringify(state.activeWorkout));
    updateWorkoutPanelUI();
    startWorkoutTimerUI();
    if (state.currentUser) AdminService.track('workout_start');
    const sameDay = state.gymData.find(s => s.date === state.activeWorkout.date);
    UI.showToast(sameDay
        ? `Ya tienes un registro el ${formatDateLong(sameDay.date)}: lo que agregues se sumará a ese día.`
        : "Entrenamiento iniciado", "info");
}

function updateWorkoutPanelUI() {
    const startPanel = document.getElementById('startWorkoutPanel');
    const activePanel = document.getElementById('activeWorkoutPanel');
    if (state.activeWorkout) {
        startPanel?.classList.add('hidden');
        activePanel?.classList.remove('hidden');
    } else {
        startPanel?.classList.remove('hidden');
        activePanel?.classList.add('hidden');
    }
}

function startWorkoutTimerUI() {
    if (state.workoutTimerInterval) clearInterval(state.workoutTimerInterval);
    const display = document.getElementById('workoutTimerDisplay');

    const tick = () => {
        if (!state.activeWorkout) return;
        const diff = Math.floor((Date.now() - state.activeWorkout.startTime) / 1000);
        const h = String(Math.floor(diff / 3600)).padStart(2, '0');
        const m = String(Math.floor((diff % 3600) / 60)).padStart(2, '0');
        const s = String(diff % 60).padStart(2, '0');
        if (display) display.innerText = `${h}:${m}:${s}`;
    };

    tick();
    state.workoutTimerInterval = setInterval(tick, 1000);
}

function startRestTimer(seconds) {
    if (state.restTimerInterval) clearInterval(state.restTimerInterval);
    state.restTimeRemaining = seconds;
    updateRestTimerUI();

    const display = document.getElementById('restTimerDisplay');
    display?.classList.remove('text-gray-500');
    display?.classList.add('text-accent');

    state.restTimerInterval = setInterval(() => {
        state.restTimeRemaining--;
        updateRestTimerUI();

        if (state.restTimeRemaining <= 0) {
            clearInterval(state.restTimerInterval);
            display?.classList.remove('text-accent');
            display?.classList.add('text-gray-500');
            UI.showToast("¡Tiempo de descanso terminado!", "info");
        }
    }, 1000);
}

function stopRestTimer() {
    if (state.restTimerInterval) clearInterval(state.restTimerInterval);
    state.restTimeRemaining = 0;
    updateRestTimerUI();
    const display = document.getElementById('restTimerDisplay');
    display?.classList.remove('text-accent');
    display?.classList.add('text-gray-500');
}

function updateRestTimerUI() {
    const display = document.getElementById('restTimerDisplay');
    if (!display) return;
    const m = String(Math.floor(state.restTimeRemaining / 60)).padStart(2, '0');
    const s = String(state.restTimeRemaining % 60).padStart(2, '0');
    display.innerText = `${m}:${s}`;
}

function renderActiveWorkoutList() {
    const list = document.getElementById('activeWorkoutList');
    if (!list) return;

    if (!state.activeWorkout || state.activeWorkout.exercises.length === 0) {
        list.classList.add('hidden');
        list.innerHTML = '';
        return;
    }

    list.classList.remove('hidden');
    list.innerHTML = state.activeWorkout.exercises.map((ex, idx) => {
        const totalSets = ex.sets.length;
        return `
            <div class="flex justify-between items-center bg-card p-2.5 rounded-lg border border-gray-800 text-xs">
                <div class="flex items-center gap-2">
                    <span class="text-primary font-bold">#${idx + 1}</span>
                    <span class="font-semibold text-white">${escapeHTML(sanitizeText(ex.name, 40))}</span>
                    <span class="text-gray-400">(${totalSets} ${totalSets === 1 ? 'serie' : 'series'})</span>
                </div>
                <button type="button" onclick="window.appHandler.removeActiveWorkoutExercise(${idx})" class="text-gray-500 hover:text-danger p-1">
                    <i class="ph ph-trash text-sm"></i>
                </button>
            </div>
        `;
    }).join('');
}

function removeActiveWorkoutExercise(idx) {
    if (!state.activeWorkout) return;
    state.activeWorkout.exercises.splice(idx, 1);
    localStorage.setItem('hypertrack_active_workout', JSON.stringify(state.activeWorkout));
    renderActiveWorkoutList();
}

async function finishWorkout({ skipMergeCheck = false } = {}) {
    if (!state.activeWorkout) return;

    if (state.activeWorkout.exercises.length === 0) {
        if (confirm("No has añadido ejercicios. ¿Cancelar entrenamiento?")) {
            state.activeWorkout = null;
            localStorage.removeItem('hypertrack_active_workout');
            stopRestTimer();
            if (state.workoutTimerInterval) clearInterval(state.workoutTimerInterval);
            updateWorkoutPanelUI();
        }
        return;
    }

    const diff = Math.floor((Date.now() - state.activeWorkout.startTime) / 1000);
    const h = String(Math.floor(diff / 3600)).padStart(2, '0');
    const m = String(Math.floor((diff % 3600) / 60)).padStart(2, '0');
    const s = String(diff % 60).padStart(2, '0');
    // Más de 6 h abierto: casi seguro se olvidó cerrar; mejor sin duración que una falsa
    const durationStr = diff > 6 * 3600 ? '' : (h === '00' ? `${m}:${s}` : `${h}:${m}:${s}`);
    const date = state.activeWorkout.date;

    let session = state.gymData.find(s => s.date === date);
    if (session && !skipMergeCheck && !confirm(`Ya tienes un registro el ${formatDateLong(date)} (${sessionMuscles(session)}). ¿Sumar estos ejercicios a ese día?

Cancelar: el entrenamiento sigue abierto para que cambies la fecha en Registrar.`)) {
        return;
    }
    if (session) {
        session.exercises.push(...state.activeWorkout.exercises);
        if (!session.duration) session.duration = durationStr;
    } else {
        session = {
            date,
            duration: durationStr,
            exercises: state.activeWorkout.exercises
        };
        state.gymData.push(session);
    }

    // Persistir localmente siempre y en Supabase si hay sesión
    persistLocal();
    const synced = await saveSessionToCloud(session);
    if (state.currentUser) AdminService.track('workout_finish');

    state.activeWorkout = null;
    localStorage.removeItem('hypertrack_active_workout');
    if (state.workoutTimerInterval) clearInterval(state.workoutTimerInterval);
    const dateField = document.getElementById('inputDate');
    if (dateField) delete dateField.dataset.userSet;
    refreshRegisterDate();

    stopRestTimer();
    updateWorkoutPanelUI();

    const list = document.getElementById('activeWorkoutList');
    if (list) list.innerHTML = '';

    switchTab('history');
    if (!state.currentUser) {
        UI.showToast("Guardado solo en este dispositivo. Inicia sesión para respaldarlo.", "warning");
    } else if (synced) {
        UI.showToast("¡Entrenamiento guardado con éxito!", "success");
    }
}

// ==============================================================================
// 5. REGISTRO DE EJERCICIOS Y ASISTENTE GHOST
// ==============================================================================

function addSetRow() {
    const container = document.getElementById('setsContainer');
    if (!container) return;
    const rowCount = container.querySelectorAll('.set-group').length + 1;
    const div = document.createElement('div');
    div.className = "set-group mb-2";
    div.innerHTML = `
        <div class="flex items-center gap-1.5 sm:gap-2 set-row main-set">
            <span class="text-gray-500 font-bold w-6 text-center set-number flex-shrink-0 text-xs sm:text-sm">#${rowCount}</span>
            <div class="w-12 sm:w-20 flex-shrink-0">
                <input type="number" inputmode="numeric" placeholder="Reps" required min="1" class="w-full bg-dark border border-gray-700 rounded-lg p-2 text-white text-sm text-center focus:border-primary outline-none reps-input">
            </div>
            <span class="text-gray-500 text-xs flex-shrink-0">x</span>
            <div class="flex-1 min-w-0 flex items-stretch">
                <input type="number" inputmode="decimal" step="0.1" placeholder="Peso" required min="0" class="w-full min-w-0 bg-dark border border-gray-700 rounded-l-lg p-2 text-white text-sm focus:border-primary outline-none weight-input">
                <select class="w-11 sm:w-14 flex-shrink-0 bg-gray-800 border border-gray-700 border-l-0 text-white rounded-r-lg p-1 text-xs font-semibold outline-none focus:border-primary text-center unit-select">
                    <option value="kg">kg</option>
                    <option value="lbs">lbs</option>
                </select>
            </div>
            <button type="button" onclick="window.appHandler.addDropSet(this)" class="text-gray-400 hover:text-accent p-1 sm:p-1.5 flex-shrink-0" title="Añadir Drop Set"><i class="ph ph-arrow-bend-right-down text-lg"></i></button>
            <button type="button" onclick="this.closest('.set-group').remove(); window.appHandler.recalcSets()" class="text-gray-500 hover:text-danger p-1 sm:p-1.5 flex-shrink-0" title="Eliminar Serie"><i class="ph ph-trash text-lg"></i></button>
        </div>
        <div class="drop-sets-container flex flex-col gap-2 mt-2 pl-4 border-l-2 border-accent/30 ml-3 hidden"></div>
    `;
    container.appendChild(div);
}

function addDropSet(btn) {
    const group = btn.closest('.set-group');
    const container = group.querySelector('.drop-sets-container');
    container.classList.remove('hidden');

    const dropDiv = document.createElement('div');
    dropDiv.className = "flex items-center gap-1.5 sm:gap-2 set-row drop-set";
    dropDiv.innerHTML = `
        <span class="text-accent text-[10px] font-bold w-6 text-center flex-shrink-0">DS</span>
        <div class="w-12 sm:w-20 flex-shrink-0">
            <input type="number" inputmode="numeric" placeholder="Reps" required min="1" class="w-full bg-dark border border-accent/50 rounded-lg p-2 text-white text-sm text-center focus:border-accent outline-none reps-input">
        </div>
        <span class="text-gray-500 text-xs flex-shrink-0">x</span>
        <div class="flex-1 min-w-0 flex items-stretch">
            <input type="number" inputmode="decimal" step="0.1" placeholder="Peso" required min="0" class="w-full min-w-0 bg-dark border border-accent/50 rounded-l-lg p-2 text-white text-sm border-r-0 focus:border-accent outline-none weight-input">
            <select class="w-11 sm:w-14 flex-shrink-0 bg-gray-800 border border-accent/50 border-l-0 text-white rounded-r-lg p-1 text-xs font-semibold outline-none focus:border-accent text-center unit-select">
                <option value="kg">kg</option>
                <option value="lbs">lbs</option>
            </select>
        </div>
        <button type="button" onclick="this.parentElement.remove()" class="text-gray-500 hover:text-danger p-1 sm:p-1.5 flex-shrink-0"><i class="ph ph-x text-lg"></i></button>
    `;
    container.appendChild(dropDiv);
}

function recalcSets() {
    const container = document.getElementById('setsContainer');
    if (container) {
        container.querySelectorAll('.set-number').forEach((span, idx) => {
            span.innerText = '#' + (idx + 1);
        });
    }
}

function populateExerciseDatalist() {
    const datalist = document.getElementById('exerciseSuggestions');
    if (!datalist) return;

    const seen = new Set();
    const suggestions = [];

    // 1. Ejercicios de la rutina activa
    if (state.routineData) {
        const routineItems = Array.isArray(state.routineData.active)
            ? state.routineData.active
            : (state.routineData.active && typeof state.routineData.active === 'object'
                ? Object.values(state.routineData.active).flat()
                : []);

        routineItems.forEach(ex => {
            if (!ex || !ex.name) return;
            const cleanName = ex.name.trim();
            const norm = normalizeExerciseName(cleanName);
            if (norm && !seen.has(norm)) {
                seen.add(norm);
                suggestions.push({ name: cleanName, muscle: ex.muscle || '' });
            }
        });
    }

    // 2. Ejercicios de sesiones históricas (cronológicamente más recientes primero)
    if (Array.isArray(state.gymData)) {
        const sortedSessions = [...state.gymData].sort((a, b) => new Date(b.date) - new Date(a.date));
        sortedSessions.forEach(session => {
            (session.exercises || []).forEach(ex => {
                if (!ex || !ex.name) return;
                const cleanName = ex.name.trim();
                const norm = normalizeExerciseName(cleanName);
                if (norm && !seen.has(norm)) {
                    seen.add(norm);
                    suggestions.push({ name: cleanName, muscle: ex.muscle || '' });
                }
            });
        });
    }

    datalist.innerHTML = suggestions
        .map(item => `<option value="${escapeHTML(item.name)}">${escapeHTML(item.muscle ? item.muscle : '')}</option>`)
        .join('');
}

function checkGhostData(name) {
    const card = document.getElementById('ghostHistoryCard');
    if (!card) return;

    if (!name || typeof name !== 'string' || name.trim().length < 2) {
        card.classList.add('hidden');
        state.ghostSetsData = null;
        state.ghostMatchedExerciseName = null;
        state.ghostMatchedMuscle = null;
        return;
    }

    const queryRaw = name.trim();
    const queryNorm = normalizeExerciseName(queryRaw);
    if (!queryNorm || queryNorm.length < 2) {
        card.classList.add('hidden');
        state.ghostSetsData = null;
        return;
    }

    // Palabras vacías en español para tokenización
    const stopWords = new Set(['de', 'del', 'al', 'a', 'en', 'con', 'el', 'la', 'los', 'las', 'un', 'una', 'por', 'para', 'y', 'o']);
    const queryTokens = queryNorm
        .split(/[\s,./\-_+()]+/)
        .filter(t => t.length > 0 && !stopWords.has(t));

    const selectedMuscle = document.getElementById('inputMuscle')?.value || '';
    const selectedMuscleNorm = normalizeExerciseName(selectedMuscle);

    // Asegurar sesiones ordenadas por fecha descendente
    const sorted = [...(state.gymData || [])].sort((a, b) => new Date(b.date) - new Date(a.date));

    let bestMatch = null;
    let highestScore = 0;

    for (let sIdx = 0; sIdx < sorted.length; sIdx++) {
        const session = sorted[sIdx];
        const exercises = session.exercises || [];

        for (const ex of exercises) {
            if (!ex.name || !Array.isArray(ex.sets) || ex.sets.length === 0) continue;

            const candNorm = normalizeExerciseName(ex.name);
            if (!candNorm) continue;

            const candMuscleNorm = ex.muscle ? normalizeExerciseName(ex.muscle) : '';
            const candTokens = candNorm
                .split(/[\s,./\-_+()]+/)
                .filter(t => t.length > 0 && !stopWords.has(t));

            let score = 0;

            // 1. Coincidencia exacta
            if (candNorm === queryNorm) {
                score = 100;
            }
            // 2. Prefijo directo (ej: "press in" -> "press inclinado")
            else if (candNorm.startsWith(queryNorm)) {
                score = 85 + Math.min(10, Math.floor((queryNorm.length / candNorm.length) * 10));
            }
            // 3. El usuario escribió más palabras que el ejercicio registrado
            else if (queryNorm.startsWith(candNorm)) {
                score = 80;
            }
            // 4. Subcadena completa
            else if (candNorm.includes(queryNorm)) {
                score = 75;
            }
            // 5. Query contiene la subcadena candidata
            else if (queryNorm.includes(candNorm)) {
                score = 70;
            }
            // 6. Token matching inteligente de palabras clave
            else if (queryTokens.length > 0 && candTokens.length > 0) {
                let matchedTokens = 0;
                let exactTokens = 0;

                for (const qTok of queryTokens) {
                    if (candTokens.includes(qTok)) {
                        exactTokens++;
                        matchedTokens += 1;
                    } else if (candTokens.some(cTok => cTok.startsWith(qTok) || qTok.startsWith(cTok))) {
                        matchedTokens += 0.75;
                    }
                }

                const ratio = matchedTokens / queryTokens.length;
                if (ratio >= 0.99) {
                    score = 65 + (exactTokens * 5);
                } else if (ratio >= 0.5) {
                    score = 40 * ratio;
                }
            }

            if (score <= 0) continue;

            // Bonificación o penalización según el grupo muscular seleccionado en el formulario
            if (selectedMuscleNorm && candMuscleNorm) {
                if (selectedMuscleNorm === candMuscleNorm) {
                    score += 15;
                } else if (score < 90) {
                    score -= 15;
                }
            }

            // Bonificación por recencia (hasta +5 puntos para las 10 sesiones más recientes)
            const recencyBonus = Math.max(0, 10 - sIdx) * 0.5;
            const totalScore = score + recencyBonus;

            if (score === 100) {
                bestMatch = { ex, date: session.date, score: totalScore, isExact: true };
                highestScore = totalScore;
                break;
            }

            if (totalScore > highestScore) {
                highestScore = totalScore;
                bestMatch = { ex, date: session.date, score: totalScore, isExact: candNorm === queryNorm };
            }
        }

        if (bestMatch && bestMatch.isExact) break;
    }

    // Sin grupo elegido no aplica la bonificación de 15 puntos por grupo
    if (!bestMatch || highestScore < (selectedMuscleNorm ? 45 : 30)) {
        card.classList.add('hidden');
        state.ghostSetsData = null;
        state.ghostMatchedExerciseName = null;
        state.ghostMatchedMuscle = null;
        return;
    }

    const { ex: foundEx, date: foundDate, isExact } = bestMatch;

    state.ghostSetsData = JSON.parse(JSON.stringify(foundEx.sets));
    state.ghostMatchedExerciseName = foundEx.name;
    state.ghostMatchedMuscle = foundEx.muscle || '';

    // Calcular días transcurridos
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const sessionDate = new Date(foundDate + 'T00:00:00');
    const diffTime = today.getTime() - sessionDate.getTime();
    const daysAgo = Math.floor(diffTime / (1000 * 60 * 60 * 24));

    let dateBadge = '';
    if (daysAgo === 0) dateBadge = 'Hoy';
    else if (daysAgo === 1) dateBadge = 'Ayer';
    else if (daysAgo > 1) dateBadge = `Hace ${daysAgo} días`;
    else dateBadge = 'Próxima';

    const dateStr = sessionDate.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const dateTextEl = document.getElementById('ghostDateText');
    if (dateTextEl) {
        dateTextEl.innerText = `${dateBadge} (${dateStr})`;
    }

    // Nombre del ejercicio y badge
    const nameEl = document.getElementById('ghostExerciseName');
    if (nameEl) {
        nameEl.innerText = `${foundEx.name}${foundEx.muscle ? ' (' + foundEx.muscle + ')' : ''}`;
    }

    const matchBadgeEl = document.getElementById('ghostMatchBadge');
    if (matchBadgeEl) {
        if (isExact) {
            matchBadgeEl.className = "text-[10px] bg-accent/15 text-accent border border-accent/40 px-2 py-0.5 rounded font-semibold";
            matchBadgeEl.innerText = "Exacto";
        } else {
            matchBadgeEl.className = "text-[10px] bg-accent/20 text-accent border border-accent/40 px-2 py-0.5 rounded font-semibold";
            matchBadgeEl.innerText = "Similar";
        }
    }

    // Renderizado legible de series previas
    const setsContainerEl = document.getElementById('ghostSetsText');
    if (setsContainerEl) {
        const badges = foundEx.sets.map((s, idx) => {
            const unit = escapeHTML(s.unit || 'kg');
            const dsTag = s.isDropSet ? '<span class="text-accent font-bold ml-1 text-[10px]">DS</span>' : '';
            return `<span class="inline-flex items-center bg-dark px-2 py-1 rounded border border-gray-700/70 text-xs font-mono mr-1.5 mb-1.5">
                <span class="text-gray-400 mr-1.5">#${idx + 1}</span>
                <span class="font-bold text-white">${s.reps}</span><span class="text-gray-400 text-[10px] mx-0.5">x</span><span class="font-bold text-primary">${s.weight}</span><span class="text-gray-400 text-[10px] ml-0.5">${unit}</span>
                ${dsTag}
            </span>`;
        });
        setsContainerEl.innerHTML = `<div class="flex flex-wrap items-center">${badges.join('')}</div>`;
    }

    // Top Set con la unidad correspondiente (kg o lbs)
    let maxW = 0, maxR = 0, maxUnit = 'kg';
    foundEx.sets.forEach(s => {
        const w = Number(s.weight) || 0;
        if (w > maxW) {
            maxW = w;
            maxR = s.reps;
            maxUnit = s.unit || 'kg';
        }
    });
    const maxTextEl = document.getElementById('ghostMaxText');
    if (maxTextEl) {
        maxTextEl.innerText = `${maxW} ${maxUnit} × ${maxR}`;
    }

    card.classList.remove('hidden');
}

function applyGhostExerciseName() {
    if (state.ghostMatchedExerciseName) {
        const inputName = document.getElementById('inputName');
        if (inputName) {
            inputName.value = state.ghostMatchedExerciseName;
            syncMuscleWithName();
            checkGhostData(state.ghostMatchedExerciseName);
            UI.showToast(`Nombre actualizado a "${state.ghostMatchedExerciseName}"`, "info");
        }
    }
}

function copyGhostSets() {
    if (!state.ghostSetsData || state.ghostSetsData.length === 0) {
        UI.showToast("No hay series previas disponibles para copiar", "warning");
        return;
    }

    // Autocompletar nombre y grupo si el usuario escribió un término parcial
    if (state.ghostMatchedExerciseName) {
        const inputName = document.getElementById('inputName');
        if (inputName) inputName.value = state.ghostMatchedExerciseName;
        syncMuscleWithName();
    }

    const container = document.getElementById('setsContainer');
    if (!container) return;
    container.innerHTML = '';

    state.ghostSetsData.forEach((s) => {
        if (!s.isDropSet) {
            addSetRow();
            const rows = container.querySelectorAll('.set-group');
            const lastRow = rows[rows.length - 1];
            if (!lastRow) return;
            const wInput = lastRow.querySelector('.weight-input');
            const uSelect = lastRow.querySelector('.unit-select');
            const repsInput = lastRow.querySelector('.reps-input');
            if (wInput) wInput.value = s.weight;
            if (uSelect) uSelect.value = s.unit || 'kg';
            if (repsInput) {
                repsInput.value = '';
                repsInput.placeholder = s.reps;
            }
        } else {
            const rows = container.querySelectorAll('.set-group');
            if (rows.length === 0) return;
            const lastRow = rows[rows.length - 1];
            const dsBtn = lastRow.querySelector('button[title="Añadir Drop Set"]');
            if (dsBtn) {
                addDropSet(dsBtn);
                const dsContainer = lastRow.querySelector('.drop-sets-container');
                const dsRows = dsContainer.querySelectorAll('.drop-set');
                const lastDsRow = dsRows[dsRows.length - 1];
                if (!lastDsRow) return;
                const wInput = lastDsRow.querySelector('.weight-input');
                const uSelect = lastDsRow.querySelector('.unit-select');
                const repsInput = lastDsRow.querySelector('.reps-input');
                if (wInput) wInput.value = s.weight;
                if (uSelect) uSelect.value = s.unit || 'kg';
                if (repsInput) {
                    repsInput.value = '';
                    repsInput.placeholder = s.reps;
                }
            }
        }
    });

    recalcSets();
    const exName = state.ghostMatchedExerciseName || 'ejercicio';
    UI.showToast(`Cargas de "${exName}" precargadas`, "success");
}

/** Entrenamiento que quedó abierto desde otro día (más de 12 h y con fecha distinta a hoy). */
function isStaleWorkout(w = state.activeWorkout) {
    return Boolean(w) && w.date !== todayLocalISO() && Date.now() - (w.startTime || 0) > 12 * 3600 * 1000;
}

/** Músculos de un día ya registrado, para que el usuario reconozca de qué sesión se trata. */
function sessionMuscles(session) {
    return [...new Set((session?.exercises || []).map(e => e.muscle).filter(Boolean))].join(', ') || 'sin grupo';
}

async function handleAddSubmit(e) {
    e.preventDefault();

    if (isStaleWorkout()) {
        const old = formatDateLong(state.activeWorkout.date);
        if (confirm(`Tienes un entrenamiento abierto desde el ${old}. ¿Lo guardo en ese día y empiezo uno nuevo hoy con este ejercicio?

Cancelar: este ejercicio se suma al del ${old}.`)) {
            await finishWorkout({ skipMergeCheck: true });
            const input = document.getElementById('inputDate');
            if (input) delete input.dataset.userSet;
            refreshRegisterDate();
        }
    }

    if (!state.activeWorkout) {
        startWorkout();
    }

    const date = document.getElementById('inputDate')?.value;
    const muscle = document.getElementById('inputMuscle')?.value;
    const name = sanitizeText(document.getElementById('inputName')?.value, 100);
    const note = sanitizeText(document.getElementById('inputNote')?.value, 500);

    const sets = [];
    document.querySelectorAll('#setsContainer .set-group').forEach(group => {
        const mainRow = group.querySelector('.main-set');
        if (mainRow) {
            const r = parseInt(mainRow.querySelector('.reps-input').value, 10);
            const w = parseFloat(mainRow.querySelector('.weight-input').value);
            const u = mainRow.querySelector('.unit-select').value;
            if (!isNaN(r) && !isNaN(w)) sets.push({ reps: r, weight: w, unit: u, isDropSet: false });
        }
        const dropRows = group.querySelectorAll('.drop-set');
        dropRows.forEach(dropRow => {
            const r = parseInt(dropRow.querySelector('.reps-input').value, 10);
            const w = parseFloat(dropRow.querySelector('.weight-input').value);
            const u = dropRow.querySelector('.unit-select').value;
            if (!isNaN(r) && !isNaN(w)) sets.push({ reps: r, weight: w, unit: u, isDropSet: true });
        });
    });

    if (sets.length === 0) {
        alert("Debes añadir al menos una serie con peso y repeticiones.");
        return;
    }

    const exData = { name, muscle, sets };
    if (note) exData.note = note;

    state.activeWorkout.exercises.push(exData);
    if (date) state.activeWorkout.date = date;
    localStorage.setItem('hypertrack_active_workout', JSON.stringify(state.activeWorkout));

    renderActiveWorkoutList();

    // Resetear formulario
    const inputName = document.getElementById('inputName');
    const inputNote = document.getElementById('inputNote');
    if (inputName) inputName.value = '';
    if (inputNote) inputNote.value = '';
    resetMuscleChoice(); // si no, el siguiente ejercicio heredaba el grupo del anterior

    const setsContainer = document.getElementById('setsContainer');
    if (setsContainer) {
        setsContainer.innerHTML = '';
        addSetRow();
    }

    document.getElementById('ghostHistoryCard')?.classList.add('hidden');
    state.ghostSetsData = null;
    state.ghostMatchedExerciseName = null;
    state.ghostMatchedMuscle = null;
    populateExerciseDatalist();

    UI.showToast("Ejercicio añadido a la sesión actual", "success");
}

function updateSuggestionsChips() {
    const inputDate = document.getElementById('inputDate');
    const container = document.getElementById('suggestionsContainer');
    const list = document.getElementById('suggestionsList');
    if (!inputDate || !container || !list) return;

    const dateVal = inputDate.value;
    if (!dateVal) return;

    const dateObj = new Date(dateVal + 'T00:00:00');
    const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const dayName = dayNames[dateObj.getDay()];

    const dayRoutine = (state.routineData.active || []).filter(e => e.day === dayName);

    if (dayRoutine.length === 0) {
        container.classList.add('hidden');
        list.innerHTML = '';
        return;
    }

    container.classList.remove('hidden');
    list.innerHTML = dayRoutine.map(ex => `
        <button type="button" data-suggest-name="${escapeHTML(ex.name)}" data-suggest-muscle="${escapeHTML(ex.muscle)}" class="bg-primary/20 hover:bg-primary/40 text-primary border border-primary/40 rounded-lg px-3 py-1.5 text-xs font-semibold flex items-center gap-1 transition-colors">
            <i class="ph ph-plus"></i> ${escapeHTML(sanitizeText(ex.name, 40))}
        </button>
    `).join('');
}

function loadSuggestion(name, muscle) {
    const inputName = document.getElementById('inputName');
    const inputMuscle = document.getElementById('inputMuscle');
    if (inputName) inputName.value = name;
    // Si ya eligió un grupo a mano se respeta; syncMuscleWithName avisa si no coincide
    if (inputMuscle && !state.muscleTouched) inputMuscle.value = muscle;
    syncMuscleWithName();
    checkGhostData(name);
}

/** Olvida el grupo elegido: cada ejercicio empieza sin grupo. */
function resetMuscleChoice() {
    state.muscleTouched = false;
    const inputMuscle = document.getElementById('inputMuscle');
    if (inputMuscle) inputMuscle.value = '';
    document.getElementById('muscleHint')?.classList.add('hidden');
}

/** Propone el grupo habitual del ejercicio sin pisar el que el usuario eligió. */
function syncMuscleWithName() {
    const name = document.getElementById('inputName')?.value || '';
    const inputMuscle = document.getElementById('inputMuscle');
    const hint = document.getElementById('muscleHint');
    if (!inputMuscle || !hint) return;

    const known = knownMuscle(name, state.gymData, state.routineData);
    if (!state.muscleTouched) inputMuscle.value = known || '';

    const chosen = inputMuscle.value;
    const conflict = Boolean(known && chosen && known !== chosen);
    hint.classList.toggle('hidden', !conflict);
    if (!conflict) return;
    document.getElementById('muscleHintText').textContent = `Tienes "${sanitizeText(name, 60)}" como ${known}, pero elegiste ${chosen}.`;
    document.getElementById('btnUseKnownMuscle').textContent = `Usar ${known}`;
    document.getElementById('btnReclassify').textContent = `Cambiarlo a ${chosen} en todo`;
}

function useKnownMuscle() {
    state.muscleTouched = false;
    syncMuscleWithName();
    checkGhostData(document.getElementById('inputName')?.value);
}

async function reclassifyCurrent() {
    const name = sanitizeText(document.getElementById('inputName')?.value, 100);
    const muscle = document.getElementById('inputMuscle')?.value;
    if (!name || !muscle) return;
    await applyUnify([normalizeExerciseName(name)], name, muscle);
    syncMuscleWithName();
}

// ==============================================================================
// 5b. REVISOR DE EJERCICIOS
// ==============================================================================

const dismissedKey = () => `ferro_review_dismissed_${state.currentUser?.id || 'local'}`;
function getDismissed() {
    try { return new Set(JSON.parse(localStorage.getItem(dismissedKey())) || []); } catch { return new Set(); }
}

function renderExerciseReview() {
    if (!state.dataLoaded) {
        Panels.renderMessage('exerciseReview', 'Inicia sesión y espera a que carguen tus datos para revisarlos.');
        return;
    }
    const dismissed = getDismissed();
    Panels.renderExerciseReview(
        findIssues(state.gymData, state.routineData).filter(i => !dismissed.has(i.id)),
        buildCatalog(state.gymData, state.routineData),
        state.reviewSelected,
        Boolean(state.reviewUndo),
        state.reviewLimit
    );
}

/** Sube solo lo modificado. Lanza error si algo falla. */
async function pushReviewChanges(sessions, routine, dates, routineChanged) {
    const changed = sessions.filter(s => dates.includes(s.date));
    await WorkoutsService.saveBatchSessions(changed, state.currentUser.id);
    if (routineChanged) await WorkoutsService.saveRoutine(routine, state.currentUser.id);
}

async function commitReview(next, previous, message) {
    state.reviewBusy = true;
    const ok = await syncCloud(
        () => pushReviewChanges(next.sessions, next.routine, next.changedDates, next.routineChanged),
        'No se pudo guardar el cambio. Tus datos siguen como estaban.'
    );
    if (ok) {
        state.gymData = next.sessions;
        state.routineData = next.routine;
        state.reviewUndo = previous;
        state.reviewSelected.clear();
        if (next.unified && state.activeWorkout) {
            const { keys, name, muscle } = next.unified;
            state.activeWorkout.exercises.forEach(ex => {
                if (keys.includes(normalizeExerciseName(ex.name))) Object.assign(ex, { name, muscle });
            });
            localStorage.setItem('hypertrack_active_workout', JSON.stringify(state.activeWorkout));
            renderActiveWorkoutList();
        }
        persistLocal();
        populateExerciseDatalist();
        UI.showToast(message, 'success');
    } else {
        // Pudo guardarse una parte: se intenta dejar la nube como estaba
        await syncCloud(
            () => pushReviewChanges(state.gymData, state.routineData, next.changedDates, next.routineChanged),
            'El cambio pudo quedar a medias en la nube. Vuelve a intentarlo con conexión.'
        );
    }
    state.reviewBusy = false;
    refreshActiveView();
    return ok;
}

async function applyUnify(keys, name, muscle) {
    if (state.reviewBusy) return false;
    if (!state.currentUser || !state.dataLoaded) {
        UI.showToast('Necesitas sesión iniciada y tus datos cargados', 'warning');
        return false;
    }
    // Si el nombre final ya existe, ese ejercicio también se incluye para no dejar dos grupos
    const finalKey = normalizeExerciseName(name);
    const allKeys = [...new Set([...keys, finalKey])];
    const next = unifyExercises(state.gymData, state.routineData, allKeys, name, muscle);
    next.unified = { keys: allKeys, name, muscle };
    if (!next.changedDates.length && !next.routineChanged) {
        UI.showToast('No había nada que cambiar', 'info');
        return true;
    }
    const parts = [];
    if (next.changedDates.length) parts.push(`${next.changedDates.length} ${next.changedDates.length === 1 ? 'sesión' : 'sesiones'} del historial`);
    if (next.routineChanged) parts.push('tu rutina');
    if (!confirm(`Quedará como "${name}" (${muscle}) en ${parts.join(' y ')}. ¿Continuar?`)) return false;

    const previous = {
        sessions: state.gymData.filter(s => next.changedDates.includes(s.date)).map(s => JSON.parse(JSON.stringify(s))),
        routine: next.routineChanged ? JSON.parse(JSON.stringify(state.routineData)) : null
    };
    return commitReview(next, previous, 'Ejercicio actualizado');
}

async function undoReview() {
    const undo = state.reviewUndo;
    if (!undo || state.reviewBusy) return;
    if (!confirm('Esas sesiones y tu rutina volverán a como estaban antes del cambio (se pierde lo que editaras en ellas después). ¿Continuar?')) return;
    const restored = new Map(undo.sessions.map(s => [s.date, s]));
    await commitReview({
        sessions: state.gymData.map(s => restored.get(s.date) || s),
        routine: undo.routine || state.routineData,
        changedDates: state.gymData.map(s => s.date).filter(d => restored.has(d)),
        routineChanged: Boolean(undo.routine)
    }, null, 'Cambio deshecho');
}

function handleReviewClick(e) {
    const box = e.target.closest('[data-review-keys]');
    if (e.target.closest('[data-review-more]')) {
        state.reviewLimit += 5;
        renderExerciseReview();
        return;
    }
    if (e.target.closest('[data-review-undo]')) undoReview();
    else if (box && e.target.closest('[data-review-apply]')) {
        const name = sanitizeText(box.querySelector('.rv-name').value, 100);
        if (!name) return UI.showToast('El ejercicio necesita un nombre', 'warning');
        applyUnify(JSON.parse(box.dataset.reviewKeys), name, box.querySelector('.rv-muscle').value);
    } else if (box && e.target.closest('[data-review-dismiss]')) {
        const dismissed = getDismissed().add(box.dataset.reviewId);
        try { localStorage.setItem(dismissedKey(), JSON.stringify([...dismissed])); } catch { /* sin almacenamiento */ }
        renderExerciseReview();
    }
}

function handleReviewPick(e) {
    const key = e.target.dataset?.reviewPick;
    if (!key) return;
    if (e.target.checked) state.reviewSelected.add(key); else state.reviewSelected.delete(key);
    const scroll = e.target.closest('.overflow-y-auto')?.scrollTop || 0;
    const wasOpen = e.target.closest('details')?.open;
    renderExerciseReview();
    const details = document.querySelector('#exerciseReview details');
    if (details && wasOpen) details.open = true;
    const list = document.querySelector('#exerciseReview .overflow-y-auto');
    if (list) list.scrollTop = scroll;
}

// ==============================================================================
// 5c. BUZÓN Y SUPERADMIN
// ==============================================================================

async function loadMyFeedback() {
    if (!state.currentUser) return Panels.renderMessage('feedbackList', 'Inicia sesión para usar el buzón.');
    const uid = state.currentUser.id;
    try {
        const list = await FeedbackService.fetch(uid);
        if (state.currentUser?.id === uid) Panels.renderMyFeedback(list);
    } catch (err) {
        console.warn('Buzón no disponible', err);
        Panels.renderMessage('feedbackList', 'No se pudo cargar el buzón. Revisa tu conexión e inténtalo de nuevo.');
    }
}

async function handleFeedbackSubmit(e) {
    e.preventDefault();
    if (!state.currentUser) return openAuthModal('login');
    const val = id => document.getElementById(id).value.trim();
    const oneLine = id => val(id).replace(/\s*\n+\s*/g, ' · ');
    const story = { kind: val('fbKind'), area: val('fbArea'), as_a: val('fbAs'), i_want: oneLine('fbWant'), so_that: oneLine('fbSo'), criteria: oneLine('fbCriteria') };
    if (!story.as_a || story.i_want.length < 5 || story.so_that.length < 5) {
        return UI.showToast('Completa "Como", "Quiero" y "Para"', 'warning');
    }
    const btn = document.getElementById('btnFeedbackSubmit');
    btn.disabled = true;
    try {
        await FeedbackService.create(story);
        e.target.reset();
        UI.showToast('Recibido. Puedes seguir su estado aquí.', 'success');
        await loadMyFeedback();
    } catch (err) {
        console.warn('No se pudo enviar al buzón', err);
        UI.showToast('No se pudo enviar. Tu texto sigue aquí; inténtalo de nuevo.', 'error');
    } finally {
        btn.disabled = false;
    }
}

/** Usuarios que cuentan en el panel: por defecto sin las cuentas de superadmin (las tuyas). */
function visibleAdminUsers() {
    const withAdmins = document.getElementById('adminShowAdmins')?.checked;
    return withAdmins ? state.adminUsers : state.adminUsers.filter(u => !u.is_admin);
}

function renderAdminUsers() {
    if (!state.isAdmin) return;
    const users = visibleAdminUsers();
    Panels.renderAdminSummary(users, state.adminUsage);
    Panels.renderAdminUsers(users, {
        search: document.getElementById('adminSearch')?.value,
        status: state.adminFilter,
        sort: document.getElementById('adminSort')?.value,
        limit: state.adminUserLimit
    });
}

function renderAdminFeedback() {
    if (!state.isAdmin) return;
    Panels.renderAdminFeedback(state.adminFeedback, state.adminUsers, state.feedbackFilter);
    Panels.renderAdminTabs(state.adminTab, state.adminFeedback);
}

/** Usuarios, Buzón y Uso en pestañas: cada lista larga queda en su propio apartado. */
function switchAdminTab(tab) {
    state.adminTab = tab;
    document.querySelectorAll('[data-admin-pane]').forEach(el => el.classList.toggle('hidden', el.dataset.adminPane !== tab));
    Panels.renderAdminTabs(tab, state.adminFeedback);
}

/** Cambiar búsqueda, orden o filtro vuelve a la primera página. */
function resetAdminUsers() {
    state.adminUserLimit = 10;
    renderAdminUsers();
}

async function loadAdmin() {
    if (!state.isAdmin) return Panels.renderMessage('adminUsers', 'Esta sección es solo para el superadmin.');
    try {
        const [users, usage, feedback] = await Promise.all([AdminService.fetchUsers(), AdminService.fetchUsage(), FeedbackService.fetch()]);
        if (!state.isAdmin) return;
        state.adminUsers = users;
        state.adminUsage = usage;
        state.adminFeedback = feedback;
        renderAdminUsers();
        renderAdminFeedback();
        switchAdminTab(state.adminTab);
    } catch (err) {
        console.warn('Panel de superadmin no disponible', err);
        Panels.renderMessage('adminUsers', `No se pudo cargar el panel: ${err.message}`);
    }
}

async function handleAdminFeedbackClick(e) {
    const btn = e.target.closest('[data-save-feedback]');
    if (!btn) return;
    const card = btn.closest('[data-feedback-id]');
    btn.disabled = true;
    try {
        await FeedbackService.update(card.dataset.feedbackId, card.querySelector('.fb-status').value, card.querySelector('.fb-reply').value);
        UI.showToast('Historia actualizada', 'success');
        state.adminFeedback = await FeedbackService.fetch();
        renderAdminFeedback();
    } catch (err) {
        console.warn('No se pudo actualizar la historia', err);
        UI.showToast('No se pudo guardar el cambio', 'error');
        btn.disabled = false;
    }
}

// ==============================================================================
// 6. EDICIÓN Y BORRADO DE REGISTROS
// ==============================================================================

function editDuration(date) {
    const session = state.gymData.find(s => s.date === date);
    if (!session) return;
    const current = session.duration || '';
    const newDur = prompt("Ingresa el tiempo del entrenamiento (HH:MM:SS o MM:SS):", current);

    if (newDur !== null) {
        const trimmed = newDur.trim();
        if (trimmed === '') {
            delete session.duration;
        } else {
            const sanitized = sanitizeDuration(trimmed);
            if (sanitized) {
                session.duration = sanitized;
            } else {
                alert("Formato de tiempo inválido. Usa HH:MM:SS o MM:SS (ej: 01:15:00 o 45:00)");
                return;
            }
        }

        persistLocal();
        refreshActiveView();
        saveSessionToCloud(session)
            .then(ok => ok && UI.showToast("Tiempo actualizado", "success"));
    }
}

function openEditDateModal(date) {
    state.editingSessionDate = date;
    const modal = document.getElementById('editDateModal');
    const input = document.getElementById('editDateInput');
    const oldVal = document.getElementById('editDateOldValue');
    if (modal && input && oldVal) {
        input.value = date;
        oldVal.value = date;
        modal.classList.remove('hidden');
    }
}

function closeEditDateModal() {
    const modal = document.getElementById('editDateModal');
    if (modal) modal.classList.add('hidden');
}

async function saveEditDate() {
    const oldDate = state.editingSessionDate;
    const newDate = document.getElementById('editDateInput')?.value;

    if (!newDate || newDate === oldDate) {
        closeEditDateModal();
        return;
    }

    const oldIndex = state.gymData.findIndex(s => s.date === oldDate);
    if (oldIndex === -1) return;

    const existingIndex = state.gymData.findIndex(s => s.date === newDate);
    if (existingIndex > -1 && !confirm(`Ya tienes un registro el ${formatDateLong(newDate)} (${sessionMuscles(state.gymData[existingIndex])}). Las dos sesiones quedarán juntas en ese día. ¿Continuar?`)) {
        return;
    }
    if (existingIndex > -1) {
        // Fusionar sesiones del mismo día
        state.gymData[existingIndex].exercises.push(...state.gymData[oldIndex].exercises);
        if (!state.gymData[existingIndex].duration && state.gymData[oldIndex].duration) {
            state.gymData[existingIndex].duration = state.gymData[oldIndex].duration;
        }
        state.gymData.splice(oldIndex, 1);
    } else {
        state.gymData[oldIndex].date = newDate;
    }

    const ok = await syncCloud(async () => {
        // Guardar primero la nueva fecha y luego borrar la anterior: si falla a mitad no se pierden datos
        const targetSession = state.gymData.find(s => s.date === newDate);
        if (targetSession) {
            await WorkoutsService.saveSingleSession(targetSession, state.currentUser.id);
        }
        setPendingDates(getPendingDates().filter(d => d !== oldDate));
        await WorkoutsService.deleteSession(oldDate, state.currentUser.id);
    }, "Error al actualizar la fecha en la nube");

    persistLocal();
    closeEditDateModal();
    refreshActiveView();
    if (ok) UI.showToast("Fecha actualizada", "success");
}

function openEditExerciseModal(date, index) {
    state.editingSessionDate = date;
    state.editingExerciseIndex = index;

    const session = state.gymData.find(s => s.date === date);
    if (!session || !session.exercises[index]) return;
    const ex = session.exercises[index];

    const content = document.getElementById('editModalContent');
    if (!content) return;

    let setsHtml = '';
    let groupNum = 0;
    const closeGroup = () => `</div>
                    <button type="button" onclick="window.appHandler.addEditDropSet(this)" class="text-xs text-accent mt-1 ml-3 font-semibold"><i class="ph ph-plus"></i> Drop Set</button>
                </div>`;

    ex.sets.forEach((s) => {
        // Un drop set sin serie principal previa se trata como serie principal para no perderlo
        if (!s.isDropSet || groupNum === 0) {
            if (groupNum > 0) setsHtml += closeGroup();
            groupNum++;
            setsHtml += `
                <div class="set-group mb-2 border-b border-gray-800/50 pb-2">
                    <div class="flex items-center gap-1.5 sm:gap-2 mb-2 edit-set-row main-set">
                        <span class="text-gray-500 font-bold w-6 text-center edit-set-number flex-shrink-0 text-xs sm:text-sm">#${groupNum}</span>
                        <div class="w-12 sm:w-20 flex-shrink-0">
                            <input type="number" inputmode="numeric" value="${s.reps}" placeholder="Reps" required min="1" class="w-full bg-dark border border-gray-700 rounded-lg p-2 text-white text-sm text-center edit-reps outline-none focus:border-primary">
                        </div>
                        <span class="text-gray-500 text-xs flex-shrink-0">x</span>
                        <div class="flex-1 min-w-0 flex items-stretch">
                            <input type="number" inputmode="decimal" step="0.1" value="${s.weight}" placeholder="Peso" required min="0" class="w-full min-w-0 bg-dark border border-gray-700 rounded-l-lg p-2 text-white text-sm border-r-0 edit-weight outline-none focus:border-primary">
                            <select class="w-11 sm:w-14 flex-shrink-0 bg-gray-800 border border-gray-700 border-l-0 text-white rounded-r-lg p-1 text-xs font-semibold edit-unit outline-none focus:border-primary text-center">
                                <option value="kg" ${s.unit === 'kg' ? 'selected' : ''}>kg</option>
                                <option value="lbs" ${s.unit === 'lbs' ? 'selected' : ''}>lbs</option>
                            </select>
                        </div>
                        <button type="button" onclick="this.closest('.set-group').remove()" class="text-gray-500 hover:text-danger p-1 sm:p-1.5 flex-shrink-0"><i class="ph ph-trash text-lg"></i></button>
                    </div>
                    <div class="drop-sets-container flex flex-col gap-2 pl-4 border-l-2 border-accent/30 ml-3">
            `;
        } else {
            setsHtml += `
                <div class="flex items-center gap-1.5 sm:gap-2 edit-set-row drop-set mb-2">
                    <span class="text-accent text-[10px] font-bold w-6 text-center flex-shrink-0">DS</span>
                    <div class="w-12 sm:w-20 flex-shrink-0">
                        <input type="number" inputmode="numeric" value="${s.reps}" placeholder="Reps" required min="1" class="w-full bg-dark border border-accent/50 rounded-lg p-2 text-white text-sm text-center edit-reps outline-none focus:border-accent">
                    </div>
                    <span class="text-gray-500 text-xs flex-shrink-0">x</span>
                    <div class="flex-1 min-w-0 flex items-stretch">
                        <input type="number" inputmode="decimal" step="0.1" value="${s.weight}" placeholder="Peso" required min="0" class="w-full min-w-0 bg-dark border border-accent/50 rounded-l-lg p-2 text-white text-sm border-r-0 edit-weight outline-none focus:border-accent">
                        <select class="w-11 sm:w-14 flex-shrink-0 bg-gray-800 border border-accent/50 border-l-0 text-white rounded-r-lg p-1 text-xs font-semibold edit-unit outline-none focus:border-accent text-center">
                            <option value="kg" ${s.unit === 'kg' ? 'selected' : ''}>kg</option>
                            <option value="lbs" ${s.unit === 'lbs' ? 'selected' : ''}>lbs</option>
                        </select>
                    </div>
                    <button type="button" onclick="this.parentElement.remove()" class="text-gray-500 hover:text-danger p-1 sm:p-1.5 flex-shrink-0"><i class="ph ph-x text-lg"></i></button>
                </div>
            `;
        }
    });

    if (groupNum > 0) setsHtml += closeGroup();

    content.innerHTML = `
        <div class="space-y-4">
            <div>
                <label class="block text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">Nombre del Ejercicio</label>
                <input type="text" id="editExerciseName" value="${escapeHTML(ex.name)}" class="w-full bg-dark border border-gray-700 rounded-lg p-3 text-white focus:border-primary outline-none">
            </div>
            <div>
                <label class="block text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">Grupo Muscular</label>
                <select id="editExerciseMuscle" class="w-full bg-dark border border-gray-700 rounded-lg p-3 text-white focus:border-primary outline-none">
                    ${[...new Set([...MUSCLE_GROUPS, ex.muscle || 'General'])].map(m => `<option value="${escapeHTML(m)}" ${m === (ex.muscle || 'General') ? 'selected' : ''}>${escapeHTML(m)}</option>`).join('')}
                </select>
            </div>
            <div>
                <label for="editExerciseDate" class="block text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">Fecha</label>
                <input type="date" id="editExerciseDate" value="${escapeHTML(date)}" max="${todayLocalISO()}" class="w-full bg-dark border border-gray-700 rounded-lg p-3 text-white focus:border-primary outline-none">
                <p class="text-xs text-gray-500 mt-1">Cámbiala para mover solo este ejercicio a otro día.</p>
            </div>
            <div>
                <label class="block text-xs font-bold text-gray-400 uppercase tracking-wider mb-2">Notas</label>
                <textarea id="editNote" rows="2" class="w-full bg-dark border border-gray-700 rounded-lg p-3 text-white focus:border-primary outline-none resize-none">${escapeHTML(ex.note || '')}</textarea>
            </div>
            <div>
                <div class="flex justify-between items-center mb-2">
                    <label class="text-xs font-bold text-gray-400 uppercase tracking-wider">Series y Drop Sets</label>
                    <button type="button" onclick="window.appHandler.addEditSetRow()" class="text-xs text-primary hover:text-primary-300 font-semibold"><i class="ph ph-plus"></i> Serie</button>
                </div>
                <div id="editSetsContainer" class="space-y-2 max-h-60 overflow-y-auto pr-1">
                    ${setsHtml}
                </div>
            </div>
        </div>
    `;

    document.getElementById('editExerciseModal')?.classList.remove('hidden');
}

function closeEditExerciseModal() {
    document.getElementById('editExerciseModal')?.classList.add('hidden');
}

function addEditSetRow() {
    const container = document.getElementById('editSetsContainer');
    if (!container) return;
    const rowCount = container.querySelectorAll('.set-group').length + 1;
    const div = document.createElement('div');
    div.className = "set-group mb-2 border-b border-gray-800/50 pb-2";
    div.innerHTML = `
        <div class="flex items-center gap-1.5 sm:gap-2 mb-2 edit-set-row main-set">
            <span class="text-gray-500 font-bold w-6 text-center edit-set-number flex-shrink-0 text-xs sm:text-sm">#${rowCount}</span>
            <div class="w-12 sm:w-20 flex-shrink-0">
                <input type="number" inputmode="numeric" placeholder="Reps" required min="1" class="w-full bg-dark border border-gray-700 rounded-lg p-2 text-white text-sm text-center edit-reps outline-none focus:border-primary">
            </div>
            <span class="text-gray-500 text-xs flex-shrink-0">x</span>
            <div class="flex-1 min-w-0 flex items-stretch">
                <input type="number" inputmode="decimal" step="0.1" placeholder="Peso" required min="0" class="w-full min-w-0 bg-dark border border-gray-700 rounded-l-lg p-2 text-white text-sm border-r-0 edit-weight outline-none focus:border-primary">
                <select class="w-11 sm:w-14 flex-shrink-0 bg-gray-800 border border-gray-700 border-l-0 text-white rounded-r-lg p-1 text-xs font-semibold edit-unit outline-none focus:border-primary text-center">
                    <option value="kg">kg</option>
                    <option value="lbs">lbs</option>
                </select>
            </div>
            <button type="button" onclick="this.closest('.set-group').remove()" class="text-gray-500 hover:text-danger p-1 sm:p-1.5 flex-shrink-0"><i class="ph ph-trash text-lg"></i></button>
        </div>
        <div class="drop-sets-container flex flex-col gap-2 pl-4 border-l-2 border-accent/30 ml-3 hidden"></div>
        <button type="button" onclick="window.appHandler.addEditDropSet(this)" class="text-xs text-accent mt-1 ml-3 font-semibold"><i class="ph ph-plus"></i> Drop Set</button>
    `;
    container.appendChild(div);
}

function addEditDropSet(btn) {
    const container = btn.parentElement.querySelector('.drop-sets-container');
    container.classList.remove('hidden');
    const dropDiv = document.createElement('div');
    dropDiv.className = "flex items-center gap-1.5 sm:gap-2 edit-set-row drop-set mb-2";
    dropDiv.innerHTML = `
        <span class="text-accent text-[10px] font-bold w-6 text-center flex-shrink-0">DS</span>
        <div class="w-12 sm:w-20 flex-shrink-0">
            <input type="number" inputmode="numeric" placeholder="Reps" required min="1" class="w-full bg-dark border border-accent/50 rounded-lg p-2 text-white text-sm text-center edit-reps outline-none focus:border-accent">
        </div>
        <span class="text-gray-500 text-xs flex-shrink-0">x</span>
        <div class="flex-1 min-w-0 flex items-stretch">
            <input type="number" inputmode="decimal" step="0.1" placeholder="Peso" required min="0" class="w-full min-w-0 bg-dark border border-accent/50 rounded-l-lg p-2 text-white text-sm border-r-0 edit-weight outline-none focus:border-accent">
            <select class="w-11 sm:w-14 flex-shrink-0 bg-gray-800 border border-accent/50 border-l-0 text-white rounded-r-lg p-1 text-xs font-semibold edit-unit outline-none focus:border-accent text-center">
                <option value="kg">kg</option>
                <option value="lbs">lbs</option>
            </select>
        </div>
        <button type="button" onclick="this.parentElement.remove()" class="text-gray-500 hover:text-danger p-1 sm:p-1.5 flex-shrink-0"><i class="ph ph-x text-lg"></i></button>
    `;
    container.appendChild(dropDiv);
}

async function saveEditExercise() {
    const session = state.gymData.find(s => s.date === state.editingSessionDate);
    if (!session || !session.exercises[state.editingExerciseIndex]) return;

    const ex = session.exercises[state.editingExerciseIndex];
    const newSets = [];

    document.querySelectorAll('#editSetsContainer .set-group').forEach(group => {
        const main = group.querySelector('.main-set');
        if (main) {
            const r = parseInt(main.querySelector('.edit-reps').value, 10);
            const w = parseFloat(main.querySelector('.edit-weight').value);
            const u = main.querySelector('.edit-unit').value;
            if (!isNaN(r) && !isNaN(w)) newSets.push({ reps: r, weight: w, unit: u, isDropSet: false });
        }
        group.querySelectorAll('.drop-set').forEach(drop => {
            const r = parseInt(drop.querySelector('.edit-reps').value, 10);
            const w = parseFloat(drop.querySelector('.edit-weight').value);
            const u = drop.querySelector('.edit-unit').value;
            if (!isNaN(r) && !isNaN(w)) newSets.push({ reps: r, weight: w, unit: u, isDropSet: true });
        });
    });

    if (newSets.length === 0) {
        alert("Debes tener al menos una serie válida.");
        return;
    }

    const nameInput = document.getElementById('editExerciseName');
    const noteInput = document.getElementById('editNote');

    if (nameInput?.value.trim()) ex.name = sanitizeText(nameInput.value, 100);
    ex.muscle = document.getElementById('editExerciseMuscle')?.value || ex.muscle;
    ex.note = sanitizeText(noteInput?.value || '', 500);
    ex.sets = newSets;

    const newDate = document.getElementById('editExerciseDate')?.value;
    if (newDate && newDate !== session.date && isValidDateString(newDate)) {
        return moveExerciseToDate(session, state.editingExerciseIndex, newDate);
    }

    const ok = await saveSessionToCloud(session);

    persistLocal();
    closeEditExerciseModal();
    refreshActiveView();
    if (ok) UI.showToast("Registro actualizado", "success");
}

/** Mueve un ejercicio a otro día (lo crea si no existe). Guarda el destino antes de tocar el origen. */
async function moveExerciseToDate(source, index, newDate) {
    const [ex] = source.exercises.splice(index, 1);
    let target = state.gymData.find(s => s.date === newDate);
    if (!target) {
        target = { date: newDate, duration: '', exercises: [] };
        state.gymData.push(target);
    }
    target.exercises.push(ex);

    let ok = await saveSessionToCloud(target);
    if (source.exercises.length === 0) {
        state.gymData.splice(state.gymData.indexOf(source), 1);
        if (ok) {
            setPendingDates(getPendingDates().filter(d => d !== source.date));
            ok = await syncCloud(() => WorkoutsService.deleteSession(source.date, state.currentUser.id));
        }
    } else {
        ok = (await saveSessionToCloud(source)) && ok;
    }

    persistLocal();
    closeEditExerciseModal();
    refreshActiveView();
    if (ok) UI.showToast(`${ex.name} se movió al ${formatDateLong(newDate)}`, "success");
}

async function deleteExercise(date, index) {
    if (!confirm("¿Eliminar este ejercicio de la sesión?")) return;

    const sessionIndex = state.gymData.findIndex(s => s.date === date);
    if (sessionIndex === -1) return;

    const session = state.gymData[sessionIndex];
    session.exercises.splice(index, 1);

    let ok;
    if (session.exercises.length === 0) {
        state.gymData.splice(sessionIndex, 1);
        ok = await syncCloud(() => WorkoutsService.deleteSession(date, state.currentUser.id));
    } else {
        ok = await saveSessionToCloud(session);
    }

    persistLocal();
    refreshActiveView();
    if (ok) UI.showToast("Ejercicio eliminado", "info");
}

async function deleteSession(date) {
    if (!confirm(`¿Eliminar la sesión completa del día ${date}?`)) return;

    const sessionIndex = state.gymData.findIndex(s => s.date === date);
    if (sessionIndex === -1) return;

    state.gymData.splice(sessionIndex, 1);
    const ok = await syncCloud(() => WorkoutsService.deleteSession(date, state.currentUser.id));

    persistLocal();
    refreshActiveView();
    if (ok) UI.showToast("Sesión eliminada", "info");
}

// ==============================================================================
// 7. GESTIÓN DE RUTINA
// ==============================================================================

async function handleAddRoutine(e) {
    e.preventDefault();
    const day = document.getElementById('routineDay')?.value;
    const muscle = document.getElementById('routineMuscle')?.value;
    const name = sanitizeText(document.getElementById('routineName')?.value, 100);

    if (!name) return;
    // Sin la rutina cargada, guardar reemplazaría la de la nube por una casi vacía
    if (state.currentUser && !state.dataLoaded) {
        UI.showToast("Tu rutina aún no carga. Revisa tu conexión y vuelve a abrir la app.", "warning");
        return;
    }

    if (!state.routineData.active) state.routineData.active = [];
    state.routineData.active.push({
        id: String(Date.now() + Math.random()),
        day,
        muscle,
        name
    });

    const ok = await syncCloud(() => WorkoutsService.saveRoutine(state.routineData, state.currentUser.id), "Error al guardar la rutina en la nube");

    document.getElementById('routineName').value = '';
    populateExerciseDatalist();
    UI.renderRoutine(state.routineData);
    if (ok) UI.showToast("Plan de rutina actualizado", "success");
}

async function archiveRoutineExercise(id) {
    const idx = (state.routineData.active || []).findIndex(e => e.id === id);
    if (idx === -1) return;

    const item = state.routineData.active.splice(idx, 1)[0];
    if (!state.routineData.archived) state.routineData.archived = [];
    state.routineData.archived.push(item);

    const ok = await syncCloud(() => WorkoutsService.saveRoutine(state.routineData, state.currentUser.id), "Error al guardar la rutina en la nube");
    UI.renderRoutine(state.routineData);
    if (ok) UI.showToast("Ejercicio archivado", "info");
}

async function restoreRoutineExercise(id) {
    const idx = (state.routineData.archived || []).findIndex(e => e.id === id);
    if (idx === -1) return;

    const item = state.routineData.archived.splice(idx, 1)[0];
    if (!state.routineData.active) state.routineData.active = [];
    state.routineData.active.push(item);

    const ok = await syncCloud(() => WorkoutsService.saveRoutine(state.routineData, state.currentUser.id), "Error al guardar la rutina en la nube");
    UI.renderRoutine(state.routineData);
    if (ok) UI.showToast("Ejercicio restaurado a tu plan", "success");
}

async function deleteArchivedRoutineExercise(id) {
    if (!confirm("¿Eliminar definitivamente este ejercicio archivado?")) return;
    const idx = (state.routineData.archived || []).findIndex(e => e.id === id);
    if (idx === -1) return;

    state.routineData.archived.splice(idx, 1);
    const ok = await syncCloud(() => WorkoutsService.saveRoutine(state.routineData, state.currentUser.id), "Error al guardar la rutina en la nube");
    UI.renderRoutine(state.routineData);
    if (ok) UI.showToast("Ejercicio eliminado", "info");
}

function openEditRoutineModal(id) {
    const item = (state.routineData.active || []).find(e => e.id === id);
    if (!item) return;

    const modal = document.getElementById('editRoutineModal');
    const idInput = document.getElementById('editRoutineId');
    const dayInput = document.getElementById('editRoutineDay');
    const muscleInput = document.getElementById('editRoutineMuscle');
    const nameInput = document.getElementById('editRoutineName');

    if (idInput) idInput.value = item.id;
    if (dayInput) dayInput.value = item.day;
    if (muscleInput) muscleInput.value = item.muscle;
    if (nameInput) nameInput.value = item.name;

    modal?.classList.remove('hidden');
}

function closeEditRoutineModal() {
    document.getElementById('editRoutineModal')?.classList.add('hidden');
}

async function saveEditRoutine() {
    const id = document.getElementById('editRoutineId')?.value;
    const item = (state.routineData.active || []).find(e => e.id === id);
    if (!item) return;

    const newName = sanitizeText(document.getElementById('editRoutineName')?.value, 100);
    if (!newName) {
        UI.showToast("El ejercicio necesita un nombre", "warning");
        return;
    }
    item.day = document.getElementById('editRoutineDay')?.value;
    item.muscle = document.getElementById('editRoutineMuscle')?.value;
    item.name = newName;

    const ok = await syncCloud(() => WorkoutsService.saveRoutine(state.routineData, state.currentUser.id), "Error al guardar la rutina en la nube");

    closeEditRoutineModal();
    UI.renderRoutine(state.routineData);
    if (ok) UI.showToast("Rutina actualizada", "success");
}

function toggleRoutineView(view) {
    const viewActive = document.getElementById('viewActiveRoutine');
    const viewArchived = document.getElementById('viewArchivedRoutine');
    const btnActive = document.getElementById('btnViewActive');
    const btnArchived = document.getElementById('btnViewArchived');

    if (view === 'active') {
        viewActive?.classList.remove('hidden');
        viewArchived?.classList.add('hidden');
        btnActive?.classList.add('bg-gray-800', 'text-white');
        btnActive?.classList.remove('text-gray-400');
        btnArchived?.classList.remove('bg-gray-800', 'text-white');
        btnArchived?.classList.add('text-gray-400');
    } else {
        viewActive?.classList.add('hidden');
        viewArchived?.classList.remove('hidden');
        btnArchived?.classList.add('bg-gray-800', 'text-white');
        btnArchived?.classList.remove('text-gray-400');
        btnActive?.classList.remove('bg-gray-800', 'text-white');
        btnActive?.classList.add('text-gray-400');
    }
}

// ==============================================================================
// 8. EXCEL: IMPORT / EXPORT & ZONA DE PELIGRO
// ==============================================================================

async function handleImportExcel(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (!state.currentUser) {
        alert("Debes iniciar sesión para importar registros a tu cuenta.");
        return;
    }

    try {
        UI.toggleGlobalLoading(true);
        const { mergedSessions, countAdded } = await WorkoutsService.parseAndValidateExcel(
            file,
            state.gymData,
            state.currentUser.id
        );

        await WorkoutsService.saveBatchSessions(mergedSessions, state.currentUser.id);
        state.gymData = mergedSessions;
        persistLocal();

        AdminService.track('import');
        populateExerciseDatalist();
        refreshActiveView();
        UI.showModal("Importación Exitosa", `Se han añadido ${countAdded} series validadas y vinculadas inmutablemente a tu cuenta.`);
    } catch (err) {
        console.error("Error importando Excel:", err);
        UI.showModal("Error al importar", err.message || "Hubo un problema al procesar el archivo Excel.");
    } finally {
        event.target.value = '';
        UI.toggleGlobalLoading(false);
    }
}

function handleExportExcel() {
    try {
        WorkoutsService.exportToExcel(state.gymData);
        if (state.currentUser) AdminService.track('export');
        UI.showToast("Historial descargado a Excel", "success");
    } catch (err) {
        UI.showModal("Aviso", err.message);
    }
}

async function handleDeleteAllUserRecords() {
    if (!state.currentUser) {
        alert("Debes iniciar sesión.");
        return;
    }

    if (!confirm("¿Estás seguro? Esta acción borrará TODOS tus registros de la nube y localmente. Se recomienda descargar un respaldo primero.")) return;
    if (!confirm("Última confirmación: ¿Realmente quieres borrar todo tu historial?")) return;

    try {
        await WorkoutsService.deleteAllUserSessions(state.currentUser.id);
        state.gymData = [];
        localStorage.removeItem('hypertrack_gymData');
        refreshActiveView();
        UI.showToast("Todos tus registros han sido eliminados", "info");
    } catch (err) {
        console.error("Error eliminando registros:", err);
        UI.showToast("Error al eliminar registros en la nube", "error");
    }
}

// ==============================================================================
// 9. EXPOSICIÓN DE HANDLERS PARA INTERACCIÓN DEL DOM
// ==============================================================================

window.appHandler = {
    switchTab,
    openAuthModal,
    closeAuthModal,
    switchAuthTab,
    handleSignOut,
    startWorkout,
    finishWorkout,
    startRestTimer,
    stopRestTimer,
    addSetRow,
    addDropSet,
    recalcSets,
    copyGhostSets,
    checkGhostData,
    applyGhostExerciseName,
    populateExerciseDatalist,
    loadSuggestion,
    removeActiveWorkoutExercise,
    editDuration,
    openEditDateModal,
    closeEditDateModal,
    saveEditDate,
    openEditExerciseModal,
    closeEditExerciseModal,
    addEditSetRow,
    addEditDropSet,
    saveEditExercise,
    deleteExercise,
    deleteSession,
    handleAddRoutine,
    archiveRoutineExercise,
    restoreRoutineExercise,
    deleteArchivedRoutineExercise,
    openEditRoutineModal,
    closeEditRoutineModal,
    saveEditRoutine,
    toggleRoutineView,
    handleImportExcel,
    handleExportExcel,
    handleDeleteAllUserRecords
};

// Aliases para retrocompatibilidad con atributos inline existentes
window.switchTab = switchTab;
window.exportExcel = handleExportExcel;
window.handleImport = handleImportExcel;
window.deleteAllRecords = handleDeleteAllUserRecords;
window.closeModal = UI.closeModal;
window.startWorkout = startWorkout;
window.finishWorkout = finishWorkout;
window.startRestTimer = startRestTimer;
window.stopRestTimer = stopRestTimer;
window.addSetRow = addSetRow;
window.addDropSet = addDropSet;
window.copyGhostSets = copyGhostSets;
window.checkGhostData = checkGhostData;
window.applyGhostExerciseName = applyGhostExerciseName;
window.populateExerciseDatalist = populateExerciseDatalist;
window.handleAddRoutine = handleAddRoutine;
window.toggleRoutineView = toggleRoutineView;
window.closeEditModal = closeEditExerciseModal;
window.saveEditExercise = saveEditExercise;
window.closeEditDateModal = closeEditDateModal;
window.saveEditDate = saveEditDate;
window.closeEditRoutineModal = closeEditRoutineModal;
window.saveEditRoutine = saveEditRoutine;

// ==============================================================================
// 10. INICIALIZACIÓN AL CARGAR EL DOM
// ==============================================================================

document.addEventListener('DOMContentLoaded', () => {
    // Inicializar fecha de hoy
    const inputDate = document.getElementById('inputDate');
    if (inputDate) {
        inputDate.value = todayLocalISO();
        inputDate.addEventListener('change', () => {
            if (inputDate.value && inputDate.value !== todayLocalISO()) inputDate.dataset.userSet = '1';
            else delete inputDate.dataset.userSet;
            updateSuggestionsChips();
            if (state.activeWorkout && inputDate.value) {
                state.activeWorkout.date = inputDate.value;
                localStorage.setItem('hypertrack_active_workout', JSON.stringify(state.activeWorkout));
            }
        });
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refreshRegisterDate();
    });

    // Chips de rutina sugerida (delegación: evita inyectar nombres en atributos onclick)
    document.getElementById('suggestionsList')?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-suggest-name]');
        if (chip) loadSuggestion(chip.dataset.suggestName, chip.dataset.suggestMuscle);
    });

    // Selector de ejercicio de la gráfica de 1RM
    document.getElementById('chartExerciseSelect')?.addEventListener('change', (e) => {
        e.target.dataset.chosen = e.target.value; // Elección del usuario: se respeta al refrescar
        UI.renderProgressChart(state.gymData);
    });
    document.getElementById('chartMuscleSelect')?.addEventListener('change', () => {
        UI.populateExerciseSelect(state.gymData);
        UI.renderProgressChart(state.gymData);
    });

    // Event listeners de formularios
    document.getElementById('authLoginForm')?.addEventListener('submit', handleLoginSubmit);
    document.getElementById('authSignupForm')?.addEventListener('submit', handleSignupSubmit);
    document.getElementById('setPasswordForm')?.addEventListener('submit', handleSetPassword);
    document.getElementById('btnCancelSetPassword')?.addEventListener('click', closePasswordModal);
    document.getElementById('btnChangePassword')?.addEventListener('click', () => openPasswordModal(true));
    document.getElementById('changeEmailForm')?.addEventListener('submit', handleChangeEmail);
    document.getElementById('btnOpenDeleteAccount')?.addEventListener('click', openDeleteAccount);
    document.getElementById('btnCancelDeleteAccount')?.addEventListener('click', closeDeleteAccount);
    document.getElementById('deleteAccountForm')?.addEventListener('submit', handleDeleteAccount);
    document.getElementById('addExerciseForm')?.addEventListener('submit', handleAddSubmit);
    document.getElementById('addRoutineForm')?.addEventListener('submit', handleAddRoutine);

    // Event listeners del Asistente Ghost y autocompletado
    const inputName = document.getElementById('inputName');
    if (inputName) {
        const handleGhostTrigger = (e) => {
            syncMuscleWithName();
            checkGhostData(e.target.value);
        };
        inputName.addEventListener('input', handleGhostTrigger);
        inputName.addEventListener('change', handleGhostTrigger);
        inputName.addEventListener('focus', (e) => {
            if (e.target.value) checkGhostData(e.target.value);
        });
    }

    const inputMuscle = document.getElementById('inputMuscle');
    if (inputMuscle) {
        inputMuscle.addEventListener('change', () => {
            state.muscleTouched = true;
            syncMuscleWithName();
            const currentName = document.getElementById('inputName')?.value;
            if (currentName) checkGhostData(currentName);
        });
    }

    document.getElementById('btnForgotPassword')?.addEventListener('click', handleForgotPassword);
    document.getElementById('btnUseKnownMuscle')?.addEventListener('click', useKnownMuscle);
    document.getElementById('btnReclassify')?.addEventListener('click', reclassifyCurrent);
    document.getElementById('exerciseReview')?.addEventListener('click', handleReviewClick);
    document.getElementById('exerciseReview')?.addEventListener('change', handleReviewPick);
    document.getElementById('feedbackForm')?.addEventListener('submit', handleFeedbackSubmit);
    document.getElementById('adminSearch')?.addEventListener('input', resetAdminUsers);
    document.getElementById('adminSort')?.addEventListener('change', resetAdminUsers);
    document.getElementById('adminShowAdmins')?.addEventListener('change', resetAdminUsers);
    document.getElementById('adminFilters')?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-admin-filter]');
        if (!chip) return;
        state.adminFilter = chip.dataset.adminFilter;
        resetAdminUsers();
    });
    document.getElementById('adminUsers')?.addEventListener('click', (e) => {
        if (!e.target.closest('[data-admin-more]')) return;
        state.adminUserLimit += 10;
        renderAdminUsers();
    });
    document.getElementById('adminTabs')?.addEventListener('click', (e) => {
        const tab = e.target.closest('[data-admin-tab]');
        if (tab) switchAdminTab(tab.dataset.adminTab);
    });
    document.getElementById('adminFeedbackFilters')?.addEventListener('click', (e) => {
        const f = e.target.closest('[data-feedback-filter]');
        if (!f) return;
        state.feedbackFilter = f.dataset.feedbackFilter;
        renderAdminFeedback();
    });
    document.getElementById('adminFeedback')?.addEventListener('click', handleAdminFeedbackClick);

    // Delegación para botones dinámicos en Navbar
    document.addEventListener('click', (e) => {
        if (e.target.closest('#btnNavbarSignOut, #btnMobileSignOut')) handleSignOut();
        if (e.target.closest('#btnNavbarOpenAuth, #btnMobileOpenAuth')) openAuthModal('login');
    });

    populateExerciseDatalist();
    initWorkoutState();
    initAuth();
});

