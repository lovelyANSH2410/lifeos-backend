export const MODELS = {
  gemini: {
    name: 'gemini-2.5-flash',
    provider: 'google',
    label: 'Gemini Flash',
    inputPricePerMillion: 0.15,
    outputPricePerMillion: 0.60,
    maxInputTokens: 16000,
    maxOutputTokens: 8192,
  },
  openai: {
    name: 'gpt-4.1-mini',
    provider: 'openai',
    label: 'GPT-4.1 Mini',
    inputPricePerMillion: 0.40,
    outputPricePerMillion: 1.60,
    maxInputTokens: 16000,
    maxOutputTokens: 4096,
  }
};

export const LIMITS = {
  maxTurnsPerConversation: 50,
  maxConversationHistoryTurns: 6,
  maxMemoriesPerTurn: 10,
  maxToolCallsPerTurn: 5,
  maxModelStepsPerTurn: 6,
  turnTimeoutMs: 65000,
  maxDailyCostUsd: 1.20,
  maxDailyTurns: 300,
  confirmationExpiryMs: 120000,
  maxInputTokensPerTurn: 16000,
  maxOutputTokensPerTurn: 4000,
};

export const BRAIN_DEFAULTS = {
  model: 'gemini',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  responseLength: 'auto',
  confirmWrites: true,
};

export const INTENTS = {
  CREATE: 'create',
  READ: 'read',
  UPDATE: 'update',
  DELETE: 'delete',
  SUMMARIZE: 'summarize',
  CHITCHAT: 'chitchat',
};

export const RISK_LEVELS = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  CRITICAL: 'critical'
};
