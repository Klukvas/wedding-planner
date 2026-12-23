# Wedding Planner

Свадебный планировщик: гости, приглашения и ответы, зал и рассадка, печать, бюджет и план дня;
кабинет для студий и площадок. Название, домен и тексты бренда задаются переменными окружения
(`config/brand.ts`).

## Локальный запуск

Нужны Node.js 22, pnpm 10 и Docker (или установленные PostgreSQL 16 и Redis).

```bash
pnpm install
pnpm services:up          # PostgreSQL, Redis, MinIO, Mailpit
pnpm build:packages
pnpm db:migrate
pnpm db:seed              # тарифы: добавляет только отсутствующие
pnpm seed:demo            # демо-данные (необязательно)
pnpm dev                  # web :3000, API :4000, воркер
```

Без Docker: `scripts/dev-services.sh up --native` (остановить: `down --native`). MinIO и Mailpit
тогда не запускаются, они и не нужны: файлы и письма по умолчанию пишутся в `var/`.

Файл `.env` не обязателен. Письма лежат в `var/mail/*.json`.

Production-сборка локально: `pnpm build`, затем `pnpm --filter @wp/api start`,
`pnpm --filter @wp/api start:worker` и `pnpm --filter @wp/web start` в разных терминалах.

### Несколько копий одновременно

`WP_SLOT=n` (0–7) сдвигает порты (web `3000+10n`, API `4000+10n`), базу (`wedding_n`) и номер
базы Redis. Службы общие.

### Демо-учётные записи

Пароль у всех: `demo-wedding-2027`. Только для локальной разработки: генератор отказывается
работать при `NODE_ENV=production`.

| E-mail                   | Кто                                                   |
| ------------------------ | ----------------------------------------------------- |
| `couple@example.test`    | пара, свадьба на 150 гостей с рассадкой, полный тариф |
| `partner@example.test`   | второй из пары                                        |
| `helper@example.test`    | помощник: гости, диеты, рассадка                      |
| `organizer@example.test` | студия с активной подпиской и двумя свадьбами         |

CSV на 150 гостей для проверки импорта: `var/synthetic/guests-150.csv`.

## Проверки

```bash
pnpm lint        # eslint + prettier
pnpm typecheck
pnpm test        # модульные тесты
pnpm test:api    # HTTP-тесты на настоящих PostgreSQL и Redis (отдельная тестовая база)
pnpm build
```

## Переменные окружения

Полный список с пояснениями: `.env.example`. Без значений всё работает на локальных заглушках.
В production обязательны `APP_SECRET`, `INVITE_TOKEN_SECRET`, `INTERNAL_API_SECRET` (от 32
символов), `WEB_ORIGIN`, `DATABASE_URL`, `REDIS_URL`; запуск с фейковой оплатой или письмами в
файл запрещён, пока не задано `ALLOW_FAKE_PROVIDERS=true`.

Веб-сервер в production должен стоять за обратным прокси, который дописывает
`X-Forwarded-For`: по нему считаются ограничения частоты запросов.

## Структура

| Путь            | Что там                                                           |
| --------------- | ----------------------------------------------------------------- |
| `apps/web`      | Next.js: страницы, проксирование `/api/*`, заголовки безопасности |
| `apps/api`      | NestJS: HTTP (`main.ts`) и воркер очередей (`worker.ts`)          |
| `packages/core` | чистая логика: контракты, права, тарифы, время, токены            |
| `packages/db`   | схема Prisma, миграции, клиент, сид тарифов                       |
| `config/`       | бренд, тарифы, лимиты, флаги, шрифты                              |
| `messages/`     | тексты uk / pl / en по разделам                                   |
| `scripts/`      | службы разработки, демо-данные                                    |
| `docs/`         | бриф и план                                                       |

## Что нужно от владельца

Всё ниже заменено локальными реализациями; включается переменными окружения, код менять не нужно.

| Что                 | Переменные                                                                                            | Что даст                           |
| ------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Домен и DNS         | `WEB_ORIGIN`, `BRAND_DOMAIN`                                                                          | настоящие ссылки, поддомены студий |
| Почта (Resend)      | `MAIL_DRIVER=resend`, `RESEND_API_KEY`, `MAIL_FROM`                                                   | отправка писем                     |
| Оплата (Creem)      | `PAYMENTS_DRIVER=creem`, `CREEM_API_KEY`, `CREEM_WEBHOOK_SECRET`, `CREEM_API_BASE`, `CREEM_PRODUCT_*` | настоящие платежи                  |
| Тексты ИИ           | `LLM_DRIVER=http`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`                                         | помощник с оформлением             |
| Картинки (fal.ai)   | `IMAGE_DRIVER=fal`, `FAL_KEY`                                                                         | генерация картинок                 |
| Хранилище (S3)      | `STORAGE_DRIVER=s3`, `S3_*`                                                                           | файлы вне сервера приложения       |
| Мониторинг (Sentry) | `SENTRY_DSN`                                                                                          | отчёты об ошибках                  |
| Сервер (Hetzner)    | —                                                                                                     | деплой                             |

Цена тарифа пары в EUR не задана. Годовые цены студий в сиде равны десяти месячным и не
продаются, пока выключен `FEATURE_ANNUAL_BILLING`.
