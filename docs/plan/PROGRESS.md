# Прогресс

**Следующий шаг:** принять fix/p3a-4 (последний круг) и проверку J1, J2; затем заморозка интерфейса, снимки лендинга, e2e, замеры на свободной машине, QA-REPORT, PR.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя, P3b рассылка | принят; H1–H4 проверены | feat/initial-build | unit 965, e2e 6 из 6 |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | принят (круг 3 PASS); N1–N5 открыты, релиз не блокируют | feat/initial-build | P2-acceptance.md; скорость измерить на свободной машине |
| P3a шаблоны, редактор сайта, ИИ | приёмка после круга 4 (последний) | feat/initial-build | unit 1047, api 564, e2e 11 из 11 |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P4 сервер студий | merged | feat/initial-build | review: 14 исправлены |
| P4 интерфейс | принят (проверка, круг 3: PASS) | feat/initial-build | R4 шаблонов без связи чинится с редактором |
| P5 сервер печати, бюджета, таймлайна | принят (круг 3 PASS); A–E открыты, вопрос владельцу в OWNER-QUEUE §7 | feat/initial-build | unit 1068, api 582, e2e 11 из 11 |
| P5 интерфейс | принят (приёмка: PASS); 2 замечания остаются (H5, H6 в P5-qa4.md) | feat/initial-build | unit 954, api 488, e2e 6 из 6 |
| P6 сервер биллинга, приватности, эксплуатации | принят (ревью, круг 3: PASS) | feat/initial-build | unit 646, api 483 |
| P6 интерфейс оплаты и приватности, лендинг | принят; J3–J5 остаются (P6-acceptance.md) | feat/initial-build | снимки лендинга в конце |
| Сквозные сценарии (WebKit iPhone, Chromium) | merged | feat/initial-build | 6 из 6 |
| Финал: e2e, замеры, отчёт | e2e пишутся | feat/e2e | |

## Открытые вопросы
- Репозиторий: `Klukvas/wedding-planner` (публичный), ветка `feat/initial-build`; PR открывается после итогового отчёта.

