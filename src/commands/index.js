const { registerReadingCommands } = require('./reading');
const { registerSettingsCommands } = require('./settings');
const { registerCalibrationCommands } = require('./calibrate');

function registerCommands(context) {
  const readingCommands = registerReadingCommands();
  const settingsCommands = registerSettingsCommands();
  const calibrationCommands = registerCalibrationCommands();

  context.subscriptions.push(...readingCommands, ...settingsCommands, ...calibrationCommands);
}

module.exports = {
  registerCommands
};
