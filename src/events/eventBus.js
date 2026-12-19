const { EventEmitter } = require('events');
const logger = require('../lib/logger');

/**
 * Nova Eye Care Domain Event Bus
 * Decoupled, asynchronous event dispatching with per-listener error boundaries
 */
class AppEventBus extends EventEmitter {
  constructor() {
    super();
    // Allow up to 50 subscribers per event without warning
    this.setMaxListeners(50);
  }

  /**
   * Emit a domain event asynchronously
   * Non-blocking: executes on the next event loop tick so HTTP responses return immediately
   * 
   * @param {string} event - Event name from EventTypes
   * @param {Object} payload - Domain event data
   * @returns {boolean}
   */
  emitAsync(event, payload = {}) {
    setImmediate(async () => {
      const listeners = this.rawListeners(event);
      if (!listeners || listeners.length === 0) {
        return;
      }

      for (const listener of listeners) {
        try {
          await listener(payload);
        } catch (err) {
          logger.error(`[EventBus] Unhandled error in listener for event "${event}":`, err, {
            event,
            error: err.message,
            payloadSummary: {
              keys: Object.keys(payload || {}),
              requestId: payload.requestId || payload.reqId
            }
          });
        }
      }
    });

    return true;
  }

  /**
   * Convenience alias to register event listeners
   * @param {string} event 
   * @param {(payload: any) => Promise<void> | void} handler 
   */
  subscribe(event, handler) {
    this.on(event, handler);
    return this;
  }
}

const eventBus = new AppEventBus();

module.exports = eventBus;
