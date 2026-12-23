# Прогресс

**Следующий шаг:** принять редактор зала (feat/p2-editor), P3a (feat/p3a-site), P4 web и исправления P4; затем P3b web вместе с исправлениями P1 (docs/plan/evidence/P1-qa.md) в feat/p3b-web.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя | qa → fix 1 | feat/p3b-web | live QA: FAIL, 12 замечаний (1 критическое) |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | dev | feat/p2-editor | |
| P3a шаблоны, сайт, ИИ | dev | feat/p3a-site | |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P3b интерфейс | planned | feat/p3b-web | |
| P4 сервер студий | review → fix 1 | fix/p4-api | 14 замечаний в работе |
| P4 интерфейс | dev | feat/p4-web | |
| P5 печать и день свадьбы | planned | feat/p5-api | |
| P6 биллинг, закон, лендинг | planned; черновики legal готовы | | |
| Финал: e2e, замеры, отчёт | planned | | |

## Открытые вопросы
- Нет удалённого репозитория: пуш и PR заблокированы (OWNER-QUEUE, п. 0).
- BullMQ хранит тексты ошибок задач в Redis 3 дня: очистить от личных данных (P6).
- Нет смены пароля в кабинете и списка сессий (сейчас сброс по письму): добавить в P6.
