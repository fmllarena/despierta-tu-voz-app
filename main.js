
//  Variables globales movidas a config.js


// --- FILTRO DE PRUDENCIA: Sesiones y Tiempo ---
if (!sessionStorage.getItem('dtv_session_start')) {
    sessionStorage.setItem('dtv_session_start', Date.now());
}

// Contar sesiones totales (persistente)
let dtvSessions = parseInt(localStorage.getItem('dtv_total_sessions') || '0');
if (!sessionStorage.getItem('dtv_session_counted')) {
    dtvSessions++;
    localStorage.setItem('dtv_total_sessions', dtvSessions);
    sessionStorage.setItem('dtv_session_counted', 'true');
}

function canAIRecommend() {
    const sessionStart = parseInt(sessionStorage.getItem('dtv_session_start'));
    const minutesElapsed = (Date.now() - sessionStart) / 60000;
    const totalSessions = parseInt(localStorage.getItem('dtv_total_sessions') || '1');

    // Filtro: > 30 minutos O > 3 sesiones
    return minutesElapsed >= 30 || totalSessions >= 3;
}

// --- GUARDADO OFFLINE (IndexedDB) ---
let dbOffline = null;
const DB_NAME = 'dtv_offline_db';
const DB_VERSION = 1;
const STORE_NAME = 'mensajes_pendientes';

function abrirDBOffline() {
    return new Promise((resolve, reject) => {
        if (dbOffline) return resolve(dbOffline);
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
            }
        };
        req.onsuccess = () => { dbOffline = req.result; resolve(dbOffline); };
        req.onerror = () => reject(req.error);
    });
}

function guardarMensajeOffline(texto, emisor, alumnoId, conversacionId = null, createdAt = null) {
    return abrirDBOffline().then(db => {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const item = {
                texto,
                emisor,
                alumnoId,
                conversacionId,
                createdAt: createdAt || new Date().toISOString(),
                intentos: 0,
                creadoEn: new Date().toISOString()
            };
            const peticion = store.add(item);
            peticion.onsuccess = () => resolve(peticion.result);
            peticion.onerror = () => reject(peticion.error);
        });
    });
}

function obtenerMensajesPendientes() {
    return abrirDBOffline().then(db => {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const store = tx.objectStore(STORE_NAME);
            const peticion = store.getAll();
            peticion.onsuccess = () => resolve(peticion.result || []);
            peticion.onerror = () => reject(peticion.error);
        });
    });
}

function eliminarMensajePendiente(id) {
    return abrirDBOffline().then(db => {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const peticion = store.delete(id);
            peticion.onsuccess = () => resolve();
            peticion.onerror = () => reject(peticion.error);
        });
    });
}

async function reenviarMensajesPendientes() {
    if (!navigator.onLine) return;
    const pendientes = await obtenerMensajesPendientes();
    for (const m of pendientes) {
        m.intentos = (m.intentos || 0) + 1;
        try {
            await guardarMensajeDB(m.texto, m.emisor, m.alumnoId, m.conversacionId, m.createdAt);
            await eliminarMensajePendiente(m.id);
        } catch (e) {
            // Si falla de nuevo (sin red), se queda en IndexedDB para el siguiente intento
            console.warn('[Offline] Reenvío fallido, se mantiene en IndexedDB:', e.message);
            break;
        }
    }
}

// Listener de recuperación de conexión
window.addEventListener('online', () => {
    reenviarMensajesPendientes().catch(() => { });
});

// Cargar biblioteca de artículos
// blogLibrary movido a config.js

async function loadBlogLibrary() {
    try {
        // Silenciamos el error CORS manejándolo internamente sin warnings
        const response = await fetch('https://despiertatuvoz.com/wp-content/themes/dtv-theme/biblioteca-blog.json', { mode: 'no-cors' });
        // Con 'no-cors' no podemos leer el body, pero evitamos el error fatal en consola
        // Si necesitamos los datos, el servidor debe permitir CORS.
        if (response.ok) {
            blogLibrary = await response.json();
            console.log("📚 Biblioteca de blog cargada.");
        }
    } catch (e) {
        // Silencio absoluto para no ensuciar consola
    }
}
loadBlogLibrary();

// Detectar contexto de origen desde el blog (URL params)
const urlParams = new URLSearchParams(window.location.search);
const fromPost = urlParams.get('from_post');
const fromCat = urlParams.get('cat');

if (fromPost) {
    sessionStorage.setItem('dtv_origin_post', decodeURIComponent(fromPost));
}
if (fromCat) {
    sessionStorage.setItem('dtv_origin_cat', decodeURIComponent(fromCat));
}

// Detectar promo o campaña de Brevo para guardar en sesión
let urlPromo = urlParams.get('promo');
const urlSource = urlParams.get('utm_source');
if (!urlPromo && urlSource === 'brevo') {
    urlPromo = 'PROMO1MES';
}
if (urlPromo) {
    sessionStorage.setItem('dtv_promo_code', urlPromo);
}

// Detectar parámetro upgrade (desde email de fin de trial)
const urlUpgrade = urlParams.get('upgrade');
if (urlUpgrade) {
    sessionStorage.setItem('dtv_auto_upgrade', urlUpgrade); // 'pro' o 'premium'
}

// Detectar éxito de reserva Cal.com (redirección)
if (urlParams.get('booking') === 'success') {
    window.addEventListener('load', () => {
        setTimeout(() => {
            if (window.SESIONES?.finalizarReservaExitosa) {
                window.SESIONES.finalizarReservaExitosa();

                // Mensaje extra del Mentor en el chat para dar continuidad
                if (typeof appendMessage === 'function') {
                    const nombre = window.userProfile?.nombre || "viajero/a";
                    appendMessage(`¡Todo listo, **${nombre}**! Ya he recibido la confirmación de tu reserva. Me alegra mucho que vayamos a tener ese espacio para profundizar juntos. ¿Seguimos con lo que estábamos hablando?`, 'ia');
                }
            }
        }, 3000); // Un poco más de delay para que cargue el historial primero
    });
}

// Objeto ELEMENTS movido a elements.js


// --- UTILIDAD DE ALERTA PERSONALIZADA ---
window.alertCustom = function (mensaje) {
    if (!ELEMENTS.customAlert || !ELEMENTS.alertMessage) {
        console.warn("CustomAlert no encontrado, usando alert nativo.");
        alert(mensaje);
        return;
    }
    ELEMENTS.alertMessage.innerText = mensaje;
    ELEMENTS.customAlert.style.display = 'flex';
};

// --- CONFIRMACIÓN CUSTOM (Promise) para acciones destructivas ---
// Reutiliza el modal #customAlert con un segundo botón "Cancelar".
// Clic fuera / Cancelar => resolve(false): por defecto NO se ejecuta nada.
let confirmCustomResolver = null;
const ALERT_TITLE_DEFECTO = ELEMENTS.alertTitle?.innerText || 'app Mentor DTV';

function cerrarAlerta(resolverCon) {
    if (ELEMENTS.customAlert) ELEMENTS.customAlert.style.display = 'none';
    if (ELEMENTS.alertCancelBtn) ELEMENTS.alertCancelBtn.style.display = 'none';
    if (ELEMENTS.alertTitle) ELEMENTS.alertTitle.innerText = ALERT_TITLE_DEFECTO;
    if (confirmCustomResolver) {
        const resolver = confirmCustomResolver;
        confirmCustomResolver = null;
        resolver(resolverCon);
    }
}

window.confirmCustom = function (mensaje, titulo = "⚠️ Advertencia") {
    if (!ELEMENTS.customAlert || !ELEMENTS.alertMessage || !ELEMENTS.alertCancelBtn) {
        // Fallback: si el modal no está disponible, confirmación nativa
        return Promise.resolve(confirm(mensaje));
    }
    // Si ya había una confirmación pendiente, se cierra sin confirmar
    if (confirmCustomResolver) cerrarAlerta(false);
    if (ELEMENTS.alertTitle) ELEMENTS.alertTitle.innerText = titulo;
    ELEMENTS.alertMessage.innerText = mensaje;
    ELEMENTS.alertCancelBtn.style.display = '';
    ELEMENTS.customAlert.style.display = 'flex';
    return new Promise(resolve => { confirmCustomResolver = resolve; });
};

// Cerrar alerta con el botón Aceptar
ELEMENTS.alertConfirmBtn?.addEventListener('click', () => cerrarAlerta(true));
// Cerrar con Cancelar (solo visible durante confirmaciones)
ELEMENTS.alertCancelBtn?.addEventListener('click', () => cerrarAlerta(false));
// Cerrar alerta al hacer clic fuera (en confirmaciones => cancela)
window.addEventListener('click', e => {
    if (e.target === ELEMENTS.customAlert) cerrarAlerta(false);
});

/**
 * Diálogo de entrada de texto (Promise).
 * Se usa, por ejemplo, para renombrar conversaciones.
 * Devuelve el texto o null si se cancela.
 */
window.promptCustom = function (mensaje, valorInicial = '', titulo = 'Editar') {
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.className = 'modal';
        overlay.style.display = 'flex';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');

        const box = document.createElement('div');
        box.className = 'modal-content';
        box.style.maxWidth = '420px';

        const h = document.createElement('h3');
        h.textContent = titulo;
        h.style.marginTop = '0';

        const label = document.createElement('label');
        label.textContent = mensaje;
        label.style.display = 'block';
        label.style.marginBottom = '8px';
        label.style.fontSize = '0.9em';
        label.htmlFor = 'dtvPromptInput';

        const input = document.createElement('input');
        input.type = 'text';
        input.id = 'dtvPromptInput';
        input.value = valorInicial;
        input.maxLength = 80;
        input.style.cssText =
            'width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d8c9b4;' +
            'border-radius:10px;font-size:16px;color:#3a322a;background:#fff';

        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:16px';

        const cancelar = document.createElement('button');
        cancelar.type = 'button';
        cancelar.textContent = 'Cancelar';
        cancelar.className = 'action-btn';

        const aceptar = document.createElement('button');
        aceptar.type = 'button';
        aceptar.textContent = 'Guardar';
        aceptar.className = 'save-btn';

        actions.appendChild(cancelar);
        actions.appendChild(aceptar);
        box.appendChild(h);
        box.appendChild(label);
        box.appendChild(input);
        box.appendChild(actions);
        overlay.appendChild(box);
        document.body.appendChild(overlay);

        // Recuperar el foco al cerrar.
        const anteriorFoco = document.activeElement;

        const cerrar = valor => {
            overlay.remove();
            document.removeEventListener('keydown', onKey);
            if (anteriorFoco && typeof anteriorFoco.focus === 'function') {
                anteriorFoco.focus();
            }
            resolve(valor);
        };

        const onKey = e => {
            if (e.key === 'Escape') {
                e.preventDefault();
                cerrar(null);
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                cerrar(input.value.trim() || null);
            }
        };

        document.addEventListener('keydown', onKey);
        aceptar.addEventListener('click', () => cerrar(input.value.trim() || null));
        cancelar.addEventListener('click', () => cerrar(null));
        overlay.addEventListener('click', e => {
            if (e.target === overlay) cerrar(null);
        });

        input.focus();
        input.select();
    });
};

// --- ACTUALIZAR UI SEGÚN EL USUARIO ---
function updateUI(user) {
    if (!ELEMENTS) {
        console.warn("⚠️ updateUI llamada antes de cargar ELEMENTS");
        return;
    }
    const isVisible = user ? 'block' : 'none';
    const isFlex = user ? 'flex' : 'none';

    if (ELEMENTS.authOverlay) ELEMENTS.authOverlay.style.display = (user && !isRecoveringPassword) ? 'none' : 'flex';
    if (ELEMENTS.headerButtons) ELEMENTS.headerButtons.style.display = isFlex;
    if (ELEMENTS.mainHelpBtn) ELEMENTS.mainHelpBtn.style.display = isFlex;

    if (ELEMENTS && ELEMENTS.navButtons) {
        Object.values(ELEMENTS.navButtons).forEach(btn => {
            if (btn) btn.style.display = isVisible;
        });
    }

    if (user) {
        if (!isRecoveringPassword) {
            ELEMENTS.authOverlay.style.display = 'none';
        }

        // El perfil puede tardar un poco en cargar, usamos el tier del perfil si existe
        const tier = (userProfile?.subscription_tier || 'free').toLowerCase().trim();
        if (tier === 'premium' || tier === 'transforma') {
            if (ELEMENTS.upgradeBtn) ELEMENTS.upgradeBtn.style.display = 'none';
            if (ELEMENTS.sesionBtn) ELEMENTS.sesionBtn.style.display = 'flex'; // Usar flex si es icon-nav-btn
            if (ELEMENTS.savedMessagesBtn) ELEMENTS.savedMessagesBtn.style.display = 'flex'; // Mostrar botón de guardar
        } else if (tier === 'pro' || tier === 'profundiza' || tier === 'miembro promo inicial') {
            if (ELEMENTS.upgradeBtn) {
                ELEMENTS.upgradeBtn.title = "Mejorar a Transforma";
                ELEMENTS.upgradeBtn.style.display = 'flex';
            }
            if (ELEMENTS.sesionBtn) ELEMENTS.sesionBtn.style.display = 'flex';
            if (ELEMENTS.savedMessagesBtn) ELEMENTS.savedMessagesBtn.style.display = 'flex'; // Mostrar botón de guardar
        } else {
            if (ELEMENTS.upgradeBtn) {
                ELEMENTS.upgradeBtn.title = "Mejorar Plan";
                ELEMENTS.upgradeBtn.style.display = 'flex';
            }
            if (ELEMENTS.sesionBtn) ELEMENTS.sesionBtn.style.display = 'none';
            if (ELEMENTS.savedMessagesBtn) ELEMENTS.savedMessagesBtn.style.display = 'flex'; // Mostrar botón de guardar
        }
        if (ELEMENTS.ajustesBtn) ELEMENTS.ajustesBtn.style.display = 'block';
        if (ELEMENTS.supportBubble) ELEMENTS.supportBubble.style.display = 'flex';
    } else {
        ELEMENTS.authOverlay.style.display = 'flex';
        ELEMENTS.upgradeBtn.style.display = 'none';
        ELEMENTS.sesionBtn.style.display = 'none';
        if (ELEMENTS.ajustesBtn) ELEMENTS.ajustesBtn.style.display = 'none';
        if (ELEMENTS.supportBubble) ELEMENTS.supportBubble.style.display = 'none';
        if (ELEMENTS.savedMessagesBtn) ELEMENTS.savedMessagesBtn.style.display = 'none'; // Ocultar botón si no hay sesión
    }

    if (!user) {
        ELEMENTS.chatBox.innerHTML = "";
        appendMessage(MENSAJE_BIENVENIDA, 'ia');
    }
}

async function llamarGemini(message, history, intent, extraData = {}, onChunk = null, signal = null) {
    try {
        const stream = !!onChunk;
        const body = { message, history, intent, stream, ...extraData };

        // Soporte para archivos Multi-modal
        if (extraData.fileData) {
            body.fileData = extraData.fileData;
        }

        // Solo PDFs van a /api/score; imágenes normales a /api/chat
        const isScore = extraData.fileData && (
            Array.isArray(extraData.fileData) || 
            (extraData.fileData.mimeType && extraData.fileData.mimeType === 'application/pdf') ||
            (extraData.fileData.name && extraData.fileData.name.toLowerCase().endsWith('.pdf'))
        );

        const endpoint = isScore ? '/api/score' : '/api/chat';
        let requestBody;

        if (isScore) {
            requestBody = {
                pages: Array.isArray(extraData.fileData) ? extraData.fileData : [extraData.fileData],
                question: message,
                stream: stream,
                context: ""
            };
        } else {
            requestBody = body;
        }

        const fetchOptions = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody)
        };
        if (signal) fetchOptions.signal = signal;

        let response;
        try {
            response = await fetch(endpoint, fetchOptions);
        } catch (e) {
            if (e.name === 'AbortError' || /abort/i.test(e.message || '') || e instanceof DOMException) {
                console.log('⏹ Fetch detenido por el usuario');
                return '';
            }
            throw e;
        }

        if (stream) {
            if (!response.ok) {
                const errText = await response.text().catch(() => '');
                if (response.status === 504 || /FUNCTION_INVOCATION_TIMEOUT|An error occurred/i.test(errText)) {
                    throw new Error('El Mentor ha tardado demasiado en responder. Inténtalo de nuevo.');
                }
                throw new Error(errText.slice(0, 300) || `Error del servidor (${response.status})`);
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let fullText = "";
            let buffer = "";

            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop(); // fragmento parcial: se conserva para el siguiente chunk

                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (!trimmed.startsWith('data:')) continue;
                        const payload = trimmed.slice(5).trim();
                        if (!payload || payload === '[DONE]') continue;
                        let data;
                        try {
                            data = JSON.parse(payload);
                        } catch {
                            continue; // línea corrupta: no abortar todo el stream
                        }
                        if (data.error) throw new Error(data.error);
                        if (data.info) { console.log(`🤖 Modelo IA usado: ${data.info}`); continue; }
                        if (data.text) {
                            fullText += data.text;
                            if (onChunk) onChunk(data.text, fullText);
                        }
                    }
                }
                // Resto final sin salto de línea (si el stream terminó justo ahí)
                buffer += decoder.decode();
                const tail = buffer.trim();
                if (tail.startsWith('data:')) {
                    let tailData = null;
                    try {
                        tailData = JSON.parse(tail.slice(5).trim());
                    } catch {
                        tailData = null; // resto incompleto: se descarta sin abortar
                    }
                    if (tailData) {
                        if (tailData.error) throw new Error(tailData.error);
                        if (tailData.info) console.log(`🤖 Modelo IA usado: ${tailData.info}`);
                        if (tailData.text) {
                            fullText += tailData.text;
                            if (onChunk) onChunk(tailData.text, fullText);
                        }
                    }
                }
            } catch (e) {
                if (e.name === 'AbortError') {
                    console.log('⏹ Respuesta detenida por el usuario');
                    return fullText;
                }
                throw e;
            }
            return fullText;
        } else {
            const raw = await response.text();
            let data;
            try {
                data = JSON.parse(raw);
            } catch {
                if (response.status === 504 || /FUNCTION_INVOCATION_TIMEOUT|An error occurred/i.test(raw)) {
                    throw new Error('El Mentor ha tardado demasiado en responder. Inténtalo de nuevo.');
                }
                throw new Error('El servidor no devolvió una respuesta válida. Inténtalo de nuevo.');
            }
            if (data.error) throw new Error(data.error);
            if (data.info) console.log(`🤖 Modelo IA usado: ${data.info}`);
            return data.text;
        }
    } catch (e) {
        if (e.name === 'AbortError' || /abort/i.test(e.message || '') || e instanceof DOMException) {
            console.log('⏹ Respuesta detenida por el usuario');
            return '';
        }
        console.error("Error en llamarGemini:", e);
        throw e;
    }
}

function setupAuthListener() {
    state.supabase.auth.onAuthStateChange((event, session) => {
        console.log("🔐 Evento Auth:", event, "Session:", session?.user?.email);
        const user = session?.user;

        if (event === 'PASSWORD_RECOVERY') {
            isRecoveringPassword = true;
            if (ELEMENTS.authOverlay) ELEMENTS.authOverlay.style.display = 'flex';
            if (ELEMENTS.resetPasswordContainer) ELEMENTS.resetPasswordContainer.style.display = 'block';
            if (ELEMENTS.authError) ELEMENTS.authError.innerText = "Modo recuperación: Introduce tu nueva contraseña.";
            // Ocultar campos normales de auth para que no confundan
            if (ELEMENTS.loginFields) ELEMENTS.loginFields.style.display = 'none';
        }

        // Solo actuar si el usuario realmente ha cambiado para evitar borrados accidentales
        const currentUserProfileId = userProfile ? (userProfile.user_id || userProfile.id) : null;
        const newUserIsDifferent = user && (!userProfile || user.id !== currentUserProfileId);

        if (event === 'SIGNED_OUT') {
            console.log("🚪 Usuario cerró sesión.");
            userProfile = null;
            window.userProfile = null;
            state.userProfile = null;
            isRecoveringPassword = false;
            updateUI(null);
        } else if (user && newUserIsDifferent) {
            // Solo cargamos perfil si es un usuario nuevo o diferente del actual
            console.log("✅ Nuevo usuario detectado o sesión iniciada, cargando perfil...");
            updateUI(user);
            cargarPerfil(user);
        } else if (event === 'SIGNED_IN' && user && !userProfile) {
            // Caso de login explícito cuando no había perfil cargado
            console.log("✅ SIGNED_IN detectado, procediendo con carga inicial...");
            updateUI(user);
            cargarPerfil(user);
        } else if (user) {
            // Si el usuario ya estaba cargado y es el mismo, solo nos aseguramos de que la UI sea correcta 
            // pero SIN borrar el chat (no llamamos a cargarPerfil ni saludarUsuario)
            updateUI(user);
        }
    });
}

async function cargarPerfil(user) {
    try {
        const response = await fetch('/api/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: user.id })
        });
        const perfil = await response.json();

        if (perfil.error) {
            console.error("⚠️ Error cargando/creando perfil:", perfil.error);
            return;
        }

        userProfile = perfil;
        window.userProfile = perfil; // Exportar para otros módulos (Mi Viaje)
        state.userProfile = perfil; // Estado compartido (Ajustes, Mensajes Guardados, etc.)
        sessionStartTime = new Date().toISOString(); // Marcar inicio de sesión para exportarChatDoc
        // Asegurar que accepted_terms esté presente en el objeto local
        userProfile.accepted_terms = !!perfil.accepted_terms;

        if (window.CHAT_BACKGROUND?.aplicarPerfil) {
            window.CHAT_BACKGROUND.aplicarPerfil(perfil);
        }

        // Actualizar cuota de sesiones si el módulo está listo
        if (window.SESIONES?.actualizarInfoCuota) {
            window.SESIONES.actualizarInfoCuota();
        }

        // --- OPTIMIZACIÓN: Calentamiento de API (Warmup) ---
        // Enviamos una señal silenciosa para que Vercel prepare la conexión
        llamarGemini("", [], "warmup", { userId: user.id }).catch(() => { });

        // Actualizar UI con el tier correcto del perfil
        updateUI(user);

        // Al cargar el perfil, recuperamos el historial para el contexto de la IA.
        // El historial se muestra SIEMPRE al entrar (no solo al volver de una
        // reserva): el usuario debe ver sus conversaciones anteriores.
        const isBookingSuccess = urlParams.get('booking') === 'success';

        if (window.CONVERSATIONS) {
            try {
                await window.CONVERSATIONS.init(state.supabase, user.id);
            } catch (e) {
                console.error('❌ [Conversaciones] Fallo inicializando:', e);
                // Respaldo: comportamiento anterior (historial en el contexto).
                await cargarHistorialDesdeDB(user.id, false);
            }
        } else {
            await cargarHistorialDesdeDB(user.id, false);
        }

        // Si venimos de una reserva, dejamos el historial visible y avisamos.
        if (isBookingSuccess) {
            console.log('📅 [Reserva] Vuelta desde Cal.com: historial visible.');
        }

        // --- REPARACIÓN AUTOMÁTICA ---
        // Si el perfil está vacío pero tenemos mensajes cargados, disparamos el resumen 
        // proactivamente solo si el usuario ha interactuado en esta sesión.
        if (window.userHasSentMessage && chatHistory.length > 0 && (!perfil.ultimo_resumen || !perfil.creencias)) {
            MODULOS.generarYGuardarResumen();
        }

        // Saludar siempre al iniciar sesión para empezar con un chat limpio y el mensaje de bienvenida
        saludarUsuario(user, perfil);

        // --- VERIFICACIÓN DE EMAIL ---
        // Mostrar banner si es usuario FREE no verificado
        if (window.EMAIL_VERIFICATION) {
            window.EMAIL_VERIFICATION.show(perfil);
        }

        // --- TOUR DE BIENVENIDA ---
        // Solo lanzar para usuarios nuevos (sin historial de resumen previo)
        if (!perfil.ultimo_resumen) {
            localStorage.removeItem('dtv_tour_seen');
            // Pequeño delay para asegurar que el DOM y estilos estén listos
            setTimeout(() => {
                if (window.TOUR && typeof window.TOUR.start === 'function') {
                    window.TOUR.start();
                } else {
                    console.warn("⚠️ TOUR no inicializado o módulo no cargado.");
                }
            }, 1500);
        } else {
            // Usuario existente: marcar tour como visto para que nunca se dispare
            localStorage.setItem('dtv_tour_seen', 'true');
        }

        // --- COMPROBACIÓN DE PAGOS ---
        if (window.PAYMENTS) {
            window.PAYMENTS.checkStatus();
        }
    } catch (e) {
        console.error("Error crítico en cargarPerfil:", e);
    }
}

async function cargarHistorialDesdeDB(userId, render = false) {
    try {
        // Si el módulo de conversaciones está disponible, es él quien manda:
        // carga la conversación activa y sincroniza chatHistory.
        if (window.CONVERSATIONS?.ready) {
            const mensajes = await window.CONVERSATIONS.loadMessages(
                window.CONVERSATIONS.currentId
            );
            if (render) await window.CONVERSATIONS.renderMessages(mensajes);
            return mensajes;
        }

        const { data: mensajes, error } = await state.supabase
            .from('mensajes')
            .select('*')
            .eq('alumno', userId)
            .order('created_at', { ascending: false })
            .limit(10);

        if (error) {
            console.error("Error Supabase (select):", error);
            return;
        }

        if (!mensajes || mensajes.length === 0) {
            console.log("No hay mensajes previos en 'mensajes'.");
            return;
        }

        if (render && ELEMENTS && ELEMENTS.chatBox) {
            ELEMENTS.chatBox.innerHTML = "";
        }
        chatHistory = [];

        // Invertimos el array para que queden en orden cronológico (el más antiguo primero)
        const mensajesCronologicos = [...mensajes].reverse();

        mensajesCronologicos.forEach(msg => {
            // Filtrar mensajes técnicos (resumen_diario o sistema) para que no ensucien el chat ni el contexto de la IA
            if (msg.emisor === 'resumen_diario' || msg.emisor === 'sistema') return;

            const role = msg.emisor === 'ia' ? 'model' : 'user';
            chatHistory.push({ role: role, parts: [{ text: msg.texto }], created_at: msg.created_at, msgId: msg.id });

            if (render) {
                appendMessage(msg.texto, msg.emisor, null, { dbId: msg.id, reaction: msg.reaction, createdAt: msg.created_at });
            }
        });

        // Autoscroll al final tras renderizar
        if (render && ELEMENTS.chatBox) {
            setTimeout(() => {
                ELEMENTS.chatBox.scrollTop = ELEMENTS.chatBox.scrollHeight;
            }, 100);
        }

    } catch (e) {
        console.error("Error crítico recuperando historial:", e);
    }
}

function revisarRedireccion() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('auth') === 'required' && ELEMENTS.authOverlay) {
        ELEMENTS.authOverlay.style.display = 'flex';
    }
}

window.addEventListener('load', () => {
    window.inicializarSupabase().then(() => {
        setupAuthListener();
        revisarRedireccion();
        iniciarPollingMensajes();
    }).catch((err) => {
        console.error("❌ Error inicializando Supabase en load:", err);
        revisarRedireccion();
        // Iniciar polling aunque Supabase falle, por si la sesión ya existe en localStorage
        iniciarPollingMensajes();
    });
    // Verificación extra tras 3 s por si la sesión aún no estaba lista al cargar
    setTimeout(() => iniciarPollingMensajes(), 3000);
});

async function saludarUsuario(user, perfil) {
    if (!ELEMENTS.chatBox) return;

    // Si la conversación activa ya tiene mensajes, NO se limpia ni se saluda:
    // el usuario está viendo su historial y debe permanecer visible.
    const tieneHistorial = chatHistory && chatHistory.length > 0;
    if (tieneHistorial) return;

    // Conversación vacía: limpiamos restos (avisos, mensajes locales) y
    // mostramos el saludo de apertura.
    ELEMENTS.chatBox.innerHTML = "";

    // Si es la primera vez (no hay resumen previo), mostrar mensaje FIJO de bienvenida
    // Esto evita problemas con variables de nombre en el primer contacto
    if (!perfil || !perfil.ultimo_resumen) {
        appendMessage(MENSAJE_BIENVENIDA, 'ia', 'msg-bienvenida');
    } else {
        const email = user?.email || '';
        const nombre = perfil?.nombre || (email ? email.split('@')[0] : 'viajero/a');
        const nombreCap = nombre.charAt(0).toUpperCase() + nombre.slice(1);
        appendMessage(`Qué alegría encontrarte de nuevo, <strong>${nombreCap}</strong>. ¿Cómo te sientes hoy?`, 'ia');
    }
}

// Accesible desde el módulo de conversaciones (script clásico → global).
window.saludarUsuario = saludarUsuario;

// El objeto authActions se ha movido a js/services/auth-service.js
// para centralizar la lógica de autenticación (Email + Social)


document.getElementById('signUpBtn')?.addEventListener('click', authActions.signUp);
document.getElementById('loginBtn')?.addEventListener('click', authActions.login);
ELEMENTS.forgotPasswordLink?.addEventListener('click', (e) => {
    e.preventDefault();
    authActions.resetPassword();
});
ELEMENTS.updatePasswordBtn?.addEventListener('click', authActions.updatePassword);

// Event Toggle Password Visibility
document.querySelectorAll('.toggle-password').forEach(btn => {
    btn.addEventListener('click', () => {
        const inputId = btn.getAttribute('data-target');
        const input = document.getElementById(inputId);
        const svg = btn.querySelector('svg');

        if (input.type === 'password') {
            input.type = 'text';
            // Cambiar icono a ojo tachado
            svg.innerHTML = `
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
                <line x1="1" y1="1" x2="23" y2="23"></line>
            `;
        } else {
            input.type = 'password';
            // Cambiar icono a ojo abierto
            svg.innerHTML = `
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                <circle cx="12" cy="12" r="3"></circle>
            `;
        }
    });
});

// --- LÓGICA DE MEJORAR PLAN (UPGRADE) ---
ELEMENTS.upgradeBtn?.addEventListener('click', () => {
    if (ELEMENTS.upgradeModal) ELEMENTS.upgradeModal.style.display = 'flex';
});

ELEMENTS.closeUpgrade?.addEventListener('click', () => {
    if (ELEMENTS.upgradeModal) ELEMENTS.upgradeModal.style.display = 'none';
});

window.addEventListener('click', (e) => {
    if (e.target === ELEMENTS.upgradeModal) {
        ELEMENTS.upgradeModal.style.display = 'none';
    }
});

// --- LÓGICA DE MENSAJES (CAMPANA) ---
let mensajesPendientes = false;

function actualizarIconoCampana() {
    if (!ELEMENTS.mensajesIcon) return;
    ELEMENTS.mensajesIcon.src = mensajesPendientes ? 'assets/campana_on.png' : 'assets/campana.png';
    ELEMENTS.mensajesIcon.alt = mensajesPendientes ? 'Mensajes (pendientes)' : 'Mensajes';
}

async function obtenerTokenSesion() {
    // Intento 1: state.supabase si está disponible
    try {
        if (state?.supabase) {
            const session = await state.supabase.auth.getSession();
            if (session?.data?.session?.access_token) {
                return session.data.session.access_token;
            }
        }
    } catch (_) {}

    // Intento 2: leer directamente de localStorage sb-session
    try {
        const raw = localStorage.getItem('sb-session');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed?.access_token) return parsed.access_token;
            if (parsed?.session?.access_token) return parsed.session.access_token;
        }
    } catch (_) {}

    return null;
}

async function cargarMensajes() {
    if (!ELEMENTS.mensajesLista) return;
    const currentUserId = userProfile?.user_id || window.userProfile?.user_id;
    const guardados = JSON.parse(localStorage.getItem('dtv_mensajes') || '[]')
        .filter(m => !m.userId || m.userId === currentUserId);

    // Cargar mensajes personales del mentor desde Supabase
    let mensajesPersonales = [];
    let supabaseError = null;
    try {
        const token = await obtenerTokenSesion();
        if (!token) {
            supabaseError = 'No hay sesión de Supabase activa';
        } else {
            const res = await fetch('/api/chat?action=listar-mensajes', {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (res.ok) {
                const data = await res.json();
                mensajesPersonales = data.mensajes || [];
            } else {
                supabaseError = `Error ${res.status} al cargar mensajes personales`;
            }
        }
    } catch (e) {
        supabaseError = e.message;
        console.warn('No se pudieron cargar mensajes personales de Supabase:', e.message);
    }

    // Mezclar: mensajes personales primero (más recientes), luego los de localStorage
    const todos = [...mensajesPersonales, ...guardados];

    ELEMENTS.mensajesLista.innerHTML = '';
    if (todos.length === 0) {
        let vacioMsg = 'No tienes mensajes nuevos.';
        if (supabaseError) vacioMsg = `No se pudieron cargar los mensajes: ${supabaseError}`;
        ELEMENTS.mensajesLista.innerHTML = `<div class="mensaje-vacio" style="text-align:center;color:#888;padding:30px;">${vacioMsg}</div>`;
        mensajesPendientes = false;
    } else {
        todos.forEach(m => {
            const div = document.createElement('div');
            div.id = `msg-${m.id}`;
            div.className = 'mensaje-item';
            div.style.cssText = 'border-bottom:1px solid #eee;padding:12px;display:flex;flex-direction:column;gap:8px;background:#fafaf6;border-radius:10px;';
            const fecha = m.fecha ? new Date(m.fecha).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
            const remitente = m.remitente ? ` — ${m.remitente}` : '';

            // --- Archivo adjunto (imagen o PDF) ---
            let archivoHtml = '';
            if (m.archivo_datos) {
                const esImagen = m.archivo_tipo && m.archivo_tipo.startsWith('image/');
                const esPdf = m.archivo_tipo === 'application/pdf';
                const dataUrl = `data:${m.archivo_tipo};base64,${m.archivo_datos}`;
                if (esImagen) {
                    archivoHtml = `
                        <div style="margin-top:6px;display:flex;flex-direction:column;align-items:center;gap:4px;">
                            <img src="${dataUrl}" alt="${m.archivo_nombre}" style="width:100px;height:150px;object-fit:cover;border-radius:6px;border:1px solid #ddd;cursor:pointer;" title="${m.archivo_nombre}" onclick="abrirZoomImagen('${dataUrl}', '${m.archivo_nombre}')">
                            <div style="font-size:0.75em;color:#666;">${m.archivo_nombre}</div>
                            <a href="${dataUrl}" download="${m.archivo_nombre}" style="font-size:0.75em;color:#8e7d6d;text-decoration:none;">⬇ Descargar imagen</a>
                        </div>`;
                } else if (esPdf) {
                    archivoHtml = `
                        <div style="margin-top:6px;display:flex;align-items:center;gap:8px;">
                            <span style="font-size:1.2rem;">📄</span>
                            <a href="${dataUrl}" download="${m.archivo_nombre}" style="font-size:0.85em;color:#8e7d6d;text-decoration:none;">Descargar PDF: ${m.archivo_nombre}</a>
                        </div>`;
                }
            }

            // --- Texto desplegable ---
            const nl2br = (t) => String(t || '').replace(/\n/g, '<br>');
            const textoCortoRaw = (m.texto || '').length > 80 ? (m.texto || '').slice(0, 80) + '…' : (m.texto || '');
            const textoCorto = nl2br(textoCortoRaw);
            const textoLargo = nl2br(m.texto || '');
            const textoHtml = textoLargo.length > 80
                ? `<div class="mensaje-texto" id="texto-${m.id}" style="font-size:0.85em;color:#666;margin-top:4px;max-height:3em;overflow:hidden;position:relative;">${textoCorto}</div>
                   <button type="button" class="btn-ver-mas" data-id="${m.id}" style="font-size:0.75em;color:#8e7d6d;background:none;border:none;cursor:pointer;margin-top:2px;">Ver más</button>`
                : `<div class="mensaje-texto" id="texto-${m.id}" style="font-size:0.85em;color:#666;margin-top:4px;">${textoLargo}</div>`;

            div.innerHTML = `
                <div style="flex:1;">
                    <div style="font-weight:600;font-size:0.95em;color:#333;">${m.titulo || 'Mensaje'}${remitente}</div>
                    ${textoHtml}
                    <div style="font-size:0.75em;color:#999;margin-top:6px;">${fecha}</div>
                    ${archivoHtml}
                </div>
                <button type="button" class="btn-borrar-msg" data-id="${m.id}" title="Eliminar mensaje" style="background:none;border:none;cursor:pointer;font-size:1.2rem;color:#999;padding:0 8px;">🗑</button>
            `;

            // Evento "Ver más" / "Ver menos"
            const btnVerMas = div.querySelector('.btn-ver-mas');
            if (btnVerMas) {
                btnVerMas.onclick = () => {
                    const textoEl = document.getElementById(`texto-${m.id}`);
                    if (btnVerMas.textContent === 'Ver más') {
                        textoEl.style.maxHeight = 'none';
                        textoEl.innerHTML = textoLargo;
                        btnVerMas.textContent = 'Ver menos';
                    } else {
                        textoEl.style.maxHeight = '3em';
                        textoEl.innerHTML = textoCorto;
                        btnVerMas.textContent = 'Ver más';
                    }
                };
            }

            ELEMENTS.mensajesLista.appendChild(div);
        });
        mensajesPendientes = true;
    }
    actualizarIconoCampana();
}

async function borrarMensaje(id) {
    const token = await obtenerTokenSesion();
    if (!token) {
        alert('No hay sesión de Supabase activa.');
        return;
    }

    try {
        const res = await fetch('/api/chat?action=borrar-mensaje', {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ id, borrado: true })
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            alert(err.error || 'Error al eliminar el mensaje.');
            return;
        }

        const el = document.getElementById(`msg-${id}`);
        if (el) el.remove();

        if (!ELEMENTS.mensajesLista || ELEMENTS.mensajesLista.children.length === 0) {
            ELEMENTS.mensajesLista.innerHTML = '<div class="mensaje-vacio" style="text-align:center;color:#888;padding:30px;">No tienes mensajes nuevos.</div>';
            mensajesPendientes = false;
            actualizarIconoCampana();
        }
    } catch (e) {
        console.error('Error borrando mensaje:', e);
        alert('Error al eliminar el mensaje.');
    }
}

// Polling de mensajes en tiempo real (siempre activo para actualizar el icono de la campana)
let pollingMensajesTimer = null;

function iniciarPollingMensajes() {
    if (pollingMensajesTimer) return;
    // Verificación inmediata al iniciar (no esperar los 5 min del primer intervalo)
    verificarMensajesPendientes();
    pollingMensajesTimer = setInterval(async () => {
        await verificarMensajesPendientes();
    }, 300000);
}

function detenerPollingMensajes() {
    if (pollingMensajesTimer) {
        clearInterval(pollingMensajesTimer);
        pollingMensajesTimer = null;
    }
}

// Verifica si hay mensajes nuevos y actualiza el icono de la campana (sin renderizar la lista)
async function verificarMensajesPendientes() {
    console.log('🔍 verificarMensajesPendientes: iniciando...');
    const token = await obtenerTokenSesion();
    if (!token) {
        console.log('⚠️ verificarMensajesPendientes: sin token de sesión');
        mensajesPendientes = false;
        actualizarIconoCampana();
        return;
    }

    try {
        const res = await fetch('/api/chat?action=listar-mensajes', {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        console.log('📡 verificarMensajesPendientes: status', res.status);
        if (!res.ok) {
            mensajesPendientes = false;
            actualizarIconoCampana();
            return;
        }
        const data = await res.json();
        console.log('📩 verificarMensajesPendientes: datos recibidos', data?.mensajes?.length || 0, 'mensajes');
        const mensajesPersonales = data.mensajes || [];
        const guardados = JSON.parse(localStorage.getItem('dtv_mensajes') || '[]');
        mensajesPendientes = (mensajesPersonales.length + guardados.length) > 0;
        console.log('🔔 verificarMensajesPendientes: mensajesPendientes =', mensajesPendientes);
    } catch (e) {
        console.error('❌ verificarMensajesPendientes error:', e);
        mensajesPendientes = false;
    }
    actualizarIconoCampana();
}

function marcarMensajesLeidos() {
    mensajesPendientes = false;
    actualizarIconoCampana();
}

// Recibir aviso de nuevo mensaje desde mi_viaje (modulo completado)
window.addEventListener('dtv-nuevo-mensaje', () => {
    cargarMensajes();
});

ELEMENTS.mensajesBtn?.addEventListener('click', () => {
    cargarMensajes();
    if (ELEMENTS.mensajesModal) {
        ELEMENTS.mensajesModal.style.display = 'flex';
        iniciarPollingMensajes();
    }
});

// Delegación de clics para botones de borrar mensaje (contenido dinámico)
document.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-borrar-msg');
    if (btn) {
        const id = btn.dataset.id;
        if (id) borrarMensaje(id);
    }
});

ELEMENTS.closeMensajes?.addEventListener('click', () => {
    marcarMensajesLeidos();
    detenerPollingMensajes();
    if (ELEMENTS.mensajesModal) ELEMENTS.mensajesModal.style.display = 'none';
});

window.addEventListener('click', (e) => {
    if (e.target === ELEMENTS.mensajesModal) {
        marcarMensajesLeidos();
        detenerPollingMensajes();
        if (ELEMENTS.mensajesModal) ELEMENTS.mensajesModal.style.display = 'none';
    }
});

document.querySelectorAll('#authEmail, #authPassword').forEach(el => {
    el?.addEventListener('keydown', e => e.key === 'Enter' && authActions.login());
});

// --- LÓGICA DE CONTEXTO DEL ALUMNO (SUPABASE) ---

// La obtención de contexto ahora se realiza de forma segura en el servidor (api/chat.js)


async function sendMessage() {
    let text = ELEMENTS.chatInput.value.trim();
    const hasFile = window.FILES && window.FILES.selectedFile;
    if (!text && !hasFile) return;
    window.userHasSentMessage = true;

    if (!text && hasFile) {
        const fileType = window.FILES.selectedFile.type || '';
        const fileName = window.FILES.selectedFile.name || '';
        const isPdf = fileType.includes('pdf') || fileName.toLowerCase().endsWith('.pdf');
        const isImage = fileType.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(fileName);
        
        if (isPdf) {
            text = "Analiza esta partitura musical por favor.";
        } else if (isImage) {
            text = "Analiza esta imagen.";
        } else if (fileType.startsWith('audio/')) {
            text = "Analiza esta grabación de voz por favor.";
        } else {
            text = "Analiza este archivo por favor.";
        }
    }

    const contenedorUsuario = appendMessage(text, 'user', null, { pending: true });
    // Fire & forget: guardar en paralelo sin bloquear la IA.
    // .then: enlaza el id en cuanto exista (así el 🗑 se activa aunque
    // la respuesta de la IA falle) y se reutiliza abajo para el push.
    const guardadoUsuario = guardarMensajeDB(text, 'user');
    guardadoUsuario.then(id => {
        if (id && contenedorUsuario) {
            enlazarMsgId(contenedorUsuario, id);
        } else if (contenedorUsuario) {
            // Sin id en BD no hay nada que borrar: se oculta el 🗑
            contenedorUsuario.querySelectorAll('.trash-msg-btn').forEach(b => b.remove());
        }
    });

    // Obtener datos de archivo si existen
    const fileData = window.FILES ? await window.FILES.getFileData() : null;
    if (fileData) {
        window.FILES.clearFile(); // Limpiar UI tras recoger los datos
    }

    ELEMENTS.chatInput.value = '';
    ELEMENTS.chatInput.style.height = 'auto'; // Reset height after sending
    ELEMENTS.chatInput.disabled = true;
    ELEMENTS.sendBtn.disabled = true;

    // Mostrar botón de parar
    let abortController = null;
    if (ELEMENTS.stopBtn) {
        ELEMENTS.stopBtn.style.display = 'flex';
        ELEMENTS.sendBtn.style.display = 'none';
        abortController = new AbortController();
        ELEMENTS.stopBtn.onclick = () => abortController?.abort();
    }

    // --- ESTADO PENSANDO ---
    const thinkingId = 'msg-thinking-' + Date.now();
    const responseId = 'ia-response-' + Date.now();
    let thinkingMsg = "Procesando respuesta...";
    if (fileData) {
        if (fileData.mimeType && fileData.mimeType.startsWith('audio')) {
            thinkingMsg = "Analizando audio y preparando respuesta...";
        } else {
            thinkingMsg = "Analizando archivo y preparando respuesta...";
        }
    }
    appendMessage(thinkingMsg, 'ia thinking', thinkingId);

    // Contenedor para la respuesta progresiva (declarado fuera del try
    // para que el catch pueda acceder a él si falla el stream).
    let responseText = "";

    try {
        ['msg-botiquin', 'msg-bienvenida'].forEach(id => document.getElementById(id)?.remove());

        const { data: { user } } = await state.supabase.auth.getUser();
        const modeloIA = localStorage.getItem('dtv_ia_model') || 'gemini';
        const extraData = {
            userId: user?.id,
            originPost: sessionStorage.getItem('dtv_origin_post'),
            originCat: sessionStorage.getItem('dtv_origin_cat'),
            canRecommend: canAIRecommend(),
            blogLibrary: blogLibrary,
            fileData: fileData, // <--- CRITICAL FIX: Include the file data
            preferredProvider: modeloIA === 'abliteration' ? 'abliteration' : undefined
        };

        await llamarGemini(text, chatHistory, "mentor_chat", extraData, (chunk, fullText) => {
            if (responseText === "") {
                document.getElementById(thinkingId)?.remove();
                appendMessage("", 'ia', responseId);
            }

            responseText = fullText;
            // Ahora el ID está en el contenedor, así que buscamos el div.message dentro
            const container = document.getElementById(responseId);
            const resEl = container?.querySelector('.message.ia');
            if (resEl) {
                let cleanDisplay = responseText.replace(/\[\s*SESION\\?_?FINAL\s*\]/gi, "").trim();

                cleanDisplay = window.renderSafeMarkdown(cleanDisplay + " ▮");

                // Parsear tags de pronunciación (SOBRE EL HTML GENERADO POR MARKED)
                if (window.PRONUNCIATION) {
                    cleanDisplay = window.PRONUNCIATION.parseTags(cleanDisplay);
                }

                resEl.innerHTML = cleanDisplay;
            }
        }, abortController?.signal);

        // Primero actualizamos el contenido final sin el cursor y SIN el tag técnico
        const finalContainer = document.getElementById(responseId);
        const finalEl = finalContainer?.querySelector('.message.ia');

        const cleanFinalText = responseText.replace(/\[\s*SESION\\?_?FINAL\s*\]/gi, "").trim();
        if (finalEl) {
            let parsedText = window.renderSafeMarkdown(cleanFinalText);
            if (window.PRONUNCIATION) {
                parsedText = window.PRONUNCIATION.parseTags(parsedText);
            }
            finalEl.innerHTML = parsedText;
        }

        sessionStorage.removeItem('dtv_origin_post');
        sessionStorage.removeItem('dtv_origin_cat');

        if (responseText && responseText.trim() !== "") {
            const msgId = await guardarMensajeDB(responseText, 'ia');
            if (msgId) {
                activarFeedback(responseId, msgId);
            } else {
                // Sin id en BD no hay nada que votar/borrar: se quita el cluster
                document.getElementById(responseId)?.querySelector('.feedback-btns')?.remove();
            }
            const userIdMsg = await guardadoUsuario;
            const now = new Date().toISOString();
            chatHistory.push(
                { role: "user", parts: [{ text }], created_at: now, msgId: userIdMsg || undefined },
                { role: "model", parts: [{ text: responseText }], created_at: now, msgId: msgId || undefined }
            );

            if (chatHistory.length % 4 === 0 && chatHistory.length >= 4) {
                MODULOS.generarCronicaSesion();
            }
            if (chatHistory.length > 20) chatHistory = chatHistory.slice(-20);
        }

        // --- INSERTAR BOTONES SI ES DESPEDIDA (Detectando el Tag Técnico con regex flexible) ---
        const sessionFinalRegex = /\[\s*SESION\\?_?FINAL\s*\]/i;
        if (responseText && sessionFinalRegex.test(responseText)) {
            console.log("✅ [Protocolo Cierre] Tag [SESION_FINAL] detectado (vía regex). Disparando botones.");
            const targetEl = finalEl || document.getElementById(responseId)?.querySelector('.message.ia');
            if (targetEl) crearBotonesAccionFinal(targetEl);
        }
    } catch (e) {
        document.getElementById(thinkingId)?.remove();
        if (e.name === 'AbortError' || /abort/i.test(e.message || '') || e instanceof DOMException) {
            console.log('⏹ Respuesta detenida por el usuario');
            // También eliminar mensaje de pensando si aún existe
            document.getElementById(thinkingId)?.remove();
            // La respuesta parcial (si la hay) se conserva y el usuario puede
            // pedir "Regenerar" desde su propia burbuja.
        } else if ((responseText || "") && (responseText || "").trim() !== "") {
            // El stream se cortó (red, timeout, etc.) pero ya recibimos parte
            // de la respuesta. La tratamos como éxito parcial: la guardamos
            // y no mostramos el error de "Reintentar".
            console.warn('⚠️ Stream interrumpido, guardando respuesta parcial:', (responseText || "").length, 'caracteres');

            const finalContainer = document.getElementById(responseId);
            const finalEl = finalContainer?.querySelector('.message.ia');
            const cleanFinalText = (responseText || "").replace(/\[\s*SESION\\?_?FINAL\s*\]/gi, "").trim();
            if (finalEl) {
                let parsedText = window.renderSafeMarkdown(cleanFinalText);
                if (window.PRONUNCIATION) {
                    parsedText = window.PRONUNCIATION.parseTags(parsedText);
                }
                finalEl.innerHTML = parsedText;
            }

            sessionStorage.removeItem('dtv_origin_post');
            sessionStorage.removeItem('dtv_origin_cat');

            if ((responseText || "") && (responseText || "").trim() !== "") {
                const msgId = await guardarMensajeDB(responseText || "", 'ia');
                if (msgId) {
                    activarFeedback(responseId, msgId);
                } else {
                    document.getElementById(responseId)?.querySelector('.feedback-btns')?.remove();
                }
                const now = new Date().toISOString();
                chatHistory.push(
                    { role: "user", parts: [{ text }], created_at: now, msgId: contenedorUsuario?.dataset?.msgId || undefined },
                    { role: "model", parts: [{ text: responseText || "" }], created_at: now, msgId: msgId || undefined }
                );
            }
        } else {
            console.error("Error en sendMessage:", e);

            // Mensaje de error claro y accionable, con botón de reintento.
            const esRed = e instanceof TypeError || /fetch|network|Failed to fetch/i.test(e.message || '');
            const textoError = esRed
                ? 'No he podido conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.'
                : 'Vaya, parece que hoy tengo un nudo en la garganta. ¿Puedes intentarlo otra vez?';

            const tieneRespuestaParcial = (responseText || "").trim() !== "";

            appendErrorMessage(textoError, {
                texto: text,
                contenedor: contenedorUsuario,
                respuestaParcial: tieneRespuestaParcial
            });

            // Si la respuesta quedó a medias, se elimina la burbuja vacía.
            const parcial = document.getElementById(responseId);
            if (parcial && !parcial.querySelector('.message.ia')?.textContent?.trim()) {
                parcial.remove();
            }
        }
    } finally {
        document.getElementById(thinkingId)?.remove();
        ELEMENTS.chatInput.disabled = false;
        ELEMENTS.sendBtn.disabled = false;
        if (ELEMENTS.stopBtn) ELEMENTS.stopBtn.style.display = 'none';
        if (ELEMENTS.sendBtn) ELEMENTS.sendBtn.style.display = '';
        abortController = null;
    }
}

async function guardarMensajeDB(texto, emisor, customDate = null) {
    try {
        const { data: { user } } = await state.supabase.auth.getUser();
        if (!user) return null;

        console.log(`Intentando guardar mensaje de ${emisor}...`);

        // Aseguramos que existe una conversación activa donde colgarlo.
        let conversacionId = null;
        if (emisor !== 'resumen_diario' && emisor !== 'sistema' && window.CONVERSATIONS?.migrationReady) {
            try {
                conversacionId = await window.CONVERSATIONS.ensureCurrent();
            } catch (e) {
                console.warn('[Chat] No se pudo asegurar la conversación:', e?.message || e);
            }
        } else if (window.CONVERSATIONS?.currentId) {
            conversacionId = window.CONVERSATIONS.currentId;
        }

        const payload = {
            texto: texto,
            emisor: emisor,
            alumno: user.id
        };

        // Los mensajes internos (crónica/resumen) se guardan sin conversación:
        // así nunca aparecen en la barra lateral ni se mezclan con el hilo.
        if (conversacionId && emisor !== 'resumen_diario' && emisor !== 'sistema') {
            payload.conversacion_id = conversacionId;
        }

        if (customDate) payload.created_at = customDate;

        const { data: nuevo, error } = await state.supabase
            .from('mensajes')
            .insert(payload)
            .select('id')
            .maybeSingle();

        if (error) {
            // Si es error de red (sin respuesta HTTP de Supabase), guardar en IndexedDB para reintento posterior
            const esErrorRed = !error || error.status === undefined || error.status === null;
            if (esErrorRed) {
                console.warn("[Offline] Sin red, guardando mensaje en IndexedDB...");
                await guardarMensajeOffline(texto, emisor, user.id, conversacionId, customDate);
            } else {
                console.error("Error Supabase (insert):", error);
            }
            return null;
        } else {
            console.log("Mensaje guardado correctamente.");

            // Refrescar la barra lateral (contador / fecha / título).
            window.dispatchEvent(new CustomEvent('dtv:message-saved', {
                detail: { id: nuevo?.id || null, emisor }
            }));

            // Poner título automático a la conversación con su primer mensaje.
            if (emisor === 'user' && conversacionId) {
                window.CONVERSATIONS?.autoTitle?.(conversacionId, texto);
            }

            // --- ACTUALIZAR ACTIVIDAD PARA EMAIL DE INACTIVIDAD ---
            await state.supabase
                .from('user_profiles')
                .update({
                    last_active_at: new Date().toISOString(),
                    email_inactividad_10_enviado: false // Resetear flag si vuelve a estar activo
                })
                .eq('user_id', user.id);

            // Generar resumen proactivo si es mensaje de la IA
            if (emisor === 'ia') {
                MODULOS.generarYGuardarResumen();
            }
            return nuevo?.id || null;
        }
    } catch (e) {
        const esErrorRed = !e || e.status === undefined || e.status === null || /failed to fetch|network/i.test(e.message || '');
        if (esErrorRed) {
            console.warn("[Offline] Sin red (catch), guardando mensaje en IndexedDB...");
            await guardarMensajeOffline(texto, emisor, user && user.id ? user.id : null, conversacionId, customDate);
        } else {
            console.error("Error crítico guardando mensaje:", e);
        }
        return null;
    }
}

// Timestamp de inicio de la sesión actual (se actualiza al cargar el perfil)
let sessionStartTime = new Date().toISOString();

async function exportarChatDoc(conversacionId = null) {
    try {
        if (!state.supabase || !userProfile) {
            alertCustom("Inicia sesión para descargar tu conversación.");
            return;
        }

        console.log("📥 Generando documento de la conversación...");

        // 1. Mensajes a exportar:
        //    - Si hay conversación activa, SOLO esa conversación.
        //    - Si no (modo degradado), los de la sesión actual como antes.
        const convId = conversacionId || window.CONVERSATIONS?.currentId || null;
        const usaConversacion = !!(convId && window.CONVERSATIONS?.migrationReady);

        let query = state.supabase
            .from('mensajes')
            .select('created_at, texto, emisor, conversacion_id')
            .eq('alumno', userProfile.user_id)
            .order('created_at', { ascending: true });

        if (usaConversacion) {
            query = query.eq('conversacion_id', convId);
        } else {
            query = query.gte('created_at', sessionStartTime);
        }

        const { data: mensajes, error } = await query;

        if (error) throw error;

        let mensajesFinales = mensajes;
        if (!mensajesFinales || mensajesFinales.length === 0) {
            const { data: backupMsgs } = await state.supabase
                .from('mensajes')
                .select('created_at, texto, emisor')
                .eq('alumno', userProfile.user_id)
                .order('created_at', { ascending: false })
                .limit(20);

            if (backupMsgs && backupMsgs.length > 0) {
                mensajesFinales = backupMsgs.reverse();
            } else {
                alertCustom("No he encontrado mensajes que descargar en esta conversación.");
                return;
            }
        }

        // Nunca exportar material interno (crónicas/resúmenes).
        mensajesFinales = mensajesFinales.filter(
            m => m.emisor !== 'resumen_diario' && m.emisor !== 'sistema'
        );

        if (mensajesFinales.length === 0) {
            alertCustom("Esta conversación aún no tiene mensajes que descargar.");
            return;
        }

        // Título de la conversación para la cabecera y el nombre del archivo.
        const convMeta = window.CONVERSATIONS?.list?.find(c => c.id === convId);
        const tituloConv = usaConversacion
            ? (convMeta?.titulo || 'Conversación')
            : 'Sesión actual';

        // 3. Crear el contenido en HTML para el .doc

        // Convertimos el logo a Base64 para que el documento sea autónomo y no pida "actualizar enlaces"
        let base64Logo = "";
        try {
            const resp = await fetch(window.location.origin + "/assets/logo-appDTV2.png");
            if (resp.ok) {
                const blob = await resp.blob();
                base64Logo = await new Promise(resolve => {
                    const reader = new FileReader();
                    reader.onloadend = () => resolve(reader.result);
                    reader.readAsDataURL(blob);
                });
            }
        } catch (e) {
            console.error("Error convirtiendo logo a base64:", e);
        }

        const logoUrl = base64Logo || "";
        let htmlBody = `
            <html>
            <head>
                <meta charset="utf-8">
                <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
                <style>
                    body { font-family: Arial, Helvetica, sans-serif; color: #333; line-height: 1.5; }
                    .header { text-align: center; margin-bottom: 30px; border-bottom: 1px solid #8e7d6d; padding-bottom: 15px; }
                    .logo { height: 80px; margin-bottom: 10px; }
                    .title { color: #8e7d6d; font-size: 24pt; margin: 0; font-weight: normal; }
                    .subtitle { color: #666; font-size: 11pt; font-style: italic; }
                    .metadata { margin-bottom: 30px; font-size: 10pt; color: #888; text-align: right; }
                    .message-box { margin-bottom: 25px; padding: 15px; border-radius: 10px; }
                    .label { font-weight: bold; text-transform: uppercase; font-size: 9pt; letter-spacing: 1px; margin-bottom: 5px; display: block; }
                    .usuario-label { color: #2c3e50; }
                    .mentor-label { color: #8e7d6d; }
                    .time { font-weight: normal; font-size: 8pt; color: #aaa; margin-left: 10px; }
                    .content { font-size: 11pt; white-space: pre-wrap; }
                    .footer { margin-top: 50px; text-align: center; font-size: 9pt; color: #8e7d6d; border-top: 1px solid #eee; padding-top: 20px; }
                </style>
            </head>
            <body>
                <div class="header">
                    ${logoUrl ? `<img src="${logoUrl}" width="150" style="margin-bottom:10px;">` : ""}
                    <h1 style="color:#8e7d6d; font-size:20pt; margin:0;">Bitácora de Alquimia Vocal</h1>
                    <p style="color:#666; font-style:italic;">El viaje hacia tu propia voz</p>
                </div>

                <div class='metadata'>
                    Alumno: ${userProfile.nombre || userProfile.email}<br>
                    Conversación: ${tituloConv}<br>
                    Fecha de la sesión: ${new Date().toLocaleDateString('es-ES', { day: '2-digit', month: 'long', year: 'numeric' })}
                </div>

                <div class='messages'>
        `;

        mensajesFinales.forEach(msg => {
            if (msg.emisor === 'resumen_diario' || msg.emisor === 'sistema') return;

            const time = new Date(msg.created_at).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
            const isMentor = msg.emisor === 'ia';
            const labelClass = isMentor ? 'mentor-label' : 'usuario-label';
            const labelText = isMentor ? 'MENTOR VOCAL' : (userProfile.nombre?.toUpperCase() || 'ALUMNO');

            // Limpiar Markdown básico para el Word
            const cleanText = msg.texto.replace(/\*\*(.*?)\*\*/g, '$1').replace(/\*(.*?)\*/g, '$1');

            htmlBody += `
                <div class='message-box'>
                    <span class='label ${labelClass}'>${labelText} <span class='time'>${time}</span></span>
                    <div class='content'>${cleanText}</div>
                </div>
            `;
        });

        htmlBody += `
                </div>
                <div class='footer'>
                    © 2026 Despierta tu Voz. Todos los derechos reservados.<br>
                    <i>"Tu voz es el espejo de tu alma."</i>
                </div>
            </body>
            </html>
        `;

        // 4. Crear el Blob y descargar con codificación UTF-8 garantizada
        // Usamos TextEncoder para convertir el HTML a bytes UTF-8 reales (evita problemas con ñ y tildes)
        const encoder = new TextEncoder(); // TextEncoder siempre usa UTF-8
        const encodedBody = encoder.encode(htmlBody);
        const bom = new Uint8Array([0xEF, 0xBB, 0xBF]); // BOM UTF-8 para que Word lo reconozca
        const finalBytes = new Uint8Array(bom.length + encodedBody.length);
        finalBytes.set(bom, 0);
        finalBytes.set(encodedBody, bom.length);
        const blob = new Blob([finalBytes], { type: 'application/msword' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `Sesion_DTV_${(userProfile.nombre || 'Alquimia').replace(/[^\p{L}\p{N}_-]+/gu, '_')}_${new Date().toISOString().split('T')[0]}.doc`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        console.log("✅ Documento de sesión generado con éxito.");
    } catch (e) {
        console.error("Error al exportar DOC:", e);
        alertCustom("Hubo un error al preparar tu documento.");
    }
}

function crearBotonesAccionFinal(parentDiv) {
    console.log("🔘 [Botones] Intentando crear botones...");
    console.log("🔘 [Botones] parentDiv:", parentDiv);

    if (!parentDiv) {
        console.warn("🔘 [Botones] parentDiv es null, abortando");
        return;
    }

    // Evitar duplicados si ya existen
    if (parentDiv.querySelector('.chat-action-container')) {
        console.log("🔘 [Botones] Ya existen botones, abortando");
        return;
    }

    console.log("🔘 [Botones] Creando contenedor de botones...");
    const actionContainer = document.createElement('div');
    actionContainer.className = 'chat-action-container';
    actionContainer.style.marginTop = '15px';
    actionContainer.style.display = 'flex';
    actionContainer.style.flexDirection = 'column';
    actionContainer.style.gap = '10px';

    // Botón: Descargar Conversación
    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'chat-download-btn';
    downloadBtn.innerHTML = '📥 Descargar sesión (.doc)';
    downloadBtn.onclick = (e) => {
        e.stopPropagation();
        exportarChatDoc();
    };
    actionContainer.appendChild(downloadBtn);

    // Botón: Guardar y Cerrar Sesión
    const logoutBtn = document.createElement('button');
    logoutBtn.className = 'chat-logout-btn';
    logoutBtn.innerHTML = '✨ Guardar y Cerrar Sesión';
    logoutBtn.onclick = (e) => {
        e.stopPropagation();
        logoutBtn.innerHTML = '⌛ Guardando...';
        logoutBtn.disabled = true;
        ELEMENTS.navButtons.logout.click();
    };
    actionContainer.appendChild(logoutBtn);

    parentDiv.appendChild(actionContainer);
    console.log("✅ [Botones] Botones creados y añadidos correctamente");
    console.log("🔘 [Botones] Contenedor final:", actionContainer);
}

async function appendErrorMessage(texto, retry = null) {
    const container = document.createElement('div');
    container.className = 'ia-container';
    const id = 'msg-error-' + Date.now();
    container.id = id;
    // Este aviso no existe en la BD: se borra solo del DOM.
    container.dataset.localOnly = 'true';

    const avatar = document.createElement('div');
    avatar.className = 'ia-avatar';
    avatar.innerHTML = `<img src="assets/foto-avatar.PNG" alt="Mentor" onclick="abrirGloboAvatar(this.src)" style="cursor:pointer">`;

    const col = document.createElement('div');
    col.className = 'ia-col';

    const div = document.createElement('div');
    div.className = 'message ia';
    div.setAttribute('role', 'alert');

    const box = document.createElement('div');
    box.className = 'msg-error-box';
    box.textContent = texto;
    div.appendChild(box);

    // Botón de reintento: descarta el mensaje que falló (BD + DOM) y lo
    // vuelve a enviar, para no acumular duplicados en la conversación.
    if (retry?.texto) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'msg-error-retry';
        btn.innerHTML = `
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/>
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
            </svg>
            Reintentar`;
        btn.addEventListener('click', async e => {
            e.stopPropagation();
            btn.disabled = true;

            // Si no hay respuesta parcial de la IA, reenviar directamente sin mostrar el modal.
            if (!retry?.respuestaParcial) {
                btn.textContent = 'Reenviando…';
                try {
                    const msgId = retry.contenedor?.dataset?.msgId;
                    if (msgId) {
                        await state.supabase.from('mensajes').delete().eq('id', msgId);
                    }
                    retry.contenedor?.remove();
                    container.remove();
                } catch (err) {
                    console.warn('[Reintentar] No se pudo limpiar el mensaje previo:', err?.message || err);
                }
                btn.textContent = 'Reintentando…';
                await enviarMensajeTexto(retry.texto);
                return;
            }

            // Tres opciones: Borrar / Mantener / Cancelar (solo cuando hay respuesta parcial)
            const opcion = prompt(
                'La respuesta de la IA se quedó a medias.\n\n' +
                '¿Quieres borrarla y volver a enviar el mensaje? Escribe: Borrar\n' +
                '¿Quieres mantener el mensaje y reenviar la consulta (se añadirá debajo)? Escribe: Mantener\n' +
                '¿Quieres salir sin hacer nada? Escribe: Cancelar'
            );

            if (!opcion || opcion.trim().toLowerCase() === 'cancelar') {
                btn.textContent = 'Cancelado';
                return;
            }

            const mantener = opcion.trim().toLowerCase() === 'mantener';

            if (!mantener) {
                // BORRAR: eliminar mensaje de usuario de BD y DOM, limpiar huérfanas, reenviar
                btn.textContent = 'Borrando…';
                try {
                    const msgId = retry.contenedor?.dataset?.msgId;
                    if (msgId) {
                        await state.supabase.from('mensajes').delete().eq('id', msgId);
                    }
                    retry.contenedor?.remove();
                    container.remove();

                    // También limpiar cualquier burbuja de IA parcial huérfana
                    let prev = container.previousElementSibling;
                    while (prev && !prev.classList.contains('user-container')) {
                        if (prev.classList.contains('ia-container')) {
                            const iaEl = prev;
                            prev = prev.previousElementSibling;
                            iaEl.remove();
                        } else {
                            prev = prev.previousElementSibling;
                        }
                    }
                } catch (err) {
                    console.warn('[Reintentar] No se pudo limpiar el mensaje previo:', err?.message || err);
                }
                btn.textContent = 'Reintentando…';
                await enviarMensajeTexto(retry.texto);
            } else {
                // MANTENER: conservar respuesta parcial, quitar solo el aviso de error y reenviar debajo
                btn.textContent = 'Manteniendo…';
                container.remove();
                await enviarMensajeTexto(retry.texto);
            }
        });
        box.appendChild(btn);
    }

    const trashBtn = document.createElement('button');
    trashBtn.className = 'trash-msg-btn';
    trashBtn.setAttribute('aria-label', 'Descartar este aviso de error');
    trashBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
    trashBtn.title = 'Eliminar mensaje de error';
    trashBtn.onclick = (e) => {
        e.stopPropagation();
        eliminarMensaje(container);
    };
    div.appendChild(trashBtn);

    container.appendChild(avatar);
    container.appendChild(col);
    col.appendChild(div);

    ELEMENTS.chatBox.appendChild(container);
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ─────────────────────────────────────────────────────────────────────────
// ACCIONES DE MENSAJE: escuchar (TTS), regenerar, editar y reintentar
// ─────────────────────────────────────────────────────────────────────────

/** Convierte markdown a texto plano para que el TTS no lea asteriscos. */
function markdownToPlain(text) {
    return String(text || '')
        .replace(/```[\s\S]*?```/g, ' (bloque de código) ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/[*_~]{1,3}/g, '')
        .replace(/^\s*[>\-+]\s+/gm, '')
        .replace(/^\s*\d+\.\s+/gm, '')
        .replace(/\|/g, ' ')
        .replace(/\[\s*SESION\\?_?FINAL\s*\]/gi, '')
        .replace(/▮/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Reproductor TTS compartido: una sola locución a la vez.
 * Usa /api/tts (Google TTS), que ya existía en el proyecto.
 */
const TTS_PLAYER = window.DTV_TTS = {
    audio: null,
    btn: null,

    stop() {
        if (this.audio) {
            try { this.audio.pause(); } catch (_) { /* noop */ }
            this.audio = null;
        }
        if (this.btn) {
            this.btn.classList.remove('playing');
            this.btn.classList.remove('activo');
            this.btn.setAttribute('aria-label', 'Escuchar respuesta en voz alta');
            this.btn = null;
        }
        if (window.speechSynthesis) {
            try { window.speechSynthesis.cancel(); } catch (_) { /* noop */ }
        }
    },

    async toggle(textoRaw, btn) {
        // Si ya está sonando este mismo mensaje → parar.
        if (this.btn === btn && this.audio) {
            this.stop();
            return;
        }
        this.stop();

        const texto = markdownToPlain(textoRaw);
        if (!texto) return;

        this.btn = btn;
        btn.classList.add('playing');
        btn.classList.add('activo');
        btn.setAttribute('aria-label', 'Detener la lectura en voz alta');
        btn.disabled = true;

        try {
            const response = await fetch('/api/tts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: texto.slice(0, 4500), languageCode: 'es-ES' })
            });

            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.error || `TTS respondió ${response.status}`);
            }

            const { audioContent } = await response.json();
            if (!audioContent) throw new Error('La respuesta de voz vino vacía.');

            const audio = new Audio(`data:audio/mp3;base64,${audioContent}`);
            this.audio = audio;
            audio.onended = () => this.stop();
            audio.onerror = () => this.stop();
            await audio.play();

        } catch (e) {
            console.error('[TTS] Error:', e);
            this.stop();
            alertCustom(
                'No he podido leerlo en voz alta ahora mismo. ' +
                'Puede que la voz esté desactivada en este momento.'
            );
        } finally {
            if (btn) btn.disabled = false;
        }
    }
};

/** Crea la fila de acciones de un mensaje de la IA. */
function crearAccionesIA(textoRaw, hostContainer) {
    const acciones = document.createElement('div');
    acciones.className = 'msg-actions';
    acciones.setAttribute('role', 'group');
    acciones.setAttribute('aria-label', 'Acciones del mensaje');

    // ── Escuchar ──
    const btnEscuchar = document.createElement('button');
    btnEscuchar.type = 'button';
    btnEscuchar.className = 'msg-action-btn';
    btnEscuchar.title = 'Escuchar esta respuesta';
    btnEscuchar.setAttribute('aria-label', 'Escuchar respuesta en voz alta');
    btnEscuchar.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/>
        </svg>
        <span>Escuchar</span>`;
    btnEscuchar.addEventListener('click', e => {
        e.stopPropagation();
        // Se lee el texto vivo del contenedor (puede haber cambiado por streaming).
        const el = hostContainer?.querySelector('.message.ia');
        TTS_PLAYER.toggle(el ? el.textContent : textoRaw, btnEscuchar);
    });

    // ── Regenerar ──
    const btnRegenerar = document.createElement('button');
    btnRegenerar.type = 'button';
    btnRegenerar.className = 'msg-action-btn';
    btnRegenerar.title = 'Generar otra respuesta a partir de tu último mensaje';
    btnRegenerar.setAttribute('aria-label', 'Regenerar respuesta');
    btnRegenerar.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/>
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
        </svg>
        <span>Regenerar</span>`;
    btnRegenerar.addEventListener('click', e => {
        e.stopPropagation();
        regenerarRespuesta(hostContainer);
    });

    acciones.appendChild(btnEscuchar);
    acciones.appendChild(btnRegenerar);
    return acciones;
}

/**
 * Regenera la respuesta: descarta el último par usuario/IA y vuelve a
 * preguntar lo mismo. Así no se duplica el mensaje del usuario.
 */
async function regenerarRespuesta(iaContainer) {
    if (!iaContainer) return;
    if (ELEMENTS.chatInput?.disabled) {
        alertCustom('Espera a que termine la respuesta actual.');
        return;
    }

    // Localizar el mensaje de usuario inmediatamente anterior en el DOM.
    let prev = iaContainer.previousElementSibling;
    while (prev && !prev.classList.contains('user-container')) {
        prev = prev.previousElementSibling;
    }
    if (!prev) {
        alertCustom('No encuentro tu mensaje anterior para regenerar la respuesta.');
        return;
    }

    const textoUsuario = prev.querySelector('.message')?.textContent
        ?.replace(/▮/g, '')
        .replace(/Copiar mensaje/gi, '')
        .trim();

    if (!textoUsuario) {
        alertCustom('No he podido recuperar el texto de tu mensaje.');
        return;
    }

    const iaId = iaContainer.dataset.msgId || iaContainer.querySelector('.feedback-btns')?.dataset.msgId;
    const userId = prev.dataset.msgId;
    const iaMsgId = iaContainer.querySelector('[data-msg-id]')?.dataset.msgId || iaId;

    TTS_PLAYER.stop();

    try {
        // Borrar de la BD (si están persistidos) y del DOM.
        if (userId) await state.supabase.from('mensajes').delete().eq('id', userId);
        if (iaMsgId) await state.supabase.from('mensajes').delete().eq('id', iaMsgId);

        // Quitar de chatHistory ambos turnos finales.
        chatHistory = chatHistory.filter(entry => {
            const id = String(entry.msgId || '');
            return !(id && (id === String(userId) || id === String(iaMsgId)));
        });
        // Si no tenían id (no persistidos), quitamos los dos últimos turnos.
        if (!userId && !iaMsgId) chatHistory = chatHistory.slice(0, -2);

        iaContainer.remove();
        prev.remove();

        await enviarMensajeTexto(textoUsuario);
    } catch (e) {
        console.error('[Regenerar] Error:', e);
        alertCustom('No he podido regenerar la respuesta. Inténtalo de nuevo.');
    }
}

/**
 * Envía un texto como si el usuario lo hubiera escrito.
 * Lo usan los botones de reintentar / regenerar / editar.
 */
async function enviarMensajeTexto(texto) {
    if (!texto) return;
    if (!ELEMENTS.chatInput) return;
    ELEMENTS.chatInput.value = texto;
    await sendMessage();
}

/** Edita un mensaje del usuario, en la BD y en el contexto de la IA. */
function editarMensaje(userContainer, textoOriginal) {
    if (!userContainer) return;
    if (ELEMENTS.chatInput?.disabled) {
        alertCustom('Espera a que termine la respuesta actual.');
        return;
    }
    if (userContainer.querySelector('.msg-edit-area')) return; // ya editando

    const messageDiv = userContainer.querySelector('.message');
    if (!messageDiv) return;

    // El texto vive en un nodo de texto suelto. Se conserva su referencia y
    // NO se hace innerHTML de ida y vuelta: eso destruiría los listeners de
    // los botones de copiar / editar / borrar.
    const nodoTexto = [...messageDiv.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
    if (!nodoTexto) {
        // Formato inesperado: no se intenta editar en caliente.
        console.warn('[Editar] No se encontró el nodo de texto del mensaje.');
        return;
    }

    const valorOriginal = nodoTexto.nodeValue;

    const area = document.createElement('textarea');
    area.className = 'msg-edit-area';
    area.value = textoOriginal;
    area.setAttribute('aria-label', 'Editar tu mensaje');

    const acciones = document.createElement('div');
    acciones.className = 'msg-edit-actions';

    const guardar = document.createElement('button');
    guardar.type = 'button';
    guardar.className = 'msg-edit-save';
    guardar.textContent = 'Guardar y responder';

    const cancelar = document.createElement('button');
    cancelar.type = 'button';
    cancelar.className = 'msg-edit-cancel';
    cancelar.textContent = 'Cancelar';

    acciones.appendChild(guardar);
    acciones.appendChild(cancelar);

    // Ocultar el texto y montar el editor al principio del mensaje.
    nodoTexto.nodeValue = '';
    messageDiv.insertBefore(area, messageDiv.firstChild);
    messageDiv.insertBefore(acciones, area.nextSibling);
    userContainer.classList.add('editando');
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);

    const cerrarEditor = (textoFinal) => {
        area.remove();
        acciones.remove();
        nodoTexto.nodeValue = textoFinal;
        userContainer.classList.remove('editando');
    };

    const restaurar = () => cerrarEditor(valorOriginal);

    cancelar.addEventListener('click', e => {
        e.stopPropagation();
        restaurar();
    });

    area.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            restaurar();
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            guardar.click();
        }
    });

    guardar.addEventListener('click', async e => {
        e.stopPropagation();
        const nuevo = area.value.trim();
        if (!nuevo) {
            area.focus();
            return;
        }
        if (nuevo === valorOriginal.trim()) {
            restaurar();
            return;
        }

        guardar.disabled = true;
        try {
            const msgId = userContainer.dataset.msgId;

            // 1. BD
            if (msgId) {
                const { error } = await state.supabase
                    .from('mensajes')
                    .update({ texto: nuevo })
                    .eq('id', msgId);
                if (error) throw error;
            }

            // 2. Contexto de la IA
            const entry = chatHistory.find(x => String(x.msgId) === String(msgId));
            if (entry?.parts?.[0]) entry.parts[0].text = nuevo;

            // 3. DOM (conservando los botones existentes)
            cerrarEditor(nuevo);

            // 4. Regenerar la respuesta que seguía a este mensaje.
            const siguiente = userContainer.nextElementSibling;
            if (siguiente && siguiente.classList.contains('ia-container')) {
                const textoPrevio = nuevo;
                const iaId = siguiente.querySelector('[data-msg-id]')?.dataset.msgId;
                if (iaId) await state.supabase.from('mensajes').delete().eq('id', iaId);
                chatHistory = chatHistory.filter(x => String(x.msgId) !== String(iaId));
                siguiente.remove();
                await enviarMensajeTexto(textoPrevio);
            }
        } catch (err) {
            console.error('[Editar] Error:', err);
            guardar.disabled = false;
            alertCustom('No he podido guardar el cambio. Inténtalo de nuevo.');
        }
    });
}

// ─────────────────────────────────────────────────────────────────────────

function appendMessage(text, type, id = null, meta = null) {
    if (!ELEMENTS.chatBox) return;
    // En un render en bloque (abrir una conversación del historial) no se debe
    // hacer scroll por cada mensaje: eso dejaba la vista al final del hilo.
    const silencioso = !!(meta && meta.silencioso);
    const div = document.createElement('div');
    div.className = `message ${type}`;
    // Si no es IA, asignamos el ID directamente al div
    if (!type.startsWith('ia') && id) div.id = id;

    if (type.startsWith('ia')) {
        // Limpiamos siempre el tag técnico para que el usuario nunca lo vea en la interfaz (vía regex flexible)
        let cleanText = window.renderSafeMarkdown(
            text.replace(/\[\s*SESION\\?_?FINAL\s*\]/gi, "").trim()
        );

        // Parsear tags de pronunciación (SOBRE EL HTML GENERADO POR MARKED)
        if (window.PRONUNCIATION) {
            cleanText = window.PRONUNCIATION.parseTags(cleanText);
        }

        div.innerHTML = cleanText;

        if (type !== 'ia-botiquin' && text !== "" && /\[\s*SESION\\?_?FINAL\s*\]/i.test(text)) {
            crearBotonesAccionFinal(div);
        }

        // Si es Botiquín o estado de carga (thinking), no ponemos avatar para limpiar la interfaz
        if (type === 'ia-botiquin' || type.includes('thinking')) {
            if (id) div.id = id;
            ELEMENTS.chatBox.appendChild(div);
            // Pequeño retardo para asegurar el scroll correcto
            if (!silencioso) {
                setTimeout(() => {
                    div.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }, 100);
            }
            return;
        }

        // Crear contenedor para Mensaje + Avatar (resto de mensajes IA)
        const container = document.createElement('div');
        container.className = 'ia-container';

        // IMPORTANTE: Para msg-bienvenida, el ID va en el div del mensaje (para que el CSS funcione)
        // Para otros mensajes con streaming, el ID va en el contenedor (para evitar problemas de columnas)
        if (id) {
            if (id === 'msg-bienvenida') {
                div.id = id; // ID en el mensaje para que el CSS #msg-bienvenida funcione
            } else {
                container.id = id; // ID en el contenedor para streaming
            }
        }

        const avatar = document.createElement('div');
        avatar.className = 'ia-avatar';
        avatar.innerHTML = `<img src="assets/foto-avatar.PNG" alt="Mentor" onclick="abrirGloboAvatar(this.src)" style="cursor:pointer">`;

        // Columna: burbuja + fila de acciones debajo (fuera de la caja)
        const col = document.createElement('div');
        col.className = 'ia-col';
        col.appendChild(div);

        container.appendChild(avatar);
        container.appendChild(col);

        // --- COPIAR ---
        // Va DENTRO de la fila de iconos (👍👎🔖🗑), no anclado al contenedor:
        // al añadir la fila de Escuchar/Regenerar, el ancla inferior lo dejaba
        // a esa altura en vez de con el resto de iconos.
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'feedback-btn msg-copy-btn';
        copyBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
        copyBtn.title = 'Copiar mensaje';
        copyBtn.setAttribute('aria-label', 'Copiar mensaje del mentor');
        copyBtn.onclick = (e) => {
            e.stopPropagation();
            // Leer el texto vivo del div: el closure captura "" durante el streaming
            const liveText = div.textContent
                .replace(/\[\s*SESION\\?_?FINAL\s*\]/gi, "")
                .replace(/▮/g, "")
                .trim();
            copiarConFormato(div, liveText, copyBtn);
        };

        // --- BOTONES DE VALORACIÓN (👍/👎) ---
        // Historial: llega dbId directo (botones activos con su reacción).
        // Respuesta en vivo: id 'ia-response-*' sin dbId aún → botones pendientes
        // hasta que guardarMensajeDB devuelva el id.
        const dbId = meta?.dbId || null;
        const enVivo = id && id.startsWith('ia-response-') && !dbId;

        const filaIconos = (dbId || enVivo)
            ? crearBotonesFeedback(dbId, meta?.reaction || null, meta?.createdAt || null)
            : Object.assign(document.createElement('div'), { className: 'feedback-btns' });

        // Copiar al final de la fila: 👍 👎 🔖 🗑 📋
        filaIconos.appendChild(copyBtn);
        col.appendChild(filaIconos);

        // --- ESCUCHAR / REGENERAR ---
        // Disponibles en cualquier respuesta real (no en el saludo inicial ni
        // en mensajes técnicos), también al reabrir una conversación del historial.
        if (type === 'ia' && text && id !== 'msg-bienvenida') {
            col.appendChild(crearAccionesIA(text, container));
        }

        ELEMENTS.chatBox.appendChild(container);

        // Desplazar el chat (salvo en renders en bloque del historial)
        if (!silencioso) {
            container.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return container;
    } else if (type === 'user' || type === 'usuario') {
        // Contenedor para Avatar + Mensaje
        const container = document.createElement('div');
        container.className = 'user-container';
        if (id) container.id = id;

        const avatar = document.createElement('div');
        avatar.className = 'user-avatar';
        const photo = window.userProfile?.avatar_url;
        if (photo) {
            avatar.innerHTML = `<img src="${photo}" alt="Tú" onclick="abrirGloboAvatar(this.src)" style="cursor:pointer">`;
        } else {
            avatar.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>`;
        }

        div.innerText = text;
        div.style.whiteSpace = "pre-wrap";

        const copyBtn = document.createElement('button');
        copyBtn.className = 'copy-msg-btn';
        copyBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
        copyBtn.title = 'Copiar mensaje';
        copyBtn.setAttribute('aria-label', 'Copiar tu mensaje');
        copyBtn.onclick = (e) => {
            e.stopPropagation();
            // Texto vivo: refleja ediciones sin depender del closure.
            const vivo = [...div.childNodes]
                .filter(n => n.nodeType === Node.TEXT_NODE)
                .map(n => n.nodeValue)
                .join('')
                .trim() || text;
            copiarConFormato(div, vivo, copyBtn);
        };
        div.appendChild(copyBtn);

        // --- ✏️ EDITAR MENSAJE ---
        const editBtn = document.createElement('button');
        editBtn.className = 'edit-msg-btn';
        editBtn.title = 'Editar y volver a preguntar';
        editBtn.setAttribute('aria-label', 'Editar tu mensaje');
        editBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`;
        editBtn.onclick = (e) => {
            e.stopPropagation();
            editarMensaje(container, text);
        };
        if (meta?.pending) {
            editBtn.disabled = true;
            editBtn.classList.add('pendiente');
        }
        div.appendChild(editBtn);

        // --- 🗑 ELIMINAR MENSAJE ---
        // Se muestra si ya tiene id en BD (historial) o si estará en vivo
        // (pending: se activa cuando guardarMensajeDB devuelva el id).
        if (meta?.dbId || meta?.pending) {
            const trashBtn = document.createElement('button');
            trashBtn.className = 'trash-msg-btn';
            trashBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
            trashBtn.title = 'Eliminar mensaje';
            if (meta?.dbId) {
                container.dataset.msgId = meta.dbId;
            } else {
                trashBtn.disabled = true;
                trashBtn.classList.add('pendiente');
            }
            trashBtn.onclick = (e) => {
                e.stopPropagation();
                eliminarMensaje(container);
            };
            div.appendChild(trashBtn);
        }

        container.appendChild(div);
        container.appendChild(avatar);
        ELEMENTS.chatBox.appendChild(container);
        if (!silencioso) {
            ELEMENTS.chatBox.scrollTop = ELEMENTS.chatBox.scrollHeight;
        }
        return container;
    } else {
        // Cualquier otro tipo (resumen_diario, sistema, etc.) no lo imprimimos en el chat
        console.log(`[Chat] Mensaje de tipo "${type}" ignorado en la interfaz.`);
    }
}

// ── Globo con la foto ampliada al pulsar un avatar (user o IA) ────────────
function abrirGloboAvatar(src) {
    if (!src) return;

    // Evitar globos duplicados si se pulsa rápido
    const existente = document.getElementById('avatarZoomOverlay');
    if (existente) existente.remove();

    const overlay = document.createElement('div');
    overlay.id = 'avatarZoomOverlay';
    overlay.className = 'avatar-zoom-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Foto ampliada');

    const img = document.createElement('img');
    img.src = src;
    img.alt = 'Avatar ampliado';
    img.style.display = 'block';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'avatar-zoom-close';
    closeBtn.innerHTML = '&times;';
    closeBtn.title = 'Cerrar';
    closeBtn.onclick = (e) => { e.stopPropagation(); cerrarGloboAvatar(); };

    const hint = document.createElement('p');
    hint.className = 'avatar-zoom-hint';
    hint.textContent = 'Toca fuera o pulsa × para cerrar';

    const content = document.createElement('div');
    content.className = 'avatar-zoom-content';
    content.appendChild(closeBtn);
    content.appendChild(img);
    content.appendChild(hint);

    overlay.appendChild(content);

    // Cerrar al hacer clic fuera del contenido
    overlay.onclick = (e) => {
        if (e.target === overlay) cerrarGloboAvatar();
    };

    // Cerrar con la tecla ESC
    const onKey = (e) => {
        if (e.key === 'Escape') {
            cerrarGloboAvatar();
            document.removeEventListener('keydown', onKey);
        }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    // Forzar reflow y activar la animación de entrada
    requestAnimationFrame(() => overlay.classList.add('visible'));
}

function cerrarGloboAvatar() {
    const overlay = document.getElementById('avatarZoomOverlay');
    if (!overlay) return;
    overlay.classList.remove('visible');
    setTimeout(() => overlay.remove(), 220);
}

/* ── Zoom de imagen adjunta en mensajes de la campana ────────────────── */
function abrirZoomImagen(dataUrl, nombre) {
    if (!dataUrl) return;

    const existente = document.getElementById('imagenZoomOverlay');
    if (existente) existente.remove();

    const overlay = document.createElement('div');
    overlay.id = 'imagenZoomOverlay';
    overlay.className = 'imagen-zoom-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Imagen ampliada');

    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = nombre || 'Imagen';
    img.style.display = 'block';
    img.style.maxWidth = '90vw';
    img.style.maxHeight = '80vh';
    img.style.objectFit = 'contain';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'imagen-zoom-close';
    closeBtn.innerHTML = '&times;';
    closeBtn.title = 'Cerrar';
    closeBtn.onclick = (e) => { e.stopPropagation(); cerrarZoomImagen(); };

    const hint = document.createElement('p');
    hint.className = 'imagen-zoom-hint';
    hint.textContent = nombre ? nombre : 'Imagen';

    const descargar = document.createElement('a');
    descargar.href = dataUrl;
    descargar.download = nombre || 'imagen';
    descargar.className = 'imagen-zoom-descargar';
    descargar.textContent = '⬇ Descargar imagen';
    descargar.style.display = 'inline-block';
    descargar.style.marginTop = '10px';
    descargar.style.color = '#8e7d6d';
    descargar.style.textDecoration = 'none';
    descargar.style.fontWeight = '600';

    const content = document.createElement('div');
    content.className = 'imagen-zoom-content';
    content.appendChild(closeBtn);
    content.appendChild(img);
    content.appendChild(hint);
    content.appendChild(descargar);

    overlay.appendChild(content);

    overlay.onclick = (e) => {
        if (e.target === overlay) cerrarZoomImagen();
    };

    const onKey = (e) => {
        if (e.key === 'Escape') {
            cerrarZoomImagen();
            document.removeEventListener('keydown', onKey);
        }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));
}

function cerrarZoomImagen() {
    const overlay = document.getElementById('imagenZoomOverlay');
    if (!overlay) return;
    overlay.classList.remove('visible');
    setTimeout(() => overlay.remove(), 220);
}

// --- BOTONES DE VALORACIÓN DE RESPUESTAS (👍/👎) ---
// Iconos outline (silueta estilo Feather), igual que copiar/🗑
const SVG_THUMBS_UP = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>`;
const SVG_THUMBS_DOWN = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>`;

function crearBotonesFeedback(msgId, reactionActual, createdAt = null) {
    const wrap = document.createElement('div');
    wrap.className = 'feedback-btns';
    if (msgId) wrap.dataset.msgId = msgId;
    if (createdAt) wrap.dataset.createdAt = createdAt;

    const crearBtn = (tipo, svg, titulo) => {
        const b = document.createElement('button');
        b.className = 'feedback-btn';
        b.dataset.tipo = tipo;
        b.innerHTML = svg;
        b.title = titulo;
        if (reactionActual === tipo) b.classList.add('activa');
        if (!msgId) { b.disabled = true; b.classList.add('pendiente'); }
        b.onclick = (e) => {
            e.stopPropagation();
            enviarFeedback(wrap, tipo);
        };
        return b;
    };

    wrap.appendChild(crearBtn('like', SVG_THUMBS_UP, 'Me gustó esta respuesta'));
    wrap.appendChild(crearBtn('dislike', SVG_THUMBS_DOWN, 'No me gustó esta respuesta'));

    // --- 🔖 GUARDAR RESPUESTA (marcador estilo Instagram) ---
    const saveBtn = document.createElement('button');
    saveBtn.className = 'feedback-btn save-msg-btn';
    saveBtn.innerHTML = `<img src="assets/marcador0.png" alt="Guardar" width="13" height="13">`;
    saveBtn.title = 'Guardar esta respuesta';
    if (!msgId) { saveBtn.disabled = true; saveBtn.classList.add('pendiente'); }
    saveBtn.onclick = (e) => {
        e.stopPropagation();
        guardarRespuestaDesdeChat(wrap, saveBtn);
    };
    wrap.appendChild(saveBtn);

    // --- 🗑 ELIMINAR MENSAJE (hereda activación de activarFeedback) ---
    const trashBtn = document.createElement('button');
    trashBtn.className = 'feedback-btn trash-btn';
    trashBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
    trashBtn.title = 'Eliminar mensaje';
    if (!msgId) { trashBtn.disabled = true; trashBtn.classList.add('pendiente'); }
    trashBtn.onclick = (e) => {
        e.stopPropagation();
        eliminarMensaje(wrap);
    };
    wrap.appendChild(trashBtn);

    return wrap;
}

// --- GUARDAR UNA RESPUESTA CONCRETA EN "MENSAJES GUARDADOS" ---
async function guardarRespuestaDesdeChat(host, boton) {
    const msgId = host?.dataset?.msgId;
    if (!msgId) {
        alertCustom('Espera a que la respuesta termine de guardarse para poder marcarla.');
        return;
    }
    if (!window.MENSAJES_GUARDADOS?.guardar) {
        alertCustom('La utilidad de mensajes guardados no está disponible. Recarga la página.');
        return;
    }

    const contenedor = host.closest('.ia-container');
    const mensajeEl = contenedor?.querySelector('.message.ia');
    // Clonamos para no arrastrar botones (copiar, descargar sesión...) al texto guardado.
    const clon = mensajeEl?.cloneNode(true);
    clon?.querySelectorAll('button, .chat-action-container, .feedback-btns').forEach(el => el.remove());
    const respuesta = (clon?.textContent || '').replace(/▮/g, '').trim();
    if (!respuesta) {
        alertCustom('No he podido leer esta respuesta.');
        return;
    }

    // La pregunta es el último mensaje del alumno antes de esta respuesta.
    let pregunta = '';
    let anterior = contenedor?.previousElementSibling;
    while (anterior) {
        const userEl = anterior.matches?.('.user-container') ? anterior.querySelector('.message.user') : null;
        if (userEl) {
            pregunta = (userEl.textContent || '').trim();
            break;
        }
        anterior = anterior.previousElementSibling;
    }

    boton.disabled = true;
    const resultado = await window.MENSAJES_GUARDADOS.guardar({
        mensajeId: msgId,
        pregunta,
        respuesta,
        fecha: host.dataset.createdAt || null
    });
    boton.disabled = false;

    if (resultado === 'saved' || resultado === 'duplicate') {
        boton.classList.add('saved');
        boton.innerHTML = `<img src="assets/marcador.png" alt="Guardado" width="13" height="13">`;
        boton.title = 'Guardado en tus mensajes';
    }
}

// Asocia el id de BD a un elemento (contenedor user o .feedback-btns de IA)
// y habilita sus botones pendientes
function enlazarMsgId(host, msgId) {
    if (!host) return;
    host.dataset.msgId = msgId;
    host.querySelectorAll('.pendiente').forEach(b => {
        b.disabled = false;
        b.classList.remove('pendiente');
    });
}

function activarFeedback(containerId, msgId) {
    const wrap = document.getElementById(containerId)?.querySelector('.feedback-btns');
    enlazarMsgId(wrap, msgId);
}

// --- ELIMINAR MENSAJE (BD + DOM + contexto de la IA) ---
async function eliminarMensaje(host) {
    if (!host) return;
    const msgId = host.dataset?.msgId;
    const soloLocal = host.dataset?.localOnly === 'true';
    if (!msgId && !soloLocal) return;

    // No permitir borrar mensajes de la BD mientras la IA genera: el push
    // final de sendMessage volvería a meter el mensaje en chatHistory.
    // Los avisos locales (errores) sí se pueden quitar en cualquier momento.
    if (msgId && ELEMENTS.chatInput?.disabled) return;

    const ok = await confirmCustom(
        msgId
            ? "¿Eliminar este mensaje de la conversación? Se borrará de la base de datos, no se puede deshacer y la IA dejará de tenerlo en cuenta."
            : "¿Eliminar este aviso de error del chat?"
    );
    if (!ok) return;

    try {
        if (msgId) {
            const { error } = await state.supabase
                .from('mensajes')
                .delete()
                .eq('id', msgId);
            if (error) throw error;

            // Quitar del contexto que ve la IA
            chatHistory = chatHistory.filter(e => String(e.msgId) !== String(msgId));
        }

        // Quitar del DOM (host es el .feedback-btns de IA o el .user-container)
        const contenedor = host.classList.contains('feedback-btns')
            ? host.closest('.ia-container')
            : host;
        contenedor?.remove();
    } catch (e) {
        console.error('Error eliminando mensaje:', e);
        alertCustom('No se pudo eliminar el mensaje: ' + (e.message || 'error desconocido'));
    }
}

async function enviarFeedback(wrap, tipo) {
    const msgId = wrap.dataset.msgId;
    if (!msgId) return;

    const actual = wrap.querySelector('.feedback-btn.activa')?.dataset.tipo || null;
    const nuevo = actual === tipo ? null : tipo; // segundo clic en lo mismo → quitar

    // Actualización optimista en UI
    wrap.querySelectorAll('.feedback-btn').forEach(b => b.classList.remove('activa'));
    if (nuevo) wrap.querySelector(`.feedback-btn[data-tipo="${nuevo}"]`)?.classList.add('activa');

    try {
        const res = await fetch('/api/chat', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ table: 'mensajes', messageId: msgId, reaction: nuevo })
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(json.error || 'Error al guardar');
    } catch (e) {
        // Revertir a la reacción anterior si falló
        wrap.querySelectorAll('.feedback-btn').forEach(b => b.classList.remove('activa'));
        if (actual) wrap.querySelector(`.feedback-btn[data-tipo="${actual}"]`)?.classList.add('activa');
        console.error('Error guardando valoración:', e);
    }
}

function copiarConFormato(msgDiv, plainText, copyBtn) {
    const htmlContent = msgDiv.innerHTML;
    const fallback = () => {
        navigator.clipboard.writeText(plainText).then(() => {
            copyBtn.innerHTML = '<span style="font-size:11px">✓ Copiado</span>';
            setTimeout(() => {
                copyBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
            }, 2000);
        });
    };
    try {
        if (navigator.clipboard.write) {
            navigator.clipboard.write([
                new ClipboardItem({
                    'text/html': new Blob([htmlContent], { type: 'text/html;charset=utf-8' }),
                    'text/plain': new Blob([plainText], { type: 'text/plain;charset=utf-8' })
                })
            ]).then(() => {
                copyBtn.innerHTML = '<span style="font-size:11px">✓ Copiado</span>';
                setTimeout(() => {
                    copyBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
                }, 2000);
            }).catch(fallback);
        } else {
            fallback();
        }
    } catch (e) {
        fallback();
    }
}

// Help Tooltip
ELEMENTS.mainHelpBtn?.addEventListener('click', e => {
    e.stopPropagation();
    ELEMENTS.mainHelpTooltip?.classList.toggle('active');
});
document.getElementById('closeHelpBtn')?.addEventListener('click', () => {
    ELEMENTS.mainHelpTooltip?.classList.remove('active');
});
document.addEventListener('click', () => ELEMENTS.mainHelpTooltip?.classList.remove('active'));
ELEMENTS.mainHelpTooltip?.addEventListener('click', e => e.stopPropagation());

if (ELEMENTS.sendBtn) ELEMENTS.sendBtn.addEventListener('click', sendMessage);
if (ELEMENTS.chatInput) {
    ELEMENTS.chatInput.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
        }
    });

    // Auto-resize para el textarea (Estilo Whatsapp)
    ELEMENTS.chatInput.addEventListener('input', function () {
        this.style.height = 'auto';
        const newHeight = Math.min(this.scrollHeight, 120); // Máximo 120px (aprox 4-5 lineas)
        this.style.height = newHeight + 'px';

        // Activar scrollbar si supera el max-height
        if (this.scrollHeight > 120) {
            this.style.overflowY = 'auto';
        } else {
            this.style.overflowY = 'hidden';
        }
    });

    // Ocultar botón de Asistencia cuando el usuario está escribiendo (teclado activo en móvil)
    ELEMENTS.chatInput.addEventListener('focus', () => {
        if (ELEMENTS.supportBubble) {
            ELEMENTS.supportBubble.style.opacity = '0';
            ELEMENTS.supportBubble.style.pointerEvents = 'none';
        }
    });

    // Mostrar botón de Asistencia cuando termina de escribir
    ELEMENTS.chatInput.addEventListener('blur', () => {
        if (ELEMENTS.supportBubble && ELEMENTS.supportBubble.style.display === 'flex') {
            ELEMENTS.supportBubble.style.opacity = '1';
            ELEMENTS.supportBubble.style.pointerEvents = 'auto';
        }
    });
}
let saveCounter = 0;
if (ELEMENTS.navButtons.logout) {
    ELEMENTS.navButtons.logout.addEventListener('click', async () => {
        const huboInteraccion = window.userHasSentMessage;
        ELEMENTS.navButtons.logout.innerText = huboInteraccion ? "Guardando..." : "Cerrando...";
        saveCounter++;

        if (huboInteraccion && chatHistory.length >= 2) {
            console.log("📝 Generando crónica final de la sesión antes de cerrar...");
            await MODULOS.generarCronicaSesion();
        }

        if (huboInteraccion) {
            await MODULOS.generarYGuardarResumen();
        }

        const msgId = 'msg-sesion-guardada-' + saveCounter;
        appendMessage(
            huboInteraccion
                ? `✨ Sesión guardada con éxito.\n\nPuedes seguir explorando Mi Viaje, tu Diario de Alquimia, revisar esta conversación o cerrar la app cuando quieras.`
                : `👋 Sesión cerrada sin guardar resumen.\n\nNo has escrito ningún mensaje nuevo en esta sesión, así que no se ha generado ningún informe para no mezclarlo con conversaciones anteriores.`,
            'ia', msgId
        );

        setTimeout(() => {
            const containerGuardada = document.getElementById(msgId);
            const msgInner = containerGuardada?.querySelector('.message.ia');
            if (msgInner) {
                const downloadBtn = document.createElement('button');
                downloadBtn.className = 'chat-download-btn';
                downloadBtn.style.marginTop = '15px';
                downloadBtn.style.display = 'block';
                downloadBtn.innerHTML = '📥 Descargar sesión (.doc)';
                downloadBtn.onclick = (e) => { e.stopPropagation(); exportarChatDoc(); };
                msgInner.appendChild(downloadBtn);

                const logoutRealBtn = document.createElement('button');
                logoutRealBtn.className = 'chat-logout-btn';
                logoutRealBtn.style.marginTop = '10px';
                logoutRealBtn.style.display = 'block';
                logoutRealBtn.innerHTML = '🚪 Cerrar sesión y salir';
                logoutRealBtn.onclick = async () => {
                    logoutRealBtn.innerHTML = '⌛ Cerrando...';
                    logoutRealBtn.disabled = true;
                    await state.supabase.auth.signOut();
                    location.reload();
                };
                msgInner.appendChild(logoutRealBtn);
            }
        }, 100);

        ELEMENTS.navButtons.logout.innerText = "SALIR";
    });
}

// --- MÓDULOS ESPECÍFICOS ---

const MODULOS = {
    async abrirBotiquin() {
        const btn = ELEMENTS.navButtons.botiquin;
        btn.disabled = true;

        // Abrir modal inmediatamente con estado de carga
        ELEMENTS.botiquinModal.style.display = 'flex';
        ELEMENTS.botiquinContent.innerHTML = `
            <div class="botiquin-loading">
                <div class="ia thinking" style="padding: 15px; border-radius: 20px;">Preparando tu botiquín...</div>
            </div>
        `;

        try {
            const { data: { user } } = await state.supabase.auth.getUser();
            const prompt = `[MODO EMERGENCIA] Audición/presentación inminente. Basado en mi perfil, dame: 1. Ejercicio 2min, 2. Consejo técnico, 3. Frase poder. REGLA ESTRICTA: NO incluyas links a YouTube ni menciones a "cerrar sesión" o despedidas finales. Enfócate solo en la ayuda inmediata.`;

            let responseText = "";
            await llamarGemini(prompt, [], "mentor_chat", { userId: user?.id }, (chunk, fullText) => {
                responseText = fullText;
                ELEMENTS.botiquinContent.innerHTML = `
                    <div class="botiquin-response">
                        ${window.renderSafeMarkdown(responseText + " ▮")}
                    </div>
                `;
            });

            if (responseText) {
                ELEMENTS.botiquinContent.innerHTML = `<div class="botiquin-response">${window.renderSafeMarkdown(responseText)}</div>`;
            }

            // Añadir lista de audios al mensaje del botiquín con menú desplegable
            const audioSection = document.createElement('div');
            audioSection.className = 'botiquin-audios';
            audioSection.innerHTML = `<h4 style="margin-bottom: 15px;">✨ Recursos de Alquimia Sonora</h4>`;

            AUDIOS_BOTIQUIN.forEach(audio => {
                if (audio.isCategory) {
                    const catDiv = document.createElement('div');
                    catDiv.className = 'botiquin-audio-category';
                    catDiv.innerHTML = `<h4 style="margin: 15px 0 5px 0; color: var(--color-acento); font-size: 0.9em;">${audio.title}</h4>`;
                    audio.items.forEach(subItem => {
                        const btn = document.createElement('button');
                        btn.className = 'action-btn audio-btn';
                        btn.style.margin = "5px";
                        btn.innerHTML = `<span class="music-status-icon">▶</span> ${subItem.title}`;
                        btn.onclick = () => window.MUSICA.seleccionarYReproducir(subItem.file, btn);
                        catDiv.appendChild(btn);
                    });
                    audioSection.appendChild(catDiv);
                } else {
                    const btn = document.createElement('button');
                    btn.className = 'action-btn audio-btn';
                    btn.style.margin = "5px";
                    btn.innerHTML = `<span class="music-status-icon">▶</span> ${audio.title}`;
                    btn.onclick = () => window.MUSICA.seleccionarYReproducir(audio.file, btn);
                    audioSection.appendChild(btn);
                }
            });

            ELEMENTS.botiquinContent.appendChild(audioSection);
        } catch (e) {
            console.error(e);
            ELEMENTS.botiquinContent.innerHTML = `<p class="error-msg">Error al preparar el botiquín. Inténtalo de nuevo.</p>`;
        } finally {
            btn.disabled = false;
        }
    },

    async mostrarInspiracion() {
        const btn = ELEMENTS.navButtons.inspiracion;
        const { data: { user } } = await state.supabase.auth.getUser();
        if (!user) return;

        // 1. Abrir el modal inmediatamente con feedback de carga
        if (ELEMENTS.inspiracionModal) ELEMENTS.inspiracionModal.style.display = 'flex';
        if (ELEMENTS.inspiracionFrase) {
            ELEMENTS.inspiracionFrase.textContent = "Consultando a las musas...";
            ELEMENTS.inspiracionFrase.classList.add('pulse-loading');
        }
        if (ELEMENTS.inspiracionAutor) ELEMENTS.inspiracionAutor.textContent = "";

        // Feedback en el botón (opcional, ya que el modal está abierto)
        btn.disabled = true;
        btn.classList.add('loading-btn');
        const img = btn.querySelector('img');
        if (img) img.style.opacity = "0.5";

        // Intentar usar el perfil global primero para mayor velocidad
        let perfil = window.userProfile;
        if (!perfil) {
            const { data } = await state.supabase.from('user_profiles').select('*').eq('user_id', user.id).single();
            perfil = data;
        }

        let frase, autor;
        const tier = perfil?.subscription_tier || 'free';

        console.log("🎭 [Inspiración] Tier detectado:", tier);
        console.log("🎭 [Inspiración] Perfil completo:", perfil);

        if (tier === 'free') {
            console.log("🎭 [Inspiración] Usando frases fijas para tier FREE");
            const frasesMusicos = [
                { frase: "La música puede cambiar el mundo porque puede cambiar a las personas.", autor: "Bono" },
                { frase: "La música es el lenguaje del espíritu. Abre el secreto de la vida trayendo paz, aboliendo conflictos.", autor: "Kahlil Gibran" },
                { frase: "Sin música, la vida sería un error.", autor: "Friedrich Nietzsche" },
                { frase: "La música es la aritmética de los sonidos, como la óptica es la geometría de la luz.", autor: "Claude Debussy" },
                { frase: "Donde las palabras fallan, la música habla.", autor: "Hans Christian Andersen" },
                { frase: "La música es el arte más directo, entra por el oído y va al corazón.", autor: "Magdalena Martínez" },
                { frase: "La voz humana es el instrumento más bello de todos, pero es el más difícil de tocar.", autor: "Richard Strauss" },
                { frase: "Cantar es como celebrar el oxígeno.", autor: "Björk" },
                { frase: "La música es el corazón de la vida. Por ella habla el amor; sin ella no hay bien posible y con ella todo es hermoso.", autor: "Franz Liszt" },
                { frase: "Tu voz es tu identidad. Cuídala, trabájala, y nunca dejes de creer en su poder.", autor: "Renée Fleming" },
                { frase: "Pienso que una vida dedicada a la música es una vida bellamente empleada.", autor: "Luciano Pavarotti" },
                { frase: "La música es el verdadero lenguaje universal.", autor: "Carl Maria von Weber" },
                { frase: "Cantar es rezar dos veces.", autor: "San Agustín" },
                { frase: "La música es la poesía del aire.", autor: "Jean Paul Richter" },
            ];

            const fraseAleatoria = frasesMusicos[Math.floor(Math.random() * frasesMusicos.length)];
            frase = fraseAleatoria.frase;
            autor = fraseAleatoria.autor;
        } else {
            console.log("🎭 [Inspiración] Generando frase personalizada con IA para tier:", tier);
            try {
                const nombre = perfil?.nombre || "viajero/a";
                const contexto = `
Resumen: ${perfil?.ultimo_resumen || "Iniciando transformación vocal"}
Desafíos: ${perfil?.creencias || "Trabajando en la liberación de la voz"}
Nivel: ${perfil?.nivel_alquimia || 1}/10
Logros: ${perfil?.creencias_transmutadas || "Camino de autodescubrimiento"}
                `.trim();

                const prompt = `Eres el mentor vocal de ${nombre}. Basándote en su perfil:
${contexto}

Genera UNA sola frase inspiradora (máximo 15 palabras) que conecte DIRECTAMENTE con su historia o logros. 
REGLA DE ORO: No seas genérico. Menciona algo que se parezca a lo que ha trabajado.
NO incluyas comillas. Responde solo con la frase.`;

                console.log("🎭 [Inspiración] Llamando a Gemini con prompt:", prompt);
                const respuesta = await llamarGemini(prompt, [], "inspiracion_dia", { userId: user.id });
                console.log("🎭 [Inspiración] Respuesta de Gemini:", respuesta);
                frase = respuesta.trim().replace(/^["']|["']$/g, '');
                autor = `Tu Mentor, para ${nombre}`;
            } catch (e) {
                console.error("❌ [Inspiración] Error generando frase con IA:", e);
                frase = "Tu voz es el eco de tu alma; hoy, permítele resonar con toda su verdad.";
                autor = "Tu Mentor";
            }
        }

        // Actualizar UI del modal con la frase real
        if (ELEMENTS.inspiracionFrase) {
            ELEMENTS.inspiracionFrase.textContent = frase;
            ELEMENTS.inspiracionFrase.classList.remove('pulse-loading');
        }
        if (ELEMENTS.inspiracionAutor) ELEMENTS.inspiracionAutor.textContent = `— ${autor}`;

        // Restaurar estado del botón
        btn.disabled = false;
        btn.classList.remove('loading-btn');
        if (img) img.style.opacity = "1";
    },

    async toggleProgreso() {
        ['msg-botiquin', 'msg-bienvenida'].forEach(id => document.getElementById(id)?.remove());
        const modal = document.getElementById('diarioModal');
        if (modal.style.display === 'flex') modal.style.display = 'none';
        else this.mostrarDiario(modal);
    },
    async mostrarDiario(modal) {
        const { data: { user }, error: authError } = await state.supabase.auth.getUser();
        if (!user || authError) {
            console.warn("⚠️ Usuario no autenticado al abrir diario");
            const content = document.getElementById('diarioContent');
            if (content) content.innerHTML = "<p>Debes iniciar sesión para ver tu progreso.</p>";
            modal.style.display = 'flex';
            return;
        }
        const { data: perfil } = await state.supabase.from('user_profiles').select('*').eq('user_id', user.id).single();
        const content = document.getElementById('diarioContent');

        if (!perfil) {
            content.innerHTML = "<p>Sigue charlando conmigo para registrar tu camino.</p>";
        } else {
            const nivel = perfil.nivel_alquimia || 1;
            const render = (txt) => window.renderSafeMarkdown(txt || "...");
            content.innerHTML = `
                <div class="diario-seccion">
                    <h4>Nivel de Alquimia Vocal: ${nivel}/10</h4>
                    <div class="progress-bar-container"><div class="progress-fill" style="width: ${nivel * 10}%"></div></div>
                </div>
                <div class="diario-seccion"><h4>Última Alquimia</h4>${render(perfil.ultimo_resumen)}</div>
                <div class="diario-seccion"><h4>Logros ✨</h4>${render(perfil.creencias_transmutadas)}</div>
                <div class="diario-seccion"><h4>Creencias</h4>${render(perfil.creencias)}</div>
            `;
        }
        modal.style.display = 'flex';
    },
    async generarYGuardarResumen() {
        if (!state.supabase || chatHistory.length < 2) return;
        const { data: { user } } = await state.supabase.auth.getUser();
        if (!user) return;
        try {
            console.log("🪄 [Proactivo] Generando resumen de perfil y transmutación...");
            const prompt = `Analiza nuestra conversación y el progreso del alumno. Responde ÚNICAMENTE con un objeto JSON compacto (sin saltos de línea dentro de los valores, sin markdown y sin texto adicional) con este formato exacto: {"resumen":"resumen técnico de los últimos avances","creencias":"creencias limitantes detectadas o trabajadas hoy","historia_vocal":"actualización de su pasado vocal si ha revelado algo","nivel_alquimia":<entero 1-10>,"creencias_transmutadas":"logros y transmutaciones conseguidas"}. Usa cadenas de una sola línea.`;
            const raw = await llamarGemini(prompt, chatHistory, "mentor_chat", { userId: user.id });
            if (!raw) return;
            let rawClean = raw.replace(/```json|```/gi, "").trim();
            const ini = rawClean.indexOf('{');
            const fin = rawClean.lastIndexOf('}');
            if (ini !== -1 && fin > ini) rawClean = rawClean.slice(ini, fin + 1);
            let data;
            try {
                data = JSON.parse(rawClean);
            } catch (e1) {
                try {
                    data = JSON.parse(rawClean.replace(/[\r\n]+/g, ' '));
                } catch (e2) {
                    console.warn("⚠️ Resumen proactivo: la IA no devolvió un JSON válido. Se omite la actualización de perfil.");
                    return;
                }
            }

            const { error } = await state.supabase.from('user_profiles').update({
                ultimo_resumen: data.resumen,
                creencias: data.creencias,
                historia_vocal: data.historia_vocal,
                nivel_alquimia: data.nivel_alquimia || 1,
                creencias_transmutadas: data.creencias_transmutadas || "",
                last_active_at: new Date().toISOString()
            }).eq('user_id', user.id);

            if (error) throw error;
            console.log("✅ Perfil actualizado con éxito.");

            // Actualizar perfil local
            if (userProfile) {
                userProfile.ultimo_resumen = data.resumen;
                userProfile.creencias = data.creencias;
                userProfile.historia_vocal = data.historia_vocal;
                userProfile.nivel_alquimia = data.nivel_alquimia;
                window.userProfile = userProfile;
            }
        } catch (e) {
            console.error("Error resumen proactivo:", e);
        }
    },
    lastCronicaTime: null, // Control para evitar duplicados
    async generarCronicaSesion() {
        if (!supabase || chatHistory.length < 4) return;

        // Evitar generar múltiples crónicas en menos de 1 hora
        const now = Date.now();
        if (this.lastCronicaTime && (now - this.lastCronicaTime) < 3600000) {
            console.log("⏭️ Crónica reciente ya generada, saltando...");
            return;
        }

        const { data: { user } } = await state.supabase.auth.getUser();
        if (!user) return;

        try {
            console.log("📝 [Cronista] Sintetizando sesión para memoria a largo plazo...");
            const responseText = await llamarGemini("Genera la crónica de nuestra sesión de hoy.", chatHistory, "session_chronicle", { userId: user.id });

            if (responseText) {
                await guardarMensajeDB(responseText, 'resumen_diario');
                this.lastCronicaTime = now; // Actualizar timestamp
                console.log("✅ Crónica de Alquimia guardada en el historial.");
            }
        } catch (e) {
            console.error("Error generando crónica:", e);
        }
    },
    async sincronizarHistorialRetroactivo() {
        if (!supabase) return;
        const { data: { user } } = await state.supabase.auth.getUser();
        if (!user) return;

        console.log("🚀 [Sincronizador] Iniciando escaneo de historial completo...");

        try {
            // 1. Obtener todos los mensajes
            const { data: todos, error } = await supabase
                .from('mensajes')
                .select('texto, emisor, created_at')
                .eq('alumno', user.id)
                .order('created_at', { ascending: true });

            if (error) throw error;
            if (!todos || todos.length === 0) return console.log("No hay mensajes para sincronizar.");

            // 2. Agrupar por fecha (YYYY-MM-DD)
            const grupos = {};
            todos.forEach(m => {
                const fecha = new Date(m.created_at).toISOString().split('T')[0];
                if (!grupos[fecha]) grupos[fecha] = { mensajes: [], tieneCronica: false };
                if (m.emisor === 'resumen_diario') grupos[fecha].tieneCronica = true;
                else grupos[fecha].mensajes.push(m);
            });

            // 3. Generar crónicas para los días que no tienen
            const fechasParaSincronizar = Object.keys(grupos).filter(f => !grupos[f].tieneCronica && grupos[f].mensajes.length > 2);

            console.log(`📅 Encontrados ${fechasParaSincronizar.length} días sin crónica.`);

            for (const fecha of fechasParaSincronizar) {
                console.log(`🖋️ Generando crónica para: ${fecha}...`);
                const hist = grupos[fecha].mensajes.map(m => ({
                    role: m.emisor === 'ia' ? 'model' : 'user',
                    parts: [{ text: m.texto }]
                }));

                const cronica = await llamarGemini(`Resume lo más importante de este día (${fecha}).`, hist, "session_chronicle", { userId: user.id });

                if (cronica) {
                    // Guardar al final del día (23:59)
                    const endOfDay = `${fecha}T23:59:59Z`;
                    await guardarMensajeDB(cronica, 'resumen_diario', endOfDay);
                    console.log(`✅ Crónica guardada para ${fecha}`);
                }
                // Pequeña pausa para no saturar
                await new Promise(r => setTimeout(r, 1000));
            }
            console.log("🏁 Sincronización retroactiva completada.");
        } catch (e) {
            console.error("Error en sincronización:", e);
        }
    }
};

// Exportar funciones críticas al objeto window para acceso desde otros módulos
window.generarYGuardarResumen = MODULOS.generarYGuardarResumen;
window.generarCronicaSesion = MODULOS.generarCronicaSesion;
window.sincronizarHistorialRetroactivo = MODULOS.sincronizarHistorialRetroactivo;

// Necesarias desde js/modules/conversations.js
window.appendMessage = appendMessage;
window.exportarChatDoc = exportarChatDoc;
window.guardarMensajeDB = guardarMensajeDB;
window.enviarMensajeTexto = enviarMensajeTexto;

// Descarga de la conversación siempre accesible desde la cabecera del chat.
document.getElementById('headerExportBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    exportarChatDoc();
});

// Ajustes y Preferencias movidos a js/modules/settings.js

// --- VOZ Y VIAJE ---
// Movido a js/modules/voice.js

// b64toBlob movido a js/modules/voice.js o js/modules/utils.js

// Event Listeners
ELEMENTS.navButtons.botiquin?.addEventListener('click', () => MODULOS.abrirBotiquin());
ELEMENTS.closeBotiquin?.addEventListener('click', () => ELEMENTS.botiquinModal.style.display = 'none');
ELEMENTS.navButtons.inspiracion?.addEventListener('click', () => MODULOS.mostrarInspiracion());
ELEMENTS.navButtons.progreso?.addEventListener('click', () => MODULOS.toggleProgreso());
ELEMENTS.navButtons.viaje?.addEventListener('click', async () => {
    const { data: { user } } = await state.supabase.auth.getUser();
    if (!user) return ELEMENTS.authOverlay.style.display = 'flex';
    document.getElementById('viajeModal').style.display = 'flex';
    try {
        const { initJourney } = await import(`./mi_viaje/main.js?v=${Date.now()}`);
        initJourney(state.supabase, user);
    } catch (e) { console.error(e); }
});

// SESIONES movido a js/modules/sessions.js

window.addEventListener('click', e => {
    if (e.target === ELEMENTS.sesionModal) ELEMENTS.sesionModal.style.display = 'none';
    if (e.target === ELEMENTS.botiquinModal) ELEMENTS.botiquinModal.style.display = 'none';
    if (e.target === ELEMENTS.preferencesModal) ELEMENTS.preferencesModal.style.display = 'none';
    if (e.target.id === 'diarioModal') document.getElementById('diarioModal').style.display = 'none';
    if (e.target.id === 'progresoModal') document.getElementById('progresoModal').style.display = 'none';
});

// Cerrar modales genéricos al pulsar la X
document.querySelectorAll('.close-modal').forEach(btn => {
    btn.addEventListener('click', () => {
        const modal = btn.closest('.modal');
        if (modal) modal.style.display = 'none';
    });
});

// checkPaymentStatus y EMAIL_VERIFICATION movidos a módulos independientes

// TOUR movido a js/modules/tour.js

// EMAIL_VERIFICATION movido a js/modules/email.js

// --- SISTEMA DE REPRODUCCIÓN AUDIO BOTIQUÍN ---
// Movido a js/modules/music.js
// --- INICIALIZACIÓN DE MÓDULOS ---
if (window.FILES) window.FILES.init();
if (window.PRONUNCIATION) window.PRONUNCIATION.init();

// --- ACCIONES RÁPIDAS (FONÉTICA) ---
if (ELEMENTS.phoneticsMenu) {
    // Menú desplegable controlado por click (no hover)
    const phonDropdown = ELEMENTS.quickPhoneticsBtn ? ELEMENTS.quickPhoneticsBtn.closest('.dropdown') : null;
    if (phonDropdown) {
        ELEMENTS.quickPhoneticsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            phonDropdown.classList.toggle('active');
        });
        document.addEventListener('click', (e) => {
            if (!phonDropdown.contains(e.target)) phonDropdown.classList.remove('active');
        });
    }
    ELEMENTS.phoneticsMenu.querySelectorAll('.lang-option').forEach(btn => {
        btn.addEventListener('click', () => {
            const lang = btn.getAttribute('data-lang');
            const presetText = `Dime la fonética de esta palabra en ${lang}: (escribe aquí)`;
            ELEMENTS.chatInput.value = presetText;
            ELEMENTS.chatInput.focus();

            // Posicionar cursor después del ":"
            const pos = presetText.indexOf(':') + 2;
            ELEMENTS.chatInput.setSelectionRange(pos, presetText.length);

            // Ocultar menú tras elegir
            if (phonDropdown) phonDropdown.classList.remove('active');
        });
    });
}
