import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

export async function connect(db) {
  const client = new Client({ name:'trialmem-replay', version:'0.1.0' });
  const transport = new StdioClientTransport({
    command:process.execPath, args:[fileURLToPath(new URL('../src/server.js',import.meta.url))],
    env:{ TRIALMEM_DB:db }, stderr:'inherit',
  });
  await client.connect(transport);
  return {
    client, close: () => client.close(),
    async call(name,args) {
      const result = await client.callTool({ name, arguments:args });
      if (result.isError) throw Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    },
  };
}
