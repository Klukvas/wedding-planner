# Прогресс

**Следующий шаг:** принять P4 web, P3b web (с исправлениями P1), P5 API, P6 API; круги исправлений P2 и P3a по итогам проверок; затем P5 web, P6 web и лендинг, финальная проверка.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя | qa, круг 2 | feat/initial-build | 12 исправлений внесены, unit 508 |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | fix 1 | fix/p2-editor | live QA: FAIL (docs/plan/evidence/P2-qa.md) |
| P3a шаблоны, сайт, ИИ | fix 1 (ждёт свободного разработчика) | fix/p3a-site | проверка: FAIL (docs/plan/evidence/P3a-qa.md) |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P3b интерфейс | qa | feat/initial-build | lint, typecheck, unit 508 |
| P4 сервер студий | merged | feat/initial-build | review: 14 исправлены |
| P4 интерфейс | fix 1 (ждёт свободного разработчика) | fix/p4-web | live QA: FAIL (P4-qa.md), 2 критических |
| P5 сервер печати, бюджета, таймлайна | review: FAIL → fix 1 (ждёт свободного разработчика) | fix/p5-api | 10 замечаний, 1 критическое (P5-api-review.md); п. 3 и 4 у P5 web |
| P5 интерфейс | dev | feat/p5-web | |
| P6 сервер биллинга, приватности, эксплуатации | dev | feat/p6-api | |
| P6 лендинг и аккаунт | dev | feat/p6-landing | |
| P6 интерфейс оплаты и приватности | planned (после P6 сервера) | | |
| Финал: e2e, замеры, отчёт | planned | | |

## Открытые вопросы
- Нет удалённого репозитория: пуш и PR заблокированы (OWNER-QUEUE, п. 0).
- BullMQ хранит тексты ошибок задач в Redis 3 дня: очистить от личных данных (P6).
