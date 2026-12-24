import { notification } from 'ant-design-vue';
import i18next from '../i18n/index.js';

/**
 * Показывает всплывающее окно с причиной ошибки сохранения профиля.
 *
 * - Дубль email (code EMAIL_ALREADY_ASSIGNED) — с именем аккаунта-владельца
 *   из details.owner.name (бэкенд отдаёт его в create/update/assign-email).
 * - Остальные ошибки (400 с details[], 409, сетевые) — текстом сервера
 *   (err.message) плюс все детали полей при 400. Технические code/status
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
  // Баг 1 (1.13.1): показываем ВСЕ детали полей, а не только первую.
  // Названия полей опускаются, если уже есть в тексте сервера (backend
  // собирает их в error), чтобы не дублировать.
  const base = parts[0];
  const detailLines = Array.isArray(details)
    ? details.filter(d => d?.message).map(d => (d.field && !base.includes(d.field) ? `${d.field}: ${d.message}` : d.message))
    : [];
  if (detailLines.length > 0) parts.push(detailLines.join('; '));
  notification.error({
    message: t('profiles.modal.saveErrorTitle'),
    description: parts.join(': '),
  });
}
