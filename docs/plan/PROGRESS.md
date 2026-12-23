# Прогресс

**Следующий шаг:** принять fix/p2-editor-2, fix/p6-web, fix/p3a-engine, fix/p3a-design и круг 3 печати; затем заморозка интерфейса, снимки лендинга, e2e, замеры на свободной машине, QA-REPORT.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя, P3b рассылка | принят; H1–H4 исправлены, проверить в общей приёмке | feat/initial-build | unit 965, e2e 6 из 6 |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | fix 3 (последний круг) | fix/p2-editor-3 | R1 высокий, 3 средних (P2-P4-qa3.md); скорость перемерить |
| P3a шаблоны, редактор сайта, ИИ | приёмка после круга 3 | feat/initial-build | unit 984, api 515, e2e 7 из 7 |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P4 сервер студий | merged | feat/initial-build | review: 14 исправлены |
| P4 интерфейс | принят (проверка, круг 3: PASS) | feat/initial-build | R4 шаблонов без связи чинится с редактором |
| P5 сервер печати, бюджета, таймлайна | merged | feat/initial-build | review: 10 исправлены и перепроверены |
| P5 интерфейс | принят (приёмка: PASS); 2 замечания остаются (H5, H6 в P5-qa4.md) | feat/initial-build | unit 954, api 488, e2e 6 из 6 |
| P6 сервер биллинга, приватности, эксплуатации | принят (ревью, круг 3: PASS) | feat/initial-build | unit 646, api 483 |
| P6 интерфейс оплаты и приватности, лендинг | приёмка после круга 3 | feat/initial-build | unit 973, api 515, e2e 6 из 6; снимки лендинга в конце |
| Сквозные сценарии (WebKit iPhone, Chromium) | merged | feat/initial-build | 6 из 6 |
| Финал: e2e, замеры, отчёт | e2e пишутся | feat/e2e | |

## Открытые вопросы
- Репозиторий: `Klukvas/wedding-planner` (публичный), ветка `feat/initial-build`; PR открывается после итогового отчёта.

