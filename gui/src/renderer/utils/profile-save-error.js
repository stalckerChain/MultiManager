import { notification } from 'ant-design-vue';
import i18next from '../i18n/index.js';

/**
 * Показывает всплывающее окно с причиной ошибки сохранения профиля.
 *
 * - Дубль email (code EMAIL_ALREADY_ASSIGNED) — с именем аккаунта-владельца
 *   из details.owner.name (бэкенд отдаёт его в create/update/assign-email).
 * - Остальные ошибки (400 с details[], 409, сетевые) — текстом сервера
 *   (err.message) плюс первая деталь поля при 400. Технические code/status
 *   пользователю не показываются.
 *
 * Вызывающий обработчик сам решает, закрывать ли модалку: при ошибке
 * модалка остаётся открытой (как в ProxyModal).
 */
export function showProfileSaveError(err) {
  const t = (key, opts) => i18next.t(key, opts);
  const details = err?.details;

  if (err?.code === 'EMAIL_ALREADY_ASSIGNED') {
    const description = details?.owner?.name
      ? t('profiles.modal.emailTaken', { email: details.email || '', owner: details.owner.name })
      : [t('profiles.modal.emailTakenNoOwner'), details?.email].filter(Boolean).join(' ');
    notification.error({
      message: t('profiles.modal.saveErrorTitle'),
      description,
    });
    return;
  }

  const parts = [err?.message || t('profiles.modal.saveErrorGeneric')];
  const firstField = Array.isArray(details) ? details.find(d => d?.message) : null;
  if (firstField) parts.push(firstField.message);
  notification.error({
    message: t('profiles.modal.saveErrorTitle'),
    description: parts.join(': '),
  });
}
