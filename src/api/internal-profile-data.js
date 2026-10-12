const express = require('express');
const { getDatabase } = require('../db');
const { createProfileDataQueries, createProfileQueries } = require('../db/queries');
const { ApiError, badRequest, notFound } = require('./errors');
const { profileDataPutSchema, PROFILE_DATA_MAX_BYTES } = require('./validate');
const { logger } = require('../logger');

// Размер сериализованного value в байтах UTF-8. Несериализуемое значение
// (undefined, функция, символ) даёт 0 — такой случай отсекает zod-схема.
function valueByteSize(value) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? 0 : Buffer.byteLength(serialized, 'utf8');
  } catch (_e) {
    return 0;
  }
}

function createInternalProfileDataRouter(opts = {}) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (opts.skipLocalhostCheck) return next();
    const remote = req.ip || req.connection?.remoteAddress || '';
    const isLocalhost = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1' || remote === 'localhost';
    if (!isLocalhost) {
      return res.status(403).json({ error: 'Only localhost allowed' });
    }
    next();
  });

  function getProfileData() {
    return opts.profileDataQueries || createProfileDataQueries(getDatabase());
  }

  function getProfiles() {
    return opts.profileQueries || createProfileQueries(getDatabase());
  }

  router.get('/:profileId', (req, res) => {
    const profile = getProfiles().getById(req.params.profileId);
    if (!profile) throw notFound('Профиль');

    const row = getProfileData().get(req.params.profileId);
    if (!row) throw new ApiError(404, 'NO_DATA', 'Данные профиля не найдены');

    res.json(row);
  });

  router.put('/:profileId', (req, res) => {
    const profile = getProfiles().getById(req.params.profileId);
    if (!profile) throw notFound('Профиль');

    const size = valueByteSize(req.body && req.body.value);
    if (size > PROFILE_DATA_MAX_BYTES) {
      throw new ApiError(
        400,
        'VALUE_TOO_LARGE',
        `Размер value (${size} байт) превышает лимит ${PROFILE_DATA_MAX_BYTES} байт`,
        { size, limit: PROFILE_DATA_MAX_BYTES }
      );
    }

    const parsed = profileDataPutSchema.safeParse(req.body);
    if (!parsed.success) {
      throw badRequest(
        'Ошибка валидации тела',
        parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
      );
    }

    const row = getProfileData().put(req.params.profileId, req.body.value);
    // В лог — только profileId и размер, содержимое value не пишем
    logger.info({ profileId: req.params.profileId, size }, 'profile-data: запись сохранена');
    res.json({ profile_id: row.profile_id, updated_at: row.updated_at });
  });

  router.delete('/:profileId', (req, res) => {
    const profile = getProfiles().getById(req.params.profileId);
    if (!profile) throw notFound('Профиль');

    const removed = getProfileData().remove(req.params.profileId);
    if (removed === 0) throw new ApiError(404, 'NO_DATA', 'Данные профиля не найдены');

    res.status(204).end();
  });

  return router;
}

module.exports = { createInternalProfileDataRouter };
