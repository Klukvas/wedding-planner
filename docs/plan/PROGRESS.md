# Прогресс

**Следующий шаг:** принять P4 web, P3b web (с исправлениями P1), P5 API, P6 API; круги исправлений P2 и P3a по итогам проверок; затем P5 web, P6 web и лендинг, финальная проверка.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя | qa → fix 1 | feat/p3b-web | live QA: FAIL, 12 замечаний (1 критическое) |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | qa | feat/initial-build | независимая проверка идёт; бюджет скорости при CPU ×4 не выдержан |
| P3a шаблоны, сайт, ИИ | review + qa | feat/initial-build | lint, typecheck, unit 436 |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P3b интерфейс | dev | feat/p3b-web | |
| P4 сервер студий | merged | feat/initial-build | review: 14 исправлены |
| P4 интерфейс | qa | feat/initial-build | lint, typecheck, unit 496 |
| P5 сервер печати, бюджета, таймлайна | review | feat/initial-build | unit 493, api 352 |
| P5 интерфейс | dev | feat/p5-web | |
| P6 сервер биллинга, приватности, эксплуатации | dev | feat/p6-api | |
| P6 лендинг и аккаунт | dev | feat/p6-landing | |
| P6 интерфейс оплаты и приватности | planned (после P6 сервера) | | |
| Финал: e2e, замеры, отчёт | planned | | |

## Открытые вопросы
- Нет удалённого репозитория: пуш и PR заблокированы (OWNER-QUEUE, п. 0).
- BullMQ хранит тексты ошибок задач в Redis 3 дня: очистить от личных данных (P6).
- Нет смены пароля в кабинете и списка сессий (сейчас сброс по письму): добавить в P6.
