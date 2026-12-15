import EventEmitter from 'node:events';
import { randomUUID } from 'node:crypto';

const EXCHANGE = 'publicAPI';
export const DEFAULT_WATCH_ENTRY_LIMIT = 100;

const logError = (prefix) => (error) => {
  Object.assign(error, { message: `${prefix}: ${error.message}` });
  console.error(error);
};

/**
 * One exclusive queue per channel wrapper, shared by all DMCaches on it. Bindings are reference counted,
 * each message is acked once and handed to the event sources of its data manager, which filter by what they watch.
 */
class SharedQueue {
  static #byWrapper = new WeakMap();

  static for(channelWrapper) {
    let queue = SharedQueue.#byWrapper.get(channelWrapper);
    if (!queue) {
      queue = new SharedQueue(channelWrapper);
      SharedQueue.#byWrapper.set(channelWrapper, queue);
    }
    return queue;
  }

  #wrapper;
  #sources = new Set();
  #bindings = new Map();
  #open = false;
  name = `cache-${randomUUID()}`;

  constructor(channelWrapper) {
    this.#wrapper = channelWrapper;
    this.#wrapper
      .addSetup((channel) => {
        channel
          .assertQueue(this.name, { exclusive: true })
          .then((queue) => {
            this.#open = true;
            for (const source of this.#sources) {
              source.eventEmitter.emit('channelOpen');
            }
            return channel.consume(queue.queue, (message) => this.dispatch(message));
          })
          .catch((error) => console.error(error));
        channel.on('error', (error) => {
          if (error.message.includes('Channel ended')) {
            Object.assign(error, { message: `Channel ended in DMCache: ${error.message}` });
          }
          console.error(error);
        });
      })
      .catch(logError('Error adding setup to channelWrapper'));
  }

  join(source) {
    this.#sources.add(source);
    if (this.#open) {
      setImmediate(() => source.eventEmitter.emit('channelOpen'));
    }
  }

  leave(source) {
    this.#sources.delete(source);
  }

  bind(routingKey, label) {
    const binding = this.#bindings.get(routingKey);
    if (binding) {
      binding.count += 1;
      return;
    }
    const setup = async (channel) => {
      try {
        await Promise.all([
          channel.assertQueue(this.name, { exclusive: true }),
          channel.bindQueue(this.name, EXCHANGE, routingKey),
        ]);
      } catch (error) {
        logError(`Error binding queue for ${label}`)(error);
      }
    };
    this.#bindings.set(routingKey, { count: 1, setup });
    this.#wrapper.addSetup(setup).catch(logError(`Error adding setup for ${label} to channelWrapper`));
  }

  async unbind(routingKey) {
    const binding = this.#bindings.get(routingKey);
    binding.count -= 1;
    if (binding.count > 0) {
      return;
    }
    this.#bindings.delete(routingKey);
    try {
      await this.#wrapper.removeSetup(binding.setup, async (channel) => {
        const queue = await channel.assertQueue(this.name, { exclusive: true });
        await channel
          .unbindQueue(queue.queue, EXCHANGE, routingKey)
          .catch(logError('Could not unbind queue in DMCache'));
      });
    } catch (error) {
      logError('Could not remove setup in DMCache')(error);
    }
  }

  dispatch(message) {
    try {
      const { modelTitle, entryID } = JSON.parse(message.content.toString());
      const { type } = message.properties;
      const shortID = message.fields?.routingKey?.split('.')[0];
      for (const source of this.#sources) {
        if (shortID === undefined || source.dataManagerShortID === shortID) {
          source.receive({ type, modelTitle, entryID });
        }
      }
    } catch (error) {
      console.error(`Could not parse event: ${error.message}`, message.content.toString());
    }
    try {
      this.#wrapper.ack(message);
    } catch (error) {
      if (error.message.includes('Channel ended')) {
        console.warn('Could not ack message - channel ended. Discard Message');
      } else {
        logError('Could not ack message')(error);
      }
    }
  }
}

export default class EventSourceAMQP {
  #queue;
  #watchEntryLimit;
  #watchedModels = new Set();
  #watchedEntries = new Map();
  // models watched as a whole because too many of their entries are watched; events are still filtered by entry
  #promotedModels = new Map();

  constructor({ rabbitMQChannel, dataManagerShortID, watchEntryLimit = DEFAULT_WATCH_ENTRY_LIMIT }) {
    this.eventEmitter = new EventEmitter();
    this.dataManagerShortID = dataManagerShortID;
    this.#watchEntryLimit = watchEntryLimit;
    if (rabbitMQChannel) {
      this.rabbitMQChannel = rabbitMQChannel;
    }
  }

  set rabbitMQChannel(channelWrapper) {
    const queue = SharedQueue.for(channelWrapper);
    if (queue === this.#queue) {
      return;
    }
    const previous = this.#queue;
    previous?.leave(this);
    this.#queue = queue;
    queue.join(this);
    if (previous) {
      for (const [routingKey, label] of this.#routingKeys()) {
        previous.unbind(routingKey);
        queue.bind(routingKey, label);
      }
    }
  }

  get queueName() {
    return this.#queue?.name;
  }

  #modelKey(modelTitle) {
    return `${this.dataManagerShortID}.${modelTitle}.#`;
  }

  #entryKey(modelTitle, entryID) {
    return `${this.dataManagerShortID}.${modelTitle}.${entryID}.#`;
  }

  *#routingKeys() {
    for (const modelTitle of [...this.#watchedModels, ...this.#promotedModels.keys()]) {
      yield [this.#modelKey(modelTitle), 'model'];
    }
    for (const [modelTitle, entryIDs] of this.#watchedEntries) {
      for (const entryID of entryIDs) {
        yield [this.#entryKey(modelTitle, entryID), 'entry'];
      }
    }
  }

  #wants({ modelTitle, entryID }) {
    return (
      this.#watchedModels.has(modelTitle) ||
      Boolean(this.#watchedEntries.get(modelTitle)?.has(entryID)) ||
      Boolean(this.#promotedModels.get(modelTitle)?.has(entryID))
    );
  }

  receive(event) {
    if (this.#wants(event)) {
      this.eventEmitter.emit('entryUpdated', event);
    }
  }

  async #replaceEntryBindings(modelTitle) {
    const entryIDs = this.#watchedEntries.get(modelTitle);
    this.#watchedEntries.delete(modelTitle);
    await Promise.all([...(entryIDs ?? [])].map((entryID) => this.#queue.unbind(this.#entryKey(modelTitle, entryID))));
    return entryIDs ?? new Set();
  }

  async watch(modelTitle, entryID) {
    if (!this.#queue) {
      throw new Error('missing AMQP Channel and Queue');
    }
    if (this.#watchedModels.has(modelTitle)) {
      return;
    }

    if (!entryID) {
      if (this.#promotedModels.has(modelTitle)) {
        this.#promotedModels.delete(modelTitle);
        this.#watchedModels.add(modelTitle);
        return;
      }
      this.#queue.bind(this.#modelKey(modelTitle), 'model');
      this.#watchedModels.add(modelTitle);
      await this.#replaceEntryBindings(modelTitle);
      return;
    }

    const promoted = this.#promotedModels.get(modelTitle);
    if (promoted) {
      promoted.add(entryID);
      return;
    }
    let entryIDs = this.#watchedEntries.get(modelTitle);
    if (entryIDs?.has(entryID)) {
      return;
    }
    if (!entryIDs) {
      entryIDs = new Set();
      this.#watchedEntries.set(modelTitle, entryIDs);
    }
    this.#queue.bind(this.#entryKey(modelTitle, entryID), 'entry');
    entryIDs.add(entryID);

    if (entryIDs.size > this.#watchEntryLimit) {
      this.#queue.bind(this.#modelKey(modelTitle), 'model');
      this.#promotedModels.set(modelTitle, entryIDs);
      await this.#replaceEntryBindings(modelTitle);
    }
  }

  watchEntry(modelTitle, entryID) {
    return this.watch(modelTitle, entryID);
  }

  watchModel(modelTitle) {
    return this.watch(modelTitle);
  }
}
