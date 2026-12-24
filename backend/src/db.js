const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Pool, types } = require('pg');

// Mantener DATE (OID 1082) como string exacto 'YYYY-MM-DD' sin desfase de zona horaria
types.setTypeParser(1082, (val) => val);

const connectionString = process.env.DATABASE_URL || '';
const isLocalDb =
  connectionString.includes('localhost') ||
  connectionString.includes('127.0.0.1');

const pool = new Pool({
  connectionString,
  ssl: connectionString && !isLocalDb ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30000,
});

async function query(text, params) {
  return pool.query(text, params);
}

async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

const DEFAULT_SPECIALTIES = [
  {
    id: 'sp1',
    icon: 'hoja',
    tag: 'Equilibrio Metabólico',
    title: 'Síndrome de Ovario Poliquístico (SOP)',
    desc: 'Estrategia nutricional para mejorar la sensibilidad a la insulina, reducir inflamación crónica, acné hormonal y regular la ovulación.',
    priceText: 'Desde $650 MXN',
    type: 'primera',
    visible: true,
    orden: 1,
  },
  {
    id: 'sp2',
    icon: 'destello',
    tag: 'Vitalidad y Tiroides',
    title: 'Salud Tiroidea y Energía',
    desc: 'Abordaje nutricional con micronutrientes clave para hipotiroidismo, tiroiditis de Hashimoto, fatiga persistente y control de peso saludable.',
    priceText: 'Desde $650 MXN',
    type: 'primera',
    visible: true,
    orden: 2,
  },
  {
    id: 'sp3',
    icon: 'ciclo',
    tag: 'Salud Cíclica',
    title: 'Ciclo Menstrual y Endometriosis',
    desc: 'Acompañamiento nutricional personalizado para favorecer el bienestar durante las distintas fases del ciclo menstrual y contribuir al manejo de los síntomas asociados al síndrome premenstrual y la endometriosis.',
    priceText: 'Desde $650 MXN',
    type: 'primera',
    visible: true,
    orden: 3,
  },
  {
    id: 'sp5',
    icon: 'corazon',
    tag: 'Transición Hormonal',
    title: 'Perimenopausia y Menopausia',
    desc: 'Acompañamiento nutricional personalizado para transitar esta etapa con mayor energía, bienestar metabólico, cuidado óseo y manejo de síntomas hormonales.',
    priceText: 'Desde $650 MXN',
    type: 'primera',
    visible: true,
    orden: 4,
  },
  {
    id: 'sp4',
    icon: 'seguimiento',
    tag: 'Seguimiento',
    title: 'Consulta Subsecuente de Control',
    desc: 'Evaluación de avances, ajuste de plan de alimentación y actualización de objetivos (60 min). Se agenda desde Mi Portal una vez finalizada tu consulta previa.',
    priceText: 'Desde $400 MXN',
    type: 'seguimiento',
    visible: true,
    orden: 5,
  },
];

async function initDb() {
  if (!connectionString) {
    throw new Error('DATABASE_URL no está configurada.');
  }

  const schemaPath = path.join(__dirname, '..', 'sql', 'schema.pg.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  await pool.query(schemaSql);

  // Migración idempotente para bases existentes
  await pool.query(
    "ALTER TABLE reservas ADD COLUMN IF NOT EXISTS paciente_genero TEXT NOT NULL DEFAULT 'femenino'"
  );

  // Sembrar horario semanal base (0=Dom..6=Sáb; activos: Martes 2, Jueves 4, Viernes 5)
  const weeklyRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM horario_semanal_base');
  if (weeklyRes.rows[0].cnt === 0) {
    for (let dow = 0; dow <= 6; dow += 1) {
      const active = [2, 4, 5].includes(dow);
      await pool.query(
        'INSERT INTO horario_semanal_base (dia_semana, activo) VALUES ($1, $2) ON CONFLICT (dia_semana) DO NOTHING',
        [dow, active]
      );
    }
  }

  // Sembrar especialidades iniciales (sin referencias a fertilidad ni embarazo)
  const specRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM especialidades');
  if (specRes.rows[0].cnt === 0) {
    for (const sp of DEFAULT_SPECIALTIES) {
      await pool.query(
        `INSERT INTO especialidades (id, etiqueta, titulo, descripcion, precio_texto, tipo_preseleccion, orden, activa)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING`,
        [sp.id, `${sp.icon}|${sp.tag}`, sp.title, sp.desc, sp.priceText, sp.type, sp.orden, sp.visible]
      );
    }
  }

  // Sembrar o migrar cuenta administrativa inicial
  const LEGACY_ADMIN_EMAIL = 'valeria.delatorre.nutricion@gmail.com';
  const adminEmail = (
    process.env.ADMIN_EMAIL ||
    process.env.NUTRIOLOGA_EMAIL ||
    'vidanutricionval@gmail.com'
  )
    .trim()
    .toLowerCase();

  if (adminEmail !== LEGACY_ADMIN_EMAIL) {
    const hasConfigured = await pool.query(
      'SELECT id FROM admin_usuarios WHERE LOWER(email) = $1 LIMIT 1',
      [adminEmail]
    );
    const hasLegacy = await pool.query(
      'SELECT id FROM admin_usuarios WHERE LOWER(email) = $1 LIMIT 1',
      [LEGACY_ADMIN_EMAIL]
    );
    if (hasLegacy.rows.length > 0) {
      if (hasConfigured.rows.length > 0) {
        await pool.query('DELETE FROM admin_usuarios WHERE LOWER(email) = $1', [LEGACY_ADMIN_EMAIL]);
      } else {
        const totalRes = await pool.query('SELECT COUNT(*)::int AS total FROM admin_usuarios');
        if (totalRes.rows[0].total === 1) {
          await pool.query(
            'UPDATE admin_usuarios SET email = $1, actualizado_en = NOW() WHERE LOWER(email) = $2',
            [adminEmail, LEGACY_ADMIN_EMAIL]
          );
        }
      }
    }
  }

  const totalAdmins = await pool.query('SELECT COUNT(*)::int AS total FROM admin_usuarios');
  if (totalAdmins.rows[0].total === 0) {
    const hash =
      process.env.ADMIN_PASSWORD_HASH && process.env.ADMIN_PASSWORD_HASH.trim() !== ''
        ? process.env.ADMIN_PASSWORD_HASH.trim()
        : await bcrypt.hash(process.env.ADMIN_INITIAL_PASSWORD || 'Valeria2026!', 10);

    await pool.query(
      'INSERT INTO admin_usuarios (email, password_hash, nombre) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING',
      [adminEmail, hash, 'Lic. Valeria de la Torre']
    );
  }
}

module.exports = {
  pool,
  query,
  withTransaction,
  initDb,
  DEFAULT_SPECIALTIES,
};
