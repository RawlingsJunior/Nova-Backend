const eventBus = require('./eventBus');
const EventTypes = require('./eventTypes');
const { registerAppointmentListeners } = require('./listeners/appointmentListeners');
const { registerAuthListeners } = require('./listeners/authListeners');
const { registerClinicalListeners } = require('./listeners/clinicalListeners');
const logger = require('../lib/logger');

// Initialize and register all domain listeners
registerAppointmentListeners(eventBus);
registerAuthListeners(eventBus);
registerClinicalListeners(eventBus);

logger.info('Decoupled Domain Event Bus initialized with all listeners registered.');

module.exports = {
  eventBus,
  EventTypes
};
