import app from './src/app.js';
import connectDB from './src/config/db.js';
import env from './src/config/env.js';
import logger from './src/utils/logger.util.js';
import { upgradeLive } from './src/modules/brain/live/service.js';
import { liveSocketPath } from './src/modules/brain/live/routes.js';

// Connect to database
connectDB();

// Start server
const server = app.listen(env.PORT, () => {
  logger.info(`Server running in ${env.NODE_ENV} mode on port ${env.PORT}`);
});

server.on('upgrade', (req, socket, head) => {
  if (req.url !== liveSocketPath) return socket.destroy();
  upgradeLive(req, socket, head);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  logger.error(`Unhandled Rejection: ${err.message}`);
  server.close(() => {
    process.exit(1);
  });
});

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  logger.error(`Uncaught Exception: ${err.message}`);
  process.exit(1);
});
