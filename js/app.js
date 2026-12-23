/* ==========================================================================
   MOTOR DE RESERVAS, TARIFAS, CALENDARIO, ANIMACIONES Y ANALÍTICA
   Desarrollado por LeonardLance para Lic. Valeria de la Torre
   Requiere: js/store.js
   ========================================================================== */

const _initialSlot = VDT.getFirstBookableDate();
const bookingState = {
  type: 'primera',          // primera | seguimiento
  modality: 'virtual',      // virtual | presencial
  focus: 'Valoración General',
  price: VDT.getPrice('virtual', 'primera'),
  selectedYear: _initialSlot.year,
  selectedMonth: _initialSlot.month,
  selectedDay: _initialSlot.day,
  selectedDateLabel: VDT.formatFullDate(_initialSlot.year, _initialSlot.month, _initialSlot.day),
  selectedTime: _initialSlot.time,
  hasValidSlot: true,
  redirectingToPayment: false,
  holdToken: '',
  holdExpiresAt: 0,
  holdTimerInterval: null,
  folio: '',
  lastEmail: ''
};

window.openLegalModal = function(type) {
  const id = type === 'politicas' ? 'modal-politicas' : 'modal-privacidad';
  const el = document.getElementById(id);
  if (el) el.style.display = 'flex';
};

window.closeLegalModal = function(type) {
  const id = type === 'politicas' ? 'modal-politicas' : 'modal-privacidad';
  const el = document.getElementById(id);
  if (el) el.style.display = 'none';
};

function stopHoldCountdown() {
  if (bookingState.holdTimerInterval) {
    clearInterval(bookingState.holdTimerInterval);
    bookingState.holdTimerInterval = null;
  }
}

function startHoldCountdown(expiresAt) {
  stopHoldCountdown();
  bookingState.holdExpiresAt = expiresAt;
  const textEl = document.getElementById('hold-timer-text');
  const tick = () => {
    const remainingMs = expiresAt - Date.now();
    if (remainingMs <= 0) {
      stopHoldCountdown();
      VDT.releaseSlotHold(bookingState.holdToken);
      bookingState.holdExpiresAt = 0;
      alert('El tiempo de apartado temporal (15 min) expiró. Por favor selecciona nuevamente tu horario.');
      goToStep1();
      renderCalendarDays();
      renderTimeSlots();
      return;
    }
    const mins = Math.floor(remainingMs / 60000);
    const secs = Math.floor((remainingMs % 60000) / 1000);
    if (textEl) textEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };
  tick();
  bookingState.holdTimerInterval = setInterval(tick, 1000);
}

window.addEventListener('pagehide', () => {
  if (bookingState.redirectingToPayment) return;
  if (bookingState.holdToken) {
    VDT.releaseSlotHold(bookingState.holdToken);
    if (window.VDT_API && VDT_API.isEnabled()) {
      VDT_API.request(`/api/holds/${encodeURIComponent(bookingState.holdToken)}`, {
        method: 'DELETE',
        keepalive: true
      }).catch(() => {});
    }
  }
});

const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const IS_HEATMAP_PREVIEW = new URLSearchParams(location.search).get('heatmap') === '1';

function dayName(d, y = bookingState.selectedYear, m = bookingState.selectedMonth) {
  return DAY_NAMES[new Date(y, m, d).getDay()];
}

function getBlocked() {
  return VDT.read(VDT.KEYS.blocked, {});
}

/* --------------------------------------------------------------------------
   1. INICIALIZACIÓN
   -------------------------------------------------------------------------- */
let _lastPublicSyncTs = 0;

async function initApp() {
  renderServiceOptions();
  renderSpecialtiesSection();
  renderCalendarDays();
  renderTimeSlots();
  updateSummary();
  initScrollReveal();
  init3DTiltCards();
  initGoldDustCanvas();
  if (!IS_HEATMAP_PREVIEW) initAnalyticsTracking();

  // Si el backend está configurado, hidratar estado real desde la BD
  if (window.VDT_API && VDT_API.isEnabled()) {
    await VDT_API.hydratePublicState();
    _lastPublicSyncTs = Date.now();
    const curValid = bookingState.selectedDay !== null &&
      VDT.getBookableHoursForDate(bookingState.selectedYear, bookingState.selectedMonth, bookingState.selectedDay, bookingState.holdToken).length > 0;
    if (!curValid) {
      const nextSlot = VDT.getFirstBookableDate();
      bookingState.selectedYear = nextSlot.year;
      bookingState.selectedMonth = nextSlot.month;
      bookingState.selectedDay = nextSlot.day;
      bookingState.selectedTime = nextSlot.time;
      bookingState.selectedDateLabel = VDT.formatFullDate(nextSlot.year, nextSlot.month, nextSlot.day);
    }
    renderSpecialtiesSection();
    renderCalendarDays();
    renderTimeSlots();
    updateSummary();
    init3DTiltCards();
  }
  await checkMercadoPagoReturnUrl();

  // Sincronización en tiempo real al volver a la pestaña o cuando cambia localStorage en otra pestaña
  const syncLiveChanges = async () => {
    const now = Date.now();
    if (window.VDT_API && VDT_API.isEnabled() && (now - _lastPublicSyncTs) >= 2000) {
      _lastPublicSyncTs = now;
      await VDT_API.hydratePublicState();
    }
    renderSpecialtiesSection();
    renderCalendarDays();
    renderTimeSlots();
    updateSummary();
    init3DTiltCards();
  };
  window.addEventListener('storage', syncLiveChanges);
  window.addEventListener('pageshow', syncLiveChanges);
  window.addEventListener('focus', syncLiveChanges);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncLiveChanges();
  });
}

function renderSpecialtiesSection() {
  const all = VDT.getSpecialties();
  const list = (all || []).filter(sp => sp.visible !== false);
  const sec = document.getElementById('especialidades');
  const grid = document.getElementById('specialties-grid');
  const navItem = document.getElementById('nav-item-especialidades');
  const navItemMobile = document.getElementById('nav-item-especialidades-mobile');
  const heroBtn = document.getElementById('hero-btn-especialidades');
  const focusSel = document.getElementById('focus-select');

  // Si la nutrióloga no tiene especialidades visibles, se oculta toda la sección y sus enlaces
  if (!list || list.length === 0) {
    if (sec) sec.style.display = 'none';
    if (navItem) navItem.style.display = 'none';
    if (navItemMobile) navItemMobile.style.display = 'none';
    if (heroBtn) heroBtn.style.display = 'none';
    if (focusSel) {
      focusSel.innerHTML = `<option value="Valoración General">Valoración General</option>`;
      bookingState.focus = 'Valoración General';
    }
    return;
  }

  if (sec) sec.style.display = '';
  if (navItem) navItem.style.display = '';
  if (navItemMobile) navItemMobile.style.display = '';
  if (heroBtn) heroBtn.style.display = '';

  if (grid) {
    grid.innerHTML = list.map((sp, idx) => {
      const delayClass = idx % 4 === 1 ? 'delay-1' : idx % 4 === 2 ? 'delay-2' : idx % 4 === 3 ? 'delay-3' : '';
      const safeTitle = (sp.title || '').replace(/'/g, "\\'");
      const spType = sp.type === 'seguimiento' ? 'seguimiento' : 'primera';
      const iconSvg = VDT.getIconSVG(sp.icon || 'loto');
      const cleanTag = (sp.tag || 'Especialidad').replace(/^[^\wÁÉÍÓÚáéíóúÑñ]+\s*/, '');
      return `
        <div class="spec-card tilt-card reveal-up is-visible ${delayClass}">
          <div>
            <span class="pill-tag" style="margin-bottom: 0.8rem; display:inline-flex; align-items:center; gap:0.4rem;">
              ${iconSvg}
              <span>${cleanTag}</span>
            </span>
            <h3 style="font-size: 1.55rem; margin: 0 0 0.5rem;">${sp.title}</h3>
            <p style="font-size: 0.88rem; color: var(--color-sage-dark); margin-bottom: 1.2rem;">
              ${sp.desc || ''}
            </p>
          </div>
          <div style="display: flex; align-items: center; justify-content: space-between; padding-top: 1rem; border-top: 1px solid rgba(167,114,55,0.18);">
            <span class="spec-price">${sp.priceText || 'Desde $650 MXN'}</span>
            ${spType === 'seguimiento'
              ? `<a href="paciente.html" class="btn-outline" style="padding: 0.5rem 1.1rem; font-size: 0.76rem; text-decoration: none;">Ir a Mi Portal →</a>`
              : `<button type="button" onclick="selectServiceAndScroll('${safeTitle}', 'primera')" class="btn-outline" style="padding: 0.5rem 1.1rem; font-size: 0.76rem;">Elegir y Agendar →</button>`}
          </div>
        </div>
      `;
    }).join('');
  }

  if (focusSel) {
    const prevFocus = bookingState.focus || focusSel.value || 'Valoración General';
    const opts = ['Valoración General', ...list.filter(sp => sp.type !== 'seguimiento').map(sp => sp.title)];
    focusSel.innerHTML = opts.map(o => `<option value="${o.replace(/"/g, '&quot;')}">${o}</option>`).join('');
    if (opts.includes(prevFocus)) {
      focusSel.value = prevFocus;
      bookingState.focus = prevFocus;
    } else {
      focusSel.value = opts[0];
      bookingState.focus = opts[0];
    }
  }
}

async function checkMercadoPagoReturnUrl() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('pago') === 'aprobado') {
    bookingState.folio = params.get('folio') || bookingState.folio;
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set('conf-folio', bookingState.folio);

    if (bookingState.folio && window.VDT_API && VDT_API.isEnabled()) {
      try {
        const payId = params.get('payment_id') || params.get('collection_id') || '';
        const statusQs = payId ? `?payment_id=${encodeURIComponent(payId)}` : '';
        const res = await VDT_API.request(`/api/checkout/status/${encodeURIComponent(bookingState.folio)}${statusQs}`);
        if (res && res.ok && res.booking) {
          const b = res.booking;
          bookingState.type = b.type;
          bookingState.modality = b.modality;
          bookingState.focus = b.focus;
          bookingState.selectedYear = b.year;
          bookingState.selectedMonth = b.month;
          bookingState.selectedDay = b.day;
          bookingState.selectedDateLabel = b.fullDateLabel || b.dateLabel;
          bookingState.selectedTime = b.time;
          bookingState.price = b.price;
          bookingState.lastEmail = b.patientEmail;
          const when = `${bookingState.selectedDateLabel} · ${VDT.slotLabel(b.time)} hrs`;
          set('mail-patient-to', b.patientEmail);
          set('mail-patient-name', b.patientName);
          set('mail-patient-service', `${b.typeLabel} (${b.focus})`);
          set('mail-patient-datetime', when);
          set('mail-patient-modality', b.modalityLabel);
          set('mail-nutri-patient', `${b.patientName} (${b.patientEmail})`);
          set('mail-nutri-phone', b.patientPhone);
          set('mail-nutri-amount', `$${Number(b.price).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN (${String(b.status || 'PAGADO').toUpperCase()} · ${b.folio})`);
          const gcalBtn = document.getElementById('gcal-link-btn');
          if (gcalBtn) gcalBtn.href = buildGoogleCalendarUrl(b.patientName);
          const qBox = document.getElementById('questionnaire-cta-box');
          const qLink = document.getElementById('questionnaire-cta-link');
          if (qBox && qLink) {
            qBox.style.display = (b.type === 'primera' || b.type === 'reset30') ? 'flex' : 'none';
            qLink.href = `paciente.html?email=${encodeURIComponent(b.patientEmail)}&folio=${encodeURIComponent(b.folio)}`;
          }
        }
      } catch (_) {}
    }

    showStep3();
    setTimeout(launchGoldenCelebration, 350);
  }
}

/* --------------------------------------------------------------------------
   2. ANALÍTICA DE INTERACCIÓN (MAPA DE CALOR + TIEMPO POR SECCIÓN)
   En producción se envía a /api/tracking.php; aquí se guarda en localStorage.
   -------------------------------------------------------------------------- */
function initAnalyticsTracking() {
  const data = VDT.read(VDT.KEYS.analytics, { sessions: 0, sections: {}, clicks: [], elements: {} });
  data.sessions = (data.sessions || 0) + 1;
  data.docHeight = document.documentElement.scrollHeight;
  VDT.write(VDT.KEYS.analytics, data);

  const save = (mutator) => {
    const d = VDT.read(VDT.KEYS.analytics, data);
    mutator(d);
    if (d.clicks.length > 3000) d.clicks = d.clicks.slice(-3000);
    VDT.write(VDT.KEYS.analytics, d);
  };

  // Clics con posición relativa a la página
  document.addEventListener('click', (e) => {
    const docW = document.documentElement.scrollWidth;
    const docH = document.documentElement.scrollHeight;
    const sectionEl = e.target.closest('section[id], nav');
    const actionable = e.target.closest('a, button, select, input, summary, .cal-day, .time-slot, .spec-card, .price-card');
    let label = actionable
      ? (actionable.getAttribute('data-track') || actionable.textContent || actionable.tagName).trim().replace(/\s+/g, ' ').slice(0, 42)
      : 'Área sin acción';
    if (actionable && actionable.classList.contains('cal-day')) label = 'Selección de día';
    if (actionable && actionable.classList.contains('time-slot')) label = 'Selección de horario';

    save(d => {
      d.docHeight = docH;
      d.clicks.push({
        xPct: +(e.pageX / docW).toFixed(4),
        yPct: +(e.pageY / docH).toFixed(4),
        section: sectionEl ? (sectionEl.id || 'menu') : 'otro',
        el: label,
        t: Date.now()
      });
      d.elements[label] = (d.elements[label] || 0) + 1;
    });
  }, { capture: true });

  // Tiempo de permanencia por sección
  const visibleSince = {};
  const flushSection = (id) => {
    if (!visibleSince[id]) return;
    const elapsed = Date.now() - visibleSince[id];
    delete visibleSince[id];
    if (elapsed < 400) return;
    save(d => {
      d.sections[id] = d.sections[id] || { views: 0, ms: 0 };
      d.sections[id].ms += elapsed;
    });
  };

  const obs = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      const id = entry.target.id;
      if (entry.isIntersecting) {
        visibleSince[id] = Date.now();
        save(d => {
          d.sections[id] = d.sections[id] || { views: 0, ms: 0 };
          d.sections[id].views += 1;
        });
      } else {
        flushSection(id);
      }
    });
  }, { threshold: 0.35 });

  document.querySelectorAll('section[id]').forEach(s => obs.observe(s));
  const flushAll = () => Object.keys(visibleSince).forEach(flushSection);
  window.addEventListener('pagehide', flushAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(); });
}

/* --------------------------------------------------------------------------
   3. POLVO DORADO EN EL HERO
   -------------------------------------------------------------------------- */
function initGoldDustCanvas() {
  const canvas = document.getElementById('gold-dust-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let width = 0, height = 0, mouseX = -1000, mouseY = -1000;

  function resize() {
    width = canvas.width = canvas.parentElement.offsetWidth;
    height = canvas.height = canvas.parentElement.offsetHeight;
  }
  resize();
  window.addEventListener('resize', resize);
  canvas.parentElement.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    mouseX = e.clientX - rect.left;
    mouseY = e.clientY - rect.top;
  });

  const palette = ['rgba(222,176,116,0.55)', 'rgba(167,114,55,0.45)', 'rgba(166,180,155,0.45)', 'rgba(235,190,124,0.65)'];
  const particles = Array.from({ length: 46 }, () => ({
    x: Math.random() * (width || 1200), y: Math.random() * (height || 650),
    r: 1.4 + Math.random() * 2.8, vx: (Math.random() - 0.5) * 0.35, vy: -0.2 - Math.random() * 0.4,
    phase: Math.random() * Math.PI * 2, color: palette[Math.floor(Math.random() * palette.length)]
  }));

  (function loop() {
    ctx.clearRect(0, 0, width, height);
    particles.forEach(p => {
      p.phase += 0.025; p.x += p.vx; p.y += p.vy;
      const dx = p.x - mouseX, dy = p.y - mouseY, dist = Math.hypot(dx, dy);
      if (dist < 110 && dist > 0) { p.x += (dx / dist) * 0.7; p.y += (dy / dist) * 0.7; }
      if (p.y < -10) p.y = height + 10;
      if (p.x < -10) p.x = width + 10;
      if (p.x > width + 10) p.x = -10;
      ctx.save();
      ctx.globalAlpha = 0.55 + 0.45 * Math.sin(p.phase);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.shadowColor = '#DEB074';
      ctx.shadowBlur = 8;
      ctx.fill();
      ctx.restore();
    });
    requestAnimationFrame(loop);
  })();
}

/* --------------------------------------------------------------------------
   4. TARJETAS 3D + SCROLL REVEAL
   -------------------------------------------------------------------------- */
function init3DTiltCards() {
  document.querySelectorAll('.tilt-card').forEach(card => {
    if (card.dataset.tiltBound === '1') return;
    card.dataset.tiltBound = '1';
    card.addEventListener('mousemove', (e) => {
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      card.style.setProperty('--mouse-x', `${x}px`);
      card.style.setProperty('--mouse-y', `${y}px`);
      const rx = ((y - rect.height / 2) / (rect.height / 2)) * -4.5;
      const ry = ((x - rect.width / 2) / (rect.width / 2)) * 4.5;
      card.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg) translateY(-5px)`;
    });
    card.addEventListener('mouseleave', () => {
      card.style.transform = 'perspective(900px) rotateX(0) rotateY(0) translateY(0)';
    });
  });
}

function initScrollReveal() {
  const navbar = document.getElementById('main-navbar');
  window.addEventListener('scroll', () => navbar && navbar.classList.toggle('scrolled', window.scrollY > 25));
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => entry.isIntersecting && entry.target.classList.add('is-visible'));
  }, { threshold: 0.14 });
  document.querySelectorAll('.reveal-up').forEach(el => observer.observe(el));
}

/* --------------------------------------------------------------------------
   5. CELEBRACIÓN DORADA AL CONFIRMAR PAGO
   -------------------------------------------------------------------------- */
function launchGoldenCelebration() {
  const canvas = document.getElementById('celebration-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width = canvas.parentElement.offsetWidth;
  const h = canvas.height = canvas.parentElement.offsetHeight;
  const colors = ['#A77237', '#DEB074', '#EBBE7C', '#3D5540', '#A6B49B', '#253B2E'];
  const sparks = Array.from({ length: 75 }, () => ({
    x: w / 2, y: h * 0.25, vx: (Math.random() - 0.5) * 12, vy: (Math.random() - 0.85) * 10,
    size: 4 + Math.random() * 5, color: colors[Math.floor(Math.random() * colors.length)], alpha: 1, rot: Math.random() * Math.PI
  }));
  let frame = 0;
  (function draw() {
    ctx.clearRect(0, 0, w, h);
    sparks.forEach(s => {
      s.x += s.vx; s.y += s.vy; s.vy += 0.22; s.alpha -= 0.014; s.rot += 0.08;
      if (s.alpha > 0) {
        ctx.save();
        ctx.globalAlpha = s.alpha;
        ctx.translate(s.x, s.y);
        ctx.rotate(s.rot);
        ctx.fillStyle = s.color;
        ctx.fillRect(-s.size / 2, -s.size / 2, s.size, s.size * 0.65);
        ctx.restore();
      }
    });
    if (++frame < 85) requestAnimationFrame(draw); else ctx.clearRect(0, 0, w, h);
  })();
}

/* --------------------------------------------------------------------------
   6. CALENDARIO Y HORARIOS (13:00 – 21:00, sesiones de 1 hora, Multi-Mes)
   -------------------------------------------------------------------------- */
function changePublicMonth(delta) {
  let y = bookingState.selectedYear;
  let m = bookingState.selectedMonth + delta;
  if (m > 11) { m = 0; y += 1; }
  if (m < 0)  { m = 11; y -= 1; }
  if (VDT.isPastMonth(y, m)) return;
  bookingState.selectedYear = y;
  bookingState.selectedMonth = m;
  const t = VDT.getTodayParts();
  const total = VDT.daysInMonth(y, m);
  const startDay = (y === t.year && m === t.month) ? t.day : 1;
  let found = false;
  for (let d = startDay; d <= total; d++) {
    const hrs = VDT.getBookableHoursForDate(y, m, d, bookingState.holdToken);
    if (hrs.length > 0) {
      bookingState.selectedDay = d;
      bookingState.selectedTime = hrs[0];
      bookingState.selectedDateLabel = VDT.formatFullDate(y, m, d);
      bookingState.hasValidSlot = true;
      found = true;
      break;
    }
  }
  if (!found) {
    bookingState.selectedDay = null;
    bookingState.selectedTime = '';
    bookingState.selectedDateLabel = 'Sin horarios disponibles en este mes';
    bookingState.hasValidSlot = false;
  }
  renderCalendarDays();
  renderTimeSlots();
  updateSummary();
}

function renderCalendarDays() {
  const grid = document.getElementById('calendar-days-grid');
  if (!grid) return;
  const t = VDT.getTodayParts();
  let y = bookingState.selectedYear;
  let m = bookingState.selectedMonth;
  if (VDT.isPastMonth(y, m)) {
    y = bookingState.selectedYear = t.year;
    m = bookingState.selectedMonth = t.month;
  }
  const totalDays = VDT.daysInMonth(y, m);
  const startDow = VDT.firstWeekday(y, m);

  const monthTitleEl = document.getElementById('public-cal-month-title');
  if (monthTitleEl) monthTitleEl.textContent = `${VDT.MONTH_NAMES[m]} ${y}`;

  const prevBtn = document.getElementById('public-cal-prev-btn');
  if (prevBtn) {
    let py = y, pm = m - 1;
    if (pm < 0) { pm = 11; py -= 1; }
    const disablePrev = VDT.isPastMonth(py, pm);
    prevBtn.disabled = disablePrev;
    prevBtn.style.opacity = disablePrev ? '0.4' : '1';
    prevBtn.style.cursor = disablePrev ? 'not-allowed' : 'pointer';
  }

  // Verificar si el día seleccionado sigue teniendo horas disponibles; si no, buscar otro en este mes
  const curBookable = bookingState.selectedDay !== null
    ? VDT.getBookableHoursForDate(y, m, bookingState.selectedDay, bookingState.holdToken)
    : [];
  if (curBookable.length === 0) {
    const startDay = (y === t.year && m === t.month) ? t.day : 1;
    let found = false;
    for (let d = startDay; d <= totalDays; d++) {
      const hrs = VDT.getBookableHoursForDate(y, m, d, bookingState.holdToken);
      if (hrs.length > 0) {
        bookingState.selectedDay = d;
        bookingState.selectedTime = hrs[0];
        bookingState.selectedDateLabel = VDT.formatFullDate(y, m, d);
        bookingState.hasValidSlot = true;
        found = true;
        break;
      }
    }
    if (!found) {
      bookingState.selectedDay = null;
      bookingState.selectedTime = '';
      bookingState.selectedDateLabel = 'Sin horarios disponibles en este mes';
      bookingState.hasValidSlot = false;
    }
  } else {
    bookingState.selectedDateLabel = VDT.formatFullDate(y, m, bookingState.selectedDay);
    bookingState.hasValidSlot = true;
  }

  grid.innerHTML = '';
  ['DOM', 'LUN', 'MAR', 'MIÉ', 'JUE', 'VIE', 'SÁB'].forEach(h => {
    const div = document.createElement('div');
    div.className = 'cal-day-hdr';
    div.textContent = h;
    grid.appendChild(div);
  });

  // Celdas vacías para alinear el día 1 con su día de la semana real
  for (let e = 0; e < startDow; e++) {
    const empty = document.createElement('div');
    grid.appendChild(empty);
  }

  for (let d = 1; d <= totalDays; d++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isToday = (y === t.year && m === t.month && d === t.day);
    const bookableHours = VDT.getBookableHoursForDate(y, m, d, bookingState.holdToken);
    const isAvail = bookableHours.length > 0;
    const isSel = bookingState.selectedDay === d && isAvail;
    btn.className = 'cal-day' + (!isAvail ? ' disabled' : '') + (isSel ? ' selected' : '');
    btn.textContent = d;
    if (isToday) {
      btn.title = isAvail ? 'Hoy (mín. 2 horas de anticipación)' : 'Hoy (sin horarios disponibles)';
      btn.style.boxShadow = 'inset 0 0 0 1.5px #A77237';
    }
    if (isAvail) {
      btn.onclick = () => {
        bookingState.selectedDay = d;
        bookingState.selectedDateLabel = VDT.formatFullDate(y, m, d);
        bookingState.hasValidSlot = true;
        renderCalendarDays();
        renderTimeSlots();
        updateSummary();
      };
    }
    grid.appendChild(btn);
  }
}

function renderTimeSlots() {
  const container = document.getElementById('time-slots-container');
  const labelEl = document.getElementById('selected-date-label');
  const nextBtn = document.getElementById('btn-go-step-2');
  if (!container) return;
  const y = bookingState.selectedYear;
  const m = bookingState.selectedMonth;
  const d = bookingState.selectedDay;

  if (d === null) {
    bookingState.hasValidSlot = false;
    bookingState.selectedTime = '';
    if (labelEl) labelEl.textContent = 'sin fechas disponibles en este mes';
    if (nextBtn) nextBtn.disabled = true;
    container.innerHTML = `
      <div style="grid-column: 1 / -1; background: #FFF8EB; border: 1px solid #DEB074; color: #8C5820; border-radius: 12px; padding: 0.95rem 1.1rem; font-size: 0.84rem; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.65rem;">
        <span>No hay horarios disponibles en <strong>${VDT.MONTH_NAMES[m]} ${y}</strong>.</span>
        <button type="button" class="btn-outline" style="padding: 0.45rem 0.9rem; font-size: 0.78rem;" onclick="changePublicMonth(1)">Ver siguiente mes →</button>
      </div>
    `;
    return;
  }

  if (labelEl) labelEl.textContent = bookingState.selectedDateLabel.replace(`, ${y}`, '');

  const availDays = VDT.getAvailableDaysForMonth(y, m);
  const dayEnabled = availDays.includes(d) && !VDT.isPastDate(y, m, d);
  const taken = VDT.getBlockedForDate(y, m, d);
  const heldByOthers = VDT.getActiveHoldsForDate ? VDT.getActiveHoldsForDate(y, m, d, bookingState.holdToken) : [];
  const bookable = VDT.getBookableHoursForDate(y, m, d, bookingState.holdToken);

  if (bookable.length === 0) {
    bookingState.hasValidSlot = false;
    bookingState.selectedTime = '';
    if (nextBtn) nextBtn.disabled = true;
  } else {
    if (!bookable.includes(bookingState.selectedTime)) {
      bookingState.selectedTime = bookable[0];
    }
    bookingState.hasValidSlot = true;
    if (nextBtn) nextBtn.disabled = false;
  }

  container.innerHTML = '';
  VDT.HOURS.forEach(hr => {
    const isTaken = taken.includes(hr);
    const isHeld = !isTaken && heldByOthers.includes(hr);
    const isTooSoon = !isTaken && !isHeld && VDT.isSlotTooSoon(y, m, d, hr);
    const isDisabled = !dayEnabled || isTaken || isHeld || isTooSoon;
    const isSelected = bookingState.selectedTime === hr && !isDisabled;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'time-slot' + (isDisabled ? ' taken' : '') + (isSelected ? ' selected' : '');
    if (isTaken) btn.textContent = `${hr} (Ocupado)`;
    else if (isHeld) btn.textContent = `${hr} (En proceso)`;
    else if (isTooSoon || !dayEnabled) btn.textContent = `${hr} (No disp.)`;
    else btn.textContent = `${VDT.slotLabel(hr)}${isSelected ? ' ✓' : ''}`;
    if (!isDisabled) {
      btn.onclick = () => {
        bookingState.selectedTime = hr;
        bookingState.hasValidSlot = true;
        renderTimeSlots();
        updateSummary();
      };
    }
    container.appendChild(btn);
  });
}

/* --------------------------------------------------------------------------
   7. TIPO DE CONSULTA, MODALIDAD Y TARIFAS
   -------------------------------------------------------------------------- */
const SERVICE_CATALOG = [
  { type: 'primera', label: 'Primera Consulta' },
  { type: 'reset30', label: 'RESET 30 (Programa Principal)' },
  { type: 'paquete3', label: 'Paquete 3 Seguimientos' },
  { type: 'paquete5', label: 'Paquete 5 Seguimientos' }
];

function renderServiceOptions() {
  const mod = bookingState.modality === 'presencial' ? 'presencial' : 'virtual';
  const modInput = document.getElementById('modality-select');
  if (modInput) modInput.value = mod;
  const vBtn = document.getElementById('modality-btn-virtual');
  const pBtn = document.getElementById('modality-btn-presencial');
  if (vBtn) vBtn.classList.toggle('active', mod === 'virtual');
  if (pBtn) pBtn.classList.toggle('active', mod === 'presencial');

  const serviceSel = document.getElementById('service-select');
  if (serviceSel) {
    const validType = SERVICE_CATALOG.some(s => s.type === bookingState.type) ? bookingState.type : 'primera';
    bookingState.type = validType;
    serviceSel.innerHTML = SERVICE_CATALOG.map(item => {
      const price = VDT.getPrice(mod, item.type);
      const val = `${mod}:${item.type}`;
      return `<option value="${val}">${item.label} — $${Number(price).toLocaleString('es-MX')} MXN</option>`;
    }).join('');
    serviceSel.value = `${mod}:${validType}`;
  }
}

function setBookingModality(mod) {
  bookingState.modality = mod === 'presencial' ? 'presencial' : 'virtual';
  renderServiceOptions();
  updateSummary();
}

function updateServiceSelection(source = 'service') {
  const serviceSel = document.getElementById('service-select');
  const modalitySel = document.getElementById('modality-select');
  if (source === 'service' && serviceSel && serviceSel.value.includes(':')) {
    const [mod, typ] = serviceSel.value.split(':');
    bookingState.modality = mod === 'presencial' ? 'presencial' : 'virtual';
    bookingState.type = typ || 'primera';
    if (modalitySel) modalitySel.value = bookingState.modality;
  } else if (source === 'modality' && modalitySel) {
    bookingState.modality = modalitySel.value === 'presencial' ? 'presencial' : 'virtual';
    renderServiceOptions();
  }
  const focusSel = document.getElementById('focus-select');
  if (focusSel) bookingState.focus = focusSel.value;
  updateSummary();
}

function selectServiceAndScroll(focus, type = 'primera') {
  if (type === 'seguimiento') {
    location.href = 'paciente.html';
    return;
  }
  bookingState.focus = focus;
  bookingState.type = type || 'primera';
  const focusSel = document.getElementById('focus-select');
  if (focusSel) focusSel.value = focus;
  renderServiceOptions();
  updateSummary();
  document.getElementById('reservar').scrollIntoView({ behavior: 'smooth' });
}

function selectPlanAndScroll(modality, type = 'primera') {
  if (type === 'seguimiento') {
    location.href = 'paciente.html';
    return;
  }
  bookingState.modality = modality === 'presencial' ? 'presencial' : 'virtual';
  bookingState.type = type || 'primera';
  renderServiceOptions();
  updateSummary();
  document.getElementById('reservar').scrollIntoView({ behavior: 'smooth' });
}

function updateSummary() {
  bookingState.price = VDT.getPrice(bookingState.modality, bookingState.type);

  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set('sum-service', `${VDT.TYPES[bookingState.type] || bookingState.type} · ${bookingState.focus}`);
  set('sum-modality', VDT.MODALITIES[bookingState.modality]);
  set(
    'sum-datetime',
    bookingState.hasValidSlot && bookingState.selectedDay !== null && bookingState.selectedTime
      ? `${bookingState.selectedDateLabel} · ${VDT.slotLabel(bookingState.selectedTime)} hrs`
      : 'Sin horario disponible en este mes'
  );
  set('sum-price', `$${Number(bookingState.price).toLocaleString('es-MX')} MXN`);

  const qNote = document.getElementById('sum-questionnaire-note');
  if (qNote) {
    if (bookingState.type === 'reset30') {
      qNote.style.display = 'block';
      qNote.textContent = 'Incluye primera consulta, dos seguimientos, revisión de laboratorios, menú personalizado, recetario y ajustes durante los 30 días + acceso a tu portal.';
    } else if (bookingState.type === 'paquete3') {
      qNote.style.display = 'block';
      qNote.textContent = 'Estás agendando la primera sesión de tu Paquete de 3 Seguimientos. Las siguientes 2 sesiones se coordinan desde Mi Portal.';
    } else if (bookingState.type === 'paquete5') {
      qNote.style.display = 'block';
      qNote.textContent = 'Estás agendando la primera sesión de tu Paquete de 5 Seguimientos. Las siguientes 4 sesiones se coordinan desde Mi Portal.';
    } else if (bookingState.type === 'primera') {
      qNote.style.display = 'block';
      qNote.textContent = 'Incluye acceso a tu portal y cuestionario previo para preparar tu valoración.';
    } else {
      qNote.style.display = 'none';
    }
  }

  const sumCard = document.getElementById('summary-card-box');
  if (sumCard) {
    sumCard.style.transform = 'scale(1.015)';
    setTimeout(() => { sumCard.style.transform = 'scale(1)'; }, 180);
  }
}

/* --------------------------------------------------------------------------
   8. NAVEGACIÓN ENTRE PASOS
   -------------------------------------------------------------------------- */
function setActivePill(n) {
  [1, 2, 3].forEach(i => {
    const el = document.getElementById(`pill-step-${i}`);
    if (el) el.classList.toggle('active', i === n);
  });
}

function goToStep1() {
  bookingState.redirectingToPayment = false;
  stopHoldCountdown();
  if (bookingState.holdToken) {
    VDT.releaseSlotHold(bookingState.holdToken);
    if (window.VDT_API && VDT_API.isEnabled()) {
      VDT_API.request(`/api/holds/${encodeURIComponent(bookingState.holdToken)}`, {
        method: 'DELETE',
        keepalive: true
      }).catch(() => {});
    }
  }
  document.getElementById('booking-main-view').style.display = 'grid';
  document.getElementById('step-1-panel').style.display = 'block';
  document.getElementById('step-2-panel').style.display = 'none';
  document.getElementById('step-3-panel').style.display = 'none';
  setActivePill(1);
}

async function goToStep2() {
  if (!bookingState.hasValidSlot || bookingState.selectedDay === null || !bookingState.selectedTime) {
    return;
  }
  const y = bookingState.selectedYear;
  const m = bookingState.selectedMonth;
  const d = bookingState.selectedDay;
  bookingState.holdToken = bookingState.holdToken || VDT.newId('hold');

  let expiresAt = Date.now() + 15 * 60000;
  if (window.VDT_API && VDT_API.isEnabled()) {
    try {
      const apiHold = await VDT_API.request('/api/holds', {
        method: 'POST',
        body: {
          dateISO: VDT.dateKey(y, m, d),
          timeSlot: bookingState.selectedTime,
          holdToken: bookingState.holdToken
        }
      });
      expiresAt = apiHold.expiresAt || expiresAt;
      if (VDT.holdSlotForDate) {
        VDT.holdSlotForDate(y, m, d, bookingState.selectedTime, bookingState.holdToken);
      }
    } catch (err) {
      alert(err.message || 'Este horario ya no está disponible. Por favor elige otro.');
      await VDT_API.hydratePublicState();
      renderCalendarDays();
      renderTimeSlots();
      return;
    }
  } else {
    const holdRes = VDT.holdSlotForDate
      ? VDT.holdSlotForDate(y, m, d, bookingState.selectedTime, bookingState.holdToken)
      : { ok: true, expiresAt };
    if (!holdRes.ok) {
      alert(holdRes.error || 'Por favor selecciona un día y horario disponible (con al menos 2 horas de anticipación si es para hoy).');
      renderCalendarDays();
      renderTimeSlots();
      return;
    }
    expiresAt = holdRes.expiresAt;
  }

  startHoldCountdown(expiresAt);
  document.getElementById('booking-main-view').style.display = 'grid';
  document.getElementById('step-1-panel').style.display = 'none';
  document.getElementById('step-2-panel').style.display = 'block';
  document.getElementById('step-3-panel').style.display = 'none';
  setActivePill(2);
}

function showStep3() {
  document.getElementById('booking-main-view').style.display = 'none';
  document.getElementById('step-3-panel').style.display = 'block';
  setActivePill(3);
  document.getElementById('reservar').scrollIntoView({ behavior: 'smooth' });
}

/* --------------------------------------------------------------------------
   9. PAGO VÍA MERCADO PAGO CHECKOUT PRO + BLOQUEO TEMPORAL (15 MIN)
   En producción (Hostinger): api/crear-preferencia-mp.php + webhook-mercadopago.php
   -------------------------------------------------------------------------- */
async function processPaymentAndBook(event) {
  event.preventDefault();
  const privacyOk = Boolean((document.getElementById('consent-privacy') || {}).checked);
  const policiesOk = Boolean((document.getElementById('consent-policies') || {}).checked);
  if (!privacyOk || !policiesOk) {
    alert('Debes aceptar el Aviso de Privacidad (datos de salud) y las Políticas de Cancelación y Reprogramación para continuar.');
    return;
  }

  const submitBtn = document.getElementById('pay-submit-btn');
  const origBtnHtml = submitBtn.innerHTML;
  submitBtn.disabled = true;
  submitBtn.textContent = 'Conectando con Mercado Pago Checkout Pro...';

  const patientName = document.getElementById('patient-name').value.trim();
  const patientEmail = document.getElementById('patient-email').value.trim().toLowerCase();
  const patientPhone = document.getElementById('patient-phone').value.trim();
  const patientGender = ((document.getElementById('patient-gender') || {}).value || '').trim().toLowerCase();
  const patientNotes = (document.getElementById('patient-notes') || {}).value?.trim() || '';
  const consentIso = new Date().toISOString();

  if (patientGender !== 'femenino' && patientGender !== 'masculino') {
    alert('Por favor selecciona tu género (Femenino o Masculino) para adaptar correctamente tu cuestionario clínico.');
    submitBtn.disabled = false;
    submitBtn.innerHTML = origBtnHtml;
    return;
  }

  const y = bookingState.selectedYear;
  const m = bookingState.selectedMonth;
  const d = bookingState.selectedDay;

  // Revalidar disponibilidad excluyendo el propio hold temporal
  const bookable = VDT.getBookableHoursForDate(y, m, d, bookingState.holdToken);
  if (!bookable.includes(bookingState.selectedTime)) {
    alert('Este horario ya no está disponible. Por favor elige otro.');
    submitBtn.disabled = false;
    submitBtn.innerHTML = origBtnHtml;
    goToStep1();
    renderCalendarDays();
    renderTimeSlots();
    return;
  }

  // Backend Node.js + PostgreSQL en Render (prioridad cuando VDT_API_BASE está configurado)
  if (window.VDT_API && VDT_API.isEnabled()) {
    try {
      const data = await VDT_API.request('/api/checkout/preferencia', {
        method: 'POST',
        body: {
          patientName,
          patientEmail,
          patientPhone,
          patientGender,
          type: bookingState.type,
          modality: bookingState.modality,
          focus: bookingState.focus,
          dateISO: VDT.dateKey(y, m, d),
          timeSlot: bookingState.selectedTime,
          notes: patientNotes,
          holdToken: bookingState.holdToken,
          consentPrivacyAcceptedAt: consentIso,
          consentPoliciesAcceptedAt: consentIso
        }
      });
      if (data && data.ok && data.init_point) {
        bookingState.redirectingToPayment = true;
        stopHoldCountdown();
        window.location.href = data.init_point;
        return;
      }
      if (data && data.ok && data.booking) {
        // Entorno Render aún sin MP_ACCESS_TOKEN real: reserva ya guardada en PostgreSQL
        stopHoldCountdown();
        bookingState.folio = data.booking.folio;
        bookingState.lastEmail = patientEmail;
        const when = `${bookingState.selectedDateLabel} · ${VDT.slotLabel(bookingState.selectedTime)} hrs`;
        const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
        set('conf-folio', bookingState.folio);
        set('mail-patient-to', patientEmail);
        set('mail-patient-name', patientName);
        set('mail-patient-service', `${VDT.TYPES[bookingState.type]} (${bookingState.focus})`);
        set('mail-patient-datetime', when);
        set('mail-patient-modality', VDT.MODALITIES[bookingState.modality]);
        set('mail-nutri-patient', `${patientName} (${patientEmail})`);
        set('mail-nutri-phone', patientPhone);
        set('mail-nutri-amount', `$${Number(bookingState.price).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN (PAGADO · ${bookingState.folio})`);
        document.getElementById('gcal-link-btn').href = buildGoogleCalendarUrl(patientName);
        const qBox = document.getElementById('questionnaire-cta-box');
        const qLink = document.getElementById('questionnaire-cta-link');
        if (qBox && qLink) {
          qBox.style.display = (bookingState.type === 'primera' || bookingState.type === 'reset30') ? 'flex' : 'none';
          qLink.href = `paciente.html?email=${encodeURIComponent(patientEmail)}&folio=${encodeURIComponent(bookingState.folio)}`;
        }
        await VDT_API.hydratePublicState();
        showStep3();
        launchGoldenCelebration();
        submitBtn.disabled = false;
        submitBtn.innerHTML = origBtnHtml;
        return;
      }
    } catch (err) {
      alert(err.message || 'No se pudo procesar tu reserva. Intenta nuevamente.');
      submitBtn.disabled = false;
      submitBtn.innerHTML = origBtnHtml;
      if (err.status === 409) {
        await VDT_API.hydratePublicState();
        goToStep1();
        renderCalendarDays();
        renderTimeSlots();
      }
      return;
    }
  }

  // En servidor con PHP + MySQL (Hostinger), genera preferencia oficial de Checkout Pro y redirige
  if (location.hostname !== '' && !location.hostname.endsWith('github.io')) {
    try {
      const resp = await fetch('api/crear-preferencia-mp.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patientName,
          patientEmail,
          patientPhone,
          patientGender,
          type: bookingState.type,
          modality: bookingState.modality,
          focus: bookingState.focus,
          dateISO: VDT.dateKey(y, m, d),
          timeSlot: bookingState.selectedTime,
          notes: patientNotes,
          holdToken: bookingState.holdToken,
          consentPrivacyAcceptedAt: consentIso,
          consentPoliciesAcceptedAt: consentIso
        })
      });
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = await resp.json();
        if (resp.ok && data && data.ok && data.init_point) {
          bookingState.redirectingToPayment = true;
          stopHoldCountdown();
          window.location.href = data.init_point;
          return;
        }
        if (resp.status === 409) {
          alert(data.error || 'Este horario acaba de ser apartado por otra paciente.');
          submitBtn.disabled = false;
          submitBtn.innerHTML = origBtnHtml;
          goToStep1();
          renderCalendarDays();
          renderTimeSlots();
          return;
        }
      }
    } catch (_) {
      // Sin backend PHP en entorno estático; continúa con flujo local
    }
  }

  // Flujo estático de respaldo (GitHub Pages sin PHP/MySQL activo)
  setTimeout(() => {
    bookingState.folio = 'VT-' + Math.floor(1000 + Math.random() * 9000);
    bookingState.lastEmail = patientEmail;

    stopHoldCountdown();
    if (bookingState.holdToken) VDT.releaseSlotHold(bookingState.holdToken);
    VDT.toggleBlockedSlotForDate(y, m, d, bookingState.selectedTime);

    const bookings = VDT.read(VDT.KEYS.bookings, []);
    bookings.push({
      folio: bookingState.folio,
      patientName, patientEmail, patientPhone,
      patientGender,
      type: bookingState.type, typeLabel: VDT.TYPES[bookingState.type],
      modality: bookingState.modality, modalityLabel: VDT.MODALITIES[bookingState.modality],
      focus: bookingState.focus,
      year: y,
      month: m,
      day: d,
      dateLabel: VDT.formatShortDate(y, m, d),
      time: bookingState.selectedTime,
      price: bookingState.price,
      notes: patientNotes,
      status: 'pagado',
      completed: false,
      clinicalNotes: '',
      consentPrivacyAcceptedAt: consentIso,
      consentPoliciesAcceptedAt: consentIso,
      createdAt: consentIso
    });
    VDT.write(VDT.KEYS.bookings, bookings);

    const when = `${bookingState.selectedDateLabel} · ${VDT.slotLabel(bookingState.selectedTime)} hrs`;
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set('conf-folio', bookingState.folio);
    set('mail-patient-to', patientEmail);
    set('mail-patient-name', patientName);
    set('mail-patient-service', `${VDT.TYPES[bookingState.type]} (${bookingState.focus})`);
    set('mail-patient-datetime', when);
    set('mail-patient-modality', VDT.MODALITIES[bookingState.modality]);
    set('mail-nutri-patient', `${patientName} (${patientEmail})`);
    set('mail-nutri-phone', patientPhone);
    set('mail-nutri-amount', `$${Number(bookingState.price).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN (PAGADO · ${bookingState.folio})`);

    document.getElementById('gcal-link-btn').href = buildGoogleCalendarUrl(patientName);

    // Acceso al portal + cuestionario (primera consulta o RESET 30)
    const qBox = document.getElementById('questionnaire-cta-box');
    const qLink = document.getElementById('questionnaire-cta-link');
    if (qBox && qLink) {
      qBox.style.display = (bookingState.type === 'primera' || bookingState.type === 'reset30') ? 'flex' : 'none';
      qLink.href = `paciente.html?email=${encodeURIComponent(patientEmail)}&folio=${encodeURIComponent(bookingState.folio)}`;
    }

    showStep3();
    launchGoldenCelebration();
    submitBtn.disabled = false;
    submitBtn.innerHTML = origBtnHtml;
  }, 600);
}

function calendarDates() {
  const [hh] = bookingState.selectedTime.split(':').map(Number);
  const yy = String(bookingState.selectedYear);
  const mm = String(bookingState.selectedMonth + 1).padStart(2, '0');
  const dd = String(bookingState.selectedDay).padStart(2, '0');
  return {
    start: `${yy}${mm}${dd}T${String(hh).padStart(2, '0')}0000`,
    end: `${yy}${mm}${dd}T${String(hh + 1).padStart(2, '0')}0000`
  };
}

function buildGoogleCalendarUrl(patientName) {
  const { start, end } = calendarDates();
  const title = encodeURIComponent(`${VDT.TYPES[bookingState.type]} - Lic. Valeria de la Torre`);
  const details = encodeURIComponent(
    `Reserva Confirmada y Pagada (${bookingState.folio})\nPaciente: ${patientName}\nEnfoque: ${bookingState.focus}\nModalidad: ${VDT.MODALITIES[bookingState.modality]}`
  );
  const location = encodeURIComponent(VDT.MODALITIES[bookingState.modality]);
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${start}/${end}&ctz=America/Mexico_City&details=${details}&location=${location}`;
}

function downloadICSFile() {
  const patientName = document.getElementById('patient-name').value.trim() || 'Paciente';
  const { start, end } = calendarDates();
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Valeria de la Torre//Nutricion Hormonal Femenina//ES',
    'BEGIN:VEVENT',
    `UID:${bookingState.folio}@valeriadelatorre.com`,
    `DTSTAMP:${start}`,
    `DTSTART;TZID=America/Mexico_City:${start}`,
    `DTEND;TZID=America/Mexico_City:${end}`,
    `SUMMARY:${VDT.TYPES[bookingState.type]} - Lic. Valeria de la Torre`,
    `DESCRIPTION:Reserva Pagada (${bookingState.folio}). Paciente: ${patientName}. Modalidad: ${VDT.MODALITIES[bookingState.modality]}`,
    `LOCATION:${VDT.MODALITIES[bookingState.modality]}`,
    'STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n');
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Reserva-${bookingState.folio}-Valeria-Nutricion.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function resetBookingFlow() {
  renderTimeSlots();
  goToStep1();
}

document.addEventListener('DOMContentLoaded', initApp);
