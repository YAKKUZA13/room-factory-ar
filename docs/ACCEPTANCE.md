# Room Factory AR · Приёмка RF-21

12 декабря 2026 года. Локальная сборка рабочей копии поверх `a0bce5a`. Публикация и проверка действующей кампании в эту приёмку не входят.

**Рекомендация — закрытая проверка с новичками до запуска общего сезона.** В сетевом сценарии победа достижима за обе стороны. Сценарий требует высокой активности. Частота повторных выплат, доступность голосов по расписанию и физический AR требуют отдельной проверки.

## Матрица очереди

| RF | Участок | Что проверено и где граница результата | Код и проверки |
|---|---|---|---|
| 01 | Вход | Проверены корень, прямые ссылки, отдельные формы, Enter, дефис и возврат. Офлайн требуется ранее загруженный клиент. | [auth.ts](../src/campaign/auth.ts), [campaign-auth.spec.ts](../tests/e2e/campaign-auth.spec.ts), [campaign-entry.spec.ts](../tests/e2e/campaign-entry.spec.ts) |
| 02 | Линия УЧ-1 | Один ориентир, первый этаж, пластина. Проверены поворот, разрыв, 250 исправлений и серверная проверка не более 64 действий. | [workshop-lesson.ts](../src/campaign/workshop-lesson.ts), [training.test.ts](../tests/campaign/training.test.ts), [workshop-lesson.spec.ts](../tests/e2e/workshop-lesson.spec.ts) |
| 03 | Сдача УЧ-1 | Две пластины, 12 минут, квитанция +36 один раз. До синхронизации зачёт локальный. Проверены перезагрузка, две вкладки и чистый браузер. | [delivery-lesson.ts](../src/campaign/delivery-lesson.ts), [campaign-training.spec.ts](../tests/e2e/campaign-training.spec.ts), [session.test.ts](../tests/campaign/session.test.ts) |
| 04 | Специализация | Три роли, скидка 20%, предупреждение о литии. Выпуск начинается после установки и включения порта. Рекомендация учитывает состав. | [lobby.ts](../src/campaign/lobby.ts), [specialization.test.ts](../tests/campaign/specialization.test.ts), [campaign-specialization.spec.ts](../tests/e2e/campaign-specialization.spec.ts) |
| 05 | Первая выручка | Из 20 рам резервируются 4. После приёмки начисляется 72 кр. Проверены конкурирующие заявки, перезапуск, дефицит и срок. | [municipal.ts](../src/campaign/municipal.ts), [municipal.test.ts](../tests/campaign/municipal.test.ts), [campaign-municipal.spec.ts](../tests/e2e/campaign-municipal.spec.ts) |
| 06 | Сроки рейсов | При сроке 360 и пути 12 последняя допустимая минута 347. Проверены конкуренция за борт, возврат, переполнение. Можно сменить борт и согласовать снова. Отдельного календаря нет. | [dispatch.ts](../src/campaign/dispatch.ts), [freight.test.ts](../tests/campaign/freight.test.ts), [campaign-dispatch.spec.ts](../tests/e2e/campaign-dispatch.spec.ts) |
| 07 | Голоса и планы | Пороги 1/1, 3/4, 7/12 и 13/24. План фиксирует 2–6 рейсов до 360 минут. Сервер повторно проверяет права, доступность и затраты. | [supply-plan.ts](../src/campaign/supply-plan.ts), [governance.test.ts](../tests/campaign/governance.test.ts), [supply-plan.test.ts](../tests/campaign/supply-plan.test.ts), [campaign-plans.spec.ts](../tests/e2e/campaign-plans.spec.ts) |
| 08 | Снабжение | На 20-й минуте исчерпан свободный литий. Подвоз 12 возобновляет выпуск. Проверена граница 1440/1441. Прогноз зависит от текущего потока. | [factory-flow.ts](../src/campaign/factory-flow.ts), [factory-supply.test.ts](../tests/campaign/factory-supply.test.ts), [campaign-supply.spec.ts](../tests/e2e/campaign-supply.spec.ts) |
| 09 | Кооперативы | 5 и 6 батарей доставлены на минутах 42 и 48. Для шестой кооператив подвёз 2 лития за 3 кр. Подтверждение заново проверяет доступность партии. | [solo-orders.ts](../src/campaign/solo-orders.ts), [solo-orders.test.ts](../tests/campaign/solo-orders.test.ts), [campaign-cooperative.spec.ts](../tests/e2e/campaign-cooperative.spec.ts) |
| 10 | Соперник в соло | При пассивном человеке победа на минуте 24 840. Повтор с загрузкой на 10-е сутки совпал. Активное сопротивление меняет исход. | [solo-rival.ts](../src/campaign/solo-rival.ts), [solo-rival.test.ts](../tests/campaign/solo-rival.test.ts), [solo-season.mjs](../scripts/solo-season.mjs) |
| 11 | Доход и Cargo-02 | Сравнены оба пути сборки и четыре размера команд. Без биржи в 24×24 получили первую оплату 48 из 48, вторую 8 из 48 за 720 минут. | [cargo-cost.ts](../src/campaign/cargo-cost.ts), [cargo-cost.test.ts](../tests/campaign/cargo-cost.test.ts), [campaign-cargo.spec.ts](../tests/e2e/campaign-cargo.spec.ts), [economy-benchmark.mjs](../scripts/economy-benchmark.mjs) |
| 12 | Оборудование | 29 конфигураций на 10 семействах. Проверены простои, улучшения, демонтаж и отказ сервера. В рабочем обзоре на 67,5% меньше вызовов отрисовки, на 33,4% больше треугольников. | [industrial-equipment.ts](../src/render/industrial-equipment.ts), [factory-engineering.test.ts](../tests/campaign/factory-engineering.test.ts), [campaign-equipment.spec.ts](../tests/e2e/campaign-equipment.spec.ts) |
| 13 | Флот | 11 типов, отдельные модель и номер, карточки и метки. Ввод в строй оставляет борт на стоянке. Узнаваемость людьми ещё предстоит проверить. | [transport-art.ts](../src/render/transport-art.ts), [fleet.test.ts](../tests/campaign/fleet.test.ts), [campaign-fleet.spec.ts](../tests/e2e/campaign-fleet.spec.ts) |
| 14 | Карта и промпарки | Проверены союзные доставки обеих сторон, запрет внешней торговли, поиск, пересечение и возврат. 700×700 проверяет только группировку меток. | [map-vehicles.ts](../src/campaign/map-vehicles.ts), [campaign-map-delivery.spec.ts](../tests/e2e/campaign-map-delivery.spec.ts), [campaign-logistics.spec.ts](../tests/e2e/campaign-logistics.spec.ts) |
| 15 | Стратегия | Три цели по два цикла и завершённый лифт. Проверены шесть проектов и переход складов. Спор через цикл в модели исключал зачёт все 84 цикла. | [strategy.ts](../src/campaign/strategy.ts), [strategy.test.ts](../tests/campaign/strategy.test.ts), [capture.test.ts](../tests/campaign/capture.test.ts), [campaign-strategy.spec.ts](../tests/e2e/campaign-strategy.spec.ts) |
| 16 | Возвращение | Точка чтения раздельна по игрокам и сезонам в браузере. Проверены пропущенные тики, вкладки, досчёт и потеря ответа без повторной оплаты. | [return-summary.ts](../src/campaign/return-summary.ts), [board.test.ts](../tests/campaign/board.test.ts), [campaign-return.spec.ts](../tests/e2e/campaign-return.spec.ts) |
| 17 | Межсезонье | Проверены атомарный обмен, архив, очистка и запуск без организатора. Нужно большинство каждой стороны. Для 24×24 отдельно проверена граница сезонов. | [interseason.ts](../src/campaign/interseason.ts), [interseason.test.ts](../tests/campaign/interseason.test.ts), [network-season.test.ts](../tests/campaign/network-season.test.ts), [campaign-season.spec.ts](../tests/e2e/campaign-season.spec.ts) |
| 18 | AR и касания | Повороты экрана, жесты, запрет установки при потере трекинга, отказ камеры и возврат в 3D проверены в Chromium. Физические SLAM, маркер и 15 минут работы открыты. | [app-controller.ts](../src/app/app-controller.ts), [ar-phone.spec.ts](../tests/e2e/ar-phone.spec.ts), [mock-ar.spec.ts](../tests/e2e/mock-ar.spec.ts), [vertical-ux.spec.ts](../tests/e2e/vertical-ux.spec.ts) |
| 19 | Сезон с нуля | Пять миров 4×4 по HTTP, две зеркальные победы, три ничьи. Все перешли во второй сезон. Проверена одна стратегия с быстрыми голосами. | [engine.ts](../src/campaign/engine.ts), [network-economy.ts](../tests/long/network-economy.ts) |
| 20 | Нагрузка | 48 клиентов, 48 участков, 16 промпарков. Проверены отказ 25-му на стороне, дельты и рестарт. Долгая эксплуатация и интернет не измерялись. | [campaign-server.ts](../server/campaign-server.ts), [load-invariants.test.ts](../tests/campaign/load-invariants.test.ts), [network.mjs](../scripts/load/network.mjs) |
| 21 | Первая сессия | Регистрация, исправление, УЧ-1, роль, выпуск, два согласования, +64 кр., 12 лития и вклад 14 ед. Проверка с пятью новичками только подготовлена. | [lesson-steps.ts](../tests/e2e/lesson-steps.ts), [campaign-journey.spec.ts](../tests/e2e/campaign-journey.spec.ts), [campaign-workshop-ack.spec.ts](../tests/e2e/campaign-workshop-ack.spec.ts) |

## Как проверяли

- Сборка клиента, строгие типы, 357 тестов Vitest в 50 файлах, проверка восьми ресурсов и файлов маркера, сборка сервера. Предупреждение Vite о размере модуля сохраняется.
- По списку Playwright на итоговой сборке прошли 74 проверки десктопа и 69 мобильных, итого 143 из 148, ошибок нет. Пять пропусков мобильного профиля — три действия мышью, недоступность AR на десктопе и дубль смешанного 4×4. Сам 4×4 проверяет восемь независимых браузерных контекстов. Список сверялся по профилю и названию после запуска пяти групп с двумя исполнителями и без автоматических повторов. После прерывания первой группы 13 оставшихся сценариев пройдены отдельно.
- Главный путь новичка начинается в корне. У основного игрока нет заранее выданного зачёта, ключа или завода. В 3D тест вычисляет координаты центра видимой подсказки. В учебной линии он поворачивает ленту неверно и исправляет её. Восстановление проверено после установки добытчика и в полёте. Второй голос подаёт отдельный браузер. Для двух вспомогательных аккаунтов используется проверяемая учебная запись. Минута мира занимает 400 мс. Перезагрузка после доставки проверяет сводку. Долгое отсутствие моделируют отдельные проверки RF-16.
- Интеграции с отказом сервера используют подмену ответа. В тестах положения объектов и mock AR применяются диагностические координаты. Отдельно проверены поворот 390×844 → 844×390, потеря трекинга, разрешения и возврат из AR в 3D. Полная сессия через физическую камеру не проводилась.
- Для локального повторения нужны Node.js 22+, зависимости из `npm ci` и Chromium для Playwright. В Bash из корня проекта с незанятым портом 4173 выполните следующие команды. В среде с готовым совместимым браузером можно задать путь через `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Нагрузочный скрипт для карты отдельно читает `RF20_CHROMIUM`.

```bash
export ROOM_FACTORY_CAMPAIGN_FILE='' VITE_CAMPAIGN_API_ORIGIN='' VITE_BASE_PATH=/room-factory-ar/
out=$(mktemp -d)
npm run build
npm run build:server
npm run test:e2e -- --trace off --retries=0 --output="$out/browser"
npm run test:e2e -- tests/e2e/campaign-journey.spec.ts --trace off --output="$out/journey"
npm run test:solo-season -- --reload
npm run test:economy -- --baseline
npm run test:economy
node scripts/strategy-benchmark.mjs
RF19_OUTPUT="$out/seasons" npm run test:network-economy
RF20_OUTPUT="$out/load" npm run test:network-load
git diff --check
git diff --cached --check
```

## Границы выводов по кампании

Данные длинных прогонов взяты из журналов RF-10, RF-11, RF-15, RF-19 и RF-20. В RF-21 повторены оба полных прогона соло. С восстановлением на десятые сутки совпали маршруты, итоговое состояние и победа на минуте 24 840. Быстрый `network-season.test.ts` проверяет протокол с подготовленными материалами. В пяти отдельных HTTP-мирах RF-19 участники собирают заводы с обычного старта и проходят экономику через команды сервера. Время ускорено, голоса приходят сразу. В 4×4 при двух окнах активности по 360 минут за сутки обе стороны по очереди победили на минуте 24 120. Равный контроль дал ничью. При двух окнах по 240 и 90 минут та же стратегия дошла до 2 и 0 модулей из 4. Всего 1 194 разгрузки без потерь, пять переходов во второй сезон. Это результаты одной стратегии.

В двух итоговых проверках 24×24 по 2 062 HTTP-запроса, без неожиданных статусов. p95 чтений 251–293 мс, команд 299–337 мс. Пиковая RSS выросла до 299–302 МиБ. Серверный предел — 24 игрока на сторону. Синтетическая карта с 700 заводами каждой фракции измеряет только группировку. См. [протокол нагрузки](NETWORK_LOAD.md), [охват соло](SOLO_COVERAGE.md), [план для устройств](AR_TEST_PLAN.md).

## Проверка первой сессии с пятью новичками

**Статус — план. Участников пока нет.** Цель достигнута, если как минимум четверо из пяти за одну сессию самостоятельно сдали УЧ-1 и нашли следующий оплачиваемый заказ. Автоматические тесты в счёт не входят.

### Подготовка

- Пять человек, ранее не игравших в эту версию. Предложенный состав — три телефона и два компьютера. Проводить по одному, после согласия, без зрителей и подсказок знакомых.
- Для каждого участника открыть корень одинаковой локальной сборки в чистом профиле. У каждого отдельный тестовый мир с уже начавшимся сезоном, свободными местами и бюджетом. Настроить 1 игровую минуту за 1 секунду. Подготовить обе стороны заранее, без зачёта, завода или партии для участника. Проверить доступность API до старта.
- Использовать одноразовые игровые псевдонимы и пароли. Не записывать пароль, токен, имя, кадры камеры или экрана ввода. Проверку физического AR проводить отдельно. Вести обезличенные отметки, после занятия очистить тестовый мир и профиль.

### Единственная инструкция участнику

> Вы впервые открыли игру. Начните сетевую кампанию, завершите учебную доставку и покажите, на каком заказе вы сможете впервые заработать на собственном заводе. Скажите, что и сколько нужно поставить и сколько вам заплатят. Можно пользоваться всем, что предлагает сама игра.

### Что фиксировать

Предлагаемый предел — 20 минут с появления корня. Наблюдатель молчит, не указывает элементы и не управляет устройством. Встроенные подсказки разрешены. При запросе помощи записать время и экран. Если пришлось вмешаться, самостоятельное выполнение не засчитывать. При техническом сбое пометить попытку отдельно, сохранить знаменатель 5 и повторить всю проверку после исправления.

Первый рубеж — видна квитанция УЧ-1 с наградой и подтверждением зачёта. Второй — после выбора роли и запуска линии человек открыл карточку своего следующего заказа и верно назвал товар, партию и оплату. Учебная награда, пустая доска и показ кнопки без карточки не засчитываются. Выплаты по второму заказу ждать не нужно.

| Участник | Устройство | УЧ-1, мин | Свой заказ, мин | Товар, объём, сумма верны | Застревание >30 с, экран | Помощь | Оба рубежа |
|---|---|---|---|---|---|---|---|
| 01 | — | — | — | — | — | — | — |
| 02 | — | — | — | — | — | — | — |
| 03 | — | — | — | — | — | — | — |
| 04 | — | — | — | — | — | — | — |
| 05 | — | — | — | — | — | — | — |

После остановки спросить, где было труднее всего понять следующий шаг и по какому признаку участник понял, что груз принят. При результате ниже 4/5 исправить первое повторяющееся препятствие и повторить с другой пятёркой. Эта небольшая проверка помогает найти проблемы первого входа. Для оценки темпа сезона потребуется отдельное наблюдение за командами.

## Базовая мастерская и AR · P0

| # | Требование | Статус | Доказательство / комментарий |
|---|---|---|---|
| 1 | Отдельный TypeScript-проект, SPEC.md, README, `npm ci/dev/build/test` | **PASS** | `package.json`, `package-lock.json`, `SPEC.md`, `README.md`; Git-репозиторий `YAKKUZA13/room-factory-ar`. |
| 2 | Полностью доступный standalone 3D-режим с экономической цепью | **PASS** | `src/viewer/desktop-3d-viewer.ts`, `src/app/app-controller.ts`; E2E desktop/mobile. |
| 3 | 4 рабочих модуля с правилами, ценами, буферами, движущимися предметами | **PASS** | `src/core/constants.ts`, `economy.ts`, `logistics.ts`, `simulation.ts`; `src/render/*`; unit + E2E. |
| 4 | Редактируемый завод 10×10, grid picking, HUD, tutorial | **PASS** | `grid.ts`, `factory-renderer.pickCell`, `ui/*`; E2E placement/rotate. |
| 5 | Версионированное сохранение/восстановление/import/export/corrupt | **PASS** | `persistence/*`; unit `tests/persistence/save.test.ts`; E2E export/reset/import, corrupt recovery. |
| 6 | Реальный `@8thwall/engine-binary` world tracking в адаптере; permission/unsupported/fallback | **CODE-COMPLETE, OPEN (device)** | `src/ar/eightwall-adapter.ts`, `xr-loader.ts`; runtime копируется в `dist/external/xr`; desktop unsupported fallback E2E PASS. Реальная камера/SLAM на телефоне не проверялись. |
| 7 | Image target metadata и события `imagefound/imageupdated/imagelost` | **CODE-COMPLETE, OPEN (device)** | `public/marker/room-factory-marker.json` из официального CLI; HTTP 200 под subpath; listeners в adapter. Распознавание напечатанного маркера не проверено. |
| 8 | Free placement и реальная формула marker-relative binding/restoration, тесты матриц | **PASS (logic), OPEN (device)** | `placement-controller.ts`, `anchor-manager.ts`, `transforms.ts`; 7 matrix tests + 9 anchor tests; mock E2E relocalization. |
| 9 | Нет ложного persistent anchor без маркера; bound требует relocalization, unbound — нового размещения | **PASS** | Anchor только `unbound`/`marker`; `requestRelocalization`; unit + E2E marker-not-found. |
| 10 | State machine loss/limited/relocalization, блокировка редактирования | **PASS** | `session-machine.ts`, `handleTrackingChange`; unit + mock E2E tracking limited. |
| 11 | Production build под subpath GitHub Pages, CI pipeline, XR/marker assets | **PASS (build), NOT DEPLOYED** | `npm run build`, `verify-dist` PASS для `/room-factory-ar/`; `.github/workflows/deploy.yml`. Реальный GitHub deployment не выполнен. |
| 12 | Сохранены лицензии/атрибуция 8th Wall, нет чужих моделей/брендов | **PASS** | `THIRD_PARTY_NOTICES.md`, `LICENSE`, About dialog; все модели/маркер процедурные. |
| 13 | Unit tests экономики, конвейеров, сохранения, координат, фильтра маркера | **PASS** | Входят в общий прогон Vitest; также URL маркера, размер AR-canvas, этажи, рецепты и подъёмники. |
| 14 | Инструкция печати карточки и контрольного теста на телефоне | **PASS (doc), NOT TESTED** | `public/marker/room-factory-marker-print.html`, `README.md`, `docs/AR_TEST_PLAN.md`. |
| 15 | Неизвестные SDK API не выданы за подтверждённые; TODO: verify on device | **PASS** | `docs/AR_TEST_PLAN.md` §7; комментарии в `eightwall-adapter.ts`/`xr-loader.ts`. |

**Вывод по P0:** проверена базовая мастерская. P0 №6, №7, №8 (device), №14 (device) остаются открытыми до ручной проверки на реальном смартфоне. Нельзя маркировать задачу как `AR-DEVICE-VERIFIED`.

## P1 — SHOULD

| # | Требование | Статус | Доказательство |
|---|---|---|---|
| 1 | Плавная коррекция small drift при повторном маркере | **PASS (logic)** | `AnchorManager.applyMarkerCorrection` + `update` slerp; unit test. Device drift не измерен. |
| 2 | Diagnostics FPS/draw calls/pose error в debug panel | **PASS** | `src/ui/diagnostics.ts`, `?debug=1`; E2E diagnostics. |
| 3 | Процедурные модели, LED, анимации | **PASS** | `building-factory.ts`, `conveyor-renderer.ts`, `visual-effects.ts`. |
| 4 | Full mobile UX, safe-area, orientation, touch targets | **PASS (layout)** | CSS + Playwright 390×844/844×390; реальный iOS/Android browser не проверен. |
| 5 | Desktop Playwright smoke и mock marker relocalization | **PASS** | `tests/e2e/desktop.spec.ts`, `mock-ar.spec.ts`. |

## P2 — NICE TO HAVE

| # | Требование | Статус | Комментарий |
|---|---|---|---|
| 1 | Декоративные частицы, деликатные звуки | **PARTIAL** | Sale ring flash реализован; звука нет (preference `muted` сохраняется). |
| 2 | Достижения, темы, скриншот | **PARTIAL** | Достижения есть в профиле кампании. Темы и встроенный снимок не проверялись. |
| 3 | Подробные performance metrics/график FPS | **PARTIAL** | FPS, frame p95, draw calls, triangles, meshes в diagnostics; графика нет. |

### Исправление URL маркера при запуске с телефона

При первом запуске по локальному HTTPS обнаружена ошибка построения URL: относительный путь JSON использовался как абсолютная база `new URL()`. Теперь адрес JSON сначала разрешается относительно текущей страницы, затем относительно него вычисляется адрес изображения. Добавлены 6 regression-тестов, включая локальный HTTPS с production subpath. Проверка собранной страницы в мобильном Chromium с настоящим XR8 runtime и искусственной камерой подтвердила передачу полного URL изображения в SDK, HTTP 200 изображения и вызов `XR8.run()` без ошибки разбора URL. Это не подтверждает работу физической камеры, SLAM или распознавание маркера на телефоне.

### Мобильная мастерская и вертикальное производство

- Шесть этажей, парные подъёмники, добыча руды/меди, рецепты с двумя ингредиентами и отдельным выходным буфером; совместимость старых сохранений. Детерминированный пример из 24 модулей начинает с пустых буферов и продаёт собранные модули через три этажа: unit и desktop/mobile E2E PASS.
- Макет перед списанием средств, подтверждение установки, поворот ±90° до установки и после выбора тапом, этажи и сохранение проверены E2E. Блокировка редактирования при потере трекинга сохранена.
- Светлая монохромная тема и контурные инструменты по референсу. Скриншоты desktop/mobile: `docs/screenshots/`; горизонтальное переполнение отсутствует.
- Перед настоящим `XR8.run()` SDK получает canvas `585×996` для CSS/окна `390×664`. Размеры при повороте и освобождение обработчиков проверены unit-тестом. Это проверка контракта размера canvas, не успешной SLAM-сессии или изображения с физической камеры.

## Открытые проверки

- Провести наблюдение с пятью новичками. Отдельно проверить достижимость голосований в разное время и доход после первой субсидии.
- Выполнить физический протокол из [AR_TEST_PLAN.md](AR_TEST_PLAN.md) на iPhone Safari и Android Chrome. Проверить повторный запуск камеры, печать, привязку, дрейф, FPS и нагрев в течение 15 минут. До этого статус `AR-DEVICE-VERIFIED` не присваивать.
