import { diaryTools } from './diary.tools.js';

const ALL_TOOLS = [
  ...diaryTools,
];

const TOOL_MAP = new Map(ALL_TOOLS.map(tool => [tool.name, tool]));

/**
 * Get all tool definitions formatted for Gemini function calling.
 * Converts 'diary.create' to 'diary_create' (Gemini requires underscores).
 */
export function getToolsForProvider() {
  return ALL_TOOLS.map(tool => ({
    name: tool.name.replace(/\./g, '_'),
    description: tool.description,
    parameters: tool.parameters
  }));
}

/**
 * Get a tool definition by its internal name.
 */
export function getTool(name) {
  return TOOL_MAP.get(name);
}

/**
 * Convert provider tool name back to internal name.
 * 'diary_create' -> 'diary.create'
 */
export function normalizeToolName(providerName) {
  // Gemini uses underscores, we use dots
  const parts = providerName.split('_');
  if (parts.length >= 2) {
    return `${parts[0]}.${parts.slice(1).join('_')}`;
  }
  return providerName;
}

/**
 * Check if a tool is a write tool (requires confirmation).
 */
export function isWriteTool(name) {
  const tool = getTool(name);
  return tool && (tool.category === 'write' || tool.category === 'destructive');
}

/**
 * Check if a tool is destructive (requires enhanced confirmation).
 */
export function isDestructiveTool(name) {
  const tool = getTool(name);
  return tool && tool.category === 'destructive';
}
