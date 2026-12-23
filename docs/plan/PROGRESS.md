# Прогресс

**Следующий шаг:** принять P4 web, P3b web (с исправлениями P1), P5 API, P6 API; круги исправлений P2 и P3a по итогам проверок; затем P5 web, P6 web и лендинг, финальная проверка.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя, P3b рассылка | fix 2 (в очереди) | fix/couple-2 | критических нет, 9 замечаний (P1-P3b-qa2.md) |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | fix 1 | fix/p2-editor | live QA: FAIL (docs/plan/evidence/P2-qa.md) |
| P3a шаблоны, сайт, ИИ | fix 1 (ждёт свободного разработчика) | fix/p3a-site | проверка: FAIL (docs/plan/evidence/P3a-qa.md) |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P4 сервер студий | merged | feat/initial-build | review: 14 исправлены |
| P4 интерфейс | fix 1 | fix/p4-web | live QA: FAIL (P4-qa.md) |
| P5 сервер печати, бюджета, таймлайна | исправления влиты, повторная проверка вместе с интерфейсом | feat/initial-build | unit 540, api 404 |
| P5 интерфейс | fix 1 (в очереди) | fix/p5-web | live QA: FAIL (P5-qa.md), 3 высоких |
| P6 сервер биллинга, приватности, эксплуатации | fix 1 | fix/p6-api | 3 высоких, 7 средних (P6-api-review.md) |
| P6 лендинг | fix 1 (вместе с экранами оплаты; снимки переснять в конце) | feat/p6-web | qa: FAIL (P6-landing-qa.md) |
| P6 интерфейс оплаты и приватности | planned (после P6 сервера) | | |
| Финал: e2e, замеры, отчёт | planned | | |

## Открытые вопросы
- Нет удалённого репозитория: пуш и PR заблокированы (OWNER-QUEUE, п. 0).

