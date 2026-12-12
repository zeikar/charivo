# charivo

The core of [Charivo](https://github.com/zeikar/charivo), a modular TypeScript
framework for AI characters. This package re-exports everything from
[`@charivo/core`](https://www.npmjs.com/package/@charivo/core) and adds no code of
its own, so installing `@charivo/core` directly works the same.

```bash
npm install charivo
```

```ts
import { createCharivo } from "charivo";
```

A working character also needs the packages for the parts you use: `@charivo/llm`,
`@charivo/tts`, `@charivo/stt`, `@charivo/realtime`, and a renderer. See the
[Quick Start](https://github.com/zeikar/charivo#quick-start) and
[Choosing Packages](https://zeikar.dev/charivo/choosing-packages/).
