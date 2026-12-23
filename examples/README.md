# Examples

Runnable Node ESM scripts against the built package. Build first, then run:

```bash
npm run build

node examples/basic-usage.mjs            # partial + final events with Zod validation
node examples/tool-call-arguments.mjs    # fragmented OpenAI tool-call arguments
node examples/repair.mjs                 # explicit, reported repair of truncated streams
```

All examples are offline — providers are simulated with in-memory async
generators so the scripts run anywhere without credentials.
