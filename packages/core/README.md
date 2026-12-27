# @ownpilot/core

The part of OwnPilot that needs no database: the agent loop, the clients of the AI providers, the definitions of the tools, plugins, events, the sandbox for code, and the interfaces of the services that the gateway provides.

Import from the path of a module, not from the package itself:

```ts
import { ToolRegistry } from '@ownpilot/core/tools';
import { getMemoryService } from '@ownpilot/core/services';
```

The other packages use the built files in `dist/`. After a change here run `pnpm run build` in this folder.

See [Architecture](../../docs/architecture.md).
