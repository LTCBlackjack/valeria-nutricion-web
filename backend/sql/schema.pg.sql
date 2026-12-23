-- ============================================================================
-- ESQUEMA POSTGRESQL PARA RENDER
-- Proyecto: Lic. Valeria de la Torre — Nutrición Hormonal Femenina
-- Desarrollado por: LeonardLance
-- Horario oficial: 13:00 a 21:00 hrs (sesiones de 1 hora)
-- Tarifas: Virtual 1ª ($650), Virtual Seguimiento ($400), Presencial ($750)
-- ============================================================================

CREATE TABLE IF NOT EXISTS admin_usuarios (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  nombre TEXT NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reservas (
  id SERIAL PRIMARY KEY,
  folio TEXT UNIQUE NOT NULL,
  paciente_nombre TEXT NOT NULL,
  paciente_email TEXT NOT NULL,
  paciente_telefono TEXT NOT NULL,
  paciente_genero TEXT NOT NULL DEFAULT 'femenino',
  tipo_consulta TEXT NOT NULL DEFAULT 'primera',
  modalidad TEXT NOT NULL DEFAULT 'virtual',
  enfoque_clinico TEXT,
  servicio TEXT NOT NULL,
  fecha_cita DATE NOT NULL,
  hora_cita TEXT NOT NULL,
  monto_mxn NUMERIC(10, 2) NOT NULL DEFAULT 650.00,
  notas TEXT,
  estado_pago TEXT NOT NULL DEFAULT 'pendiente',
  cuestionario_completado BOOLEAN NOT NULL DEFAULT FALSE,
  mp_preference_id TEXT,
  mp_payment_id TEXT,
  calendario_sincronizado BOOLEAN NOT NULL DEFAULT FALSE,
  correos_enviados BOOLEAN NOT NULL DEFAULT FALSE,
  reprogramacion_estado TEXT NOT NULL DEFAULT 'ninguna',
  fecha_propuesta DATE,
  hora_propuesta TEXT,
  motivo_reprogramacion TEXT,
  fecha_anterior TEXT,
  consulta_terminada BOOLEAN NOT NULL DEFAULT FALSE,
  indicaciones_clinicas TEXT,
  terminada_en TIMESTAMPTZ,
  consentimiento_privacidad_en TIMESTAMPTZ,
  consentimiento_politicas_en TIMESTAMPTZ,
  recordatorio_24h_enviado BOOLEAN NOT NULL DEFAULT FALSE,
  recordatorio_2h_enviado BOOLEAN NOT NULL DEFAULT FALSE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reservas_fecha_hora ON reservas (fecha_cita, hora_cita);
CREATE INDEX IF NOT EXISTS idx_reservas_paciente_email ON reservas (LOWER(paciente_email));
CREATE INDEX IF NOT EXISTS idx_reservas_estado_pago ON reservas (estado_pago);

CREATE TABLE IF NOT EXISTS horarios_bloqueados (
  id SERIAL PRIMARY KEY,
  fecha DATE NOT NULL,
  hora TEXT NOT NULL,
  motivo TEXT NOT NULL DEFAULT 'Bloqueado por Nutrióloga',
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (fecha, hora)
);

CREATE TABLE IF NOT EXISTS horarios_bloqueo_temporal (
  id SERIAL PRIMARY KEY,
  fecha DATE NOT NULL,
  hora TEXT NOT NULL,
  hold_token TEXT NOT NULL,
  folio_pendiente TEXT,
  expira_en TIMESTAMPTZ NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (fecha, hora)
);

CREATE INDEX IF NOT EXISTS idx_holds_expira_en ON horarios_bloqueo_temporal (expira_en);

CREATE TABLE IF NOT EXISTS horario_semanal_base (
  dia_semana SMALLINT PRIMARY KEY,
  activo BOOLEAN NOT NULL DEFAULT FALSE,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dias_excepcion (
  fecha DATE PRIMARY KEY,
  habilitado BOOLEAN NOT NULL DEFAULT TRUE,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS especialidades (
  id TEXT PRIMARY KEY,
  etiqueta TEXT NOT NULL,
  titulo TEXT NOT NULL,
  descripcion TEXT NOT NULL,
  precio_texto TEXT NOT NULL,
  tipo_preseleccion TEXT NOT NULL DEFAULT 'primera',
  orden INT NOT NULL DEFAULT 1,
  activa BOOLEAN NOT NULL DEFAULT TRUE,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cuestionario_preguntas (
  codigo TEXT PRIMARY KEY,
  etiqueta TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'text',
  opciones_json JSONB,
  meta_json JSONB,
  obligatoria BOOLEAN NOT NULL DEFAULT TRUE,
  orden INT NOT NULL DEFAULT 1,
  activa BOOLEAN NOT NULL DEFAULT TRUE,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cuestionario_respuestas (
  id SERIAL PRIMARY KEY,
  folio_reserva TEXT NOT NULL,
  paciente_email TEXT NOT NULL,
  paciente_nombre TEXT NOT NULL,
  respuestas_json JSONB NOT NULL,
  consentimiento_salud_en TIMESTAMPTZ,
  enviado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cuest_resp_folio ON cuestionario_respuestas (folio_reserva);
CREATE INDEX IF NOT EXISTS idx_cuest_resp_email ON cuestionario_respuestas (LOWER(paciente_email));

CREATE TABLE IF NOT EXISTS encuestas_satisfaccion (
  id SERIAL PRIMARY KEY,
  folio_reserva TEXT UNIQUE NOT NULL,
  paciente_nombre TEXT NOT NULL,
  paciente_email TEXT NOT NULL,
  calificacion_general SMALLINT NOT NULL,
  calificacion_claridad SMALLINT NOT NULL,
  nps SMALLINT NOT NULL,
  area_mejora TEXT,
  comentario_resena TEXT,
  autoriza_publicar BOOLEAN NOT NULL DEFAULT FALSE,
  enviado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS analitica_eventos (
  id BIGSERIAL PRIMARY KEY,
  tipo_evento TEXT NOT NULL,
  seccion TEXT NOT NULL,
  elemento TEXT,
  x_pct NUMERIC(6, 4),
  y_pct NUMERIC(6, 4),
  duracion_ms INT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_analitica_seccion ON analitica_eventos (seccion);
CREATE INDEX IF NOT EXISTS idx_analitica_tipo ON analitica_eventos (tipo_evento);
