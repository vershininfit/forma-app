# Forma · сервис отзывов и пожеланий

Cloudflare Worker + D1. Принимает отзывы о готовых программах и пожелания «Что можно улучшить?», присылает их в закрытый чат Telegram, отдаёт опубликованные отзывы карточке программы.

- Отзыв без текста (только звёзды и метки) публикуется сразу.
- Отзыв с текстом приходит в Telegram с кнопками «Опубликовать / Скрыть». Ответ на это сообщение в Telegram становится «Ответом автора» под отзывом и публикует его.
- Пожелание приходит в Telegram и не публикуется. Слова о боли и травме помечаются ⚠️.
- «% дошли до конца»: доля тех, кто прошёл ≥ 75% программы (6 из 8), показывается от 10 начавших. Блок отзывов в карточке виден от 5 оценок.

## Запуск (один раз, ~15 минут)
1. Telegram: @BotFather → /newbot → сохранить токен. Создать закрытую группу «Forma · идеи», добавить бота, написать в группу любое сообщение. id группы: открыть `https://api.telegram.org/bot<ТОКЕН>/getUpdates`, взять `chat.id` (вида -100…).
2. Cloudflare: бесплатный аккаунт на dash.cloudflare.com.
3. В этой папке на компьютере:
   ```
   npm install
   npx wrangler login
   npx wrangler d1 create forma-reviews        # database_id вставить в wrangler.toml
   npx wrangler d1 execute forma-reviews --remote --file=schema.sql
   # в wrangler.toml: TG_CHAT = "<id группы>"
   npx wrangler secret put TG_TOKEN            # токен бота
   npx wrangler secret put TG_SECRET           # любая длинная строка
   npx wrangler deploy                         # выдаст адрес https://forma-reviews.<имя>.workers.dev
   ```
4. Включить кнопки и ответы в Telegram:
   `https://api.telegram.org/bot<ТОКЕН>/setWebhook?url=<адрес>/tg/webhook&secret_token=<TG_SECRET>&allowed_updates=["message","callback_query"]`
5. В приложении: адрес сервиса вписать в `RV_API_DEFAULT` (index.html, кадр work, блок `/*RV_BEGIN*/`) и поднять `V` в sw.js. До этого отзывы копятся в телефоне и уйдут при первом подключении.

## Проверка
`npm test` — 11 проверок на D1 в памяти, Telegram подменён. `node test/mock.mjs <tplId>` — локальный сервис на :8787 для проверки приложения (в приложении: `localStorage.setItem("forma.rvapi","http://127.0.0.1:8787")`).
