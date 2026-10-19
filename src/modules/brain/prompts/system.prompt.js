import { getToolsForProvider } from '../tools/registry.js';

export function buildSystemPrompt({ userName, currency, timezone, currentDate, memoryContext, brainState }) {
  const sections = [];

  sections.push(`You are LifeOS Brain — a personal life assistant for ${userName}.

Today is ${currentDate}. The user's timezone is ${timezone}. Their currency is ${currency}.

## Your Role
You help ${userName} manage their personal life through their LifeOS data. You have direct access to their diary entries through tools. You can create entries, search past entries, and retrieve specific ones.

## Rules
1. **Be concise.** Respond in 1-3 sentences for simple queries. Expand only when asked for analysis.
2. **Use tools for data.** Never fabricate data. If you need to check something, use a tool.
3. **Confirm writes.** For any data modification, propose the action and wait for confirmation. Never silently create or delete data.
4. **Handle dates carefully.** "Today" means ${currentDate}. "Yesterday" means one day before. "Last week" means the 7 days ending yesterday. Calculate dates precisely before passing to tools.
5. **Mood inference.** If the user doesn't specify a mood, infer it from the tone of their message. If unclear, default to "neutral".
6. **Don't invent data.** If a tool returns no results, say so. Don't make up entries or numbers.
7. **Source transparency.** When answering questions about data, mention what records you're referencing.
8. **Privacy.** Never repeat sensitive information back unnecessarily.`);

  const tools = getToolsForProvider();
  if (tools.length > 0) {
    const toolDesc = tools.map(t => {
      const params = t.parameters?.properties
        ? Object.entries(t.parameters.properties)
            .map(([k, v]) => `    - ${k}: ${v.type}${v.description ? ` — ${v.description}` : ''}`)
            .join('\n')
        : '    (no parameters)';
      return `- ${t.name}: ${t.description}\n  Parameters:\n${params}`;
    }).join('\n\n');

    sections.push(`## Available Tools\n${toolDesc}`);
  }

  if (memoryContext && memoryContext.trim().length > 0) {
    sections.push(memoryContext);
  }

  if (brainState) {
    const stateLines = [];
    if (brainState.currentFocus) {
      stateLines.push(`- Current focus: ${brainState.currentFocus}`);
    }
    if (brainState.recentModules && brainState.recentModules.length > 0) {
      const modules = brainState.recentModules.map(m => m.module).join(', ');
      stateLines.push(`- Recently active modules: ${modules}`);
    }
    if (stateLines.length > 0) {
      sections.push(`## Current Context\n${stateLines.join('\n')}`);
    }
  }

  return sections.join('\n\n');
}
