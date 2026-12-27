# Проверка качества Forma (QA)

Инструменты плановой проверки приложения. Запуск из отдельной рабочей папки (не из репозитория), чтобы скриншоты и состояния не попали в git.

```
cd /path/to/forma-app && python3 -m http.server 8765 --bind 127.0.0.1 &   # локально тот же код, что на GitHub Pages
mkdir -p ~/qa-run && cd ~/qa-run
node /path/to/forma-app/tools/qa/mkstates.js          # state-base / state-live / state-tr (онбординг проходит как пользователь)
node /path/to/forma-app/tools/qa/audit.js state-base.json base          # дизайн и вёрстка 7 экранов (390x844)
node /path/to/forma-app/tools/qa/audit.js state-base.json s360 360x640  # малый экран
node /path/to/forma-app/tools/qa/crawl.js /path/to/forma-app/tools/qa/routes.json crawl.json   # нажатие каждой кнопки в чистом состоянии
node /path/to/forma-app/tools/qa/zones.js state-base.json 390x844   # реальные зоны нажатия
node /path/to/forma-app/tools/qa/e2e.js   # тренировка от «Начать» до «Готово»: одна запись в forma.hist, forma.live пуст
```

- `lib.js` открытие приложения в Playwright (iPhone, ru-RU, Москва), поиск активного кадра, список кнопок.
- `onbauto.js` прохождение онбординга как пользователь.
- `checks.js` проверки экрана: горизонтальная прокрутка, шрифты вне шкалы, вес шрифта, курсив, мелкие кнопки, обрезанный текст, технические строки (undefined/NaN), битые картинки, кривые и длительности анимаций, серые плашки и градиенты, вылеты за экран, радиусы, контраст.
- `crawl.js` обход кнопок: ошибки JS, диалоги браузера, реакция на нажатие, вёрстка после нажатия, скриншоты в `crawl/`.
- `zones.js` реальная зона нажатия с учётом невидимого расширения (`checks.js` меряет только видимый размер).
- `rest-capsule.js` капсула отдыха: `node rest-capsule.js state-base.json папка`, таблица и «Фокус» на 390, 360, 320 px, все состояния.
- День без тренировки: `QA_DAY=-1 node …` сдвигает дату приложения на вчера (сценарии с «Начать» на Главной).
- `zoom.js` масштаб страницы не меняется: щипок на каждом экране, поля при касании не мельче 16 px, защита во вложенных кадрах.
- `e2e.js` сквозная тренировка от «Начать», PASS/FAIL.
- `prof-one.js` «Профиль» на одном экране: шторки, сохранение, переходы к калькуляторам. `node prof-one.js state-tr.json|state-base.json [ширина высота]`.
- `apply_fixes.py` правки кадров внутри `index.html` (FRAMES) и оболочки без ручной распаковки.

Правила: тестовые данные только в изолированном браузере Playwright; после правок поднять `const V` в `sw.js`; журнал проверок в проекте Claude: `claude/forma-qa-log.md`.

## Стабильность ввода (с 9 дек 2026)
```
node /path/to/forma-app/tools/qa/input-digits.js 4      # касание ячейки + быстрый набор «12»: должно быть 0 неверных и не больше 2 select() на касание
node /path/to/forma-app/tools/qa/rest-fps.js 8765 1     # отметка подхода и кадры во время отдыха: p95 ≈ 17 мс
node /path/to/forma-app/tools/qa/input-stress.js live 60 4   # 60 вводов в тренировке при CPU ×4: время ввода не растёт, long tasks единицы
```
