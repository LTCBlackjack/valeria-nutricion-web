/* ============================================================================
 * CONFIGURACIÓN DE CONEXIÓN AL BACKEND (RENDER · NODE.JS + POSTGRESQL)
 * Proyecto: Lic. Valeria de la Torre — Nutrición Hormonal Femenina
 * ============================================================================
 * Deja vacío ('') para vista previa estática en GitHub Pages (localStorage).
 * Al desplegar en Render, coloca aquí la URL pública de tu Web Service, ej.:
 *   window.VDT_API_BASE = window.VDT_API_BASE || 'https://valeria-nutricion-api.onrender.com';
 */

window.VDT_API_BASE = window.VDT_API_BASE || 'https://valeria-nutricion-api.onrender.com';

window.VDT_API = {
  getBaseUrl() {
    try {
      const qs = new URLSearchParams(location.search).get('api');
      if (qs && /^https?:\/\//i.test(qs)) {
        const clean = qs.replace(/\/+$/, '');
        localStorage.setItem('vdt_api_base', clean);
        return clean;
      }
      const saved = localStorage.getItem('vdt_api_base');
      if (saved && /^https?:\/\//i.test(saved)) {
        return saved.replace(/\/+$/, '');
      }
    } catch (_) {}
    const configured = String(window.VDT_API_BASE || '').trim().replace(/\/+$/, '');
    if (configured) return configured;
    // En entorno local seguro (localhost / 127.0.0.1), usar automáticamente el servidor local
    try {
      if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
        return location.origin.replace(/\/+$/, '');
      }
    } catch (_) {}
    return '';
  },

  isEnabled() {
    return this.getBaseUrl().length > 0;
  },

  async request(path, { method = 'GET', body = null, token = '', keepalive = false } = {}) {
    const base = this.getBaseUrl();
    if (!base) {
      throw new Error('API_DISABLED');
    }
    const headers = {};
    if (body !== null && body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const resp = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
      keepalive,
    });
    const ct = resp.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await resp.json().catch(() => ({})) : {};
    if (!resp.ok) {
      const err = new Error(data.error || `Error HTTP ${resp.status}`);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  },

  applyScheduleToStore(schedule) {
    if (!schedule || typeof VDT === 'undefined') return;
    if (Array.isArray(schedule.weeklyDays)) {
      VDT.write(VDT.KEYS.weeklyDays, schedule.weeklyDays);
    }
    if (schedule.dayOverrides && typeof schedule.dayOverrides === 'object') {
      VDT.write(VDT.KEYS.dayOverrides, schedule.dayOverrides);
    }
    if (schedule.blockedSlots && typeof schedule.blockedSlots === 'object') {
      VDT.write(VDT.KEYS.blocked, schedule.blockedSlots);
    }
    if (schedule.holds && Array.isArray(schedule.holds)) {
      VDT.write(VDT.KEYS.holds, schedule.holds);
    } else if (schedule.holds && typeof schedule.holds === 'object') {
      const flatHolds = [];
      Object.entries(schedule.holds).forEach(([dateKey, items]) => {
        if (!Array.isArray(items)) return;
        items.forEach((h) => {
          if (h && h.time && h.expiresAt) {
            flatHolds.push({
              dateKey,
              time: h.time,
              token: h.token || '',
              expiresAt: Number(h.expiresAt),
            });
          }
        });
      });
      VDT.write(VDT.KEYS.holds, flatHolds);
    }
  },

  async hydratePublicState() {
    if (!this.isEnabled() || typeof VDT === 'undefined') return null;
    try {
      const data = await this.request('/api/public/bootstrap');
      if (!data || !data.ok) return null;
      this.applyScheduleToStore(data.schedule);
      if (Array.isArray(data.specialties) && data.specialties.length > 0) {
        VDT.write(VDT.KEYS.specialties, data.specialties);
        VDT.write(VDT.KEYS.specialtiesVersion, 2);
      }
      if (Array.isArray(data.customQuestionnaire) && data.customQuestionnaire.length > 0) {
        const curQ = VDT.getQuestionnaire();
        curQ.questions = data.customQuestionnaire;
        VDT.write(VDT.KEYS.questionnaire, curQ);
      }
      return data;
    } catch (err) {
      console.warn('[VDT_API] No se pudo hidratar estado público:', err.message);
      return null;
    }
  },
};
