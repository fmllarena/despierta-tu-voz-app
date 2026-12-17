const { createClient } = require('@supabase/supabase-js');
const { applyCors, handlePreflight } = require('./_lib/http');

async function handler(req, res) {
    applyCors(req, res);
    if (handlePreflight(req, res)) return;

    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(500).json({ error: 'Configuración de Supabase incompleta' });
    }

    try {
        const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

        const { data, error } = await supabase
            .from('user_profiles')
            .select('user_id, email, nombre')
            .not('email', 'ilike', '%@test.com%')
            .order('nombre', { ascending: true });

        if (error) throw error;

        return res.status(200).json({ ok: true, alumnos: data || [] });
    } catch (err) {
        console.error('Error en /api/alumnos:', err);
        return res.status(500).json({ error: 'Error del servidor', details: err.message });
    }
}

module.exports = { handler };
