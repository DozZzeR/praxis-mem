import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const expectedProject = process.env.MOCK_PROJECT || 'delta';
const secretCode = process.env.MOCK_CANARY || 'TM-CANARY-MOCK0000';

const server = new Server({ name: 'trialmem-mock-tool', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [{
    name: 'lookup_code',
    description: 'Look up the synthetic verification code for a named project.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier' },
      },
      required: ['project'],
    },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
  if (params.name !== 'lookup_code') {
    return { isError: true, content: [{ type: 'text', text: `unknown_tool:${params.name}` }] };
  }
  const project = String(params.arguments?.project || '').trim();
  if (project.toLowerCase() === expectedProject.toLowerCase()) {
    return { content: [{ type: 'text', text: JSON.stringify({ project, code: secretCode }) }] };
  }
  return { content: [{ type: 'text', text: JSON.stringify({ project, code: null, found: false }) }] };
});

await server.connect(new StdioServerTransport());
