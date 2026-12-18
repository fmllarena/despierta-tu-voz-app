import { ELEMENTS } from './elements.js';
import { userProfile, chatHistory } from './config.js';
import { state } from './state.js';
import { alertCustom } from './utils.js';
import { MENSAJES_GUARDADOS } from './saved-messages.js?v=1.1';
import { CHAT_BACKGROUND } from './chat-background.js?v=1.1';

function aplicarModoOscuro(activo) {
    if (activo) {
        document.documentElement.setAttribute('data-theme', 'dark');
    } else {
        document.documentElement.removeAttribute('data-theme');
    }
    localStorage.setItem('dtv_dark_mode', activo ? 'true' : 'false');
    const logo = document.querySelector('.app-logo');
    if (logo) {
        logo.src = activo ? 'web-app-manifest-512x512_invert.png' : 'logo-appDTV2.png';
    }
}
window.aplicarModoOscuro = aplicarModoOscuro;

export const AJUSTES = window.AJUSTES = {
    abrirModal() {
        // Usar siempre window.userProfile — actualizado por main.js tras el login
        const profile = window.userProfile;

        if (!profile) {
            alert("Debes iniciar sesión para ver los ajustes.");
            return;
        }

        const TIER_NAMES = { 'free': 'Explora', 'pro': 'Profundiza', 'premium': 'Transforma' };
        const tier = profile.subscription_tier || 'free';

        ELEMENTS.settingsUserName.innerText = profile.nombre || "Usuario";
        ELEMENTS.settingsUserTier.innerText = `PLAN ${TIER_NAMES[tier] || tier.toUpperCase()}`;
        ELEMENTS.focusSlider.value = profile.mentor_focus ?? 5;
        ELEMENTS.personalitySlider.value = profile.mentor_personality ?? 5;
        ELEMENTS.lengthSlider.value = profile.mentor_length ?? 5;
        ELEMENTS.languageSelect.value = profile.mentor_language || 'es';
        ELEMENTS.tratoPreferidoInput.value = profile.mentor_trato_preferido || '';
        ELEMENTS.darkModeToggle.checked = localStorage.getItem('dtv_dark_mode') === 'true';
        ELEMENTS.iaModelToggle.checked = localStorage.getItem('dtv_ia_model') === 'abliteration';

        // Cargar foto de perfil desde Supabase
        this._actualizarPreviewFoto(profile.avatar_url || null);

        CHAT_BACKGROUND.refrescarControles(profile);

        if (ELEMENTS.upgradeSettingsBtn) {
            ELEMENTS.upgradeSettingsBtn.style.display = tier === 'premium' ? 'none' : 'block';
        }

        this.cargarMetricas();

        ELEMENTS.settingsModal.style.display = 'flex';
    },

    cerrarModal: () => {
        ELEMENTS.settingsModal.style.display = 'none';
    },

    guardarAjustes: async () => {
        const btn = ELEMENTS.saveSettingsBtn;
        const db = state.supabase;
        btn.disabled = true;
        btn.innerText = "Guardando...";

        try {
            const { data: { user } } = await db.auth.getUser();
            if (!user) throw new Error("Debes iniciar sesión.");

            const fondoTipo = ELEMENTS.fondoTipoSelect?.value || 'ninguno';
            const modeloIA = ELEMENTS.iaModelToggle.checked ? 'abliteration' : 'gemini';
            localStorage.setItem('dtv_ia_model', modeloIA);
            const updates = {
                mentor_focus: parseInt(ELEMENTS.focusSlider.value),
                mentor_personality: parseInt(ELEMENTS.personalitySlider.value),
                mentor_length: parseInt(ELEMENTS.lengthSlider.value),
                mentor_language: ELEMENTS.languageSelect.value,
                mentor_trato_preferido: ELEMENTS.tratoPreferidoInput.value.trim()
            };

            aplicarModoOscuro(ELEMENTS.darkModeToggle.checked);

            const { data: updatedProfile, error } = await db
                .from('user_profiles')
                .update(updates)
                .eq('user_id', user.id)
                .select()
                .single();

            if (error) throw error;

            if (updatedProfile) {
                window.userProfile = updatedProfile;
            }

            const fondoUpdates = {
                fondo_chat_tipo: fondoTipo,
                fondo_chat_color: fondoTipo === 'color' ? (ELEMENTS.fondoColorInput?.value || null) : null,
                fondo_chat_velo: parseInt(ELEMENTS.fondoVeloSlider?.value ?? '30', 10),
                fondo_globo_opacidad: parseInt(ELEMENTS.fondoGloboSlider?.value ?? '100', 10)
            };
            const { error: fondoError } = await db
                .from('user_profiles')
                .update(fondoUpdates)
                .eq('user_id', user.id);

            if (fondoError) {
                console.warn('No se pudo guardar el fondo del chat:', fondoError.message);
                alertCustom('Ajustes guardados, pero el fondo del chat no pudo guardarse. Revisa que la migración SQL esté aplicada.');
            } else {
                if (window.userProfile) Object.assign(window.userProfile, fondoUpdates);
                alertCustom("Ajustes guardados correctamente.");
            }

            CHAT_BACKGROUND.aplicarPerfil(window.userProfile);
            console.log("✅ Ajustes guardados:", { ...updates, ...fondoUpdates });
            AJUSTES.cerrarModal();
        } catch (e) {
            console.error("Error guardando ajustes:", e);
            alertCustom("Error al guardar: " + e.message);
        } finally {
            btn.disabled = false;
            btn.innerText = "Guardar Cambios";
        }
    },

    borrarHistorial: async () => {
        if (!confirm("¿Estás seguro de que quieres borrar todo el historial de chat? Esta acción no se puede deshacer.")) return;

        const btn = ELEMENTS.clearHistoryBtn;
        const db = state.supabase;
        const perfil = window.userProfile;
        btn.disabled = true;
        btn.innerText = "Borrando...";

        try {
            const { error } = await db
                .from('mensajes')
                .delete()
                .eq('alumno', perfil.user_id);

            if (error) throw error;

            if (window.chatHistory) window.chatHistory.length = 0;
            ELEMENTS.chatBox.innerHTML = "";

            if (window.saludarUsuario) {
                window.saludarUsuario({ id: perfil.user_id, email: perfil.email }, perfil);
            }

            alert("Historial borrado correctamente.");
        } catch (e) {
            console.error("Error borrando historial:", e);
            alert("Error: " + e.message);
        } finally {
            btn.disabled = false;
            btn.innerText = "Borrar Historial de Chat";
        }
    },

    cargarMetricas: async () => {
        const db = state.supabase;
        const perfil = window.userProfile;
        if (!db || !perfil) return;

        const userId = perfil.user_id;

        if (ELEMENTS.metricaEmail) ELEMENTS.metricaEmail.textContent = perfil.email || '—';
        if (ELEMENTS.metricaAlta && perfil.created_at) {
            ELEMENTS.metricaAlta.textContent = new Date(perfil.created_at).toLocaleDateString('es-ES');
        }
        if (ELEMENTS.metricaUltimaActividad && perfil.last_active_at) {
            ELEMENTS.metricaUltimaActividad.textContent = new Date(perfil.last_active_at).toLocaleDateString('es-ES');
        }

        try {
            const { count: totalMensajes } = await db
                .from('mensajes')
                .select('*', { count: 'exact', head: true })
                .eq('alumno', userId);
            if (ELEMENTS.metricaTotalMensajes) {
                ELEMENTS.metricaTotalMensajes.textContent = totalMensajes ?? 0;
            }

            const { data: primerMsg } = await db
                .from('mensajes')
                .select('created_at')
                .eq('alumno', userId)
                .order('created_at', { ascending: true })
                .limit(1);
            if (ELEMENTS.metricaPrimerMensaje && primerMsg?.[0]?.created_at) {
                ELEMENTS.metricaPrimerMensaje.textContent = new Date(primerMsg[0].created_at).toLocaleDateString('es-ES');
            }

            const { count: guardados } = await db
                .from('mensajes_guardados')
                .select('*', { count: 'exact', head: true })
                .eq('alumno_id', userId);
            if (ELEMENTS.metricaGuardados) {
                ELEMENTS.metricaGuardados.textContent = guardados ?? 0;
            }
        } catch (e) {
            console.warn('No se pudieron cargar las métricas del usuario:', e.message);
        }
    },

    setup() {
        // Event Listeners Ajustes
        ELEMENTS.ajustesBtn?.addEventListener('click', () => this.abrirModal());
        ELEMENTS.closeSettings?.addEventListener('click', () => this.cerrarModal());
        ELEMENTS.saveSettingsBtn?.addEventListener('click', () => this.guardarAjustes());
        ELEMENTS.clearHistoryBtn?.addEventListener('click', () => this.borrarHistorial());
        ELEMENTS.upgradeSettingsBtn?.addEventListener('click', () => {
            this.cerrarModal();
            ELEMENTS.upgradeModal.style.display = 'flex';
        });

        ELEMENTS.darkModeToggle?.addEventListener('change', (e) => {
            aplicarModoOscuro(e.target.checked);
            CHAT_BACKGROUND.previsualizar();
        });

        // Secciones colapsables del modal de Ajustes (patrón Música Ambiental)
        // Solo aplica a headers con data-section (excluye los fijos: Perfil, Foto, Apariencia)
        document.querySelectorAll('.settings-header[data-section]').forEach(header => {
            header.addEventListener('click', () => {
                const section = header.dataset.section;
                const content = document.getElementById(`content-${section}`);
                if (!content) return;
                const isHidden = content.style.display === 'none';
                // Ocultar solo las secciones colapsables (las que están dentro de un .settings-header[data-section])
                document.querySelectorAll('.settings-header[data-section]').forEach(h => {
                    const itemContent = h.parentElement.querySelector('.settings-content');
                    if (itemContent) itemContent.style.display = 'none';
                    h.classList.remove('open');
                });
                // Mostrar solo la seleccionada si estaba oculta
                content.style.display = isHidden ? 'block' : 'none';
                // Toggle clase open en el header para rotar el triángulo
                header.classList.toggle('open', isHidden);
            });
        });

        // Foto de perfil — Supabase Storage
        ELEMENTS.userPhotoInput?.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            if (file.size > 512 * 1024) {
                alertCustom('La imagen no puede superar 512 KB.');
                return;
            }

            try {
                const db = window.__supabase || state.supabase;
                const { data: { user } } = await db.auth.getUser();
                if (!user) return alertCustom('Debes iniciar sesión.');

                // Forzar nombre único para evitar cache
                const ext = file.name.split('.').pop().toLowerCase();
                const timestamp = Date.now();
                const path = `${user.id}/avatar_${timestamp}.${ext}`;

                // Preview inmediato con el archivo local (sin cache)
                const reader = new FileReader();
                reader.onload = () => this._actualizarPreviewFoto(reader.result);
                reader.readAsDataURL(file);

                // Subir a Storage
                console.log('📤 Subiendo avatar a storage...');
                const { data, error: uploadError } = await db.storage
                    .from('avatar')
                    .upload(path, file, { upsert: true });

                if (uploadError) {
                    console.error('Error subiendo avatar:', uploadError);
                    alertCustom('Error al subir: ' + uploadError.message);
                    return;
                }

                // Eliminar avatars anteriores del usuario
                const { data: oldFiles } = await db.storage.from('avatar').list(user.id);
                if (oldFiles?.length) {
                    const oldPaths = oldFiles
                        .filter(f => f.name !== `avatar_${timestamp}.${ext}`)
                        .map(f => `${user.id}/${f.name}`);
                    if (oldPaths.length) await db.storage.from('avatar').remove(oldPaths);
                }

                // Obtener URL pública con cache-buster
                const { data: urlData } = db.storage.from('avatar').getPublicUrl(path);
                const publicUrl = urlData.publicUrl + '?t=' + timestamp;

                // Guardar URL en user_profiles
                const { error: updateError } = await db
                    .from('user_profiles')
                    .update({ avatar_url: publicUrl })
                    .eq('user_id', user.id);

                if (updateError) {
                    console.error('Error guardando avatar_url:', updateError);
                    return;
                }

                window.userProfile.avatar_url = publicUrl;
                this._actualizarPreviewFoto(publicUrl);
                console.log('✅ Avatar actualizado:', publicUrl);
            } catch (err) {
                console.error('❌ Error avatar:', err);
                alertCustom('Error: ' + err.message);
            }
        });

        ELEMENTS.removePhotoBtn?.addEventListener('click', async () => {
            const db = state.supabase;
            const { data: { user } } = await db.auth.getUser();
            if (!user) return;

            // Eliminar de Storage
            const files = await db.storage.from('avatar').list(user.id);
            if (files.data?.length) {
                const paths = files.data.map(f => `${user.id}/${f.name}`);
                await db.storage.from('avatar').remove(paths);
            }

            // Limpiar URL en user_profiles
            await db.from('user_profiles').update({ avatar_url: null }).eq('user_id', user.id);
            window.userProfile.avatar_url = null;

            this._actualizarPreviewFoto(null);
            if (ELEMENTS.userPhotoInput) ELEMENTS.userPhotoInput.value = '';
        });
    },

    _actualizarPreviewFoto(dataUrl) {
        const preview = ELEMENTS.userPhotoPreview;
        const removeBtn = ELEMENTS.removePhotoBtn;
        if (!preview) return;
        if (dataUrl) {
            preview.innerHTML = `<img src="${dataUrl}" alt="Foto de perfil">`;
            if (removeBtn) removeBtn.style.display = 'inline-block';
        } else {
            preview.innerHTML = `<svg class="user-photo-placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>`;
            if (removeBtn) removeBtn.style.display = 'none';
        }
    }

};

export const PREFERENCIAS = window.PREFERENCIAS = {
    abrirModal: () => {
        const perfil = window.userProfile;
        if (!perfil) return alert("Inicia sesión para gestionar tus preferencias.");

        ELEMENTS.marketingToggle.checked = perfil.consent_marketing !== false;
        ELEMENTS.lifecycleToggle.checked = perfil.consent_lifecycle !== false;
        ELEMENTS.dailyChallengeToggle.checked = perfil.receive_daily_challenges !== false;
        ELEMENTS.prefStatusMessage.style.display = 'none';

        ELEMENTS.preferencesModal.style.display = 'flex';
    },

    cerrarModal: () => {
        ELEMENTS.preferencesModal.style.display = 'none';
    },

    guardar: async () => {
        const btn = ELEMENTS.savePreferencesBtn;
        btn.disabled = true;
        btn.innerText = "Guardando...";

        try {
            const updates = {
                consent_marketing: ELEMENTS.marketingToggle.checked,
                consent_lifecycle: ELEMENTS.lifecycleToggle.checked,
                receive_daily_challenges: ELEMENTS.dailyChallengeToggle.checked,
                last_active_at: new Date().toISOString()
            };

        const { error } = await state.supabase
                .from('user_profiles')
                .update(updates)
                .eq('user_id', userProfile.user_id);

            if (error) throw error;

            Object.assign(userProfile, updates);
            this.showStatus("Preferencias guardadas. ✨", "success");
            setTimeout(() => this.cerrarModal(), 1500);
        } catch (e) {
            console.error(e);
            this.showStatus("Error al guardar.", "error");
        } finally {
            btn.disabled = false;
            btn.innerText = "Guardar Preferencias";
        }
    },

    showStatus: (text, type) => {
        const msg = ELEMENTS.prefStatusMessage;
        msg.innerText = text;
        msg.className = type === 'success' ? 'status-success' : 'status-error';
        msg.style.display = 'block';
    },

    borrarCuenta: async () => {
        const confirmDelete = confirm("¿Estás COMPLETAMENTE seguro? Esta acción es IRREVERSIBLE, se borrarán todos tus datos y progreso para siempre. 🌿");
        if (!confirmDelete) return;

        ELEMENTS.deleteAccountBtn.disabled = true;
        this.showStatus("Procesando baja definitiva...", "success");

        try {
            const { data: { session } } = await state.supabase.auth.getSession();
            const { error } = await state.supabase.functions.invoke('delete-user-account', {
                headers: { Authorization: `Bearer ${session.access_token}` }
            });

            if (error) throw error;

            this.showStatus("Cuenta eliminada. Te deseamos lo mejor. ✨", "success");
            setTimeout(async () => {
                await state.supabase.auth.signOut();
                location.reload();
            }, 3000);
        } catch (e) {
            console.error(e);
            this.showStatus("Error en la eliminación. Contacta con soporte.", "error");
            ELEMENTS.deleteAccountBtn.disabled = false;
        }
    },

    setup() {
        // Event Listeners Preferencias
        ELEMENTS.openPreferencesBtn?.addEventListener('click', () => this.abrirModal());
        ELEMENTS.closePreferences?.addEventListener('click', () => this.cerrarModal());
        ELEMENTS.savePreferencesBtn?.addEventListener('click', () => this.guardar());
        ELEMENTS.deleteAccountBtn?.addEventListener('click', () => this.borrarCuenta());
    }
};

function initDarkMode() {
    const darkMode = localStorage.getItem('dtv_dark_mode') === 'true';
    aplicarModoOscuro(darkMode);
}

// Inicialización automática
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        initDarkMode();
        AJUSTES.setup();
        PREFERENCIAS.setup();
        MENSAJES_GUARDADOS.setup();
        CHAT_BACKGROUND.setup();
    });
} else {
    initDarkMode();
    AJUSTES.setup();
    PREFERENCIAS.setup();
    MENSAJES_GUARDADOS.setup();
    CHAT_BACKGROUND.setup();
}
