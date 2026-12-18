import express from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import User from '../auth/auth.schema.js';
import { sendError } from '../../utils/response.util.js';
import { HTTP_STATUS } from '../../config/constants.js';
import * as brainController from './brain.controller.js';
import { liveRouter } from './live/service.js';
import env from '../../config/env.js';

import {
  calendarStatus, calendarStart, calendarCallback, calendarFinish, calendarDisconnect
} from './connectors/google-calendar/routes.js';

const router = express.Router();
router.use((_req, res, next) => {
  if (!env.BRAIN_ENABLED) return sendError(res, 'AI Brain is unavailable.', 503);
  next();
});
const calendar = '/connectors/google-calendar';
// The callback can only exchange its ticket after the same LifeOS user signs the finish request.
router.get(`${calendar}/callback`, calendarCallback);

/**
 * Middleware to check if user has active LIFETIME subscription
 */
const requireLifetimeBrain = async (req, res, next) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendError(res, 'User not authenticated', HTTP_STATUS.UNAUTHORIZED);
    }

    const user = await User.findById(userId).select('subscription');
    if (!user) {
      return sendError(res, 'User not found', HTTP_STATUS.NOT_FOUND);
    }

    const isLifetime = user.subscription?.plan === 'LIFETIME' && user.subscription?.isActive !== false;
    if (!isLifetime) {
      return sendError(
        res,
        'AI Brain is exclusively available for Lifetime plan users. Please upgrade to the Lifetime plan to access this feature.',
        HTTP_STATUS.FORBIDDEN
      );
    }

    next();
  } catch (error) {
    return sendError(res, 'Failed to verify subscription access', HTTP_STATUS.INTERNAL_SERVER_ERROR);
  }
};

// All brain routes require authentication and Lifetime plan
router.use(authenticate, requireLifetimeBrain);

router.get(calendar, calendarStatus);
router.post(`${calendar}/start`, calendarStart);
router.post(`${calendar}/finish`, calendarFinish);
router.delete(calendar, calendarDisconnect);
router.use('/live', liveRouter);

// Chat — SSE streaming endpoint
router.post('/chat', brainController.chat);

// Conversation management
router.get('/conversations', brainController.listConversations);
router.get('/conversations/:id', brainController.getConversationById);
router.delete('/conversations/:id', brainController.deleteConversationById);

// Execute a confirmed tool call
router.post('/execute', brainController.executeConfirmed);
router.post('/cancel', brainController.cancelProposed);

// Usage stats
router.get('/usage', brainController.getUsage);

export default router;
