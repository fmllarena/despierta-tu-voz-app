const { createClient } = require('@supabase/supabase-js');
const { SYSTEM_PROMPTS } = require('./_lib/prompts');
const { sanitizeGeminiHistory } = require('./_lib/utils');
const { applyCors, handlePreflight, rateLimit } = require('./_lib/http');
const { requireUser, isMentor, canAccessUser } = require('./_lib/auth');
const { handler: handlerEnviarMensaje } = require('./_lib/enviar-mensaje-personal');
const { handler: handlerListarMensajes } = require('./_lib/mensajes-personales');

// --- CONFIGURACIÓN MISTRAL (primario — servidores UE, Francia) ---
const MISTRAL_MODEL = "mistral-small-latest";
const MISTRAL_BASE_URL = "https://api.mistral.ai/v1";

// --- CONFIGURACIÓN GEMINI ---
const GEMINI_MODEL = "gemini-3.6-flash";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";

// --- CONFIGURACIÓN GROQ ---
const GROQ_MODEL = "openai/gpt-oss-120b";
const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

// --- CONFIGURACIÓN VENICE AI (sin créditos, deshabilitado) ---
const VENICE_MODEL = "llama-3.3-70b";
const VENICE_BASE_URL = "https://api.venice.ai/api/v1";

// --- HELPER: fetch con retry + exponential backoff para 429 ---
async function fetchWithBackoff(url, options, maxRetries = 2) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const res = await fetch(url, options);
        if (res.status !== 429) return res;
        const retryAfter = res.headers.get('Retry-After');
        const wait = retryAfter ? Math.min(parseInt(retryAfter) * 1000, 5000) : Math.min(1000 * Math.pow(2, attempt), 5000);
        console.warn(`⚠️ 429 rate limited, retry ${attempt + 1}/${maxRetries} en ${wait}ms...`);
        await new Promise(r => setTimeout(r, wait));
    }
    return await fetch(url, options);
}

// --- HELPER: límite de tiempo para peticiones no-stream ---
// Vercel corta la función a los 60 s y devuelve texto plano ("An error occurred...").
// Con este límite respondemos antes con JSON y un mensaje claro.
function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const error = new Error(message);
            error.isTimeout = true;
            reject(error);
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// --- HELPER: POST a Gemini rotando GEMINI_API_KEY -> GEMINI_API_KEY_2 ante errores reintentables ---
// Devuelve el Response OK; si todas las keys fallan, lanza el último error.
async function geminiFetchWithKeys(url, body, signal = null) {
    const keys = [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEY_2].filter(Boolean);
    if (!keys.length) throw new Error("Falta API Key de Gemini");
    let lastErr = new Error("Gemini: sin keys disponibles");
    for (let i = 0; i < keys.length; i++) {
        if (i > 0) console.log(`🔄 Gemini: reintentando con key ${i + 1}/${keys.length}...`);
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keys[i] },
            body: JSON.stringify(body),
            ...(signal ? { signal } : {})
        });
        if (response.ok) return response;
        const errData = await response.json().catch(() => ({}));
        lastErr = new Error(`Gemini Error ${response.status}: ${errData.error?.message || 'Unknown'}`);
        console.error(`Gemini API error (key ${i + 1}):`, response.status, JSON.stringify(errData).slice(0, 500));
        const retryable = [429, 500, 502, 503].includes(response.status);
        if (!retryable || i === keys.length - 1) throw lastErr;
    }
    throw lastErr;
}



/**
 * Orquestador principal de la API de Chat
 */
/**
 * Lista todos los alumnos (excepto @test.com) usando service_role (saltea RLS).
 * Usado por roles-dashboard.html para evitar consultas directas desde el frontend.
 */
async function handlerListarAlumnos(req, res) {
    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(500).json({ error: 'Configuración de Supabase incompleta' });
    }

    try {
        const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

        const { data, error } = await supabase
            .from('user_profiles')
            .select('user_id, email, nombre')
            .order('nombre', { ascending: true });

        if (error) throw error;

        return res.status(200).json({ ok: true, alumnos: data || [] });
    } catch (err) {
        console.error('Error en handlerListarAlumnos:', err);
        return res.status(500).json({ error: 'Error del servidor', details: err.message });
    }
}

/**
 * Busca un alumno por email (case-insensitive) usando service_role (saltea RLS).
 * Usado por roles-dashboard.html al seleccionar un alumno.
 */
async function handlerBuscarAlumno(req, res) {
    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(500).json({ error: 'Configuración de Supabase incompleta' });
    }

    const { searchParams } = new URL(req.url, 'http://localhost');
    const email = searchParams.get('email');
    if (!email) {
        return res.status(400).json({ error: 'Falta el parámetro email' });
    }

    try {
        const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

        const { data, error } = await supabase
            .from('user_profiles')
            .select('user_id, email, nombre')
            .ilike('email', email)
            .maybeSingle();

        if (error) throw error;

        if (!data) {
            return res.status(404).json({ ok: false, error: 'Alumno no encontrado' });
        }

        return res.status(200).json({ ok: true, alumno: data });
    } catch (err) {
        console.error('Error en handlerBuscarAlumno:', err);
        return res.status(500).json({ error: 'Error del servidor', details: err.message });
    }
}

module.exports = async function handler(req, res) {
    applyCors(req, res);
    if (handlePreflight(req, res)) return;

    // Rutas de mensajes personales (consolidado para respetar límite de 12 funciones serverless)
    const url = new URL(req.url, 'http://localhost');
    const action = url.searchParams.get('action');
    if (action === 'listar-mensajes' && req.method === 'GET') {
        return handlerListarMensajes(req, res);
    }
    if (action === 'enviar-mensaje' && req.method === 'POST') {
        return handlerEnviarMensaje(req, res);
    }
    if (action === 'borrar-mensaje' && req.method === 'PATCH') {
        return handlerListarMensajes(req, res);
    }
    if (action === 'listar-alumnos' && req.method === 'GET') {
        return handlerListarAlumnos(req, res);
    }
    if (action === 'buscar-alumno' && req.method === 'GET') {
        return handlerBuscarAlumno(req, res);
    }

    // AbortController global de la petición: se dispara si el cliente cierra la pestaña
    // o finaliza la conexión HTTP, permitiendo cancelar la llamada al proveedor de IA.
    const abortController = new AbortController();
    req.on('close', () => abortController.abort());
    res.on('close', () => abortController.abort());

    if (req.method === "PATCH") {
        const user = await requireUser(req, res);
        if (!user) return;
        const { table } = req.body || {};
        if (table === 'mensajes') return await updateMensaje(req, res, user);
        return await updateTeacherMessage(req, res, user);
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Método no permitido" });
    if (!rateLimit(req, res, { key: 'chat', limit: 30, windowMs: 60000 })) return;

    const body = req.body || {};
    const intent = body.intent;
    const { stream } = body;

    const SPECIAL_INTENTS = new Set([
        'warmup', 'compendio', 'analisis', 'teacher', 'persona_chat',
        'add_teacher_tip', 'get_teacher_tips', 'evolucion_alumno', 'historial_chat'
    ]);
    if (!intent || (!SYSTEM_PROMPTS[intent] && !SPECIAL_INTENTS.has(intent))) {
        return res.status(400).json({ error: "Intento no válido" });
    }

    // warmup es el único intent público: no toca datos ni llama al modelo.
    if (intent !== 'warmup') {
        const user = await requireUser(req, res);
        if (!user) return;

        const mentorOnly = new Set([
            'mentor_briefing', 'mentor_advisor', 'analisis', 'compendio',
            'add_teacher_tip', 'teacher_review'
        ]);
        if (mentorOnly.has(intent) && !isMentor(user)) {
            return res.status(403).json({ error: "Solo el mentor puede usar esta función." });
        }
        if (body.userId && !isMentor(user) && String(body.userId) !== String(user.id)) {
            // roles-dashboard.html (roleplay_chat) puede acceder a alumnos @test.com
            if (intent === 'roleplay_chat') {
                const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
                const { data: perfil } = await supabase
                    .from('user_profiles')
                    .select('email')
                    .eq('user_id', body.userId)
                    .maybeSingle();
                if (!(perfil?.email?.endsWith('@test.com'))) {
                    return res.status(403).json({ error: "Sin acceso a este alumno." });
                }
            } else {
                return res.status(403).json({ error: "Sin acceso a este alumno." });
            }
        }
    }

    try {
        if (stream) {
            setupStreamHeaders(res);
            // Vercel corta a los 60 s: cerramos el stream con un error JSON
            // 8 s antes para que el cliente reciba un mensaje claro.
            const streamDeadline = setTimeout(() => {
                if (res.writableEnded) return;
                try {
                    res.write(`data: ${JSON.stringify({ error: 'El Mentor ha tardado demasiado. Prueba de nuevo.' })}\n\n`);
                    res.end();
                } catch (e) {
                    console.warn('No se pudo cerrar el stream a tiempo:', e?.message || e);
                }
            }, 52000);

            try {
                await processChat(req, res, abortController.signal);
            } finally {
                clearTimeout(streamDeadline);
            }
        } else {
            // 52 s: margen de 8 s antes del corte de Vercel (60 s).
            const result = await withTimeout(
                processChat(req, null, abortController.signal),
                52000,
                "El servidor ha tardado demasiado. Prueba de nuevo."
            );
            return res.status(200).json(result);
        }
    } catch (error) {
        handleError(error, res, stream, req);
    }
};

/**
 * Procesa la lógica de negocio del chat con fallback secuencial
 */
async function processChat(req, res = null, signal = null) {
    const { intent, message, history = [], userId, userId2 = null, stream = false, vocal_scan = null, originPost = null, originCat = null, fileData = null, preferredProvider = null } = req.body;

    if (intent === 'warmup') return { text: "OK" };

    // --- Compendio (sintetizar múltiples alumnos en uno) ---
    if (intent === 'compendio') {
        return await generarCompendio(req.body);
    }

    if (intent === 'analisis') {
        if (userId) {
            return await analizarEvolucionAlumno(req.body);
        }
        return await analizarAlumnos(req.body);
    }

    if (intent === 'historial_chat') {
        return await historialChat(req.body);
    }

    if (intent === 'teacher' || intent === 'teacher_review') {
        return await teacherChat(req.body, intent);
    }

    if (intent === 'persona_chat') {
        return await personaChat(req.body);
    }

    if (intent === 'add_teacher_tip') {
        return await addTeacherTip(req.body);
    }

    if (intent === 'get_teacher_tips') {
        return await getTeacherTips(req.body);
    }

    if (!intent || !SYSTEM_PROMPTS[intent]) throw new Error("Intento no válido");

    // 1. Construir Contexto del Alumno
    const ctx = await buildUserContext(userId, intent, originPost, originCat);
    let context = ctx.context;

    // 1b. Segundo alumno (modo comparación)
    if (userId2) {
        const ctx2 = await buildUserContext(userId2, intent, originPost, originCat);
        if (ctx2.context) {
            context += `\n\n--- SEGUNDO ALUMNO (COMPARACIÓN) ---\n`;
            context += ctx2.context;
            context += `\n\n[INSTRUCCIÓN: El usuario ha solicitado una comparación entre ambos alumnos. Analiza las diferencias y similitudes en su evolución, respuestas, niveles y anotaciones. Si hay datos de ambos, contrasta sus progresos y ofrece una visión comparativa útil para el mentor. Si solo hay datos de uno, indícalo y procede con la información disponible.]\n`;
        }
    }

    // Añadir etapa de conversación para roleplay
    if (intent === 'roleplay_chat') {
        const turnCount = Math.floor((history?.length || 0) / 2);
        const stage = turnCount <= 1 ? 'INICIO' : turnCount <= 4 ? 'EXPLORA' : turnCount <= 7 ? 'PROFUNDIZA' : 'CIERRE';
        context += `\n[Intercambio #${turnCount} — Etapa: ${stage}]\n`;
    }

    // Añadir Escaneo Vocal si existe
    if (vocal_scan) {
        context += `\n--- ESCANEO VOCAL EN TIEMPO REAL ---\n`;
        context += `- Volumen medio: ${vocal_scan.volumen} (0-1)\n`;
        context += `- Energía pico: ${vocal_scan.energia} (0-1)\n`;
        context += `- Estabilidad: ${vocal_scan.estabilidad} (0-1)\n`;
        context += `[SISTEMA: Comenta sutilmente este análisis solo si lo ves relevante para su estado emocional].\n`;
    }

    const finalPrompt = context ? `CONTEXTO:\n${context}\n\nMENSAJE:\n${message}` : message;

    // --- CADENA DE REINTENTOS CON FALLBACK ---
    // index-original.html (mentor_chat) respeta el switch de Ajustes:
    // IZQUIERDA = Gemini, DERECHA = Abliteration (se envía preferredProvider desde main.js).
    // persona, historial y roles-dashboard usan siempre ['abliteration','gemini','openrouter'].
    // El resto de intents conservan la cadena completa.
    // Excepción: el informe del mentor es largo y OpenRouter free suele agotar los 60 s de Vercel;
    // para ese intent se salta OpenRouter y se usa Gemini -> Mistral.
    const GEMINI_ONLY_INTENTS = ['inspiracion_dia', 'session_chronicle'];
    const errors = [];
    const hasMedia = fileData && ((fileData.mimeType && fileData.mimeType.startsWith('audio/')) || (fileData.data || (Array.isArray(fileData) && fileData.length > 0)));

    // Definir orden de providers
    const defaultOrder = ['gemini', 'openrouter', 'mistral'];
    const geminiFirstOrder = ['gemini', 'openrouter', 'mistral'];
    const openrouterFirstOrder = ['abliteration', 'openrouter', 'gemini', 'mistral'];
    let providerOrder;
    // persona, historial y roles-dashboard usan siempre este orden de proveedores
    if (['persona_chat', 'historial_chat', 'roleplay_chat'].includes(intent)) {
        providerOrder = ['abliteration', 'gemini', 'openrouter'];
    } else if (GEMINI_ONLY_INTENTS.includes(intent)) {
        providerOrder = ['gemini'];
    } else if (intent === 'mentor_briefing') {
        providerOrder = ['gemini', 'mistral'];
    } else if (preferredProvider === 'abliteration') {
        providerOrder = ['abliteration'];
    } else if (preferredProvider === 'gemini') {
        providerOrder = ['gemini'];
    } else if (preferredProvider === 'openrouter') {
        providerOrder = ['openrouter'];
    } else {
        providerOrder = defaultOrder;
    }

    const MISTRAL_KEYS = [process.env.MISTRAL_API_KEY, process.env.MISTRAL_API_KEY_2, process.env.MISTRAL_API_KEY_3].filter(Boolean);

    const tryProviders = {
        gemini: async () => {
            if (!process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY_2) throw new Error("No GEMINI_API_KEY");
            console.log("🚀 Intentando con Gemini...", { intent, hasHistory: !!history?.length });
            const result = await callGeminiAPI({ intent, prompt: finalPrompt, history, stream, res, fileData });
            if (stream && res) return;
            return result;
        },
        openrouter: async () => {
            if (!process.env.OPENROUTER_API_KEY) throw new Error("No OPENROUTER_API_KEY");
            console.log("🚀 Intentando con OpenRouter...");
            const result = await callOpenRouterAPI({ intent, prompt: finalPrompt, history, stream, res });
            if (stream && res) return;
            return result;
        },
        mistral: async () => {
            for (const key of MISTRAL_KEYS) {
                try {
                    console.log("🚀 Intentando con Mistral...", { keyIndex: MISTRAL_KEYS.indexOf(key) + 1 });
                    const result = await callMistralAPI({ intent, prompt: finalPrompt, history, stream, res, fileData, resumenBoundary: ctx.resumenBoundary }, key);
                    if (stream && res) return;
                    return result;
                } catch (e) {
                    errors.push(`Mistral: ${e.message}`);
                    if (stream && res && res.writableEnded) throw e;
                }
            }
            throw new Error("Todas las keys Mistral fallaron");
        },
        abliteration: async () => {
            if (!process.env.ABLITERATION_API_KEY) throw new Error("No ABLITERATION_API_KEY");
            console.log("🚀 Intentando con Abliteration...");
            const result = await callAbliterationAPI({ intent, prompt: finalPrompt, history, stream, res, signal });
            if (stream && res) return;
            return result;
        }
    };

    // Presupuesto por proveedor: evita que uno solo consuma todo el tiempo de Vercel.
    const PROVIDER_TIMEOUT_MS = { gemini: 50000, openrouter: 50000, mistral: 50000, abliteration: 50000 };

    for (const provider of providerOrder) {
        try {
            const attempt = tryProviders[provider]();
            const result = stream
                ? await attempt
                : await withTimeout(
                    attempt,
                    PROVIDER_TIMEOUT_MS[provider],
                    `${provider}: tiempo de espera agotado`
                );
            return result;
        } catch (e) {
            console.warn(`⚠️ ${provider} falló:`, e.message);
            errors.push(`${provider}: ${e.message}`);
            if (stream && res && res.writableEnded) throw e;

         }
    }

    throw new Error(`Todos los modelos fallaron: ${errors.join(" | ")}`);
}

/**
 * Recupera datos de Supabase para alimentar el prompt
 */
async function buildUserContext(userId, intent, originPost = null, originCat = null) {
    if (!userId && !originPost) return { context: "", resumenBoundary: null };

    const needsContext = ['mentor_chat', 'mentor_briefing', 'alchemy_analysis', 'mentor_advisor', 'inspiracion_dia', 'roleplay_chat'].includes(intent);
    if (!needsContext) return { context: "", resumenBoundary: null };

    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    let context = "";

    if (originPost) {
        context += `\n--- ARTÍCULO LEÍDO (Contexto de Origen) ---\n`;
        context += `- Título: ${originPost}\n`;
        if (originCat) context += `- Categoría: ${originCat}\n`;
        context += `[SISTEMA: El alumno viene de leer este artículo. Salúdale mencionando que te alegra que lo haya leído y pregúntale qué le ha parecido o cómo resuena con su situación actual].\n`;
    }

    // Perfil y valoraciones (👍/👎) se consultan en paralelo: la query de
    // feedback no depende del perfil, así que no añade latencia a la petición.
    const [perfilRes, votadasRes] = await Promise.all([
        supabase.from('user_profiles').select('*').eq('user_id', userId).maybeSingle(),
        intent !== 'inspiracion_dia'
            ? supabase.from('mensajes')
                .select('texto, reaction, created_at')
                .eq('alumno', userId)
                .eq('emisor', 'ia')
                .not('reaction', 'is', null)
                .order('created_at', { ascending: false })
                .limit(10)
            : Promise.resolve({ data: null })
    ]);
    const perfil = perfilRes?.data;
    if (!perfil) return { context, resumenBoundary: null };

    context += `\n--- SITUACIÓN ACTUAL ---\n- Nombre: ${perfil.nombre}\n- Último Estado: ${perfil.ultimo_resumen || 'Iniciando'}\n`;

    // No aplicar las preferencias personalizadas de Ajustes cuando la intención sea 'inspiracion_dia'
    // para evitar que la frase pierda su tono inspirador o sea demasiado técnica/robótica.
    if (intent !== 'inspiracion_dia') {
        if (perfil.mentor_trato_preferido) {
            context += `- Trato Preferido: ${perfil.mentor_trato_preferido}\n`;
        }

        context += `\n--- PREFERENCIAS DE MENTORÍA ---\n`;
        if (perfil.mentor_focus !== undefined && perfil.mentor_focus !== null) {
            context += `- Nivel de Enfoque (1 Técnico, 10 Emocional): ${perfil.mentor_focus}/10\n`;
        }
        if (perfil.mentor_personality !== undefined && perfil.mentor_personality !== null) {
            context += `- Personalidad (1 Neutral, 10 Motivador): ${perfil.mentor_personality}/10\n`;
        }
        if (perfil.mentor_length !== undefined && perfil.mentor_length !== null) {
            context += `- Longitud de Respuesta (1 Breve, 10 Detallada): ${perfil.mentor_length}/10\n`;
        }

        context += `- Historia: ${perfil.historia_vocal}\n- Nivel: ${perfil.nivel_alquimia}/10\n`;
        context += `- Transmutaciones (Logros): ${perfil.creencias_transmutadas || 'Ninguna registrada'}\n`;

        if ((intent === 'mentor_briefing' || intent === 'mentor_advisor' || intent === 'roleplay_chat') && perfil.mentor_notes) {
            context += `\n--- ANOTACIONES DEL MENTOR ---\n${perfil.mentor_notes}\n`;
        }
    }

    // --- FEEDBACK DE VALORACIÓN (👍/👎) DEL ALUMNO ---
    // Se inyecta aquí (y por tanto llega a cualquier modelo del fallback:
    // Gemini, OpenRouter o Mistral) para que adopte el tono/longitud que
    // el alumno ha premiado y evite el que ha castigado.
    const votadas = votadasRes?.data;
    if (votadas && votadas.length >= 3) {
        const likes = votadas.filter(v => v.reaction === 'like');
        const dislikes = votadas.filter(v => v.reaction === 'dislike');
        const mediaCaracteres = arr => arr.length
            ? Math.round(arr.reduce((s, v) => s + (v.texto || '').length, 0) / arr.length)
            : 0;
        const mediaLikes = mediaCaracteres(likes);
        const mediaDislikes = mediaCaracteres(dislikes);
        const recortar = t => {
            const limpio = String(t || '').replace(/\s+/g, ' ').trim();
            return limpio.length > 150 ? limpio.slice(0, 150) + '…' : limpio;
        };

        context += `\n--- VALORACIÓN DE TUS RESPUESTAS (feedback real; no lo menciones al alumno) ---\n`;
        context += `- En tus últimas ${votadas.length} respuestas valoradas: ${likes.length} 👍, ${dislikes.length} 👎\n`;

        if (likes.length && dislikes.length && mediaLikes + 100 < mediaDislikes) {
            context += `- Longitud: prefiere respuestas breves (~${mediaLikes} caracteres); las respuestas largas (~${mediaDislikes} caracteres) reciben 👎\n`;
        } else if (likes.length && dislikes.length && mediaLikes > mediaDislikes + 100) {
            context += `- Longitud: prefiere respuestas desarrolladas (~${mediaLikes} caracteres); las muy cortas (~${mediaDislikes} caracteres) reciben 👎\n`;
        } else if (likes.length && !dislikes.length) {
            context += `- Longitud: sus 👍 promedian ~${mediaLikes} caracteres\n`;
        } else if (!likes.length && dislikes.length) {
            context += `- Longitud: sus 👎 promedian ~${mediaDislikes} caracteres; evita esa extensión\n`;
        }

        const ultimoLike = votadas.find(v => v.reaction === 'like');
        const ultimoDislike = votadas.find(v => v.reaction === 'dislike');
        if (ultimoLike) context += `- Estilo que SÍ le gustó (imita tono y longitud): «${recortar(ultimoLike.texto)}»\n`;
        if (ultimoDislike) context += `- Estilo que NO le gustó (evita ese tono y longitud): «${recortar(ultimoDislike.texto)}»\n`;
        context += `[SISTEMA: Ajusta tu próxima respuesta a este feedback sin mencionar los votos].\n`;
    }

    const userTier = perfil.subscription_tier || 'free';
    if ((userTier === 'pro' || userTier === 'premium') && intent !== 'inspiracion_dia' && intent !== 'roleplay_chat') {
        const { data: cronicas } = await supabase.from('mensajes')
            .select('texto, created_at')
            .eq('alumno', userId)
            .eq('emisor', 'resumen_diario')
            .order('created_at', { ascending: false })
            .limit(7);

        if (cronicas?.length > 0) {
            context += `\n--- MEMORIA RECIENTE (Crónicas de Alquimia) ---\n`;
            cronicas.reverse().forEach(c => {
                context += `[${new Date(c.created_at).toLocaleDateString()}] ${c.texto}\n`;
            });
            context += `\n[SISTEMA: Usa estos datos para demostrar que recuerdas su evolución y no pedirle repetirse].\n`;
        }
    }

    // Obtener la fecha del último resumen_diario para la frontera de sesión
    let resumenBoundary = null;
    if (userId) {
        const { data: lastResumen } = await supabase.from('mensajes')
            .select('created_at')
            .eq('alumno', userId)
            .eq('emisor', 'resumen_diario')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        if (lastResumen?.created_at) {
            resumenBoundary = lastResumen.created_at;
        }
    }

    return { context, resumenBoundary };
}

/**
 * Ejecuta la llamada REST a Gemini (mantenido como fallback opcional)
 */
async function callGeminiAPI({ intent, prompt, history, stream, res, fileData, signal }) {
    if (!process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY_2) throw new Error("Falta API Key de Gemini");

    const endpoint = stream ? 'streamGenerateContent' : 'generateContent';
    const modelToUse = GEMINI_MODEL;
    const url = `${GEMINI_BASE_URL}/${modelToUse}:${endpoint}${stream ? '?alt=sse' : ''}`;

    const contents = [
        ...sanitizeGeminiHistory(history),
        { role: "user", parts: [{ text: prompt }] }
    ];

    if (fileData) {
        const lastContent = contents[contents.length - 1];
        const files = Array.isArray(fileData) ? fileData : [fileData];
        for (const file of files) {
            lastContent.parts.push({
                inlineData: {
                    mimeType: file.mimeType,
                    data: file.data
                }
            });
        }
    }

    const requestBody = {
        contents: contents,
        systemInstruction: { parts: [{ text: SYSTEM_PROMPTS[intent] }] }
    };

    // Combinar signal del cliente (desconexión) con el timeout interno de Gemini.
    const combinedController = new AbortController();
    const combinedSignal = combinedController.signal;
    if (signal) {
        signal.addEventListener('abort', () => combinedController.abort(), { once: true });
    }
    const geminiTimer = setTimeout(() => combinedController.abort(), 50000);
    try {
        const response = await geminiFetchWithKeys(url, requestBody, combinedSignal);

        if (stream && res) {
            return await handleStreamResponse(response, res);
        } else {
            const data = await response.json();
            const text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
            return { text: text, info: modelToUse };
        }
    } finally {
        clearTimeout(geminiTimer);
    }
}

/**
 * Ejecuta la llamada a OpenRouter (fallback 2 — compatible OpenAI)
 */
async function callOpenRouterAPI({ intent, prompt, history, stream, res, signal }) {
    if (!process.env.OPENROUTER_API_KEY) throw new Error("Falta API Key de OpenRouter");

    const messages = [
        { role: "system", content: SYSTEM_PROMPTS[intent] || "" },
        ...(history || []).map(h => ({
            role: h.role === 'model' ? 'assistant' : 'user',
            content: h.parts?.[0]?.text || ''
        })),
        { role: "user", content: prompt }
    ];

    // Combinar signal del cliente (desconexión) si se proporciona.
    const combinedController = new AbortController();
    const combinedSignal = combinedController.signal;
    if (signal) {
        signal.addEventListener('abort', () => combinedController.abort(), { once: true });
    }

    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://despiertatuvoz.com',
            'X-Title': 'Despierta tu Voz'
        },
        body: JSON.stringify({
            model: 'openrouter/free',
            messages,
            stream: !!stream,
            max_tokens: 4096
        }),
        signal: combinedSignal
    });

    if (!response.ok) {
        const text = await response.text();
        let msg = 'Unknown';
        try { msg = JSON.parse(text).error?.message || text; } catch { msg = text.slice(0, 200); }
        throw new Error(`OpenRouter Error ${response.status}: ${msg}`);
    }

    if (stream && res) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let modeloReal = null;
        let wroteText = false;
        let pending = "";
        let totalLen = 0;
        const UMBRAL_JUNK = 60; // chars mínimos: junk tipo "User Safety: safe" no llega al cliente

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
                    let data;
                    try { data = JSON.parse(line.substring(6)); } catch (e) { continue; }

                    if (data.error) {
                        throw new Error(`OpenRouter Error: ${data.error.message || JSON.stringify(data.error)}`);
                    }

                    if (!modeloReal && data.model) modeloReal = data.model;
                    const choice = data.choices?.[0];
                    if (choice?.finish_reason === 'length') {
                        console.warn(`⚠️ OpenRouter: finish_reason=length (tope max_tokens) con modelo ${modeloReal || '?'}`);
                    }
                    const text = choice?.delta?.content;
                    if (text) {
                        totalLen += text.length;
                        if (!wroteText) {
                            // Retener hasta acumular umbral: detecta respuestas degeneradas antes de emitir
                            pending += text;
                            if (pending.length >= UMBRAL_JUNK) {
                                wroteText = true;
                                res.write(`data: ${JSON.stringify({ text: pending })}\n\n`);
                                pending = "";
                            }
                        } else {
                            res.write(`data: ${JSON.stringify({ text })}\n\n`);
                        }
                    }
                }
            }
        } catch (e) {
            if (!wroteText) {
                // Nada emitido → res intacto: el siguiente proveedor puede continuar el mismo stream
                reader.cancel().catch(() => { });
                throw e;
            }
            // Texto ya emitido → avisar al cliente y cerrar (evita corte silencioso)
            console.warn(`⚠️ OpenRouter: stream interrumpido con texto emitido: ${e.message}`);
            if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`);
                res.end();
            }
            return;
        }

        // Fin del stream: ¿respuesta real o degenerada? (fallback a Mistral si es junk)
        if (totalLen < UMBRAL_JUNK) {
            console.warn(`⚠️ OpenRouter: respuesta degenerada (${totalLen} chars, modelo ${modeloReal || '?'}) → fallback al siguiente proveedor`);
            reader.cancel().catch(() => { });
            throw new Error(`OpenRouter: respuesta degenerada (${totalLen} chars)`);
        }
        if (pending) {
            res.write(`data: ${JSON.stringify({ text: pending })}\n\n`);
            pending = "";
        }
        // Modelo real servido por OpenRouter (ej. deepseek/deepseek-r1:free)
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ info: modeloReal || 'openrouter/free' })}\n\n`);
            res.end();
        }
        return;
    } else {
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { throw new Error(`OpenRouter: respuesta no válida: ${text.slice(0, 200)}`); }
        const result = data.choices?.[0]?.message?.content || "";
        return { text: result, info: 'openrouter' };
    }
}

/**
 * Ejecuta la llamada a Groq (fallback rápido — OpenAI-compatible)
 */
async function callGroqAPI({ intent, prompt, history, stream, res }) {
    if (!process.env.GROQ_API_KEY) throw new Error("Falta API Key de Groq");

    const messages = [
        { role: "system", content: SYSTEM_PROMPTS[intent] || "" },
        ...(history || []).map(h => ({
            role: h.role === 'model' ? 'assistant' : 'user',
            content: h.parts?.[0]?.text || ''
        })),
        { role: "user", content: prompt }
    ];

    const response = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            model: GROQ_MODEL,
            messages,
            stream: !!stream
        })
    });

    if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(`Groq Error ${response.status}: ${errData.error?.message || 'Unknown'}`);
    }

    if (stream && res) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    if (line.startsWith('data: ') && line !== 'data: [DONE]') {
                        try {
                            const data = JSON.parse(line.substring(6));
                            const text = data.choices?.[0]?.delta?.content;
                            if (text) res.write(`data: ${JSON.stringify({ text })}\n\n`);
                        } catch (e) { /* chunk incompleto */ }
                    }
                }
            }
        } finally {
            res.end();
        }
        return;
    } else {
        const data = await response.json();
        const text = data.choices?.[0]?.message?.content || "";
        return { text: text, info: GROQ_MODEL };
    }
}

/**
 * Ejecuta la llamada a Venice AI (privacidad zero-retention — OpenAI-compatible)
 */
async function callVeniceAPI({ intent, prompt, history, stream, res }) {
    if (!process.env.VENICE_API_KEY) throw new Error("Falta API Key de Venice AI");

    const messages = [
        { role: "system", content: SYSTEM_PROMPTS[intent] || "" },
        ...(history || []).map(h => ({
            role: h.role === 'model' ? 'assistant' : 'user',
            content: h.parts?.[0]?.text || ''
        })),
        { role: "user", content: prompt }
    ];

    const response = await fetch(`${VENICE_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${process.env.VENICE_API_KEY}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            model: VENICE_MODEL,
            messages,
            stream: !!stream
        })
    });

    if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(`Venice Error ${response.status}: ${errData.error?.message || 'Unknown'}`);
    }

    if (stream && res) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    if (line.startsWith('data: ') && line !== 'data: [DONE]') {
                        try {
                            const data = JSON.parse(line.substring(6));
                            const text = data.choices?.[0]?.delta?.content;
                            if (text) res.write(`data: ${JSON.stringify({ text })}\n\n`);
                        } catch (e) { /* chunk incompleto */ }
                    }
                }
            }
        } finally {
            res.end();
        }
        return;
    } else {
        const data = await response.json();
        const text = data.choices?.[0]?.message?.content || "";
        return { text: text, info: VENICE_MODEL };
    }
}

/**
 * Maneja el flujo de datos SSE para streaming
 */
async function handleStreamResponse(response, res) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let wroteText = false;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop();

            for (const line of lines) {
                if (!line.startsWith('data: ')) continue;
                let data;
                try { data = JSON.parse(line.substring(6)); } catch (e) { continue; }

                if (data.error) {
                    throw new Error(`Gemini Error: ${data.error.message || JSON.stringify(data.error)}`);
                }

                const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
                if (text) {
                    wroteText = true;
                    res.write(`data: ${JSON.stringify({ text })}\n\n`);
                }
            }
        }
    } catch (e) {
        if (!wroteText) {
            // Nada emitido → res intacto: el siguiente proveedor continúa el mismo stream
            reader.cancel().catch(() => { });
            throw e;
        }
        // Texto ya emitido → avisar al cliente y cerrar (evita corte silencioso)
        console.warn(`⚠️ Gemini: stream interrumpido con texto emitido: ${e.message}`);
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`);
            res.end();
        }
        return;
    }

    // Resto final sin salto de línea (si el stream terminó justo ahí)
    const tail = buffer.trim();
    if (tail.startsWith('data: ')) {
        let d = null;
        try { d = JSON.parse(tail.slice(6)); } catch (e) { /* incompleto */ }
        if (d && d.error) {
            const msg = d.error.message || JSON.stringify(d.error);
            if (!wroteText) { throw new Error(`Gemini Error: ${msg}`); }
            if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify({ error: msg })}\n\n`);
                res.end();
            }
            return;
        }
        const t = d && d.candidates?.[0]?.content?.parts?.[0]?.text;
        if (t) {
            wroteText = true;
            res.write(`data: ${JSON.stringify({ text: t })}\n\n`);
        }
    }

    // Stream "exitoso" pero sin texto (bloqueo de seguridad / respuesta vacía) → fallback
    if (!wroteText) throw new Error('Gemini Error: stream sin texto');

    // Éxito: informar del modelo usado solo si el stream terminó bien (el cliente lo loguea)
    if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ info: GEMINI_MODEL })}\n\n`);
        res.end();
    }
}

/**
 * Ejecuta la llamada a Mistral AI (primario — servidores UE)
 */
async function callMistralAPI({ intent, prompt, history, stream, res, fileData, resumenBoundary, signal }) {
    const keys = [process.env.MISTRAL_API_KEY, process.env.MISTRAL_API_KEY_2, process.env.MISTRAL_API_KEY_3].filter(Boolean);
    if (!keys.length) throw new Error("Falta API Key de Mistral");

    let lastErr;
    for (const key of keys) {
        try {
            return await _mistralCall({ intent, prompt, history, stream, res, fileData, resumenBoundary, apiKey: key, signal });
        } catch (e) {
            lastErr = e;
            const isRetryable = e.message.includes('429') || e.message.includes('503') || e.message.includes('Too Many Requests') || e.message.includes('401');
            if (!isRetryable) break;
        }
    }
    throw lastErr;
}

async function _mistralCall({ intent, prompt, history, stream, res, fileData, resumenBoundary, apiKey, signal }) {
    if (!apiKey) throw new Error("Falta API Key de Mistral");

    function buildUserContent(msg, file) {
        if (!file || file.mimeType?.startsWith('audio/')) return msg;
        const parts = [{ type: 'text', text: msg }];
        if (Array.isArray(file)) {
            file.forEach(p => {
                if (p.data) parts.push({ type: 'image_url', image_url: `data:${p.mimeType || 'image/jpeg'};base64,${p.data}` });
            });
        } else if (file.data && file.mimeType?.startsWith('image/')) {
            parts.push({ type: 'image_url', image_url: `data:${file.mimeType};base64,${file.data}` });
        }
        return parts;
    }

    // Combinar signal del cliente (desconexión) con el timeout interno de Mistral (60s).
    const combinedController = new AbortController();
    const combinedSignal = combinedController.signal;
    if (signal) {
        signal.addEventListener('abort', () => combinedController.abort(), { once: true });
    }

    const boundaryDate = resumenBoundary ? new Date(resumenBoundary) : null;
    const filteredHistory = history.filter(h => {
        if (!h?.parts?.[0]?.text) return false;
        if (h.role === 'user') return true;
        if (h.role === 'model') {
            if (!boundaryDate) return true;
            const msgDate = h.created_at ? new Date(h.created_at) : null;
            return msgDate && msgDate > boundaryDate;
        }
        return false;
    });

    // Eliminar mensajes repetitivos: si un mensaje es muy similar al anterior del mismo rol, se salta
    function similaridad(a, b) {
        const pa = a.toLowerCase().split(/\s+/).filter(Boolean);
        const pb = b.toLowerCase().split(/\s+/).filter(Boolean);
        if (!pa.length || !pb.length) return 0;
        const setB = new Set(pb);
        const comunes = pa.filter(w => setB.has(w)).length;
        return comunes / Math.max(pa.length, pb.length);
    }

    const dedupedHistory = [];
    for (const h of filteredHistory) {
        const texto = (h.parts?.[0]?.text || '').trim();
        if (!texto) { dedupedHistory.push(h); continue; }
        const ultimo = dedupedHistory[dedupedHistory.length - 1];
        const textoPrev = (ultimo?.parts?.[0]?.text || '').trim();
        if (ultimo && ultimo.role === h.role && similaridad(texto, textoPrev) > 0.75) continue;
        dedupedHistory.push(h);
    }

    const hoy = new Date().toLocaleDateString('es-ES', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    const fmtFecha = (iso) => {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'long', year: 'numeric' });
    };

    // Cronología de fechas como contexto INTERNO (fuera del texto conversacional,
    // para que la IA no imite ni escriba corchetes de fecha en sus respuestas).
    const cronologia = dedupedHistory
        .map((h) => {
            const fecha = fmtFecha(h.created_at);
            if (!fecha) return null;
            const texto = (h.parts?.[0]?.text || '').slice(0, 80).replace(/\n/g, ' ');
            const rol = h.role === 'model' ? 'asistente' : 'usuario';
            return `- ${fecha} (${rol}): ${texto}`;
        })
        .filter(Boolean)
        .join('\n');

    const fechaCtx = `FECHA ACTUAL: Hoy es ${hoy}.\nCRONOLOGÍA DE LA CONVERSACIÓN (contexto interno únicamente: úsala para ubicar los hechos en el tiempo, pero NO la menciones ni escribas fechas ni corchetes de fecha en tus respuestas, salvo petición explícita del usuario):\n${cronologia || 'Sin mensajes previos.'}`;

    const messages = [
        { role: "system", content: `${SYSTEM_PROMPTS[intent]}\n\n${fechaCtx}` },
        ...dedupedHistory.map(h => ({
            role: h.role === 'model' ? 'assistant' : 'user',
            content: h.parts?.[0]?.text || ''
        })),
        { role: "user", content: buildUserContent(prompt, fileData) }
    ];

    const requestBody = {
        model: MISTRAL_MODEL,
        messages,
        temperature: 0.85,
        presence_penalty: 0.7,
        max_tokens: 4096,
        stream: !!stream
    };

    const keyLabel = apiKey === process.env.MISTRAL_API_KEY ? 'MISTRAL_API_KEY' : apiKey === process.env.MISTRAL_API_KEY_2 ? 'MISTRAL_API_KEY_2' : 'MISTRAL_API_KEY_3';
    console.log(`→ Usando ${keyLabel}`);

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const MAX_RETRIES = 2;
    let response;
    let lastErr;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            const timeoutId = setTimeout(() => combinedController.abort(), 60000);
            response = await fetchWithBackoff(`${MISTRAL_BASE_URL}/chat/completions`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(requestBody),
                signal: combinedSignal
            });
            clearTimeout(timeoutId);
            if (response.ok) break;
            const errData = await response.json().catch(() => ({}));
            lastErr = new Error(`Mistral Error ${response.status}: ${errData.error?.message || 'Unknown'}`);
            const retryable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
            if (retryable && attempt < MAX_RETRIES) {
                console.warn(`⚠️ Mistral ${response.status} (intento ${attempt}/${MAX_RETRIES}), reintentando...`);
                await sleep(Math.min(800 * attempt, 3000));
                continue;
            }
            throw lastErr;
        } catch (e) {
            lastErr = e;
            const retryable = /503|502|504|429|Failed to fetch|network|abort/i.test(e.message);
            if (retryable && attempt < MAX_RETRIES) {
                console.warn(`⚠️ Mistral error de red (intento ${attempt}/${MAX_RETRIES}), reintentando...`);
                await sleep(Math.min(800 * attempt, 3000));
                continue;
            }
            throw e;
        }
    }
    if (!response || !response.ok) throw lastErr;

    if (stream && res) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let streamBuffer = "";
        const STREAM_TIMEOUT = 30000;
        let modeloReal = null;
        let wroteText = false;

        try {
            while (true) {
                const { done, value } = await Promise.race([
                    reader.read(),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Stream timeout: Mistral no respondió en 30s')), STREAM_TIMEOUT))
                ]);
                if (done) break;
                streamBuffer += decoder.decode(value, { stream: true });
                const lines = streamBuffer.split('\n');
                streamBuffer = lines.pop();
                for (const line of lines) {
                    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
                    let data;
                    try { data = JSON.parse(line.substring(6)); } catch (e) { continue; }

                    if (data.error) {
                        throw new Error(`Mistral Error: ${data.error.message || JSON.stringify(data.error)}`);
                    }

                    if (!modeloReal && data.model) modeloReal = data.model;
                    const choice = data.choices?.[0];
                    if (choice?.finish_reason === 'length') {
                        console.warn(`⚠️ Mistral: finish_reason=length (tope max_tokens) con modelo ${modeloReal || '?'}`);
                    }
                    const text = choice?.delta?.content;
                    if (text) {
                        wroteText = true;
                        res.write(`data: ${JSON.stringify({ text })}\n\n`);
                    }
                }
            }
        } catch (e) {
            if (!wroteText) throw e; // sin texto emitido → error global (Mistral es el último proveedor)
            // Texto ya emitido → avisar al cliente y cerrar (evita corte silencioso)
            console.warn(`⚠️ Mistral: stream interrumpido con texto emitido: ${e.message}`);
            if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`);
                res.end();
            }
            return;
        }

        if (!wroteText) throw new Error('Mistral Error: stream sin texto');
        if (!res.writableEnded) {
            // Modelo real servido por Mistral (los chunks lo incluyen en data.model)
            res.write(`data: ${JSON.stringify({ info: modeloReal || `${MISTRAL_MODEL} (UE)` })}\n\n`);
            res.end();
        }
        return;
    } else {
        const data = await response.json();
        const text = data.choices?.[0]?.message?.content || "";
        return { text, info: `${MISTRAL_MODEL} (UE)` };
    }
}

/**
 * Ejecuta la llamada a Abliteration AI (modelo abliterado).
 * Formato compatible con OpenAI /v1/chat/completions.
 */
async function callAbliterationAPI({ intent, prompt, history, stream, res, signal }) {
    const apiKey = process.env.ABLITERATION_API_KEY;
    if (!apiKey) throw new Error("Falta ABLITERATION_API_KEY");

    const messages = [
        { role: "system", content: SYSTEM_PROMPTS[intent] || "" },
        ...(history || []).map(h => ({
            role: h.role === 'model' ? 'assistant' : 'user',
            content: h.parts?.[0]?.text || ''
        })),
        { role: "user", content: prompt }
    ];

    const response = await fetch('https://api.abliteration.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            model: 'abliterated-model-large-v2',
            reasoning_effort: 'low',
            messages,
            stream: !!stream
        }),
        signal
    });

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`Abliteration Error ${response.status}: ${errText.slice(0, 300)}`);
    }

    if (stream && res) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines) {
                    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
                    try {
                        const data = JSON.parse(line.substring(6));
                        const delta = data.choices?.[0]?.delta?.content;
                        if (delta) res.write(`data: ${JSON.stringify({ text: delta })}\n\n`);
                    } catch (e) { /* chunk incompleto */ }
                }
            }
        } finally {
            res.end();
        }
        return;
    } else {
        const data = await response.json();
        const text = data.choices?.[0]?.message?.content || "";
        return { text, info: 'abliteration' };
    }
}

async function generarCompendio(body) {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { user_ids, instrucciones, nombre_personalizado } = body;
    if (!user_ids?.length) throw new Error("Se requiere al menos un user_id");

    // Cargar perfiles
    const { data: perfiles } = await supabase.from('user_profiles').select('*').in('user_id', user_ids);
    if (!perfiles?.length) throw new Error("No se encontraron perfiles");

    // Armar prompt
    let perfilesTexto = perfiles.map((p, i) =>
        `ALUMNO ${i + 1}:\n- Nombre: ${p.nombre}\n- Historia Vocal: ${p.historia_vocal || 'N/A'}\n- Nivel Alquimia: ${p.nivel_alquimia || 'N/A'}/10\n- Creencias Transmutadas: ${p.creencias_transmutadas || 'Ninguna'}\n- Último Resumen: ${p.ultimo_resumen || 'N/A'}\n- Notas del Mentor: ${p.mentor_notes || 'N/A'}\n- Trato Preferido: ${p.mentor_trato_preferido || 'N/A'}`
    ).join('\n\n');

    const systemPrompt = `Eres un analista de perfiles vocales. Tu tarea es fusionar los siguientes perfiles de alumnos en UN SOLO perfil compuesto. Debes crear un personaje coherente que combine las historias, traumas, niveles y personalidades de todos ellos.

Responde ÚNICAMENTE con un JSON válido, sin explicaciones ni markdown. El JSON debe seguir esta estructura exacta:
{
  "nombre": "Nombre compuesto sugerido",
  "historia_vocal": "Historia combinada (2-4 párrafos)",
  "creencias_transmutadas": "Creencias combinadas (formato: antigua → nueva)",
  "ultimo_resumen": "Resumen del estado actual del compendio",
  "nivel_alquimia": "Nivel promedio (1-10)",
  "mentor_notes": "Notas compuestas para el mentor",
  "mentor_trato_preferido": "Trato preferido combinado",
  "mentor_focus": 0.5,
  "mentor_personality": 0.5,
  "mentor_length": 0.5
}`;

    const userPrompt = `Fusiona estos perfiles en uno solo:\n\n${perfilesTexto}${instrucciones ? `\n\nInstrucciones adicionales del mentor: ${instrucciones}` : ''}`;

    if (!process.env.MISTRAL_API_KEY) throw new Error("Falta API Key de Mistral");

    const response = await fetchWithBackoff(`${MISTRAL_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${process.env.MISTRAL_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: MISTRAL_MODEL,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
            ],
            temperature: 0.7,
            max_tokens: 2048
        })
    });

    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(`Mistral Error ${response.status}: ${err.error?.message || response.statusText}`);
    }

    const data = await response.json();
    const texto = data.choices?.[0]?.message?.content || '';
    let perfilCompuesto;
    try {
        perfilCompuesto = JSON.parse(texto.replace(/```(json)?/g, '').trim());
    } catch {
        throw new Error("Mistral no devolvió JSON válido: " + texto.slice(0, 300));
    }

    // Insertar nuevo perfil en BD
    const nuevoId = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });
    const { data: insertado, error: insertError } = await supabase.from('user_profiles').insert({
        user_id: nuevoId,
        email: `${(nombre_personalizado || perfilCompuesto.nombre || 'compendio').toLowerCase().replace(/[^a-z0-9]/g, '')}@test.com`,
        nombre: nombre_personalizado || perfilCompuesto.nombre || 'Compendio',
        subscription_tier: 'free',
        historia_vocal: perfilCompuesto.historia_vocal || '',
        creencias_transmutadas: perfilCompuesto.creencias_transmutadas || '',
        ultimo_resumen: perfilCompuesto.ultimo_resumen || '',
        nivel_alquimia: perfilCompuesto.nivel_alquimia || '5',
        mentor_notes: perfilCompuesto.mentor_notes || '',
        mentor_trato_preferido: perfilCompuesto.mentor_trato_preferido || '',
        mentor_focus: perfilCompuesto.mentor_focus ?? 0.5,
        mentor_personality: perfilCompuesto.mentor_personality ?? 0.5,
        mentor_length: perfilCompuesto.mentor_length ?? 0.5,
    }).select('*').single();

    if (insertError) throw new Error("Error al guardar compendio: " + insertError.message);

    return { success: true, perfil: insertado };
}

/**
 * Analiza los datos de todos los alumnos para responder preguntas del mentor
 */
async function analizarAlumnos(body) {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { pregunta, includeTest } = body;
    if (!pregunta) throw new Error("Se requiere una pregunta");

    let query = supabase.from('user_profiles')
        .select('user_id, nombre, nivel_alquimia, historia_vocal, creencias_transmutadas, ultimo_resumen, mentor_notes, mentor_trato_preferido');
    if (!includeTest) {
        query = query.not('email', 'ilike', '%@test.com');
    }
    const { data: perfiles } = await query.order('nombre');

    const alumnosData = [];
    for (const p of (perfiles || [])) {
        const { data: msgs } = await supabase.from('mensajes')
            .select('created_at, emisor')
            .eq('alumno', p.user_id);

        const total = msgs?.length || 0;
        const delAlumno = msgs?.filter(m => m.emisor === 'usuario' || m.emisor === 'user').length || 0;
        const delIA = msgs?.filter(m => m.emisor === 'ia' || m.emisor === 'model' || m.emisor === 'assistant').length || 0;
        const ultima = msgs?.length > 0 ? new Date(msgs[msgs.length - 1].created_at).toLocaleDateString('es-ES') : 'Nunca';

        alumnosData.push({
            nombre: p.nombre,
            nivel: p.nivel_alquimia || '?',
            historia: (p.historia_vocal || '').substring(0, 250),
            creencias: (p.creencias_transmutadas || '').substring(0, 250),
            resumen: (p.ultimo_resumen || '').substring(0, 350),
            notas: (p.mentor_notes || '').substring(0, 250),
            trato: p.mentor_trato_preferido || '',
            totalMsgs: total,
            msgsAlumno: delAlumno,
            msgsIA: delIA,
            ultimaAct: ultima
        });
    }

    let context = `DATOS DE ALUMNOS (${alumnosData.length} alumnos):\n\n`;
    alumnosData.forEach((a, i) => {
        context += `--- ALUMNO ${i + 1}: ${a.nombre} ---\n`;
        context += `Nivel: ${a.nivel}/10\n`;
        context += `Historia: ${a.historia || 'N/A'}\n`;
        context += `Creencias: ${a.creencias || 'N/A'}\n`;
        context += `Resumen: ${a.resumen || 'N/A'}\n`;
        context += `Notas Mentor: ${a.notas || 'N/A'}\n`;
        context += `Trato: ${a.trato || 'N/A'}\n`;
        context += `Mensajes: ${a.totalMsgs} total (${a.msgsAlumno} alumno, ${a.msgsIA} IA)\n`;
        context += `Última actividad: ${a.ultimaAct}\n\n`;
    });

    const systemPrompt = `Eres un analista pedagógico experto en coaching de vida. Tu tarea es analizar los datos de los alumnos de un mentor de vida y responder sus preguntas con insights accionables.
Los datos incluyen: nombre, nivel, historia vocal, creencias transmutadas, resumen de estado, notas del mentor, cantidad de mensajes y última actividad.

Responde de forma clara, directa y útil. Si no hay suficientes datos para responder algo, indícalo honestamente. Si preguntan por técnicas específicas (respiración, impostación, etc.) y no hay datos en los resúmenes, indícalo y sugiere al mentor que añada notas al respecto.`;

    const userPrompt = `${context}\n\nPREGUNTA DEL MENTOR:\n${pregunta}\n\nProporciona un análisis detallado basado en los datos anteriores. Si un alumno no tiene datos relevantes, menciónalo.`;

    const keys = [process.env.MISTRAL_API_KEY, process.env.MISTRAL_API_KEY_2, process.env.MISTRAL_API_KEY_3].filter(Boolean);
    if (!keys.length) throw new Error("Falta API Key de Mistral");

    let lastErr;
    for (const key of keys) {
        try {
            const response = await fetchWithBackoff(`${MISTRAL_BASE_URL}/chat/completions`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: MISTRAL_MODEL,
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userPrompt }
                    ],
                    temperature: 0.7,
                    max_tokens: 2048
                })
            });
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(`Mistral Error ${response.status}: ${err.error?.message || response.statusText}`);
            }
            const data = await response.json();
            const texto = data.choices?.[0]?.message?.content || '';
            return { success: true, analisis: texto };
        } catch (e) {
            lastErr = e;
            const isRetryable = e.message.includes('429') || e.message.includes('503') || e.message.includes('Too Many Requests') || e.message.includes('401');
            if (!isRetryable) break;
        }
    }
    throw lastErr;
}

/**
 * Analiza la evolución completa de un alumno concreto a partir de TODO su historial
 * de conversaciones (principio a fin). Usa SOLO OpenRouter, según requisito de la
 * página de análisis.
 */
async function analizarEvolucionAlumno(body) {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { userId, pregunta } = body;
    if (!userId) throw new Error("Se requiere el ID del alumno.");

    // 1. Perfil del alumno
    const { data: perfil } = await supabase
        .from('user_profiles')
        .select('user_id, nombre, email, nivel_alquimia, historia_vocal, creencias_transmutadas, ultimo_resumen, mentor_notes, mentor_trato_preferido')
        .eq('user_id', userId)
        .maybeSingle();
    if (!perfil) throw new Error("Alumno no encontrado.");

    // 2. Todas las conversaciones ordenadas cronológicamente (primero a último)
    const { data: mensajes } = await supabase
        .from('mensajes')
        .select('emisor, texto, created_at')
        .eq('alumno', userId)
        .order('created_at', { ascending: true });

    const lista = (mensajes || [])
        .filter(m => {
            const e = (m.emisor || '').toLowerCase();
            return e === 'usuario' || e === 'user' || e === 'alumno' || e === 'ia' || e === 'model' || e === 'assistant';
        })
        .map(m => {
            const e = (m.emisor || '').toLowerCase();
            const rol = (e === 'usuario' || e === 'user' || e === 'alumno') ? 'ALUMNO' : 'MENTOR';
            const fecha = m.created_at ? new Date(m.created_at).toLocaleDateString('es-ES') : 'sin fecha';
            const texto = (m.texto || '').trim();
            return `[${fecha}] ${rol}: ${texto}`;
        });

    console.log(`[analizarEvolucionAlumno] userId=${userId} mensajes_totales=${(mensajes || []).length} mensajes_validos=${lista.length}`);
    if (lista.length > 0) {
        console.log(`[analizarEvolucionAlumno] primera_fecha=${lista[0].split(']')[0].slice(1)} ultima_fecha=${lista[lista.length-1].split(']')[0].slice(1)}`);
    }

    let historialTexto = lista.join('\n\n');

    // Protección contra historial excesivo: si es muy largo, mantenemos inicio y final
    if (historialTexto.length > 12000) {
        historialTexto =
            lista.slice(0, 6000).join('\n\n') +
            '\n\n… [historial intermedio omitido por longitud] …\n\n' +
            lista.slice(-6000).join('\n\n');
    }

    const perfilTexto = `
NOMBRE: ${perfil.nombre || 'Sin nombre'}
EMAIL: ${perfil.email || '—'}
NIVEL DE ALQUIMIA: ${perfil.nivel_alquimia || '—'}/10
HISTORIA VOCAL: ${perfil.historia_vocal || 'No registrada'}
CREENCIAS TRANSMUTADAS: ${perfil.creencias_transmutadas || 'No registradas'}
RESUMEN ACTUAL: ${perfil.ultimo_resumen || 'No disponible'}
NOTAS DEL MENTOR: ${perfil.mentor_notes || 'Sin notas'}
TRATO PREFERIDO: ${perfil.mentor_trato_preferido || '—'}
`.trim();

    const prompt = `PERFIL DEL ALUMNO:
${perfilTexto}

HISTORIAL COMPLETO DE CONVERSACIONES (orden cronológico, primero a último):
${historialTexto || 'Sin mensajes registrados.'}

PREGUNTA DEL MENTOR: ${pregunta || 'Genera el informe de evolución de este alumno.'}`;

    const result = await callOpenRouterAPI({
        intent: 'evolucion_alumno',
        prompt: prompt,
        history: []
    });
    return { success: true, analisis: result.text };
}

/**
 * Responde preguntas sobre resultados de búsqueda de historial usando SOLO OpenRouter.
 * Recibe los mensajes filtrados (array) y la pregunta del usuario.
 */
async function historialChat(body) {
    const { mensajes, pregunta } = body;
    if (!pregunta) throw new Error("Se requiere una pregunta");
    if (!Array.isArray(mensajes) || mensajes.length === 0) {
        return { analisis: "No hay mensajes seleccionados para analizar." };
    }

    // Construir contexto con los mensajes filtrados
    const contexto = mensajes.map(m => {
        const fecha = m.created_at ? new Date(m.created_at).toLocaleString('es-ES', {
            day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
        }) : '';
        const emisor = (m.emisor === 'usuario' || m.emisor === 'user') ? 'ALUMNO' : 'MENTOR IA';
        const alumno = (m.alumnoNombre || m.nombreAlumno || m.alumno || 'Desconocido');
        const texto = (m.texto || '').trim();
        return `[${fecha}] ${emisor} (${alumno}): ${texto}`;
    }).join('\n\n');

    const prompt = `MENSAJES ENCONTRADOS EN LA BÚSQUEDA:\n${contexto}\n\nPREGUNTA: ${pregunta || ''}\n\nResponde basándote ÚNICAMENTE en los mensajes anteriores.`;

    // Orden de proveedores para historial: Abliteration → Gemini → OpenRouter
    const providerOrder = ['abliteration', 'gemini', 'openrouter'];
    const errors = [];

    const tryProviders = {
        abliteration: async () => {
            if (!process.env.ABLITERATION_API_KEY) throw new Error("No ABLITERATION_API_KEY");
            const result = await callAbliterationAPI({ intent: 'historial_chat', prompt, history: [], stream: false, res: null, signal: null });
            return result;
        },
        gemini: async () => {
            if (!process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY_2) throw new Error("No GEMINI_API_KEY");
            const contents = [{ role: "user", parts: [{ text: prompt }] }];
            const url = `${GEMINI_BASE_URL}/${GEMINI_MODEL}:generateContent`;
            const response = await geminiFetchWithKeys(url, { contents, systemInstruction: { parts: [{ text: SYSTEM_PROMPTS['historial_chat'] || '' }] } });
            const data = await response.json();
            const texto = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
            return { text: texto, info: GEMINI_MODEL };
        },
        openrouter: async () => {
            if (!process.env.OPENROUTER_API_KEY) throw new Error("No OPENROUTER_API_KEY");
            const result = await callOpenRouterAPI({ intent: 'historial_chat', prompt, history: [] });
            return result;
        }
    };

    for (const provider of providerOrder) {
        try {
            const result = await tryProviders[provider]();
            return { analisis: result.text };
        } catch (e) {
            console.warn(`⚠️ historialChat ${provider} falló:`, e.message);
            errors.push(`${provider}: ${e.message}`);
        }
    }

    throw new Error(`Todos los modelos fallaron: ${errors.join(" | ")}`);
}

/**
 * Chat con el profesor de inglés IA
 */
/**
 * Extrae tips de conversaciones del día y los guarda como tips_diarios
 */
/**
 * Parsea una línea de tip en { original, correct }. Devuelve null si no es un tip válido.
 * Solo acepta líneas con estructura "original → corrección" que contengan 🎯 o "Tip:".
 */
function parseTipLine(line) {
    const l = (line || '').trim();
    if (!l.includes('→')) return null;
    if (!l.includes('🎯') && !/Tip:/i.test(l)) return null;
    // Quitar prefijo hasta "Tip:" incluido (si existe)
    const body = l.replace(/^.*?Tip:\s*/i, '');
    const idx = body.indexOf('→');
    if (idx === -1) return null;
    const clean = s => s.replace(/["""*🎯]/g, '').trim();
    const original = clean(body.slice(0, idx));
    const correct = clean(body.slice(idx + 1));
    if (!original || !correct) return null;
    if (original.length > 200 || correct.length > 200) return null;
    return { original, correct };
}

/** Normaliza una frase para usarla como clave de comparación */
function normalizeTipKey(s) {
    return (s || '').replace(/["""]/g, '').trim().toLowerCase();
}

/** Devuelve el segmento entre comillas de un texto (dobles primero; comillas simples solo si la apertura no sigue a una letra) */
function extractPhrase(text) {
    const m = text.match(/[""“”]([^""“”]{1,200})[""“”]/);
    if (m) return m[1].trim();
    const s = text.match(/(^|[^a-zA-Z0-9])['’]([^'’]{1,200})['’]/);
    return s ? s[2].trim() : null;
}

/** Limpia el texto antes de →: quita marcadores, numeración, comillas, asteriscos y conectores */
function cleanTipText(s) {
    return s
        .replace(/^.*?Tip:?\s*/i, '')
        .replace(/^\d+[.)]\s*/, '')
        .replace(/[“”""''*✅❌]/g, '')
        .replace(/^(Also|And|So|But|Finally|Then|However|Earlier,)[,\s]+\s*/i, '')
        .replace(/^[\s#*-]+/, '')
        .replace(/\s*\(.*\)\s*$/, '')
        .trim()
        .replace(/\s+/g, ' ');
}

function isGoodTip(original, correct) {
    if (!(original && correct)) return false;
    if (original.length < 2 || correct.length < 2) return false;
    if (original.length > 200 || correct.length > 200) return false;
    // Descartar cadenas tipo "Grip → Flow → ..." (no son correcciones)
    if (correct.includes('→')) return false;
    // Descartar cuando original y corrección son iguales
    if (normalizeTipKey(original) === normalizeTipKey(correct)) return false;
    return true;
}

/**
 * Extrae tips de un mensaje del profesor soportando los distintos formatos:
 *  - "🎯 Tip: X → Y" (una línea)
 *  - "1. *X* → *Y* (more natural...)" (listas de correcciones)
 *  - "Instead of X, say: Y" (Y en la misma línea o en las siguientes)
 * Filtra las conexiones temáticas que la IA también escribe con → (no son correcciones).
 */
function extractTipsFromContent(content) {
    const tips = [];
    const lines = (content || '').split('\n').map(l => l.trim());
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;

        // A) "X → Y" en una sola línea
        if (line.includes('→')) {
            // Rechazar conexiones temáticas ("Now: ...", "→ ties to", "→ matches", "→ like")
            if (/Now:/.test(line) || /→\s*(ties to|matches|like)\b/i.test(line)) continue;
            const idx = line.indexOf('→');
            // Descartar si la → va entre comillas (texto explicativo, ej: "→")
            const prevCh = line[idx - 1];
            const nextCh = line[idx + 1];
            if (prevCh !== '"' && prevCh !== '“' && prevCh !== "'"
                && nextCh !== '"' && nextCh !== '“' && nextCh !== "'") {
                // Sin marcador 🎯/Tip:, exigir que la explicación indique corrección
                const hasMarker = line.includes('🎯') || /Tip:/i.test(line);
                const isCorrection = /(more natural|correct|spelling|grammar|singular|plural|pronoun|preposition|tense|refined|misspell|word choice|verb form|idiomatic)/i.test(line.slice(idx + 1));
                if (hasMarker || isCorrection) {
                    const original = stripMd(extractPhrase(line.slice(0, idx)) || cleanTipText(line.slice(0, idx)));
                    const correct = stripMd(extractPhrase(line.slice(idx + 1)) || cleanTipText(line.slice(idx + 1)));
                    if (isGoodTip(original, correct)) {
                        tips.push({ original, correct });
                        continue;
                    }
                }
            }
        }

        // B) "Instead of X, say: Y" — requiere "say:" cerca (si no, es prosa)
        if (/Instead of/i.test(line)) {
            const sayIdx = line.toLowerCase().lastIndexOf('say:');
            if (sayIdx !== -1) {
                const afterInstead = line.replace(/^.*?Instead of\s*/i, '');
                const original = stripMd(extractPhrase(afterInstead));
                if (original) {
                    let correct = extractPhrase(line.slice(sayIdx + 4));
                    if (!correct) {
                        for (let j = i + 1; j < lines.length && j < i + 4; j++) {
                            const nl = lines[j];
                            if (!nl) continue;
                            correct = extractPhrase(nl);
                            if (correct) break;
                        }
                    }
                    correct = stripMd(correct);
                    if (isGoodTip(original, correct)) tips.push({ original, correct });
                }
            }
        }
    }
    return tips;
}

/** Quita restos de markdown (asteriscos, tildes) de una frase extraída */
function stripMd(s) {
    return s ? s.replace(/[*~]/g, '').trim() : s;
}

function tipsToLines(tips) {
    return tips.map(t => `🎯 Tip: ${t.original} → ${t.correct}`);
}

async function extractDailyTips(supabase, userId) {
    const { data: messages } = await supabase.from('teacher')
        .select('content')
        .eq('user_id', userId)
        .eq('role', 'assistant')
        .order('created_at', { ascending: false })
        .limit(100);

    if (!messages?.length) return [];

    const unique = new Set();
    for (const m of messages) {
        for (const t of extractTipsFromContent(m.content)) {
            unique.add(`🎯 Tip: ${t.original} → ${t.correct}`);
        }
    }
    const result = [...unique];
    if (!result.length) return [];

    const combined = result.join('\n');

    // No insertar si ya existe exactamente ese mismo conjunto de tips
    const { data: existing } = await supabase.from('teacher')
        .select('content')
        .eq('user_id', userId)
        .eq('role', 'tips_diarios');

    if (existing?.some(t => t.content === combined)) return result;

    await supabase.from('teacher').insert({
        user_id: userId,
        role: 'tips_diarios',
        content: combined
    });

    return result;
}

/**
 * Guarda un tip escrito manualmente por el usuario
 */
async function addTeacherTip(body) {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { userId, tip } = body;
    if (!userId || !tip) throw new Error("Se requiere userId y tip");

    await supabase.from('teacher').insert({
        user_id: userId,
        role: 'tips_diarios',
        content: tip
    });

    return { success: true };
}

async function getTeacherTips(body) {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { userId } = body;
    if (!userId) throw new Error("Se requiere userId");

    // Extraer tips no procesados aún
    await extractDailyTips(supabase, userId);

    const { data: tips } = await supabase.from('teacher')
        .select('content, created_at')
        .eq('user_id', userId)
        .eq('role', 'tips_diarios')
        .order('created_at', { ascending: true });

    // Si no hay tips_diarios, extraer directamente de assistant messages
    if (!tips?.length) {
        const { data: allMessages } = await supabase.from('teacher')
            .select('content')
            .eq('user_id', userId)
            .eq('role', 'assistant')
            .order('created_at', { ascending: false })
            .limit(100);

        const allTips = [];
        for (const m of (allMessages || [])) {
            allTips.push(...tipsToLines(extractTipsFromContent(m.content)));
        }

        if (allTips.length > 0) {
            return { tips: [{ day: 'Directly from conversations', content: allTips.join('\n') }] };
        }
        return { tips: [] };
    }

    const formatted = tips.map((t, i) => ({
        day: `Day ${i + 1} - ${new Date(t.created_at).toLocaleDateString()}`,
        content: t.content
    }));

    return { tips: formatted };
}

async function teacherChat(body, intent = 'teacher') {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { message, history = [], userId, pureChat = false } = body;
    if (!message) throw new Error("Se requiere un mensaje");
    if (!userId) throw new Error("Se requiere userId");

    let newTips = [], allTips = [], flatTips = [], reviewAnswered = false;

    // Guardar mensaje del usuario (solo en modo conversación)
    if (intent !== 'teacher_review') {
        const tabla = pureChat ? 'teacher_pure_chat' : 'teacher';
        await supabase.from(tabla).insert({
            user_id: userId,
            role: 'user',
            content: message
        }).maybeSingle();
    }

    // Construir contexto
    let context = '';

    if (intent === 'teacher_review') {
        // 1. Obtener tips guardados de días anteriores (más reciente primero)
        const { data: savedTips } = await supabase.from('teacher')
            .select('content, created_at')
            .eq('user_id', userId)
            .eq('role', 'tips_diarios')
            .order('created_at', { ascending: false });

        // 2. Extraer tips de la conversación de hoy
        newTips = await extractDailyTips(supabase, userId);

        // 3. Construir pool: solo tips parseables, dedup por frase original normalizada
        //    Primero los de hoy (newTips), luego los guardados de más reciente a más antiguo
        const candidateLines = [];
        (newTips || []).forEach(l => candidateLines.push(l));
        (savedTips || []).forEach(t => t.content.split('\n').forEach(l => candidateLines.push(l)));

        const byKey = new Map();
        for (const line of candidateLines) {
            const parsed = parseTipLine(line);
            if (!parsed) continue;
            const key = normalizeTipKey(parsed.original);
            if (key && !byKey.has(key)) {
                byKey.set(key, { ...parsed, key, raw: line.trim() });
            }
        }

        // 4. Detectar modo: start, skip, o respuesta
        const isStart = /^Start the review\.?$/i.test(message.trim());
        const isSkip = !isStart && /^(next|next tip|skip|continue|siguiente|siguiente tip)$/i.test(message.trim());

        if (isStart) {
            // Empezar de cero: borrar registros antiguos y usar todos los tips
            await supabase.from('teacher_review')
                .delete()
                .eq('user_id', userId);
            flatTips = [...byKey.values()];
        } else {
            // Excluir tips ya completados (compat: keys nuevas normalizadas y textos crudos antiguos)
            const { data: completed } = await supabase.from('teacher_review')
                .select('tip_key')
                .eq('user_id', userId);
            const completedSet = new Set();
            (completed || []).forEach(c => {
                completedSet.add(c.tip_key);
                completedSet.add(normalizeTipKey(c.tip_key));
                const p = parseTipLine(c.tip_key);
                if (p) completedSet.add(normalizeTipKey(p.original));
            });
            flatTips = [...byKey.values()].filter(t => !completedSet.has(t.key) && !completedSet.has(t.raw));
        }
        allTips = { length: flatTips.length };

        // 5. Skip: marcar el actual como completado y pasar al siguiente
        if (isSkip && flatTips.length > 0) {
            // "next tip" = saltar el tip actual sin responderlo
            try {
                await supabase.from('teacher_review').insert({
                    user_id: userId,
                    tip_key: flatTips[0].key
                });
            } catch (_) {}
            flatTips = flatTips.slice(1);
        }

        if (flatTips.length === 0) {
            reviewAnswered = true;
            context = (savedTips?.length || newTips?.length)
                ? '--- ALL TIPS COMPLETED ---'
                : '--- NO TIPS YET ---';
        } else if (isStart || isSkip) {
            context = `The student said an incorrect phrase: "${flatTips[0].original}"\n\nAsk the student to correct it.`;
        } else {
            reviewAnswered = true;
            const current = flatTips[0];
            const next = flatTips[1];
            const nextPhrase = next ? `If correct, respond "✅ Correct!" then present this next phrase: "${next.original}".` : `If correct, respond "✅ Correct! This was the last tip — 🎉 All tips completed! Great job!"`;
            context = `The student said: "${current.original}"\nThe correction is: "${current.correct}"\nThe student answers: "${message}"\n\nValidate. ${nextPhrase}\nIf wrong, respond "❌ Almost! The correct form is: ${current.correct}. Try again." and wait for the student to try once more. Do NOT present a new tip until they get it right.`;
        }
    } else if (pureChat) {
        // Modo "Solo conversar": memoria desde la tabla teacher_pure_chat
        const { data: recentMessages } = await supabase.from('teacher_pure_chat')
            .select('role, content, created_at')
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .limit(50);

        if (recentMessages?.length > 0) {
            const historial = recentMessages.reverse().map(m =>
                `[${m.role === 'user' ? 'Person' : 'AI'}] ${m.content}`
            ).join('\n');
            context = `--- CONVERSATION HISTORY (free chat) ---\n${historial}\n\nUse this history as your memory of what was talked about. Reference it naturally if relevant, but do NOT recap everything.\n`;
        }
    } else {
        // Modo conversación normal: pasar historial reciente
        const { data: recentMessages } = await supabase.from('teacher')
            .select('role, content, created_at')
            .eq('user_id', userId)
            .neq('role', 'tips_diarios')
            .order('created_at', { ascending: false })
            .limit(50);

        if (recentMessages?.length > 0) {
            const historial = recentMessages.reverse().map(m =>
                `[${m.role === 'user' ? 'Student' : 'Teacher'}] ${m.content}`
            ).join('\n');
            context = `--- CONVERSATION HISTORY (English class) ---\n${historial}\n\nUse this history to review past concepts naturally. Refer to specific phrases the student said before.\n`;
        }
    }

    const finalPrompt = intent === 'teacher_review'
        ? (context || 'Begin the review.')
        : (context ? `CONTEXTO:\n${context}\n\nMENSAJE:\n${message}` : message);

    const promptKey = pureChat && intent === 'teacher' ? 'teacher_pure' : intent;
    const sysPrompt = SYSTEM_PROMPTS[promptKey];

    const historyMsgs = (history || []).map(h => ({
        role: h.role === 'model' ? 'assistant' : 'user',
        content: h.parts?.[0]?.text || ''
    }));

    const errors = [];

    // Helper: guardar respuesta y marcar review
    const processResponse = async (texto) => {
        if (intent === 'teacher_review' && texto && reviewAnswered && flatTips.length > 0) {
            if (texto.includes('✅')) {
                try { await supabase.from('teacher_review').insert({ user_id: userId, tip_key: flatTips[0].key }); } catch (_) {}
            }
        }
        if (intent !== 'teacher_review') {
            const tabla = pureChat ? 'teacher_pure_chat' : 'teacher';
            await supabase.from(tabla).insert({ user_id: userId, role: 'assistant', content: texto }).maybeSingle();
        }
    };

    // OpenRouter (primario para teacherChat)
    if (process.env.OPENROUTER_API_KEY) {
        try {
            console.log("🚀 teacherChat: Intentando con OpenRouter...");
            const messages = [{ role: "system", content: sysPrompt }, ...historyMsgs, { role: "user", content: finalPrompt }];
            const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://despiertatuvoz.com', 'X-Title': 'Despierta tu Voz' },
                body: JSON.stringify({ model: 'openrouter/free', messages })
            });
            if (!response.ok) { const errData = await response.json().catch(() => ({})); throw new Error(`OpenRouter Error ${response.status}: ${errData.error?.message || 'Unknown'}`); }
            const data = await response.json();
            const texto = data.choices?.[0]?.message?.content || '';
            await processResponse(texto);
            return { text: texto, info: 'openrouter', newTips, totalDays: allTips?.length || 0 };
        } catch (e) { console.warn("⚠️ teacherChat OpenRouter falló:", e.message); errors.push(`OpenRouter: ${e.message}`); }
    }

    // Gemini (fallback 1)
    if (process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY_2) {
        try {
            console.log("🚀 teacherChat: Intentando con Gemini...");
            const messages = [{ role: "user", parts: [{ text: finalPrompt }] }];
            const url = `${GEMINI_BASE_URL}/${GEMINI_MODEL}:generateContent`;
            const response = await geminiFetchWithKeys(url, { contents: messages, systemInstruction: { parts: [{ text: sysPrompt }] } });
            const data = await response.json();
            const texto = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
            await processResponse(texto);
            return { text: texto, info: GEMINI_MODEL, newTips, totalDays: allTips?.length || 0 };
        } catch (e) { console.warn("⚠️ teacherChat Gemini falló:", e.message); errors.push(`Gemini: ${e.message}`); }
    }

    // Mistral (fallback 2 — último, free tier con rate limits bajos)
    const keys = [process.env.MISTRAL_API_KEY, process.env.MISTRAL_API_KEY_2, process.env.MISTRAL_API_KEY_3].filter(Boolean);
    for (const key of keys) {
        try {
            console.log("🚀 teacherChat: Intentando con Mistral...");
            const messages = [{ role: "system", content: sysPrompt }, ...historyMsgs, { role: "user", content: finalPrompt }];
            const response = await fetchWithBackoff(`${MISTRAL_BASE_URL}/chat/completions`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: MISTRAL_MODEL, messages, temperature: intent === 'teacher_review' ? 0.3 : 0.8, max_tokens: 2048 })
            });
            if (!response.ok) { const err = await response.json().catch(() => ({})); throw new Error(`Mistral Error ${response.status}: ${err.error?.message || response.statusText}`); }
            const data = await response.json();
            const texto = data.choices?.[0]?.message?.content || '';
            await processResponse(texto);
            return { text: texto, info: MISTRAL_MODEL, newTips, totalDays: allTips?.length || 0 };
        } catch (e) { errors.push(`Mistral: ${e.message}`); }
    }

    throw new Error(`Todos los modelos fallaron: ${errors.join(" | ")}`);
}

function setupStreamHeaders(res) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
}

function handleError(error, res, stream, req) {
    const requestId = req?.headers?.['x-vercel-id'] || null;
    console.error("⛔ [Backend Chat Error]:", { requestId, intent: req?.body?.intent, error });
    if (res.writableEnded) return;

    const rawMessage = String(error?.message || '');
    const isTimeout = !!error?.isTimeout;
    const msg = isTimeout
        ? "El servidor ha tardado demasiado. Prueba de nuevo."
        : rawMessage.includes("Gemini Error") || rawMessage.includes("Mistral Error") || rawMessage.includes("OpenRouter Error")
            ? "El Mentor está meditando profundamente... Prueba de nuevo."
            : "Error técnico temporal.";

    if (stream) {
        res.write(`data: ${JSON.stringify({ error: msg, requestId })}\n\n`);
        res.end();
    } else {
        res.status(isTimeout ? 504 : 500).json({ error: msg, details: rawMessage, isTimeout, requestId });
    }
}

/**
 * Chat de rol/personaje configurable (página persona.html).
 * Sin persistencia: conversación efímera por sesión (solo el historial en memoria del cliente).
 */
async function personaChat(body) {
    const { message, history = [], persona = '', preferredProvider } = body;
    if (!message) throw new Error("Se requiere un mensaje");

    // Contexto con la persona actual y el historial enviado por el cliente
    let context = '';
    if (persona) {
        context += `--- PERSONA ACTUAL ---\n${persona}\n\n`;
    }
    if (history?.length > 0) {
        const historial = history.map(h =>
            `[${h.role === 'model' ? 'Persona' : 'Usuario'}] ${h.parts?.[0]?.text || ''}`
        ).join('\n');
        context += `--- HISTORIAL DE CONVERSACIÓN ---\n${historial}\n\nUsa este historial como memoria de lo hablado. Referencia temas previos con naturalidad, no lo recapitules todo.\n`;
    }

    const finalPrompt = context ? `CONTEXTO:\n${context}\n\nMENSAJE:\n${message}` : message;
    const sysPrompt = SYSTEM_PROMPTS['persona_chat'];

    const historyParts = (history || []).map(h => ({
        role: h.role === 'model' ? 'assistant' : 'user',
        content: h.parts?.[0]?.text || ''
    }));

    const MISTRAL_KEYS = [process.env.MISTRAL_API_KEY, process.env.MISTRAL_API_KEY_2, process.env.MISTRAL_API_KEY_3].filter(Boolean);

    // Orden dinámico de proveedores (igual que el resto de la app)
    const defaultOrder = ['gemini', 'openrouter', 'mistral'];
    const geminiFirstOrder = ['gemini', 'abliteration', 'openrouter', 'mistral'];
    const openrouterFirstOrder = ['openrouter', 'abliteration', 'gemini', 'mistral'];

    let providerOrder;
    if (preferredProvider) {
        providerOrder = [preferredProvider];
    } else {
        providerOrder = ['abliteration', 'gemini', 'openrouter'];
    }

    console.log("🔍 personaChat: providerOrder =", providerOrder, "| ABLITERATION_API_KEY:", !!process.env.ABLITERATION_API_KEY);

    const errors = [];

    const tryProviders = {
        abliteration: async () => {
            if (!process.env.ABLITERATION_API_KEY) throw new Error("No ABLITERATION_API_KEY");
            console.log("🚀 personaChat: Intentando con Abliteration...");
            const result = await callAbliterationAPI({ intent: 'persona_chat', prompt: finalPrompt, history, stream: false, res: null, signal: null });
            return result;
        },
        gemini: async () => {
            if (!process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY_2) throw new Error("No GEMINI_API_KEY");
            console.log("🚀 personaChat: Intentando con Gemini...");
            const messages = [{ role: "user", parts: [{ text: finalPrompt }] }];
            const url = `${GEMINI_BASE_URL}/${GEMINI_MODEL}:generateContent`;
            const response = await geminiFetchWithKeys(url, { contents: messages, systemInstruction: { parts: [{ text: sysPrompt }] } });
            const data = await response.json();
            const texto = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
            return { text: texto, info: GEMINI_MODEL };
        },
        openrouter: async () => {
            if (!process.env.OPENROUTER_API_KEY) throw new Error("No OPENROUTER_API_KEY");
            console.log("🚀 personaChat: Intentando con OpenRouter...");
            const result = await callOpenRouterAPI({ intent: 'persona_chat', prompt: finalPrompt, history });
            return result;
        },
        mistral: async () => {
            for (const key of MISTRAL_KEYS) {
                try {
                    console.log("🚀 personaChat: Intentando con Mistral...", { keyIndex: MISTRAL_KEYS.indexOf(key) + 1 });
                    const messages = [
                        { role: "system", content: sysPrompt },
                        ...historyParts,
                        { role: "user", content: finalPrompt }
                    ];
                    const response = await fetchWithBackoff(`${MISTRAL_BASE_URL}/chat/completions`, {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ model: MISTRAL_MODEL, messages, temperature: 0.85, max_tokens: 2048 })
                    });
                    if (!response.ok) {
                        const err = await response.json().catch(() => ({}));
                        throw new Error(`Mistral Error ${response.status}: ${err.error?.message || response.statusText}`);
                    }
                    const data = await response.json();
                    const texto = data.choices?.[0]?.message?.content || '';
                    return { text: texto, info: MISTRAL_MODEL };
                } catch (e) {
                    errors.push(`Mistral: ${e.message}`);
                }
            }
            throw new Error("Todas las keys Mistral fallaron");
        }
    };

    for (const provider of providerOrder) {
        try {
            const result = await tryProviders[provider]();
            return result;
        } catch (e) {
            console.warn(`⚠️ personaChat ${provider} falló:`, e.message);
            errors.push(`${provider}: ${e.message}`);
        }
    }

    throw new Error(`Todos los modelos fallaron: ${errors.join(" | ")}`);
}

/**
 * Actualiza el contenido de un mensaje de la tabla teacher (edición de correcciones IA).
 */
async function updateTeacherMessage(req, res, user) {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { userId, messageId, content } = req.body || {};

    if (!userId || !messageId) return res.status(400).json({ error: "Se requiere userId y messageId" });
    if (typeof content !== 'string') return res.status(400).json({ error: "Se requiere content" });
    if (!canAccessUser(user, userId)) return res.status(403).json({ error: "Sin acceso a este alumno" });

    try {
        const { data, error } = await supabase
            .from('teacher')
            .update({ content })
            .eq('id', messageId)
            .eq('user_id', userId)
            .select('id')
            .maybeSingle();

        if (error) throw error;
        if (!data) return res.status(404).json({ error: "Mensaje no encontrado o sin permisos" });

        return res.status(200).json({ success: true, id: data.id });
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
}

async function updateMensaje(req, res, user) {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { messageId, content, reaction } = req.body || {};

    if (!messageId) return res.status(400).json({ error: "Se requiere messageId" });

    // Patch atómico: acepta content (edición de texto desde historial),
    // reaction (👍/👎 del chat) o ambos a la vez.
    const patch = {};
    if (content !== undefined) {
        if (typeof content !== 'string') return res.status(400).json({ error: "Se requiere content" });
        patch.texto = content;
    }
    if (reaction !== undefined) {
        if (reaction !== 'like' && reaction !== 'dislike' && reaction !== null) {
            return res.status(400).json({ error: "reaction debe ser 'like', 'dislike' o null" });
        }
        patch.reaction = reaction;
    }
    if (Object.keys(patch).length === 0) return res.status(400).json({ error: "Se requiere content o reaction" });

    try {
        // Comprobar que el mensaje pertenece al usuario (o que es mentor)
        const { data: actual, error: actualError } = await supabase
            .from('mensajes')
            .select('alumno')
            .eq('id', messageId)
            .maybeSingle();
        if (actualError) throw actualError;
        if (!actual) return res.status(404).json({ error: "Mensaje no encontrado" });
        if (!isMentor(user) && String(actual.alumno) !== String(user.id)) {
            return res.status(403).json({ error: "Sin acceso a este mensaje" });
        }

        const { data, error } = await supabase
            .from('mensajes')
            .update(patch)
            .eq('id', messageId)
            .select('id')
            .maybeSingle();

        if (error) throw error;
        if (!data) return res.status(404).json({ error: "Mensaje no encontrado" });

        return res.status(200).json({ success: true, id: data.id });
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
}
