const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const JWT_SECRET =
  process.env.JWT_SECRET ||
  crypto.randomBytes(32).toString('hex');

if (!process.env.JWT_SECRET) {
  console.warn('[AUTH] JWT_SECRET no definido; usando clave temporal en memoria (configúralo en Render).');
}

function signToken(payload, expiresIn = '30m') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

function extractBearer(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return '';
}

function requireAdmin(req, res, next) {
  try {
    const token = extractBearer(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'Sesión administrativa requerida.' });
    }
    const decoded = verifyToken(token);
    if (decoded.role !== 'admin') {
      return res.status(403).json({ ok: false, error: 'Permisos insuficientes.' });
    }
    req.admin = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ ok: false, error: 'Sesión expirada o inválida. Inicia sesión nuevamente.' });
  }
}

function requirePatient(req, res, next) {
  try {
    const token = extractBearer(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: 'Inicia sesión en Mi Portal para continuar.' });
    }
    const decoded = verifyToken(token);
    if (decoded.role !== 'patient') {
      return res.status(403).json({ ok: false, error: 'Token no válido para paciente.' });
    }
    req.patient = decoded;
    return next();
  } catch (err) {
    return res.status(401).json({ ok: false, error: 'Tu sesión expiró. Vuelve a ingresar con tu correo y folio.' });
  }
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'Demasiados intentos de inicio de sesión. Espera unos minutos.' },
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'Demasiadas solicitudes. Intenta nuevamente en unos segundos.' },
});

module.exports = {
  signToken,
  verifyToken,
  requireAdmin,
  requirePatient,
  loginLimiter,
  apiLimiter,
};
