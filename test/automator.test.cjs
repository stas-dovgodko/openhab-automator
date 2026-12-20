const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'index.js'), 'utf8');

function setup(initial = 'ON', windowSeconds = 0) {
    const commands = [], logs = [], rules = [], timers = new Map(), memo = new Map();
    const names = windowSeconds ? ['Left', 'Right'] : ['Pump'];
    const mode = 'Automator_' + names.join('_');
    const table = {};
    let seq = 0;
    function add(name, type, state) {
        return table[name] = {
            name, type, state, groupNames: [],
            sendCommand(value) { commands.push([name, value]); },
            sendCommandIfDifferent(value) {
                if (value === this.state) return false;
                this.sendCommand(value);
                return true;
            },
            postUpdate(value) { this.state = value; }
        };
    }
    add(mode, 'String', initial);
    for (const target of names) add(target, windowSeconds ? 'Rollershutter' : 'Switch', windowSeconds ? '0' : 'ON');
    const sensor = add('Temp', 'Number:Temperature', '24 °C');
    sensor.numericState = 24;
    sensor.persistence = { averageSince: () => ({ numericState: 24 }) };
    const items = {
        metadata: { replaceMetadata() {} },
        getItem: name => table[name] ?? null,
        existsItem: name => !!table[name],
        safeItemName: name => name.replace(/-/g, '_'),
        removeItem: name => delete table[name],
        addItem: o => add(o.name, o.type, o.name === mode ? initial : 'NULL')
    };
    const openhab = {
        items,
        actions: { Transformation: { transform: () => '' } },
        cache: { private: {
            exists: k => memo.has(k), put: (k, v) => memo.set(k, v),
            get: k => memo.get(k), remove(k) { const v = memo.get(k); memo.delete(k); return v; }
        } },
        triggers: {
            GenericCronTrigger: (cron, id) => ({ cron, id }),
            ItemCommandTrigger: name => ({ command: name }),
            ItemStateChangeTrigger: name => ({ change: name })
        },
        rules: {
            JSRule(rule) { rules.push(rule); return { getUID: () => rule.id }; },
            setEnabled(id, state) { rules.find(r => r.id === id).enabled = state; }
        }
    };
    const env = {
        module: {}, require(id) { assert.equal(id, 'openhab'); return openhab; },
        Java: { type: () => ({ randomUUID: () => String(++seq) }) },
        log: () => ({ info: msg => logs.push(msg) }),
        time: { Duration: { parse: () => ({ toMillis: () => 60000 }) },
            ZonedDateTime: { now: () => ({ minusNanos: () => 0 }) } },
        console: { log() {}, warn() {}, debug() {} },
        setTimeout(fn, ms, ...args) { timers.set(++seq, { ms, run: () => fn(...args) }); return seq; },
        clearTimeout: id => timers.delete(id)
    };
    vm.runInNewContext(source, env);
    const manager = env.module.exports.for(...names).autoWindow(windowSeconds);
    function init() {
        for (const [id, job] of timers) {
            if (job.ms !== 1000) continue;
            timers.delete(id);
            job.run();
        }
    }
    const emit = event => rules[0].execute(event);
    return {
        manager, init, commands, logs, rules, sensor, timers, table, mode,
        change(name, value) {
            const oldState = table[name].state;
            table[name].state = value;
            emit({ eventType: 'change', itemName: name, oldState, newState: value });
        },
        command(name, value) {
            if (rules[0].triggers.some(t => t.command === name))
                emit({ eventType: 'command', itemName: name, receivedCommand: value });
        },
        minute: () => emit({ eventType: 'time' }),
        run: (module, index = 1) => rules[index].execute({ module })
    };
}

test('manual changes preserve OFF and an existing timed pause', () => {
    for (const mode of ['OFF', '60', 'NULL', 'UNDEF']) {
        const x = setup(mode);
        x.manager.handler(() => false).interval(30);
        x.init();
        x.change('Pump', 'OFF');
        assert.deepEqual(x.commands, []);
    }
});

test('manual override from ON still pauses and queued work cannot act', () => {
    const x = setup();
    x.manager.handler(() => true).interval(30);
    x.init();
    x.change('Pump', 'OFF');
    assert.equal(x.rules[1].enabled, false);
    x.change(x.mode, '720');
    x.run('interval');
    assert.deepEqual(x.commands, [[x.mode, '720']]);
});

test('OFF cancels a pause and a stale timeout cannot restore it', () => {
    const x = setup();
    x.manager.handler(() => false).interval(30);
    x.init();
    x.change(x.mode, '60');
    const [expiry] = x.timers.values();
    x.change(x.mode, 'OFF');
    assert.equal(x.timers.size, 0);
    expiry.run();
    assert.equal(x.table[x.mode].state, 'OFF');
});

test('activation queues one calculation without re-entering the controller', () => {
    const x = setup('OFF');
    let calls = 0;
    x.manager.handler(() => { calls++; }).dependsOf('Temp').debounce(60);
    x.init();
    x.change(x.mode, 'ON');
    assert.equal(calls, 0);
    x.run('debounce');
    x.minute();
    x.run('debounce');
    assert.equal(calls, 1);
    x.run('Temp');
    x.run('Temp');
    x.run('debounce');
    assert.equal(calls, 2);
});

test('silent restore reconciles all handlers without lifecycle side effects', () => {
    const x = setup('NULL');
    let count = 0;
    x.manager.onActivate(() => assert.fail('unexpected activation'));
    x.manager.handler(() => { count++; }).debounce(60);
    x.manager.handler(() => { count++; }).interval(60);
    x.init();
    x.table[x.mode].state = 'ON';
    x.minute();
    assert.ok(x.rules.slice(1).every(r => r.enabled));
    x.run('debounce');
    x.run('interval', 2);
    assert.equal(count, 2);
    x.table[x.mode].state = 'OFF';
    x.minute();
    assert.ok(x.rules.slice(1).every(r => !r.enabled));
});

test('missing history cannot turn into a zero, valid zero still works', () => {
    const x = setup();
    x.manager.handler(function () {
        this.log('cold');
        return this.Temp_average_5m > 10;
    }).dependsOf('Temp').debounce(60);
    x.init();
    for (const value of [null, undefined, { numericState: null }, { numericState: NaN }]) {
        x.sensor.persistence.averageSince = () => value;
        x.run('Temp');
        x.run('debounce');
        assert.deepEqual(x.commands, []);
    }
    x.sensor.persistence.averageSince = () => ({ numericState: 0 });
    x.run('Temp');
    x.run('debounce');
    assert.deepEqual(x.commands, [['Pump', 'OFF']]);
    assert.equal(x.logs.length, 1);
    x.change('Pump', 'OFF');
    assert.equal(x.commands.length, 1);
});

test('null and non-finite results cannot be sent as commands', () => {
    for (const invalid of [NaN, Infinity, null, { Pump: NaN }, { Pump: null }]) {
        const x = setup();
        x.manager.handler(() => invalid).interval(30);
        x.init();
        x.run('interval');
        assert.deepEqual(x.commands, []);
    }
});

test('motor feedback is ignored but an explicit STOP interrupts travel', () => {
    const x = setup('ON', 90);
    x.manager.handler(() => ({ Left: 100, Right: 100 })).interval(60);
    x.init();
    x.run('interval');
    x.command('Left', '100.0');
    x.command('Right', '100');
    x.change('Left', '50');
    x.change('Right', '40');
    assert.equal(x.commands.length, 2);
    x.command('Left', 'STOP');
    assert.deepEqual(x.commands[2], [x.mode, '720']);
    assert.equal(x.rules[1].enabled, false);
});

test('only one matching command per motor is automatic', () => {
    const x = setup('ON', 90);
    x.manager.handler(() => ({ Left: 100 })).interval(60);
    x.init();
    x.run('interval');
    x.command('Left', '100');
    x.command('Left', '100');
    assert.deepEqual(x.commands[1], [x.mode, '720']);
});

test('a valid pause expires once, including after a silent restart', () => {
    const x = setup('60');
    x.manager.handler(() => true).interval(30);
    x.init();
    const earlier = { isBefore: () => true };
    const ts = { getMillisFromNow: () => -300000, minusNanos: () => earlier };
    x.table[x.mode].persistence = {
        previousState: () => ({ state: '60', timestamp: ts }),
        persistedState: () => ({ state: 'ON', timestamp: earlier })
    };
    x.minute();
    const [timer] = x.timers.values();
    assert.equal(timer.ms, 55 * 60000);
    timer.run();
    assert.equal(x.table[x.mode].state, 'ON');
    x.minute();
    assert.ok(x.rules[1].enabled);
});

test('unknown controller state disables work without invoking device callbacks', () => {
    const x = setup();
    x.manager.onDisable(() => assert.fail('unexpected disable')).handler(() => false).interval(30);
    x.init();
    x.change(x.mode, 'UNDEF');
    assert.equal(x.rules[1].enabled, false);
    x.run('interval');
    assert.deepEqual(x.commands, []);
});

test('no data retries on the next debounced tick and false is valid history', () => {
    const x = setup();
    x.manager.handler(function () { return this.Temp_changed_5m; }).dependsOf('Temp').debounce(60);
    x.init();
    x.sensor.persistence.changedSince = () => null;
    x.run('debounce');
    assert.deepEqual(x.commands, []);
    x.sensor.persistence.changedSince = () => false;
    x.run('debounce');
    assert.deepEqual(x.commands, [['Pump', 'OFF']]);
});

test('errors from application handlers remain observable', () => {
    const x = setup();
    x.manager.handler(() => { throw new Error('test failure'); }).interval(30);
    x.init();
    assert.throws(() => x.run('interval'), /test failure/);
});

test('both motor commands are acknowledged, then a different target pauses the pair', () => {
    const x = setup('ON', 90);
    x.manager.handler(() => ({ Left: 100, Right: 100 })).interval(60);
    x.init();
    x.run('interval');
    x.change('Left', '100');
    x.command('Left', '100');
    x.command('Right', '100');
    x.command('Right', '0');
    assert.deepEqual(x.commands, [['Left', '100'], ['Right', '100'], [x.mode, '720']]);
});

test('a cancelled timer cannot shorten a new pause of the same duration', () => {
    const x = setup();
    x.manager.handler(() => true).interval(30);
    x.init();
    x.change(x.mode, '60');
    const [expired] = x.timers.values();
    x.change(x.mode, 'ON');
    x.change(x.mode, '60');
    expired.run();
    assert.equal(x.table[x.mode].state, '60');
    const [active] = x.timers.values();
    active.run();
    assert.equal(x.table[x.mode].state, 'ON');
});

test('no-op state feedback and missing sensor states do not pause automation', () => {
    const x = setup();
    x.manager.handler(() => false).interval(60);
    x.init();
    x.run('interval');
    x.change('Pump', 'OFF');
    x.change('Pump', 'UNDEF');
    assert.deepEqual(x.commands, [['Pump', 'OFF']]);
    assert.equal(x.rules[1].enabled, true);
});

test('debounce forwards the last real event and a clean activation uses the cron event', () => {
    const x = setup();
    const events = [];
    x.manager.handler(event => { events.push(event.module); }).dependsOf('Temp').debounce(60);
    x.init();
    x.run('debounce');
    x.run('first');
    x.run('last');
    x.run('debounce');
    assert.deepEqual(events, ['debounce', 'last']);
});

test('numeric getters, explicit quantities and this.get agree', () => {
    const x = setup();
    x.sensor.quantityState = { float: 24, toUnit: unit => ({ float: unit === '°C' ? 24 : NaN }) };
    x.manager.handler(function () {
        assert.equal(this.get('Temp'), 24);
        assert.equal(this.Temp, 24);
        assert.equal(this.Temp_average_5m, 24);
        assert.equal(this.Temp_quantity, x.sensor.quantityState);
        assert.equal(this.Temp_tempC, 24);
        assert.equal(this.Pump_item, x.table.Pump);
        assert.equal(this.Pump_quantity, null);
    }).dependsOf('Temp');
    x.init();
    x.run('Temp');
});

test('modifiers enforce dependencies even when returning an Item directly', () => {
    const x = setup();
    x.manager.handler(function () { return this.Temp_item; }).interval(30);
    x.init();
    assert.throws(() => x.run('interval'), /not depends of Temp/);
});
