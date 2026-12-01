# @basis/agent-guidance

Neutral implementation guidance for coding agents working in this repository.

The package is deliberately not a skill format. It ships Markdown documents and a stable manifest; an agent runtime adapts them into its own skill, prompt, or instruction mechanism. This keeps Basis as the source of truth for engineering guidance without coupling it to one agent runtime.

## Usage

```ts
import { AGENT_GUIDANCE } from 'basis/agent-guidance'

for (const document of AGENT_GUIDANCE) {
  console.log(document.id, document.description)
  console.log(document.content)
}
```

`AGENT_GUIDANCE_MANIFEST` carries the metadata without loading file content. `AGENT_GUIDANCE` adds the checked-in Markdown content.

## Documents

- `basis-server-architecture` — canonical mutation, identity, schema, generated-definition, and test-idiom ownership for server changes.
- `basis-review-idioms` — the nearest current tests and fixtures for mutation, schema, migration, authorization, and transaction work.

The durable Basis documentation remains authoritative. These documents route an agent to the implementation owners and current test idioms; they do not replace the architecture or review policy.
