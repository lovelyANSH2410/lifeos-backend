import { randomUUID } from 'node:crypto';
import { LIMITS } from '../brain.config.js';
import { toolEvidence } from '../runtime/context.js';
import { ToolInputError, validateArguments } from '../tools/schema.js';

export function newLiveTurn() {
  return {
    transcript: '', replies: [], tools: [], memories: [], hasWriteRequest: false,
    calls: new Map(), signalController: new AbortController()
  };
}

export function createLiveTools({ registry, scope, memoryTool, propose }) {
  const declarations = [...registry.declarations(), ...(memoryTool ? [memoryTool] : [])];
  return {
    declarations,
    async call(name, raw, turn) {
      if (!turn || turn.signalController.signal.aborted) return { error: 'The caller interrupted this request.' };
      const tool = registry.resolve(name);
      const memory = memoryTool && name === memoryTool.name;
      if (!tool && !memory) return { error: 'This tool is unavailable in LifeOS.' };
      if (tool && tool.category !== 'read') turn.hasWriteRequest = true;
      if (typeof raw !== 'string' || Buffer.byteLength(raw) > 8500) return { error: 'Invalid tool arguments.' };
      let args;
      try { args = JSON.parse(raw); }
      catch { return { error: 'Invalid tool arguments.' }; }

      const key = JSON.stringify([name, args], (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
      if (turn.calls.has(key)) return turn.calls.get(key);
      if (turn.calls.size >= LIMITS.maxToolCallsPerTurn) return { error: 'This turn reached the tool-call limit.' };

      const signal = turn.signalController.signal;
      const result = (async () => {
        try {
          if (memory) {
            const input = validateArguments(memoryTool.parameters, args);
            if (turn.memories.length < 3) turn.memories.push(input);
            return { status: 'received' };
          }
          if (tool.category !== 'read') {
            await propose(tool.name, args, signal);
            return { status: 'pending_approval' };
          }
          const output = await registry.invoke(tool.name, args, { ...scope, signal });
          signal.throwIfAborted();
          const evidence = toolEvidence(output, 4800);
          turn.tools.push({ id: randomUUID(), name: tool.name, arguments: args, status: 'executed', result: evidence });
          return { evidence };
        } catch (error) {
          if (signal.aborted) return { error: 'The caller interrupted this request.' };
          return { error: error instanceof ToolInputError || error.status === 409
            ? error.message : 'The tool could not complete this request.' };
        }
      })();
      turn.calls.set(key, result);
      return result;
    }
  };
}
