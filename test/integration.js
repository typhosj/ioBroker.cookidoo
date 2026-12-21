const path = require('node:path');
const { tests } = require('@iobroker/testing');

// Starts the adapter in a temporary ioBroker installation and checks that it runs. Replaced in Task 11 by the suite against a mock Cookidoo.
tests.integration(path.join(__dirname, '..'));
