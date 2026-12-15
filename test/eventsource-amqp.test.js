import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import EventSourceAMQP, { DEFAULT_WATCH_ENTRY_LIMIT } from '../lib/eventsource-amqp.js';
import { captureConsole, tick } from './helpers.js';

// a fake RabbitMQ: one channel wrapper with setups, bindings of the (single) queue and topic routing
function fakeBroker() {
  const bindings = new Map();
  const setups = new Set();
  const errorListeners = [];
  let consumer;
  const queue = { queue: 'q' };
  const channel = {
    assertQueue: mock.fn(async (name, options) => {
      assert.match(name, /^cache-[0-9a-f-]{36}$/);
      assert.equal(options.exclusive, true);
      return queue;
    }),
    consume: mock.fn(async (_queue, fn) => {
      consumer = fn;
    }),
    async bindQueue(_name, exchange, key) {
      assert.equal(exchange, 'publicAPI');
      bindings.set(key, (bindings.get(key) ?? 0) + 1);
    },
    async unbindQueue(name, exchange, key) {
      assert.equal(name, 'q');
      assert.equal(exchange, 'publicAPI');
      bindings.delete(key);
    },
    on: (event, listener) => {
      assert.equal(event, 'error');
      errorListeners.push(listener);
    },
  };
  const wrapper = {
    addSetup: mock.fn(async (setup) => {
      setups.add(setup);
      await setup(channel);
    }),
    removeSetup: mock.fn(async (setup, teardown) => {
      setups.delete(setup);
      await teardown(channel);
    }),
    ack: mock.fn(),
  };
  const matches = (pattern, key) => {
    const parts = pattern.split('.');
    const keyParts = key.split('.');
    return parts.every((part, i) => part === '#' || part === keyParts[i]);
  };
  const publish = (shortID, modelTitle, entryID, type = 'entryUpdated') => {
    const routingKey = `${shortID}.${modelTitle}.${entryID}.${type}`;
    if ([...bindings.keys()].some((pattern) => matches(pattern, routingKey))) {
      consumer({
        content: Buffer.from(JSON.stringify({ modelTitle, entryID })),
        properties: { type },
        fields: { routingKey },
      });
      return true;
    }
    return false;
  };
  // re-run all setups like amqp-connection-manager does after a reconnect
  const reconnect = async () => {
    bindings.clear();
    for (const setup of setups) {
      await setup(channel);
    }
  };
  return { wrapper, channel, bindings, setups, errorListeners, publish, reconnect };
}

const events = (source) => {
  const received = [];
  source.eventEmitter.on('entryUpdated', (event) => received.push(event));
  return received;
};

describe('eventsource-amqp.js', () => {
  it('watching without channel throws', async () => {
    const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01' });
    await assert.rejects(source.watchModel('m'), /missing AMQP Channel and Queue/);
  });

  it('sets up the queue and consumes it', async () => {
    const broker = fakeBroker();
    const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01', rabbitMQChannel: broker.wrapper });
    await tick();
    assert.equal(broker.channel.assertQueue.mock.callCount(), 1);
    assert.equal(broker.channel.consume.mock.callCount(), 1);
    assert.match(source.queueName, /^cache-/);
  });

  it('emits channelOpen, also to sources joining later', async () => {
    const broker = fakeBroker();
    const first = new EventSourceAMQP({ dataManagerShortID: 'a', rabbitMQChannel: broker.wrapper });
    const opened = [];
    first.eventEmitter.on('channelOpen', () => opened.push('first'));
    await tick();
    const second = new EventSourceAMQP({ dataManagerShortID: 'b', rabbitMQChannel: broker.wrapper });
    second.eventEmitter.on('channelOpen', () => opened.push('second'));
    await tick();
    await broker.reconnect();
    await tick();
    assert.deepEqual(opened, ['first', 'second', 'first', 'second']);
  });

  it('setting the same channel again changes nothing', async () => {
    const broker = fakeBroker();
    const source = new EventSourceAMQP({ dataManagerShortID: 'a', rabbitMQChannel: broker.wrapper });
    const { queueName } = source;
    source.rabbitMQChannel = broker.wrapper;
    assert.equal(source.queueName, queueName);
    assert.equal(broker.wrapper.addSetup.mock.callCount(), 1);
  });

  describe('watchModel', () => {
    it('event is fired and message acked', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01', rabbitMQChannel: broker.wrapper });
      const received = events(source);
      await source.watchModel('test1');
      assert.ok(broker.publish('abcdef01', 'test1', 'myentry', 'mytype'));
      assert.deepEqual(received, [{ type: 'mytype', modelTitle: 'test1', entryID: 'myentry' }]);
      assert.equal(broker.wrapper.ack.mock.calls[0].arguments[0].properties.type, 'mytype');
    });

    it('events of other models are not delivered', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01', rabbitMQChannel: broker.wrapper });
      const received = events(source);
      await source.watchModel('test1');
      assert.equal(broker.publish('abcdef01', 'test2', 'myentry'), false);
      assert.deepEqual(received, []);
    });

    it('duplicate watchModel binds once', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01', rabbitMQChannel: broker.wrapper });
      await source.watchModel('test1');
      await source.watchModel('test1');
      assert.deepEqual([...broker.bindings], [['abcdef01.test1.#', 1]]);
    });
  });

  describe('watchEntry', () => {
    it('only the watched entry is delivered', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01', rabbitMQChannel: broker.wrapper });
      const received = events(source);
      await source.watchEntry('test3', 'watchedE');
      await source.watchEntry('test3', 'watchedE');
      broker.publish('abcdef01', 'test3', 'watchedE');
      broker.publish('abcdef01', 'test3', 'notwatchedE');
      broker.publish('abcdef01', 'test2', 'watchedE');
      assert.deepEqual(received, [{ type: 'entryUpdated', modelTitle: 'test3', entryID: 'watchedE' }]);
      assert.deepEqual([...broker.bindings.keys()], ['abcdef01.test3.watchedE.#']);
    });

    it('watchEntry after watchModel adds no binding, but works', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01', rabbitMQChannel: broker.wrapper });
      const received = events(source);
      await source.watchModel('test1');
      await source.watchEntry('test1', 'watchedE');
      assert.deepEqual([...broker.bindings.keys()], ['abcdef01.test1.#']);
      broker.publish('abcdef01', 'test1', 'watchedE');
      assert.equal(received.length, 1);
    });

    it('watchModel replaces and unbinds the entry bindings', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'abcdef01', rabbitMQChannel: broker.wrapper });
      const received = events(source);
      await source.watchEntry('test4', 'watchedE');
      await source.watchModel('test4');
      assert.deepEqual([...broker.bindings.keys()], ['abcdef01.test4.#']);
      broker.publish('abcdef01', 'test4', 'other');
      assert.equal(received.length, 1);
    });
  });

  describe('many watched entries of one model', () => {
    it('switches to one model binding and still delivers only watched entries', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({
        dataManagerShortID: 'abcdef01',
        rabbitMQChannel: broker.wrapper,
        watchEntryLimit: 3,
      });
      const received = events(source);
      for (const id of ['e1', 'e2', 'e3']) {
        await source.watchEntry('consent', id);
      }
      assert.equal(broker.bindings.size, 3);
      await source.watchEntry('consent', 'e4');
      assert.deepEqual([...broker.bindings.keys()], ['abcdef01.consent.#']);
      assert.equal(broker.setups.size, 2);
      await source.watchEntry('consent', 'e5');
      for (const id of ['e1', 'e4', 'e5', 'unwatched']) {
        broker.publish('abcdef01', 'consent', id, 'entryUpdated');
      }
      broker.publish('abcdef01', 'consent', 'new', 'entryCreated');
      assert.deepEqual(
        received.map(({ entryID }) => entryID),
        ['e1', 'e4', 'e5'],
      );
    });

    it('a later watchModel takes over the model binding', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({
        dataManagerShortID: 'abcdef01',
        rabbitMQChannel: broker.wrapper,
        watchEntryLimit: 1,
      });
      const received = events(source);
      await source.watchEntry('m', 'a');
      await source.watchEntry('m', 'b');
      await source.watchModel('m');
      assert.deepEqual([...broker.bindings], [['abcdef01.m.#', 1]]);
      broker.publish('abcdef01', 'm', 'unwatched');
      assert.equal(received.length, 1);
    });

    it('defaults to 100 entries', () => {
      assert.equal(DEFAULT_WATCH_ENTRY_LIMIT, 100);
    });
  });

  describe('shared queue', () => {
    it('all event sources of a channel share one queue and one error listener', async () => {
      const broker = fakeBroker();
      const sources = ['aaaaaaa1', 'aaaaaaa2', 'aaaaaaa3'].map(
        (dataManagerShortID) => new EventSourceAMQP({ dataManagerShortID, rabbitMQChannel: broker.wrapper }),
      );
      await tick();
      assert.equal(new Set(sources.map((source) => source.queueName)).size, 1);
      assert.equal(broker.channel.consume.mock.callCount(), 1);
      assert.equal(broker.errorListeners.length, 1);
    });

    it('routes by data manager and acks each message once', async () => {
      const broker = fakeBroker();
      const one = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: broker.wrapper });
      const two = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa2', rabbitMQChannel: broker.wrapper });
      const [receivedOne, receivedTwo] = [events(one), events(two)];
      await one.watchModel('club');
      await two.watchModel('club');
      broker.publish('aaaaaaa1', 'club', 'x');
      assert.equal(receivedOne.length, 1);
      assert.equal(receivedTwo.length, 0);
      assert.equal(broker.wrapper.ack.mock.callCount(), 1);
    });

    it('two caches of the same data manager each get what they watch', async () => {
      const broker = fakeBroker();
      const lists = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: broker.wrapper });
      const entries = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: broker.wrapper });
      const [receivedLists, receivedEntries] = [events(lists), events(entries)];
      await lists.watchModel('club');
      await entries.watchEntry('club', 'mine');
      broker.publish('aaaaaaa1', 'club', 'other');
      broker.publish('aaaaaaa1', 'club', 'mine');
      assert.deepEqual(
        receivedLists.map(({ entryID }) => entryID),
        ['other', 'mine'],
      );
      assert.deepEqual(
        receivedEntries.map(({ entryID }) => entryID),
        ['mine'],
      );
      assert.equal(broker.wrapper.ack.mock.callCount(), 2);
    });

    it('a binding stays until its last user is gone', async () => {
      const broker = fakeBroker();
      const one = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: broker.wrapper });
      const two = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: broker.wrapper });
      const received = events(two);
      await one.watchEntry('club', 'x');
      await two.watchEntry('club', 'x');
      assert.deepEqual([...broker.bindings], [['aaaaaaa1.club.x.#', 1]]);
      await one.watchModel('club');
      assert.ok(broker.bindings.has('aaaaaaa1.club.x.#'));
      broker.publish('aaaaaaa1', 'club', 'x');
      assert.equal(received.length, 1);
      await two.watchModel('club');
      assert.deepEqual([...broker.bindings.keys()], ['aaaaaaa1.club.#']);
    });

    it('bindings come back after a reconnect', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: broker.wrapper });
      await source.watchModel('club');
      await source.watchEntry('region', 'r1');
      await broker.reconnect();
      assert.deepEqual([...broker.bindings.keys()].sort(), ['aaaaaaa1.club.#', 'aaaaaaa1.region.r1.#']);
    });

    it('moving to another channel moves the bindings', async () => {
      const [first, second] = [fakeBroker(), fakeBroker()];
      const source = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: first.wrapper });
      const received = events(source);
      await source.watchModel('club');
      await source.watchEntry('region', 'r1');
      source.rabbitMQChannel = second.wrapper;
      await tick();
      assert.equal(first.bindings.size, 0);
      assert.deepEqual([...second.bindings.keys()].sort(), ['aaaaaaa1.club.#', 'aaaaaaa1.region.r1.#']);
      assert.equal(first.publish('aaaaaaa1', 'club', 'x'), false);
      second.publish('aaaaaaa1', 'club', 'x');
      assert.equal(received.length, 1);
    });

    it('messages without routing key go to every event source that watches them', async () => {
      const broker = fakeBroker();
      const source = new EventSourceAMQP({ dataManagerShortID: 'aaaaaaa1', rabbitMQChannel: broker.wrapper });
      const received = events(source);
      await source.watchModel('club');
      const [[consume]] = broker.channel.consume.mock.calls.map((call) => [call.arguments[1]]);
      consume({ content: Buffer.from('{"modelTitle":"club","entryID":"x"}'), properties: { type: 't' } });
      assert.equal(received.length, 1);
    });
  });

  describe('error handling', () => {
    const consumerOf = (broker) => broker.channel.consume.mock.calls[0].arguments[1];

    it('logs unparsable messages and still acks', async (t) => {
      const errors = captureConsole(t);
      const broker = fakeBroker();
      new EventSourceAMQP({ dataManagerShortID: 'a', rabbitMQChannel: broker.wrapper });
      await tick();
      consumerOf(broker)({ content: Buffer.from('nope'), properties: {} });
      assert.match(errors.mock.calls[0].arguments[0], /Could not parse event/);
      assert.equal(broker.wrapper.ack.mock.callCount(), 1);
    });

    it('ack errors are logged, channel ended only warns', async (t) => {
      const errors = captureConsole(t);
      const warnings = captureConsole(t, 'warn');
      const broker = fakeBroker();
      new EventSourceAMQP({ dataManagerShortID: 'a', rabbitMQChannel: broker.wrapper });
      await tick();
      let failure = new Error('Channel ended, no reply will be forthcoming');
      broker.wrapper.ack = () => {
        throw failure;
      };
      const message = { content: Buffer.from('{}'), properties: {} };
      consumerOf(broker)(message);
      assert.equal(warnings.mock.callCount(), 1);
      failure = new Error('other');
      consumerOf(broker)(message);
      assert.equal(errors.mock.calls.at(-1).arguments[0].message, 'Could not ack message: other');
    });

    it('logs setup, bind, remove and channel errors', async (t) => {
      const errors = captureConsole(t);
      let channelErrorListener;
      const failingChannel = {
        assertQueue: async () => {
          throw new Error('assert failed');
        },
        bindQueue: async () => {},
        on: (_event, listener) => {
          channelErrorListener = listener;
        },
      };
      const source = new EventSourceAMQP({
        dataManagerShortID: 'a',
        rabbitMQChannel: {
          addSetup: async (setup) => {
            await setup(failingChannel);
            throw new Error('setup failed');
          },
          removeSetup: async () => {
            throw new Error('remove failed');
          },
        },
      });
      await source.watchEntry('m', 'e');
      await source.watchModel('m');
      await tick();
      channelErrorListener(new Error('Channel ended'));
      channelErrorListener(new Error('other channel error'));
      const messages = errors.mock.calls.map((call) => String(call.arguments[0]?.message ?? call.arguments[0]));
      for (const expected of [
        'assert failed',
        'Error adding setup to channelWrapper: setup failed',
        'Error binding queue for entry: assert failed',
        'Error adding setup for entry to channelWrapper: setup failed',
        'Error binding queue for model: assert failed',
        'Could not remove setup in DMCache: remove failed',
        'Channel ended in DMCache: Channel ended',
        'other channel error',
      ]) {
        assert.ok(messages.includes(expected), `${expected} in ${JSON.stringify(messages)}`);
      }
    });

    it('logs unbind errors', async (t) => {
      const errors = captureConsole(t);
      const broker = fakeBroker();
      broker.channel.unbindQueue = async () => {
        throw new Error('unbind failed');
      };
      const source = new EventSourceAMQP({ dataManagerShortID: 'a', rabbitMQChannel: broker.wrapper });
      await source.watchEntry('m', 'e');
      await source.watchModel('m');
      const messages = errors.mock.calls.map((call) => call.arguments[0].message);
      assert.ok(messages.includes('Could not unbind queue in DMCache: unbind failed'));
    });
  });
});
