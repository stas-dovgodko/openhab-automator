# Automator (openHAB JS)

**Мови:** [English](README.md) · [Українська](README.uk.md)

Набір утиліт для побудови **автоматизаторів** у openHAB (JS Scripting). Пакет створює керуючий Item `Automator_<name>` для одного чи кількох ваших Item’ів, підтримує **ручне відключення** автоматики на N хвилин, відновлення, дебаунс, періодичні тригери, безпечну відправку команд і зручний API для правил.

Пакет дозволяє в JS-правилах openhab створювати **автоматизіації** які по даним одних айтемів вираховують стан інших, якщо стан цільових айтемів змінюється поза правилом автоматизації то правило стає на паузу на заданий час. Автоматизатор пропонує додатковий синтаксичний чукор, задля ствоення компактних правил.

---

## Перехід із 0.9.1 на 0.10.0

**Перед оновленням перевірте правила температури та потужності.** Геттери `Number:<unit>` і числові агрегації історії тепер повертають числа. Замініть `this.Temp.float` на `this.Temp`, а `this.Temp_average_5m.float` на `this.Temp_average_5m`. Для об’єкта з одиницею вимірювання є `this.Temp_quantity`, для температури в градусах Цельсія є `this.Temp_tempC`. Додайте `Temp` до `dependsOf`.

Менеджер розпізнає ручне керування за змінами стану. Для двигунів викличте `.autoWindow(90)` перед додаванням обробників. Тоді протягом 90 секунд менеджер ігнорує проміжні позиції, але реагує на явні команди. Ручна зміна зберігає чинну паузу або постійний режим `OFF`.

Після ввімкнення обробник із `debounce` виконає розрахунок на найближчому такті. Інші обробники чекають свого звичайного тригера. Якщо даних історії бракує, обробник перериває поточний розрахунок. Читайте залежності до надсилання команд.

Для перевірки запустіть `npm test` у Node.js 22 або новішій версії. Тести працюють без підключення до openHAB.

## Можливості

- Автоматичне створення:
  - Group `gAutomator`
  - Number `Automator_Heatbeat` (heartbeat)
  - String `Automator_<name>` з опціями `ON / OFF / N хвилин`
- Ввімкнення/вимкнення автоматики та **тимчасове вимкнення** на N хвилин (після чого автоматично повертає `ON`).
- Обробники (**Handler**) з:
  - `dependsOf()` — декларування залежностей і автогенерація тригерів на зміну стану.
  - `triggers()` — довільні тригери (включно з системними).
  - `debounce(seconds)` — м’який дебаунс на крон-таймері.
  - `interval(seconds)` — періодичний виклик.
  - `log()` — акумуляція логів, що виводяться лише при фактичній зміні команд.
- Безпечна відправка команд `auto(name, command)` з **анти-петлями** (cache-мітки на 5 с).
- Зручне читання станів та агрегацій з persistence через `get(name)`:
  - `ItemName_average_5m`, `…_minimum_1h`, `…_maximum_24h`, `…_sum_1d`, `…_deviation_30m`, `…_changed_10m`.
  - Модифікатори quantity: `ItemName_quantity`, `…_float`, `…_int`, `…_symbol`, `…_percent`, `…_tempC`, `…_tempF`.
- Колбеки життєвого циклу: `onActivate()`, `onDisable()`, `onLog()`.

---


## Обмеження

- Одна автоматизація на один айтем, декілька автоматизацій одного айтема будуть конфліктувати одна з одною
- В OH має бути налаштований персіст для всіх членів групи gAutomator. Сама група створюється автоматично при створенні першої автоматизації
- [Відновлення режимів після запуску](doc/known-issues.uk.md)

Приклад `influxdb.persist`:

gAutomator* : strategy = everyChange, restoreOnStartup

---

## Вимоги

- openHAB 4.x з **JS Scripting** (`openhab-js`).
- Увімкнена **persistence** (MapDB/JDBC/InfluxDB тощо) для агрегацій та історії.
- Add-on **Transformation** + файл `automation.map` у `${OPENHAB_CONF}/transform/`.

Приклад `automation.map` (локалізація під ваш UI):

```
ON=Автоматично
OFF=Вимкнено
1HOFF=Вимк. на 1 год
12HOFF=Вимк. на 12 год
24OFF=Вимк. на 24 год
```

---

## Установка

Покладіть файл модуля у директорію, доступну для `require()`, і імпортуйте:

```javascript
const automator = require('openhab-automator'); // або відносний шлях до файлу
```

---

## Швидкий старт

```javascript
const { rules, triggers } = require('openhab');
const automator = require('openhab-automator');

// Створюємо автоматор для світла на кухні
const m = automator.for('Kitchen_Light')
  .label('Kitchen Light — Auto', 'Kitchen')
  // Кастомні опції (хвилини відключення -> підпис)
  .options({ 
    '30': '30 хв OFF',
    '120': '2 год OFF',
    '720': '12 год OFF'
  }, '120')                 // значення за замовчуванням для ручного OFF (хв)
  .onActivate(() => {
    console.log('Kitchen auto: ON');
  })
  .onDisable(() => {
    console.log('Kitchen auto: OFF');
  });

// Логіка: якщо є рух і темно — вмикаємо; якщо немає руху — вимикаємо
m.handler(function (event) {
  const motion = this.Kitchen_Motion;
  const lux = this.Kitchen_Lux_average_5m; // persistence середнє за 5 хв
  if (motion && lux < 50) return true;    // еквівалент ON для Switch
  if (!motion) return false;              // еквівалент OFF
})
  .dependsOf('Kitchen_Motion', 'Kitchen_Lux')     // декларуємо залежності
  .debounce(5)                                    // м’який дебаунс 5 с
  .interval(60)                                   // раз на хвилину перевірка
  .triggers(triggers.SystemStartlevelTrigger(100)); // кастомний тригер
```

Після старту модуль створить `Automator_Kitchen_Light`.  
- `ON` — автоматизація активна.  
- `OFF` — повністю вимкнена.  
- Число (наприклад, `120`) — **вимкнути на 120 хвилин**, потім повернути `ON`.

---

## Концепції

### Керуючий Item
`Automator_<name>` об’єднується у групи відповідних керованих Item’ів, щоб успадкувати видимість у UI.  
Зміна `Automator_<name>`:
- `ON` → увімкнути всі `Handler`-и.
- `OFF` → вимкнути всі `Handler`-и.
- `N` (хвилини) → вимкнути на N хв і створити таймер на автоповернення `ON`.

Під час роботи до Item’а додається метадані `automator` з оцінкою часу.

### Ручні команди
У режимі `ON` ручна зміна керованого Item запускає налаштовану паузу. У режимі `OFF` або під час паузи ручні зміни зберігають поточний режим і строк паузи.

---

## API

### Створення менеджера

```javascript
const m = automator.for('ItemA', 'ItemB', ...);
```

Альтернатива (завдяки Proxy-експорту):

```javascript
const m = automator.ItemA; // те саме, що for('ItemA')
```

### Методи `Manager`
- `label(label, short?)` — підпис та коротке значення для UI.
- `groups(string[])` — додати групи до `Automator_<name>`.
- `options(map, manualDefault)` — налаштувати **опції вибору** (ключ — хвилини, значення — підпис) та значення за замовчуванням для ручного вимкнення.
- `manual(mode?)` — примусово встановити `OFF` або число хвилин (`mode`), без зміни опцій.
- `handler(fn)` — створити обробник (повертає `Handler`).
- Події:
  - `onActivate(cb)`, `onDisable(cb)`, `onLog(cb)`.

Властивості:
- `id` — UID правила менеджера.
- `name` — ім’я (конкатенація `for(...)` через дефіс).
- `for` — масив імен керованих Item’ів.
- `automated` — `true`, якщо `Automator_<name>` у стані `ON`.

### Методи `Handler`
- `dependsOf(...itemNames)` — декларувати залежності та **автоматично** додати тригери `ItemStateChangeTrigger` для них.  
  > Кожний Item, який ви читаєте через `this.get(...)`, **має** бути в `dependsOf(...)` (або входити до `manager.for`), інакше буде помилка.
- `triggers(...openhabTriggers)` — додати будь-які інші тригери.
- `debounce(seconds)` — увімкнути дебаунс; події буферизуються, поки не настане службовий крон-тригер `debounce`.
- `interval(seconds)` — періодичний крон-тригер.
- `log(...args)` — зібрати лог; він буде виведений лише якщо відбулась зміна команд.

#### Контекст усередині `handler(fn)`
`fn(event)` викликається з **Proxy-контекстом**:
- `this.get(name)` — прочитати Item або агрегацію:
  - Підтримуються суфікси:  
    `_<average|minimum|maximum|sum|deviation|changed>_<period>`  
    де `period`: `\d+[smhdw]` (сек/хв/год/дні/тижні).  
  - Типи повернення:
    - `Switch` → `true|false` (ON/OFF)
    - `Contact` → `true|false` (OPEN/CLOSED)
    - `Number`, `Number:<unit>`, `Dimmer`, `Rollershutter` → число
    - інше → сирий `state`
  - Модифікатори quantity:
    - `ItemName_quantity` → сирий `QuantityType` (`quantityState`)
    - `ItemName_float`, `ItemName_int`, `ItemName_symbol` → частини значення з `QuantityType`
    - `ItemName_percent`, `ItemName_tempC`, `ItemName_tempF` → сконвертовані числові значення
- `this.auto(name, command)` — безпечно надіслати команду з анти-петлею.
- Синтаксичний цукор:
  - `this["ItemA"] = true`  ≡  `this.auto("ItemA", true)`
  - `return true/false/number/string/object` з `handler`:
    - boolean/number/string → команда на `manager.name`
    - object `{ ItemA: ..., ItemB: ... }` → масова відправка

---

# Синтаксичний цукор

В середині правил автоматизації доступні геттери для всіх атемів від якиз залежить автоматор або якіми керує, фактично це обгортка до items але дозволяє проконтролювати що всі айтеми правила оголошені вірно в залежностях, ну і трози спростити код.

Якщо айтем, до якого встановлено геттер, персистентний то можна додати суффікс формати _average_5m щоб отримати відповідні дані для айтема. Наразі пдтримані такі суффікси - average|minimum|maximum|deviation|sum|changed

Для `Number:<unit>` айтемів звичайний геттер повертає просте число (`numericState`). Якщо потрібна одиниця виміру або конвертоване значення, використовуйте quantity-модифікатори: наприклад `Outdoor_Temperature_tempC`, `Battery_SOC_percent` або `PV_Irradiance_quantity`.

---

## Приклади

### 1) Керування вентиляцією за CO₂ (із гістерезисом і дебаунсом)
```javascript
automator.for('Vent_Fan')
  .label('Vent — Auto', 'Vent')
  .options({ '30': '30 хв OFF', '120': '2 год OFF' }, '120')
  .handler(function () {
    const co2 = this.Room_CO2_average_5m;
    const fan = this.Vent_Fan;
    if (co2 > 900) return true;
    if (co2 < 750) return false;
    return fan; // утримує поточний стан у "мертвій зоні"
  })
    .dependsOf('Room_CO2')
    .debounce(10)
    .interval(60);
```

Якщо Vent_Fan буде вручну змінено поза алгоритмом (наприклад з інтерфейсу) то автоматизація дуже вимнкута на 120 хвилин, після чого автоматично включиться.

Автоматизація буде виконуватися (обраховувати стан Vent_Fan) при зміні Room_CO2, або кожні 60 секунд, АЛЕ не частіше за 10 секунд (м'який debounce)

### 2) Сцена освітлення за рухом і часом доби
```javascript
automator.for('Hall_Light')
  .handler(function () {
    const motion = this.Hall_Motion;
    const isNight = this.Astro_IsNight; // наприклад, Switch від Astro
    if (motion && isNight) return 60; // Dimmer: 60%
    if (!motion) return 0;
  })
    .dependsOf('Hall_Motion', 'Astro_IsNight')
    .debounce(10);
```

Якщо Hall_Light буде змінено вручну (з інтерфейсу або іншого правила/бондінгу) то автоматизація буде вимкнена на 720 хвилин (дефолтне значення якщо не задані options). В автоматизації присутній м'який debounce на 10 секунд, тобто стан руху буду оновлюватися не частіше за 10 секунд.


---

## UI

Перелік створених автоматизацій з їх поточним станом:

```yml
component: oh-repeater
config:
  cacheSource: false
  fetchMetadata: stateDescription, automator
  filter: =(items.Automator_Heatbeat.state !== null) && true
  for: item
  fragment: true
  groupItem: gAutomator
  sourceType: itemsInGroup
  visible: =(items.Automator_Heatbeat.state !== null)
slots:
  default:
    - component: oh-label-item
      config:
        action: options
        actionItem: =loop.item.name
        after: =('' + items.Automator_Heatbeat.state) && (items[loop.item.name].state ==
          "ON")?'Автоматично':((items[loop.item.name].state ==
          "OFF")?'Вимкнено':('ще '+loop.item.metadata.automator.value))
        icon: =('' + items.Automator_Heatbeat.state) && (items[loop.item.name].state ==
          "ON")?'material:task_alt':((items[loop.item.name].state ==
          "OFF")?'material:stop':'material:pause')
        iconColor: =('' + items.Automator_Heatbeat.state) &&
          (items[loop.item.name].state ==
          "ON")?'green':((items[loop.item.name].state == "OFF")?'red':'orange')
        item: =('' + items.Automator_Heatbeat.state) && loop.item.name
        subtitle: =loop.item.label
        title: =('' + items.Automator_Heatbeat.state) &&
          loop.item.metadata.stateDescription.value?loop.item.metadata.stateDescription.value:loop.item.state

```

![alt text](doc/ui1.png)

Кнопка яка показує кількість автоматизацій які в данним момент на паузі або вимкнені.

```yml
component: f7-button
config:
    class: button-compact
    fill: true
    iconF7: play
    iconSize: 32px
    popupOpen: "#automator"
    text: АВТО
slots:
    default:
    - component: oh-repeater
        config:
        for: counter
        fragment: true
        groupItem: gAutomator
        sourceType: itemsInGroup
        slots:
        default:
            - component: f7-badge
            config:
                color: yellow
                textColor: black
                tooltip: Вимкнені автоматизації
                visible: =(loop.counter_idx == 0) && (loop.counter_source.filter(i =>
                items[i.name].state!='ON').length > 0)
            slots:
                default:
                - component: Label
                    config:
                    text: =loop.counter_source.filter(i => items[i.name].state!='ON').length
```

![alt text](doc/ui2.png)

---

## Налаштування UI-опцій

Метод `.options(map, manual)` приймає:
- `map`: `{ "<хвилини>": "<підпис для UI>" }`
- `manual`: число хвилин (рядок/число), яке використовується як дефолтне при ручному вимкненні.

За замовчуванням пакет додає:
```javascript
.options({
  '60':  actions.Transformation.transform('MAP', 'automation.map', '1HOFF'),
  '720': actions.Transformation.transform('MAP', 'automation.map', '12HOFF'),
  '1440': actions.Transformation.transform('MAP', 'automation.map', '24OFF')
}, '720');
```

---

## Під капотом (що варто знати)

- `autoWindow(seconds)` відфільтровує проміжні позиції двигуна. Бібліотека розпізнає одну відповідну автоматичну команду. Явна команда `STOP` чи нова ціль вмикає ручний режим. Якщо пристрій передає тільки позицію, відрізнити ручний рух у межах цього вікна неможливо.
- За відсутності історичних даних обчислення пропускається. Обробник з `debounce` повторить його на наступному такті. Числовий нуль і логічне `false` є коректними значеннями.
- Для вимкнення «на N хвилин» створюється `setTimeout` і кешується його ID; при рестарті логіки таймер відновлюється з історії persistence (`previousState`).
- У `Automator_Heatbeat` пишеться `Date.now()` як heartbeat.
- Крон-рядки:
  - `0/<sec> * * ? * * *` для `sec < 60`
  - `0 0/<min> * ? * * *` для `60 ≤ sec < 3600`

---

## Усунення несправностей

- Якщо пауза не відновлюється після запуску, перевірте persistence для керуючого Item.
- **`automator handler not depends of <Item>`** — додайте цей Item у `dependsOf(...)`.
- Після активації обробник з `debounce` виконається на найближчому такті. Для подальших обчислень потрібна зміна залежності або періодичний тригер.


---

## Зворотній зв’язок

Пропозиції/питання щодо API, додаткових агрегатів (`median`, `percentile`, тощо) або підтримки складених типів — вітаються.
