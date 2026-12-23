# Прогресс

**Следующий шаг:** принять fix/p2-editor-2, fix/p6-web, fix/p3a-engine, fix/p3a-design и круг 3 печати; затем заморозка интерфейса, снимки лендинга, e2e, замеры на свободной машине, QA-REPORT.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя, P3b рассылка | принят (проверка, круг 3: PASS) | feat/initial-build | живые обновления, языки, счётчики проверены |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | qa, круг 3 | feat/initial-build | unit 919, api 485, e2e 6 из 6; скорость перемерить |
| P3a шаблоны, редактор сайта, ИИ | qa, круг 3 | feat/initial-build | unit 922, api 487, e2e 6 из 6; новая миграция focal point |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P4 сервер студий | merged | feat/initial-build | review: 14 исправлены |
| P4 интерфейс | qa, круг 3 (вместе с редактором) | feat/initial-build | D, I исправлены |
| P5 сервер печати, бюджета, таймлайна | merged | feat/initial-build | review: 10 исправлены и перепроверены |
| P5 интерфейс | fix 3 (последний круг), ждёт свободного места | fix/p5-web-3 | N1–N8 закрыты, 3 средних и 3 мелких новых (P5-qa3.md) |
| P6 сервер биллинга, приватности, эксплуатации | принят (ревью, круг 3: PASS) | feat/initial-build | unit 646, api 483 |
| P6 интерфейс оплаты и приватности, лендинг | qa, круг 3 | feat/initial-build | unit 924, api 488; снимки лендинга в конце |
| Сквозные сценарии (WebKit iPhone, Chromium) | merged | feat/initial-build | 6 из 6 |
| Финал: e2e, замеры, отчёт | e2e пишутся | feat/e2e | |

## Открытые вопросы
- Нет удалённого репозитория: пуш и PR заблокированы (OWNER-QUEUE, п. 0).

