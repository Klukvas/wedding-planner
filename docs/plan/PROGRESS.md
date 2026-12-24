# Прогресс

**Следующий шаг:** ревью и решение владельца по PR в `main`. Все пакеты приняты; открытое перечислено в QA-REPORT.md.

| Пакет | Статус | Ветка | Проверки |
|---|---|---|---|
| P0 каркас, дизайн, оболочка | merged | feat/initial-build | verify, review: 15 замечаний исправлены |
| P1 сервер | merged | feat/initial-build | review: 13 исправлены |
| P1 интерфейс пары и гостя, P3b рассылка | принят; H1–H4 проверены | feat/initial-build | unit 965, e2e 6 из 6 |
| P2 ядро и сервер зала | merged | feat/initial-build | review: 13 исправлены |
| P2 редактор | принят (круг 3 PASS); N1–N5 открыты, релиз не блокируют | feat/initial-build | P2-acceptance.md |
| P3a шаблоны, редактор сайта, ИИ | принят (круг 6: PASS); круг 7 (B1–B4): PASS, без новых ошибок; заодно поиск стола не теряет имя, введённое до загрузки страницы | feat/initial-build | unit 1154, api 587, e2e 16 из 16 |
| P3b сервер рассылки и уведомлений | merged | feat/initial-build | review: 14 исправлены, api 261 |
| P4 сервер студий | merged | feat/initial-build | review: 14 исправлены |
| P4 интерфейс | принят (проверка, круг 3: PASS) | feat/initial-build | R4 шаблонов без связи чинится с редактором |
| P5 сервер печати, бюджета, таймлайна | принят (приёмка круга 4: PASS); круг 5: PASS; круг 6 (R1–R4): PASS | feat/initial-build | unit 1150, api 587; e2e в общем итоге |
| P5 интерфейс | принят (приёмка: PASS); 2 замечания остаются (H5, H6 в P5-qa4.md) | feat/initial-build | unit 954, api 488, e2e 6 из 6 |
| P6 сервер биллинга, приватности, эксплуатации | принят (ревью, круг 3: PASS) | feat/initial-build | unit 646, api 483 |
| P6 интерфейс оплаты и приватности, лендинг | принят; J3–J5 остаются (P6-acceptance.md) | feat/initial-build | снимки лендинга обновлены |
| Сквозные сценарии (WebKit iPhone, Chromium) | merged | feat/initial-build | 6 из 6 |
| Замеры и скорость | влит; приглашение с фото по HTTP/2 1,5–2,0 с (бюджет 2,0), по HTTP/1.1 2,1–2,3 с | feat/initial-build | unit 1154, api 588, e2e 16 из 16 |
| Скорость зала | принята (PASS), три круга использованы; бюджет не выполнен: открытие 2,0–2,1 с из 1,5, кадр 33 мс из 20 | feat/initial-build | unit 1165, api 588, e2e 16 из 16 |
| Финал: снимки, замеры, отчёт, PR | готово | feat/initial-build | QA-REPORT.md |

## Открытые вопросы
- Репозиторий: `Klukvas/wedding-planner` (публичный), ветка `feat/initial-build`; PR в `main` не вливать без владельца.

