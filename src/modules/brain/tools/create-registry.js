import { ToolInputError } from './schema.js';

/**
 * A connector supplies trusted tool definitions and a local validator for each tool.
 * The harness supplies the authenticated caller and owns whether a write can run.
 */
export function createToolRegistry(connectors) {
  const byName = new Map();
  const byWireName = new Map();

  for (const connector of connectors) {
    for (const tool of connector.tools) {
      const wireName = tool.name.replaceAll('.', '_');
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(wireName) || byWireName.has(wireName) || wireName === 'memory_remember') {
        throw new Error(`Invalid or duplicate provider tool name: ${tool.name}`);
      }
      if (!['read', 'write', 'destructive'].includes(tool.category)
          || typeof tool.validate !== 'function' || typeof tool.invoke !== 'function'
          || (tool.category !== 'read' && typeof tool.preview !== 'function')
          || (tool.category === 'destructive' && !tool.confirmationPhrase)) {
        throw new Error(`Missing validation, execution, or approval policy for ${tool.name}`);
      }
      const entry = { ...tool, wireName, connectorId: connector.id };
      byName.set(tool.name, entry);
      byWireName.set(wireName, entry);
    }
  }

  function requireTool(name) {
    const tool = byName.get(name);
    if (!tool) throw new ToolInputError('This action is unavailable in AI Brain.');
    return tool;
  }

  return {
    get: name => byName.get(name),
    resolve: wireName => byWireName.get(wireName),
    declarations: () => Array.from(byName.values(), ({ wireName, description, parameters }) => ({
      name: wireName, description, parameters
    })),
    validate: (name, args) => requireTool(name).validate(args),
    async preview(name, input, scope) {
      const tool = requireTool(name);
      if (tool.category === 'read') throw new ToolInputError('This tool does not accept approval.');
      const args = await tool.validate(input);
      return tool.preview(args, scope);
    },
    async invoke(name, input, scope) {
      const tool = requireTool(name);
      if (tool.category !== 'read' && (scope.action?.status !== 'executing'
          || scope.action.name !== name || String(scope.action.userId) !== String(scope.userId))) {
        throw new ToolInputError('This action needs approval.');
      }
      const args = await tool.validate(input);
      return tool.invoke(args, scope);
    }
  };
}
