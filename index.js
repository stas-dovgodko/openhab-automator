const { rules, items, triggers, cache, actions } = require('openhab');

// ---------- helpers ----------
const UUID = () => Java.type('java.util.UUID').randomUUID().toString();

// Stop only the current evaluation when a requested history sample is missing.
const MISSING_HISTORY = Symbol('missing history');
const isPause = value => Number.isFinite(Number(value)) && Number(value) > 0;

const cronEach = (sec, label) => {
    // Seven-field Quartz expression, starting with seconds.
    if (sec > 0 && sec < 60) return triggers.GenericCronTrigger(`0/${sec} * * ? * * *`, label);
    if (sec >= 60 && sec < 3600) return triggers.GenericCronTrigger(`0 0/${Math.round(sec / 60)} * ? * * *`, label);
    return null;
};

const stateMatchesCommand = (state, command) => {
    if (`${state}` === `${command}`) return true;

    const stateNumber = parseFloat(state);
    const commandNumber = parseFloat(command);
    if (!Number.isNaN(stateNumber) && !Number.isNaN(commandNumber)) {
        return stateNumber === commandNumber;
    }

    return false;
};


class Manager {
    #config;
    #manualValue = 'OFF';
    #autoWindowSeconds = 0;
    #resumeRevision = 0;

    #item;
    #rule;
    #handlers = [];
    #names;

    #callbacks = {};

    get autoWindowSeconds() {
        return this.#autoWindowSeconds;
    }

    constructor(config, ...names) {
        this.#names = names;

        if (!items.existsItem('gAutomator')) {
            items.addItem({
                type: 'Group',
                name: 'gAutomator',
            });
        }

        if (!items.existsItem('Automator_Heatbeat')) {
            items.addItem({
                type: 'Number',
                name: 'Automator_Heatbeat',
            });
        }


        this.#config = Object.assign(config, {
            type: 'String',
            groups: ['gAutomator'],
            metadata: {
                /*automation: {
                    value: null,
                    config: {

                    }
                },
                updated: {
                    value: null,
                    config: {

                    }
                },*/
                stateDescription: {
                    config: {
                        pattern: '%d%%'
                    }
                },
                commandDescription: {
                    config: {
                        pattern: '%d%%'
                    }
                }
            },
            tags: ['Application']
        });

        this.onActivate = function (callback) {
            this.#callbacks.onActivate = callback.bind(this);

            return this;
        };

        this.onDisable = function (callback) {
            this.#callbacks.onDisable = callback.bind(this);

            return this;
        };

        this.onLog = function (callback) {
            this.#callbacks.onLog = callback.bind(this);

            return this;
        };

        this.label = function (label, short) {
            this.#config.label = label;

            if (short !== undefined) {
                this.#config.metadata.stateDescription.value = short;
            }

            if (this.#rule) this.#init();

            return this;
        }

        this.icon = function (icon) {
            this.#config.category = icon;

            if (this.#rule) this.#init();

            return this;
        }

        this.log = function (...args) {
            var logger = log(this.name);

            logger.info(args);

            if (this.#callbacks.onLog) {
                this.#callbacks.onLog.call(this, ...args);
            }
        }
    }

    #init() {
        let item_config = { ...this.#config };
        item_config.name = items.safeItemName(`Automator_${this.name}`);

        let t = [
            cronEach(60),
            triggers.ItemStateChangeTrigger(item_config.name)
        ];

        let equipmentAdded = false;
        for (const name of this.for) {
            if (items.existsItem(name)) {
                // Let openHAB JS assign a unique trigger ID to each controlled item.
                t.push(triggers.ItemStateChangeTrigger(name));
                if (this.#autoWindowSeconds) t.push(triggers.ItemCommandTrigger(name));

                // Add groups from dependent items, but ensure we add at most one
                // semantic "Equipment" group to avoid resulting item belonging
                // to multiple Equipment groups.
                for (const g of items.getItem(name).groupNames) {
                    try {
                        let isEquipment = false;
                        const groupItem = items.existsItem(g) ? items.getItem(g) : null;

                        if (groupItem && groupItem.semantics.isEquipment) {
                            isEquipment = true;
                        }

                        if (isEquipment) {
                            if (!equipmentAdded) {
                                item_config.groups.push(g);
                                equipmentAdded = true;
                            } else {
                                // skip additional equipment groups
                                continue;
                            }
                        } else {
                            item_config.groups.push(g);
                        }

                    } catch (e) {
                        console.warn(`Cannot resolve group ${g} for ${name}: ${e}`);
                        // If anything goes wrong, fall back to adding the group
                        item_config.groups.push(g);
                    }
                }
            }
        }

        const item = items.getItem(item_config.name, true);
        let is_new = false;
        if (item !== null) { // Item already existed
            items.removeItem(item_config.name);
        } else {
            is_new = true;
        }
        this.#item = items.addItem(item_config, true);



        this.#rule = rules.JSRule({
            name: `Automator ${this.name} controller`,
            description: "Set meta auto timer",
            triggers: t,
            execute: (event) => {
                const CACHE_KEY = this.id + '-automator-expire-timeoutId';
                const scheduleResume = (mode, seconds) => {
                    const revision = ++this.#resumeRevision;
                    const timeoutId = setTimeout(() => {
                        // A cancelled timer might already have been queued.
                        if (revision !== this.#resumeRevision) return;
                        cache.private.remove(CACHE_KEY);
                        if (this.#item.state === mode) this.#item.postUpdate('ON');
                    }, Math.max(0, seconds) * 1000);
                    cache.private.put(CACHE_KEY, timeoutId);
                };

                let update = false;
                if (event.eventType === 'time') {
                    // Persistence can restore the mode without a state-change event.
                    for (const h of this.#handlers) h.enabled(this.automated);
                    update = isPause(this.#item.state);
                } else if (this.for.includes(event.itemName)) {
                    this.#controlledEvent(event);
                    return;
                } else if (event.eventType === 'change' && event.itemName === this.#item.name) {
                    const activate = event.newState === 'ON';
                    if (activate && this.#callbacks.onActivate) {
                        this.#callbacks.onActivate.call(this, event);
                    }
                    if ((event.newState === 'OFF' || isPause(event.newState)) && this.#callbacks.onDisable) {
                        this.#callbacks.onDisable.call(this, event);
                    }
                    for (const h of this.#handlers) {
                        h.enabled(activate);
                    }
                    if (cache.private.exists(CACHE_KEY)) {
                        ++this.#resumeRevision;
                        clearTimeout(cache.private.remove(CACHE_KEY));
                    }
                    if (isPause(event.newState)) {
                        update = true;
                        scheduleResume(event.newState, Number(event.newState) * 60);
                    }
                }

                if (update) {
                    const i = this.#item.persistence;
                    // time since last not automated state
                    if (i != null) {
                        let previous_state = i.previousState(false);
                        let ts = previous_state?.timestamp;
                        while (previous_state) {
                            if (previous_state.state !== this.#item.state) {
                                const seconds = Math.max(0, Math.round(ts.getMillisFromNow() / -1000));
                                let elapsed = Math.max(0, Number(this.#item.state) * 60 - seconds);

                                if (!cache.private.exists(CACHE_KEY)) {
                                    scheduleResume(this.#item.state, elapsed);
                                }

                                const hrs = Math.floor(elapsed / 3600);
                                const mins = Math.floor((elapsed % 3600) / 60);
                                const secs = elapsed % 60;

                                if (hrs > 0) {
                                    elapsed = [
                                        hrs.toString().padStart(2, '0'),
                                        'h',
                                        mins.toString().padStart(2, '0'),
                                        'm'
                                    ].join('');
                                } else {
                                    elapsed = [
                                        mins.toString().padStart(2, '0'),
                                        'm'
                                    ].join('');
                                }

                                items.metadata.replaceMetadata(this.#item, 'automator', `${elapsed}`, {
                                    elapsed: `${seconds}`,
                                    ts: ts.toString(),
                                });



                                break;
                            } else {
                                ts = previous_state.timestamp;
                            }

                            // Some persistence providers include the sample at the requested timestamp.
                            const previous = i.persistedState(ts.minusNanos(1000000));
                            if (!previous || !previous.timestamp.isBefore(ts)) break;
                            previous_state = previous;
                        }

                        items.getItem('Automator_Heatbeat').postUpdate(String(Date.now())); // heartbeat

                    }
                }
            },
            tags: ['Automator'],
            id: this.id,
            overwrite: true
        });

        if (is_new) {
            this.#item.sendCommand('OFF');
        }

        return this;
    }

    get id() {
        return (this.#rule !== undefined) ? this.#rule.getUID() : UUID();
    }

    get name() {
        return this.#names.join('-');
    }

    get for() {
        return this.#names;
    }

    get automated() {
        return this.#item.state == 'ON';
    }

    groups(list) {
        this.#config.groups.push(...list);

        if (this.#rule) this.#init();

        return this;
    }

    options(map, manual) {
        let options = "";

        // Built-in options
        for (const [key, value] of Object.entries({
            'ON': actions.Transformation.transform('MAP', 'automation.map', 'ON'),
            'OFF': actions.Transformation.transform('MAP', 'automation.map', 'OFF'),
        })) {
            options = options.concat(key, "=", value, ",");
        };

        for (const [key, value] of Object.entries(map)) {
            options = options.concat(key, "=", value, ",");
        };

        if (options.length > 0) {
            this.#config.metadata.stateDescription.config.options = options.substring(0, options.length - 1);
            this.#config.metadata.commandDescription.config.options = options.substring(0, options.length - 1);
        }

        this.#manualValue = manual.toString();

        if (this.#rule) this.#init();

        return this;
    }

    autoWindow(seconds) {
        this.#autoWindowSeconds = Number(seconds) || 0;

        return this;
    }

    manual(mode) {
        if (mode === undefined) mode = this.#manualValue;

        this.#item.sendCommand((mode === undefined) ? 'OFF' : mode);

        return this;
    }

    manualOverride() {
        if (!this.automated) return this;
        for (const h of this.#handlers) {
            h.enabled(false);
        }

        return this.manual();
    }

    #controlledEvent(event) {
        const key = items.safeItemName(`${this.id}_${event.itemName}_automator`);
        const cached = cache.private.get(key);
        const pending = cached && JSON.parse(cached);
        const now = Math.round(Date.now() / 1000);
        if (event.receivedCommand != null) {
            // Match our command once. STOP or another target overrides a motor in transit.
            if (pending?.awaitingCommand && now <= pending.autoWindowUntil &&
                stateMatchesCommand(event.receivedCommand, pending.command)) {
                pending.awaitingCommand = false;
                cache.private.put(key, JSON.stringify(pending));
                return;
            }
        } else {
            if (event.eventType !== 'change' || ['NULL', 'UNDEF'].includes(event.newState)) return;
            if (pending?.autoWindowUntil && now <= pending.autoWindowUntil) return;
            if (pending && stateMatchesCommand(event.newState, pending.command)) {
                this.#clearAutoCommandCache(key);
                return;
            }
        }

        this.#clearAutoCommandCache(key);
        this.manualOverride();
    }

    #clearAutoCommandCache(cache_name) {
        const timeout_cache_name = `${cache_name}_auto-window-timeoutId`;

        if (cache.private.exists(timeout_cache_name)) {
            clearTimeout(cache.private.remove(timeout_cache_name));
        }

        cache.private.remove(cache_name);
    }

    handler(callback) {


        if (!this.#rule) this.#init();

        let h = new Handler(this, callback);

        this.#handlers.push(h);

        return h;
    }
}

class Handler {
    #callback;
    #manager;
    #rule;
    #ruleTimer;

    #debounce;
    #dependsOf = new Set();
    #triggers = [];
    #logs = [];

    #pooled = false;
    #enabled;


    constructor(manager, callback) {
        this.#callback = callback;
        this.#manager = manager;

        this.dependsOf = this.dependsOf.bind(this);
        this.debounce = this.debounce.bind(this);
        this.interval = this.interval.bind(this);
        this.triggers = this.triggers.bind(this);
        this.log = this.log.bind(this);
        this.get = this.get.bind(this);

        this.#init();
    }

    log(...args)  {
        this.#logs.push(args);
    }

    #init() {
        const rule_id = this.#rule?.getUID?.() ?? UUID();

        if (this.#triggers.length < 1) {
            return this;
        }

        this.#enabled = undefined;
        this.#rule = rules.JSRule({
            name: `Automanager ${this.#manager.name} handle rule`,
            triggers: this.#triggers,
            execute: event => {
                // An event may already be queued when the controller is paused.
                if (!this.#enabled || !this.#manager.automated) return;
                if (this.#debounce > 0) {
                    if (event?.module !== 'debounce') {
                        this.#pooled = event;
                        return;
                    }
                    if (!this.#pooled) return;
                    // Preserve the last triggering event for existing callbacks.
                    if (this.#pooled !== true) event = this.#pooled;
                }

                let h = new Proxy(this, {

                    get(obj, prop) {
                        if (typeof prop === 'symbol') {
                            return obj[prop];
                        }
                        return (prop in obj) ? obj[prop] : obj.get(prop);
                    },
                    set(obj, prop, value) {
                        obj.auto(prop, value);

                        return true;
                    }
                });

                this.#logs = [];
                let callback_return;
                try {
                    callback_return = this.#callback.call(h, event, this);
                } catch (error) {
                    if (error !== MISSING_HISTORY) throw error;
                    // Leave a debounced calculation queued for the next tick.
                    return;
                }

                let changed = false;
                if (typeof callback_return === 'string' || callback_return instanceof String) {
                    changed = this.auto(this.#manager.name, callback_return);
                } else if (typeof callback_return === 'number') {
                    changed = this.auto(this.#manager.name, callback_return);
                } else if (typeof callback_return === 'boolean') {
                    changed = this.auto(this.#manager.name, callback_return);
                } else if (callback_return != null && typeof callback_return === 'object') {
                    for (const [key, value] of Object.entries(callback_return)) {
                        changed = this.auto(key, value) || changed;
                    };
                }

                if (changed && this.#logs?.length) {
                    for(const l of this.#logs) {
                        this.#manager.log(...l);
                    }
                    this.#logs = [];
                }

                this.#pooled = false;
            },
            tags: ['Automator'],
            id: rule_id,
            overwrite: true
        });

        this.enabled(this.#manager.automated);


        return this;
    }



    enabled(state) {
        if (!this.#rule || this.#enabled === state) return;
        rules.setEnabled(this.#rule.getUID(), state);
        this.#enabled = state;
        // Queue the first evaluation on activation without re-entering GraalJS.
        this.#pooled = state && this.#debounce > 0;
    }

    #checkDependency(name) {
        if (!this.#dependsOf.has(name) && !this.#manager.for.includes(name)) {
            throw new Error(`${this.#manager.name} automator handler not depends of ${name}`);
        }
    }

    get(name) {


        let v = undefined;
        let item = undefined;

        if (items.existsItem(name)) {
            v = item = items.getItem(name);
        } else {

            const m = /^(.+)_(average|minimum|maximum|deviation|sum|changed)_(\d+[smhdw])$/.exec(name);
            const q = /^(.+)_(item|raw|quantity|float|int|symbol|percent|tempC|tempF)$/.exec(name);

            if (m) {
                const [ , itemName, method, period ] = m;

                let duration = time.Duration.parse(`PT${period.toUpperCase()}`);

                const since = time.ZonedDateTime.now().minusNanos(duration.toMillis() * 1e6);

                item = items.getItem(itemName);
                this.#checkDependency(itemName);
                if (item.persistence == null) throw MISSING_HISTORY;

                if (method === 'average') {
                    v = item.persistence.averageSince(since);
                } else if (method === 'minimum') {
                    v = item.persistence.minimumSince(since);
                } else if (method === 'maximum') {
                    v = item.persistence.maximumSince(since);
                } else if (method === 'sum') {
                    v = item.persistence.sumSince(since);
                } else if (method === 'deviation') {
                    v = item.persistence.deviationSince(since);
                } else if (method === 'changed') {
                    v = item.persistence.changedSince(since);
                } else {
                    throw new Error(`Unsupported method: ${method}`);
                }
                if (method === 'changed') {
                    if (typeof v !== 'boolean') throw MISSING_HISTORY;
                } else if (!Number.isFinite(typeof v === 'number' ? v : v?.numericState)) {
                    throw MISSING_HISTORY;
                }
            } else if (q) {
                const [ , itemName, type ] = q;

                this.#checkDependency(itemName);
                item = items.getItem(itemName);
                if (type === 'item') return item;
                if (type === 'raw') return item.rawState;
                const quantity = item.quantityState;
                if (quantity == null) return null;
                if (type === 'quantity') return quantity;
                if (type === 'float') {
                    v = quantity.float;
                } else if (type === 'int') {
                    v = quantity.int;
                } else if (type === 'symbol') {
                    v = quantity.symbol;
                } else if (type === 'percent') {
                    v = quantity.toUnit('%').float;
                } else if (type === 'tempC') {
                    v = quantity.toUnit('°C').float;
                } else if (type === 'tempF') {
                    v = quantity.toUnit('F').float;
                } else {
                    throw new Error(`Unsupported type: ${type}`);
                }
            }
        }

        this.#checkDependency(item?.name ?? name);

        if (typeof v === 'boolean') return v;
        if (typeof v === 'number') return v;
        if (typeof v === 'string') return v;

        if (item.type === 'Switch') return v.state === 'ON';
        if (item.type === 'Contact') return v.state === 'OPEN';
        if (item.type.startsWith('Number:')) return v.numericState;
        if (item.type === 'Number') return v.numericState;
        if (item.type === 'Dimmer') return v.numericState;
        if (item.type === 'Rollershutter') return v.numericState;

        return item.state;
    }

    auto(name, command) {
        if (command == null || (typeof command === 'number' && !Number.isFinite(command))) return false;
        let now = Math.round(Date.now() / 1000);
        if (items.existsItem(name)) {
            const cache_name = items.safeItemName(`${this.#manager.id}_${name}_automator`);
            const timeout_cache_name = `${cache_name}_auto-window-timeoutId`;
            let found = cache.private.get(cache_name);
            if (found) {
                const v = JSON.parse(found);
                if (v.ts > now - 5) return;
                // A repeated target during travel must not discard the motor's feedback window.
                if (now <= v.autoWindowUntil && stateMatchesCommand(command, v.command)) return;
            }

            const item = items.getItem(name);
            let str_command = `${command}`;

            if (typeof command === 'boolean' && item.type === 'Switch') str_command = command ? 'ON' : 'OFF';
            if (typeof command === 'boolean' && item.type === 'Contact') str_command = command ? 'OPEN' : 'CLOSED';

            cache.private.put(cache_name, JSON.stringify({
                name: name,
                command: str_command,
                awaitingCommand: this.#manager.autoWindowSeconds > 0,
                ts: now,
                autoWindowUntil: this.#manager.autoWindowSeconds
                    ? now + this.#manager.autoWindowSeconds
                    : undefined
            }));

            if (!item.sendCommandIfDifferent(str_command)) {
                cache.private.remove(cache_name);
                if (cache.private.exists(timeout_cache_name)) {
                    clearTimeout(cache.private.remove(timeout_cache_name));
                }
            } else {
                if (this.#manager.autoWindowSeconds) {
                    if (cache.private.exists(timeout_cache_name)) {
                        clearTimeout(cache.private.remove(timeout_cache_name));
                    }

                    const timeoutId = setTimeout(() => {
                        cache.private.remove(cache_name);
                        cache.private.remove(timeout_cache_name);
                    }, this.#manager.autoWindowSeconds * 1000);

                    cache.private.put(timeout_cache_name, timeoutId);
                }

                return true;
            }
        }
    }

    triggers(...triggers) {
        this.#triggers.push(...triggers);

        if (this.#ruleTimer) {
            clearTimeout(this.#ruleTimer);
        }
        this.#ruleTimer = setTimeout(function() {
            this.#init();
        }.bind(this), 1000);


        return this;
    }

    dependsOf(...names) {
        let t = [];

        for (const name of names) {
            this.#dependsOf.add(name);

            t.push(triggers.ItemStateChangeTrigger(name));
        };

        return this.triggers(...t);
    }

    debounce(seconds) {
        this.#debounce = seconds;

        return this.triggers(cronEach(seconds, 'debounce'));
    }

    interval(seconds) {

        return this.triggers(cronEach(seconds, 'interval'));
    }
}

const tool = {
    for(...names) {
        //
        const m = new Manager({

        }, ...names);

        m
            .options({
                '60': actions.Transformation.transform('MAP', 'automation.map', '1HOFF'),
                '720': actions.Transformation.transform('MAP', 'automation.map', '12HOFF'),
                '1440': actions.Transformation.transform('MAP', 'automation.map', '24OFF')
            }, '720');

        return m;
    }
}


module.exports = new Proxy(tool, {
    get: function (target, prop) {
        return target[prop] || target.for(prop);
    }
});
