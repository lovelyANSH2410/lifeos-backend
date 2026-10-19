import express from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import * as brainController from './brain.controller.js';

const router = express.Router();

// All brain routes require authentication
router.use(authenticate);

// Chat — SSE streaming endpoint
router.post('/chat', brainController.chat);

// Conversation management
router.get('/conversations', brainController.listConversations);
router.get('/conversations/:id', brainController.getConversationById);
router.delete('/conversations/:id', brainController.deleteConversationById);

// Execute a confirmed tool call
router.post('/execute', brainController.executeConfirmed);

// Usage stats
router.get('/usage', brainController.getUsage);

export default router;
