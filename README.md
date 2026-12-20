# Automator (openHAB JS)

**Languages:** [English](README.md) · [Українська](README.uk.md)

A utility toolkit for building **automation controllers** in openHAB (JS Scripting). The package creates a control Item `Automator_<name>` for one or more of your Items, supports a **manual override** of automation for N minutes with auto-restore, debouncing, periodic triggers, safe command dispatch, and a convenient rules API.

The package lets you write openHAB JS rules that build **automations** which compute the state of target Items from source Items. If a target Item is changed outside the automation rule, the rule pauses for a configured time. The Automator also provides **syntactic sugar** to keep rules concise.

---

## Upgrading from 0.9.1 to 0.10.0

**Check temperature and power rules before updating.** A `Number:<unit>` getter and its numeric history aggregates now return plain numbers. Replace `this.Temp.float` with `this.Temp` and `this.Temp_average_5m.float` with `this.Temp_average_5m`. Use `this.Temp_quantity` for the unit-aware object or `this.Temp_tempC` for a Celsius value. Declare `Temp` in `dependsOf`.

Manual override follows actual state changes. For motors, call `.autoWindow(90)` before adding handlers to ignore intermediate travel reports for 90 seconds while still accepting explicit commands. A manual change preserves an existing pause or permanent `OFF`.

Enabling a debounced handler queues a calculation for its next tick. Handlers without debounce wait for their regular triggers. If a history sample is missing, the handler skips the rest of that evaluation. Read dependencies before issuing commands.

Run `npm test` with Node.js 22 or later for the isolated tests. The tests need no openHAB connection.

## Features

- Automatic creation of:
  - Group `gAutomator`
  - Number `Automator_Heatbeat` (heartbeat)
  - String `Automator_<name>` with options `ON / OFF / N minutes`
- Enable/disable automation and **temporarily disable** for N minutes (then auto-return to `ON`).
- Handlers (**Handler**) with:
  - `dependsOf()` — declare dependencies and auto-generate state-change triggers.
  - `triggers()` — arbitrary triggers (including system ones).
  - `debounce(seconds)` — soft debounce powered by a cron timer.
  - `interval(seconds)` — periodic invocation.
  - `log()` — accumulate logs and print them only when commands actually change.
- Safe command dispatch `auto(name, command)` with **loop protection** (cache marks for 5 s).
- Convenient state and persistence aggregations via `get(name)`:
  - `ItemName_average_5m`, `…_minimum_1h`, `…_maximum_24h`, `…_sum_1d`, `…_deviation_30m`, `…_changed_10m`.
  - Quantity modifiers: `ItemName_quantity`, `…_float`, `…_int`, `…_symbol`, `…_percent`, `…_tempC`, `…_tempF`.
- Lifecycle callbacks: `onActivate()`, `onDisable()`, `onLog()`.

---

## Limitations

- One automation per Item. Multiple automations for the same Item will conflict.
- Persistence must be configured in OH for all members of group `gAutomator`. The group itself is created automatically when the first automation is created.

Example `influxdb.persist`:

```
gAutomator* : strategy = everyChange, restoreOnStartup
```

---

## Requirements

- openHAB 4.x with **JS Scripting** (`openhab-js`).
- **Persistence** enabled (MapDB/JDBC/InfluxDB etc.) for aggregations and history.
- **Transformation** add-on + `automation.map` file in `${OPENHAB_CONF}/transform/`.

Example `automation.map` (localize to your UI):

```
ON=Automatic
OFF=Disabled
1HOFF=OFF for 1 h
12HOFF=OFF for 12 h
24OFF=OFF for 24 h
```

---

## Installation

Place the module file somewhere available to `require()` and import it:

```javascript
const automator = require('openhab-automator'); // or a relative path to the file
```

---

## Quick Start

```javascript
const { rules, triggers } = require('openhab');
const automator = require('openhab-automator');

// Create an automator for the kitchen light
const m = automator.for('Kitchen_Light')
  .label('Kitchen Light — Auto', 'Kitchen')
  // Custom options (minutes -> label)
  .options({ 
    '30': '30 min OFF',
    '120': '2 h OFF',
    '720': '12 h OFF'
  }, '120')                 // default manual OFF duration (minutes)
  .onActivate(() => {
    console.log('Kitchen auto: ON');
  })
  .onDisable(() => {
    console.log('Kitchen auto: OFF');
  });

// Logic: turn on if there is motion and it’s dark; turn off if no motion
m.handler(function (event) {
  const motion = this.Kitchen_Motion;
  const lux = this.Kitchen_Lux_average_5m; // persistence average over 5 minutes
  if (motion && lux < 50) return true;     // ON for Switch
  if (!motion) return false;               // OFF
})
  .dependsOf('Kitchen_Motion', 'Kitchen_Lux') // declare dependencies
  .debounce(5)                               // soft debounce 5 s
  .interval(60)                              // check every minute
  .triggers(triggers.SystemStartlevelTrigger(100)); // custom trigger
```

After startup the module creates `Automator_Kitchen_Light`.  
- `ON` — automation active.  
- `OFF` — automation fully disabled.  
- A number (e.g., `120`) — **disable for 120 minutes**, then auto-return to `ON`.

---

## Concepts

### Control Item
`Automator_<name>` joins the groups of the respective controlled Items to inherit UI visibility.  
Changing `Automator_<name>`:
- `ON` → enable all `Handler`s.
- `OFF` → disable all `Handler`s.
- `N` (minutes) → disable for N minutes and schedule auto-return to `ON`.

During operation the Item receives `automator` metadata with a time estimate.

### Manual commands
While the manager is `ON`, a manual change starts the configured pause. Changes during `OFF` or an existing pause preserve that mode and deadline.

---

## API

### Create a manager

```javascript
const m = automator.for('ItemA', 'ItemB', ...);
```

Alternative (thanks to Proxy export):

```javascript
const m = automator.ItemA; // same as for('ItemA')
```

### `Manager` methods
- `label(label, short?)` — label and short value for the UI.
- `groups(string[])` — add groups to `Automator_<name>`.
- `options(map, manualDefault)` — configure **selection options** (key — minutes, value — label) and default duration for manual disable.
- `manual(mode?)` — force `OFF` or a number of minutes (`mode`) without changing options.
- `handler(fn)` — create a handler (returns `Handler`).
- Events:
  - `onActivate(cb)`, `onDisable(cb)`, `onLog(cb)`.

Properties:
- `id` — the manager rule UID.
- `name` — name (concatenation of `for(...)` with dashes).
- `for` — array of controlled Item names.
- `automated` — `true` if `Automator_<name>` is `ON`.

### `Handler` methods
- `dependsOf(...itemNames)` — declare dependencies and **automatically** add `ItemStateChangeTrigger`s for them.  
  > Every Item you read via `this.get(...)` **must** be listed in `dependsOf(...)` (or be in `manager.for`), otherwise an error is thrown.
- `triggers(...openhabTriggers)` — add any other triggers.
- `debounce(seconds)` — enable debounce; events are pooled until the service cron trigger `debounce` fires.
- `interval(seconds)` — periodic cron trigger.
- `log(...args)` — collect a log; printed only if a command actually changed.

#### Context inside `handler(fn)`
`fn(event)` is called with a **Proxy** context:
- `this.get(name)` — read an Item or aggregation:
  - Suffixes supported:  
    `_<average|minimum|maximum|sum|deviation|changed>_<period>`  
    where `period`: `\d+[smhdw]` (seconds/minutes/hours/days/weeks).  
  - Return types:
    - `Switch` → `true|false` (ON/OFF)
    - `Contact` → `true|false` (OPEN/CLOSED)
    - `Number`, `Number:<unit>`, `Dimmer`, `Rollershutter` → number
    - others → raw `state`
  - Quantity modifiers:
    - `ItemName_quantity` → raw `QuantityType` (`quantityState`)
    - `ItemName_float`, `ItemName_int`, `ItemName_symbol` → value parts from `QuantityType`
    - `ItemName_percent`, `ItemName_tempC`, `ItemName_tempF` → converted numeric values
- `this.auto(name, command)` — safely send a command with loop protection.
- Syntactic sugar:
  - `this["ItemA"] = true`  ≡  `this.auto("ItemA", true)`
  - `return true/false/number/string/object` from the handler:
    - boolean/number/string → command for `manager.name`
    - object `{ ItemA: ..., ItemB: ... }` → batch commands

---

# Syntactic Sugar

Inside automation rules, getters are available for all Items the automator depends on or controls. This is essentially a wrapper over `items` that verifies every Item used by the rule is properly declared in dependencies — and slightly simplifies the code.

If an Item is persisted, you can append a suffix like `_average_5m` to obtain the corresponding aggregation. Supported suffixes: `average | minimum | maximum | deviation | sum | changed`.

For `Number:<unit>` Items, the default getter returns a plain number (`numericState`). Use quantity modifiers when the unit or converted value matters, for example `Outdoor_Temperature_tempC`, `Battery_SOC_percent`, or `PV_Irradiance_quantity`.

---

## Examples

### 1) Ventilation control by CO₂ (with hysteresis and debounce)
```javascript
automator.for('Vent_Fan')
  .label('Vent — Auto', 'Vent')
  .options({ '30': '30 min OFF', '120': '2 h OFF' }, '120')
  .handler(function () {
    const co2 = this.Room_CO2_average_5m;
    const fan = this.Vent_Fan;
    if (co2 > 900) return true;
    if (co2 < 750) return false;
    return fan; // hold the current state within the dead zone
  })
    .dependsOf('Room_CO2')
    .debounce(10)
    .interval(60);
```

If `Vent_Fan` is changed manually outside the algorithm (e.g., from the UI), the automation will be **disabled for 120 minutes**, after which it will automatically re-enable.

The automation will execute (compute the state of `Vent_Fan`) on `Room_CO2` changes or every 60 seconds, BUT not more often than every 10 seconds (soft debounce).

### 2) Lighting scene by motion and time of day
```javascript
automator.for('Hall_Light')
  .handler(function () {
    const motion = this.Hall_Motion;
    const isNight = this.Astro_IsNight; // e.g., a Switch from Astro
    if (motion && isNight) return 60; // Dimmer: 60%
    if (!motion) return 0;
  })
    .dependsOf('Hall_Motion', 'Astro_IsNight')
    .debounce(10);
```

If `Hall_Light` is changed manually (from the UI or another rule/binding), the automation will be disabled for **720 minutes** (the default when `options` aren’t set). A soft 10-second debounce is active, so motion updates are applied no more frequently than every 10 seconds.

---

## UI

A list of created automations with their current state:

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
          "ON")?'Automatic':((items[loop.item.name].state ==
          "OFF")?'Disabled':('left '+loop.item.metadata.automator.value))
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

A button that shows how many automations are currently paused or disabled:

```yml
component: f7-button
config:
  class: button-compact
  fill: true
  iconF7: play
  iconSize: 32px
  popupOpen: "#automator"
  text: AUTO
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
              tooltip: Disabled automations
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

## Configuring UI Options

The `.options(map, manual)` method accepts:
- `map`: `{ "<minutes>": "<label for UI>" }`
- `manual`: number of minutes (string/number) used as the default manual disable duration.

By default the package adds:
```javascript
.options({
  '60':  actions.Transformation.transform('MAP', 'automation.map', '1HOFF'),
  '720': actions.Transformation.transform('MAP', 'automation.map', '12HOFF'),
  '1440': actions.Transformation.transform('MAP', 'automation.map', '24OFF')
}, '720');
```

---

## Under the Hood (good to know)

- `autoWindow(seconds)` filters intermediate motor positions. One matching command is recognized as automatic. Explicit commands such as `STOP` or a new target still trigger manual override. A device reporting only positions cannot distinguish a manual move during this window.
- Missing history skips that evaluation. A debounced handler retries on its next tick. Numeric zero and a false change flag are valid.
- The controller reconciles handler enablement every minute if persistence restored the mode silently.
- Disabling “for N minutes” creates a `setTimeout` whose ID is cached; on logic restart the timer is restored from persistence history (`previousState`).
- `Automator_Heatbeat` receives `Date.now()` as a heartbeat.
- Cron expressions:
  - `0/<sec> * * ? * * *` for `sec < 60`
  - `0 0/<min> * ? * * *` for `60 ≤ sec < 3600`

---

## Troubleshooting

- If a timed pause cannot be restored, check persistence for the controller Item.
- **`automator handler not depends of <Item>`** — add this Item to `dependsOf(...)`.
- Enabling a debounced handler queues one evaluation. Later evaluations require a dependency change or an interval trigger.

---

## Feedback

Suggestions/questions about the API, additional aggregates (`median`, `percentile`, etc.), or support for compound types are welcome.
